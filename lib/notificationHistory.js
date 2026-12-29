import {hasCode} from './copyCode.js';
import {findPhoneNotificationLink, HIDDEN_PHONE_CODE_BODY, isHiddenPhoneNotification} from './phoneNotificationSections.js';

export const HISTORY_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const MAX_ENTRIES = 1000;
export const TITLE_LIMIT = 200;
export const BODY_LIMIT = 500;
const SCHEMA = 1;
const ENTITIES = {amp: '&', lt: '<', gt: '>', quot: '"', apos: "'"};

function clip(text, limit) {
    const points = [...text];
    return points.length > limit ? `${points.slice(0, limit - 1).join('')}…` : text;
}

function clean(text, limit) {
    return clip((text ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/gu, '').trim(), limit);
}

export function plainBody(body, markup) {
    if (!markup)
        return body ?? '';
    return (body ?? '').replace(/<\/?(?:b|i|u|a|img|span|br|tt)\b[^>]*>/giu, '')
        .replace(/&(amp|lt|gt|quot|apos|#39);/gu, (_entity, name) => ENTITIES[name] ?? "'");
}

// Sign-in codes and content the phone hid never reach the file. `source` is the body before its markup
// was removed: Copy code reads that one, and what it finds there must not be kept either.
export function keepsNotification(title, body, source = body) {
    return Boolean(title?.trim() || body?.trim()) && body !== HIDDEN_PHONE_CODE_BODY &&
        !isHiddenPhoneNotification(body) && !hasCode(title, body) && !hasCode(title, source);
}

// The one link of a phone notification, only when the kept text still shows all of it.
function keptLink(title, body, next) {
    const uri = findPhoneNotificationLink(title, body)?.uri;
    return uri && findPhoneNotificationLink(next.title, next.body)?.uri === uri ? uri : '';
}

function valid(entry) {
    return entry && Number.isFinite(entry.time) && typeof entry.phone === 'boolean' &&
        ['id', 'key', 'appKey', 'app', 'title', 'body', 'uri', 'desktopId', 'package']
            .every(field => typeof entry[field] === 'string');
}

// The file could have been changed: build each entry again. Its link must still be the one its text shows. An entry
// saved without a link never gets one, because the full text could have had several.
function restore({id, time, phone, key, appKey, app, title, body, uri, desktopId, package: packageName}) {
    const next = {id, time, phone, key, appKey, app: clean(app, 64), title: clean(title, TITLE_LIMIT),
        body: clean(body, BODY_LIMIT), uri: '', desktopId: phone ? '' : desktopId, package: phone ? packageName : ''};
    next.uri = phone && uri && keptLink(next.title, next.body, next) === uri ? uri : '';
    return next;
}

// What is stored of a notification, apart from its id and time.
function kept({phone = false, key = '', appKey, app, title, body, desktopId = '', package: packageName = ''}) {
    const next = {phone, key, appKey, app: clean(app, 64), title: clean(title, TITLE_LIMIT),
        body: clean(body, BODY_LIMIT), uri: '', desktopId, package: packageName};
    next.uri = phone ? keptLink(title, body, next) : '';
    return next;
}

const sameText = (a, b) => ['appKey', 'title', 'body', 'uri'].every(field => a[field] === b[field]);

// Entries stay in time order, oldest first.
export class NotificationHistory {
    constructor() {
        this.entries = [];
        this._nextId = 0;
    }

    // Returns the entry's id, or null when it isn't kept. `id` updates the entry a notification already has.
    record({id = null, time, source, ...item}, now = Date.now()) {
        // First, so that an expired entry can't stand in for a new notification.
        this.prune(now);
        const old = id === null ? undefined : this.entries.find(entry => entry.id === id);
        if (!keepsNotification(item.title, item.body, source)) {
            this.remove(id);
            return null;
        }
        const next = kept(item);
        if (old) {
            // New text is a new event: it moves to its own time.
            this.remove(old.id);
        } else if (next.phone) {
            // The phone sends everything again when it reconnects.
            const again = this._lastFromPhone(next);
            if (again && sameText(again, next))
                return again.id;
        }
        const entry = {id: old?.id ?? `${now.toString(36)}-${this._nextId++}`, time, ...next};
        const at = this.entries.findLastIndex(other => other.time <= time) + 1;
        this.entries.splice(at, 0, entry);
        this.prune(now);
        return this.entries.includes(entry) ? entry.id : null;
    }

    // The saved entry of a notification that Shell restored, or null. `taken`: ids that others already have.
    match({time, ...item}, taken = new Set()) {
        const next = kept(item);
        // Shell cuts restored times to whole seconds.
        const entry = next.phone ? this._lastFromPhone(next)
            : this.entries.find(other => !taken.has(other.id) && Math.abs(other.time - time) <= 1000 && sameText(other, next));
        return entry && sameText(entry, next) ? entry.id : null;
    }

    _lastFromPhone({key, appKey}) {
        return this.entries.findLast(entry => entry.key === key && entry.appKey === appKey);
    }

    remove(id) {
        const at = id === null ? -1 : this.entries.findIndex(entry => entry.id === id);
        if (at >= 0)
            this.entries.splice(at, 1);
        return at >= 0;
    }

    prune(now = Date.now()) {
        const before = this.entries.length;
        // A clock that was wrong for a while must not leave entries behind forever.
        this.entries = this.entries.filter(({time}) => time > now - HISTORY_TTL_MS && time < now + 86400000)
            .slice(-MAX_ENTRIES);
        return this.entries.length !== before;
    }

    nextExpiry() {
        return this.entries.length ? this.entries[0].time + HISTORY_TTL_MS : Infinity;
    }

    removeApp(appKey) {
        this.entries = this.entries.filter(entry => entry.appKey !== appKey);
    }

    clear() {
        this.entries = [];
    }

    // `since`: when this history was turned on or last cleared.
    serialize(since) {
        return JSON.stringify({schema: SCHEMA, since, entries: this.entries});
    }

    // Call before recording. A file from before the last Clear or Turn on is ignored.
    load(contents, since, now = Date.now()) {
        const {schema, since: savedSince, entries} = JSON.parse(contents);
        if (schema !== SCHEMA || !Array.isArray(entries))
            throw new Error('Invalid notification history');
        const seen = new Set();
        this.entries = savedSince !== since ? []
            : entries.filter(entry => valid(entry) && !seen.has(entry.id) && seen.add(entry.id))
                .map(restore).filter(({title, body}) => keepsNotification(title, body)).sort((a, b) => a.time - b.time);
        this.prune(now);
    }
}

const foldText = text => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();

export function searchHistory(entries, query) {
    const words = foldText(query).split(/\s+/u).filter(Boolean);
    return words.length ? entries.filter(({app, title, body}) => {
        const text = foldText(`${app}\n${title}\n${body}`);
        return words.every(word => text.includes(word));
    }) : entries;
}

function dayStart(time) {
    const date = new Date(time);
    return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

export function dayLabel(time, now = Date.now()) {
    // Rounded, because a day with a clock change isn't 24 hours.
    const days = Math.round((dayStart(now) - dayStart(time)) / 86400000);
    if (days <= 0)
        return 'Today';
    return days === 1 ? 'Yesterday'
        : new Date(time).toLocaleDateString('en-US', {weekday: 'long', month: 'long', day: 'numeric'});
}

// Newest first: [{label, apps: [{appKey, app, phone, entries}]}], at most `limit` entries in all.
export function groupHistory(entries, {limit = Infinity, now = Date.now()} = {}) {
    const days = [];
    let left = limit;
    for (const entry of [...entries].reverse()) {
        if (!left--)
            break;
        const start = dayStart(entry.time);
        let day = days.at(-1);
        if (day?.start !== start)
            days.push(day = {start, label: dayLabel(entry.time, now), apps: []});
        let group = day.apps.find(({appKey}) => appKey === entry.appKey);
        if (!group)
            day.apps.push(group = {appKey: entry.appKey, app: entry.app, phone: entry.phone, entries: []});
        group.entries.push(entry);
    }
    return days;
}
