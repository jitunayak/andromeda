import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as LoginManager from 'resource:///org/gnome/shell/misc/loginManager.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {ensureDirectory, io} from '../../lib/desktopStore.js';
import {NotificationHistory, plainBody} from '../../lib/notificationHistory.js';
import {parsePhoneNotificationId, phonePackage} from '../../lib/phoneApps.js';
import {phoneNotificationApp} from '../../lib/phoneNotificationSections.js';
import {isUserSession} from '../../lib/sessionMode.js';
import {NotificationHistoryPanel} from './notificationHistoryPanel.js';

const KEY = 'notification-history-enabled';
// When it was turned on or last cleared, in ms; 0 while off. A file with another time is never read,
// so Clear and Off hold even when the file couldn't be changed.
const SINCE = 'notification-history-since';
const EXCLUDED = 'notification-history-excluded';
const PHONE_APP_ID = 'org.gnome.Andromeda.Phone';
const SAVE_DELAY_MS = 1000;
const MAX_PRUNE_WAIT_S = 6 * 60 * 60;
const RETRY_S = 60;
const MAX_RETRY_S = 60 * 60;

// More than 1000 full entries need.
const MAX_FILE_BYTES = 8 * 1024 * 1024;
// The daemon's own cards about the phone. A pairing card shows a verification key.
const DAEMON_CARDS = new Set(['call', 'battery-low']);

// Loads, saves and deletes run one at a time, also across disable() and enable().
let fileWork = Promise.resolve();
// At most one save waits, with the newest contents (null deletes the file).
let nextSave = null;

function historyFile() {
    return Gio.File.new_for_path(`${GLib.get_user_data_dir()}/andromeda/notification-history.json`);
}

function queueFileWork(work) {
    fileWork = fileWork.then(work).catch(error => console.warn(`andromeda: notification history: ${error.message}`));
}

// done: called with whether it worked.
function queueSave(contents, done) {
    if (nextSave) {
        Object.assign(nextSave, {contents, done});
        return;
    }
    const save = nextSave = {contents, done};
    queueFileWork(async () => {
        nextSave = null;
        let saved = false;
        try {
            await (save.contents === null ? deleteHistory() : writeHistory(save.contents));
            saved = true;
        } finally {
            save.done(saved);
        }
    });
}

// The type of the file itself, not of what a link points to. Null when there is nothing.
async function inspect(file, type) {
    try {
        const info = await io(file, 'query_info_async', 'query_info_finish', 'standard::type,standard::size',
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, GLib.PRIORITY_DEFAULT, null);
        if (info.get_file_type() !== type)
            throw new Error(`${type === Gio.FileType.DIRECTORY ? 'the folder' : 'the file'} was replaced by something else`);
        return info;
    } catch (error) {
        if (error instanceof GLib.Error && error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            return null;
        throw error;
    }
}

async function readHistory() {
    const file = historyFile();
    await inspect(file.get_parent(), Gio.FileType.DIRECTORY);
    const info = await inspect(file, Gio.FileType.REGULAR);
    if (!info)
        return null;
    if (info.get_size() > MAX_FILE_BYTES)
        throw new Error('the file is too large');
    const [bytes] = await io(file, 'load_bytes_async', 'load_bytes_finish', null);
    return new TextDecoder().decode(bytes.get_data());
}

async function writeHistory(contents) {
    const file = historyFile();
    await ensureDirectory(file.get_parent());
    await inspect(file.get_parent(), Gio.FileType.DIRECTORY);
    await io(file, 'replace_contents_bytes_async', 'replace_contents_finish',
        new GLib.Bytes(new TextEncoder().encode(contents)), null, false,
        Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, null);
}

async function deleteHistory() {
    const file = historyFile();
    // Through a linked folder this would delete someone else's file.
    if (!await inspect(file.get_parent(), Gio.FileType.DIRECTORY))
        return;
    try {
        await io(file, 'delete_async', 'delete_finish', GLib.PRIORITY_DEFAULT, null);
    } catch (error) {
        if (!(error instanceof GLib.Error && error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND)))
            throw error;
    }
}

function describe(source, notification) {
    const body = plainBody(notification.body, notification.useBodyMarkup);
    const time = Math.floor((notification.datetime?.to_unix_usec() ?? GLib.get_real_time()) / 1000);
    const base = {time, title: notification.title ?? '', body, source: notification.body ?? ''};
    const appId = source._appId ?? '';
    if (appId === PHONE_APP_ID) {
        const id = parsePhoneNotificationId(notification.id);
        if (id?.remoteId === 'pair-request')
            return null;
        const packageName = phonePackage(id?.remoteId);
        // An app can come without a name. It is still that app for "Don't keep these?".
        const app = phoneNotificationApp(notification._serialized?.lookup_value('category', null)?.unpack()) || packageName;
        if (id && app && !DAEMON_CARDS.has(id.remoteId)) {
            return {...base, phone: true, key: `${id.deviceId}|${id.remoteId}`, app, package: packageName,
                appKey: `phone:${packageName || app}`};
        }
    }
    const desktopId = appId ? `${appId}.desktop` : source.app?.get_id() ?? '';
    const app = source.title || 'System';
    return {...base, app, desktopId, appKey: desktopId || `system:${app}`};
}

export class NotificationHistoryFeature {
    constructor(extension) {
        this._extension = extension;
        this._settings = extension._settings;
    }

    enable() {
        this._recording = false;
        this._sources = new Set();
        this._notifications = new Map();
        this._saveId = 0;
        this._pruneId = 0;
        this._retryId = 0;
        this._retryWait = RETRY_S;
        this._store = null;
        this._panel = new NotificationHistoryPanel(this);
        this._settings.connectObject(`changed::${KEY}`, () => this._sync(),
            `changed::${SINCE}`, () => this._sinceChanged(),
            `changed::${EXCLUDED}`, () => this._excludedChanged(), this);
        // It can have been turned off while Andromeda wasn't running.
        if (this.enabled)
            this._sync();
        else
            this._save();
        this._extension._features.get('notifications')?.setHistoryAddon(this);
    }

    // For the panel.
    get path() { return this._extension.path; }
    get enabled() { return this._settings.get_boolean(KEY); }
    get unreadable() { return Boolean(this._store) && this._keepFile; }
    get entries() { return this._store?.entries ?? []; }
    open(anchor) {
        if (!isUserSession(Main.sessionMode))
            return;
        if (this._store?.prune())
            this._changed();
        this._panel.open(anchor);
    }
    turnOn() { this._settings.set_boolean(KEY, true); }
    exclude(appKey, app) {
        this._settings.set_value(EXCLUDED, new GLib.Variant('a{ss}', {...this._excluded(), [appKey]: app}));
    }
    clear() {
        if (this._recording)
            this._setSince(Math.max(Date.now(), this._since + 1));
    }
    // Sign-out and shutdown.
    get releaseActions() { return [() => this._panel.close(false)]; }

    _excluded() {
        return this._settings.get_value(EXCLUDED).deepUnpack();
    }

    _excludedChanged() {
        if (!this._recording)
            return;
        for (const appKey of Object.keys(this._excluded()))
            this._store.removeApp(appKey);
        this._changed();
    }

    _setSince(since) {
        this._settings.set_int64(SINCE, since);
        this._sinceChanged();
    }

    // Clear, also from another process. What is in the tray now only comes back with new text.
    _sinceChanged() {
        const since = Number(this._settings.get_int64(SINCE));
        if (!this._recording || since === this._since)
            return;
        if (since === 0) {
            this._setSince(Math.max(Date.now(), this._since + 1));
            return;
        }
        this._since = since;
        this._store.clear();
        // Also the way out when the file couldn't be read.
        this._keepFile = false;
        for (const [notification, record] of this._notifications)
            this._skip(notification, record);
        this._changed();
    }

    _sync() {
        const enabled = this.enabled;
        if (enabled === this._recording)
            return;
        if (enabled) {
            this._start();
        } else {
            this._stop();
            this._settings.reset(SINCE);
            this._save();
        }
        this._panel.refresh();
    }

    // Records nothing until the file is read: only then is it known what was cleared or is already there.
    _start() {
        this._recording = true;
        const store = this._store = new NotificationHistory();
        this._loaded = false;
        // The file has something this version couldn't read. Never write over it.
        this._keepFile = false;
        this._since = Number(this._settings.get_int64(SINCE));
        if (this._since <= 0) {
            this._since = Date.now();
            this._settings.set_int64(SINCE, this._since);
        }
        const readFor = this._since;
        queueFileWork(async () => {
            let contents = null, failed = true;
            try {
                contents = await readHistory();
                failed = false;
            } finally {
                if (this._store === store)
                    this._finishLoad(contents, failed, readFor);
            }
        });
    }

    _finishLoad(contents, failed, readFor) {
        this._loaded = true;
        if (contents !== null) {
            try {
                this._store.load(contents, this._since);
            } catch (error) {
                failed = true;
                console.warn(`andromeda: notification history: ${error instanceof SyntaxError ? 'the file is damaged' : error.message}`);
            }
        }
        // Clearing while it was read already gave the file up.
        this._keepFile = failed && readFor === this._since;
        for (const appKey of Object.keys(this._excluded()))
            this._store.removeApp(appKey);
        Main.messageTray.connectObject('source-added', (_tray, source) => this._watchSource(source),
            // Also when notifications of an app are turned off, which keeps its source.
            'source-removed', (_tray, source) => this._unwatchSource(source), this);
        Main.sessionMode.connectObject('updated', () => this._recordWaiting(), this);
        // The expiry timer doesn't run during sleep.
        this._loginManager = LoginManager.getLoginManager();
        this._loginManager.connectObject('prepare-for-sleep', (_manager, suspending) => {
            if (!suspending && this._store.prune())
                this._changed();
        }, this);
        for (const source of Main.messageTray.getSources())
            this._watchSource(source, true);
        this._changed();
    }

    // Only what arrives while recording gets in. What is already there, at the start or because its app was turned
    // off for a while, could have been cleared, left out or turned off when it came. At the start it is matched
    // to its saved entry, so that updates still reach it. (Shell adds a new source before its first notification.)
    _watchSource(source, starting = false) {
        // Window sources only say that an app is ready, with the title of its window.
        if (this._sources.has(source) || source.constructor.name === 'WindowAttentionSource')
            return;
        this._sources.add(source);
        source.connectObject('notification-added', (_source, notification) =>
            this._record(notification, this._watch(source, notification)), this);
        for (const notification of source.notifications) {
            const record = this._watch(source, notification);
            this._skip(notification, record);
            const item = starting && describe(source, notification);
            if (item)
                record.id = this._store.match(item, new Set([...this._notifications.values()].map(({id}) => id)));
        }
    }

    _unwatchSource(source) {
        if (!this._sources.delete(source))
            return;
        source.disconnectObject(this);
        for (const [notification, record] of [...this._notifications]) {
            if (record.source === source)
                this._unwatch(notification, record);
        }
    }

    _watch(source, notification) {
        // text: what was last recorded or skipped. changed: when that changed, or 0.
        const record = {source, id: null, idle: 0, text: null, changed: 0, waiting: false};
        this._notifications.set(notification, record);
        // An update sets the title and the body one after the other.
        const queue = () => {
            record.idle ||= GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                record.idle = 0;
                record.changed = Date.now();
                this._record(notification, record);
                return GLib.SOURCE_REMOVE;
            });
        };
        notification.connectObject('notify::title', queue, 'notify::body', queue, 'notify::is-transient', queue,
            'destroy', () => {
                if (record.idle) {
                    record.changed = Date.now();
                    this._record(notification, record);
                }
                this._unwatch(notification, record);
            }, this);
        return record;
    }

    _text(notification) {
        return `${notification.title ?? ''}\n${notification.body ?? ''}`;
    }

    // Leaves out what a notification says now, including a change that is still queued.
    _skip(notification, record) {
        if (record.idle)
            GLib.source_remove(record.idle);
        Object.assign(record, {id: null, idle: 0, text: this._text(notification), waiting: false});
    }

    _record(notification, record) {
        const item = describe(record.source, notification);
        if (item && Object.hasOwn(this._excluded(), item.appKey)) {
            // Also after the app is kept again.
            this._store.remove(record.id);
            this._skip(notification, record);
            return;
        }
        // Apps mark notifications that shouldn't be kept as transient.
        if (!item || notification.isTransient) {
            record.waiting = false;
            if (this._store.remove(record.id)) {
                record.id = null;
                // It is recorded again if it stops being transient.
                record.text = null;
                this._changed();
            }
            return;
        }
        const text = this._text(notification);
        // Nothing is written down while the screen is locked, whatever the lock screen shows.
        record.waiting = Main.sessionMode.isLocked && text !== record.text;
        if (record.waiting || text === record.text)
            return;
        record.text = text;
        if (record.changed)
            item.time = record.changed;
        record.id = this._store.record({...item, id: record.id});
        this._changed();
    }

    // After unlocking, what is still there is recorded with the time it arrived.
    _recordWaiting() {
        if (Main.sessionMode.isLocked)
            return;
        for (const [notification, record] of [...this._notifications]) {
            if (record.waiting)
                this._record(notification, record);
        }
    }

    _unwatch(notification, record) {
        if (record.idle)
            GLib.source_remove(record.idle);
        record.idle = 0;
        notification.disconnectObject(this);
        this._notifications.delete(notification);
    }

    _changed() {
        if (!this._recording)
            return;
        if (this._loaded && !this._keepFile && !this._saveId) {
            this._saveId = GLib.timeout_add(GLib.PRIORITY_LOW, SAVE_DELAY_MS, () => {
                this._saveId = 0;
                this._save();
                return GLib.SOURCE_REMOVE;
            });
        }
        this._armPrune();
        this._panel.refresh();
    }

    // Writes the entries, or deletes the file when there are none or history is off.
    _save() {
        const contents = this._recording && this._store.entries.length ? this._store.serialize(this._since) : null;
        queueSave(contents, saved => this._saved(saved));
    }

    _saved(saved) {
        // After disable() the next start tries again.
        if (!this._panel)
            return;
        if (this._retryId)
            GLib.source_remove(this._retryId);
        this._retryId = 0;
        if (saved) {
            this._retryWait = RETRY_S;
            return;
        }
        this._retryId = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, this._retryWait, () => {
            this._retryId = 0;
            if (!this._recording || this._loaded && !this._keepFile)
                this._save();
            return GLib.SOURCE_REMOVE;
        });
        this._retryWait = Math.min(MAX_RETRY_S, this._retryWait * 2);
    }

    _armPrune() {
        if (this._pruneId)
            GLib.source_remove(this._pruneId);
        this._pruneId = 0;
        const expiry = this._store.nextExpiry();
        if (expiry === Infinity)
            return;
        const wait = Math.max(1, Math.min(MAX_PRUNE_WAIT_S, Math.ceil((expiry - Date.now()) / 1000) + 1));
        this._pruneId = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, wait, () => {
            this._pruneId = 0;
            if (this._store.prune())
                this._changed();
            else
                this._armPrune();
            return GLib.SOURCE_REMOVE;
        });
    }

    _stop() {
        this._recording = false;
        Main.messageTray.disconnectObject(this);
        Main.sessionMode.disconnectObject(this);
        this._loginManager?.disconnectObject(this);
        this._loginManager = null;
        for (const source of this._sources)
            source.disconnectObject(this);
        this._sources.clear();
        for (const [notification, record] of [...this._notifications])
            this._unwatch(notification, record);
        if (this._pruneId)
            GLib.source_remove(this._pruneId);
        this._pruneId = 0;
        if (this._saveId)
            GLib.source_remove(this._saveId);
        this._saveId = 0;
        this._store = null;
    }

    disable() {
        this._extension._features.get('notifications')?.setHistoryAddon(null);
        this._settings.disconnectObject(this);
        this._panel.destroy();
        if (this._recording) {
            if (this._saveId)
                this._save();
            this._stop();
        }
        if (this._retryId)
            GLib.source_remove(this._retryId);
        this._retryId = 0;
        this._panel = null;
    }
}
