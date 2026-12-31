import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {ensureDirectory, enumerate, io} from './desktopStore.js';
import {HttpFetch} from './httpFetch.js';
import {MIN_PACK_REVISION, reviewedKeys} from './themedIconLookup.js';

// The larger set of themed glyphs (spec 19 Rev 19), downloaded once Themed icons is turned on. The bundled
// glyphs keep working without it. tools/icons/build-icon-pack.py makes the two release files.
const FORMAT = 1;
export const BASE = `https://github.com/kentallenduke/andromeda/releases/download/themed-icons-${FORMAT}/`;
const LAST_CHECK = 'themed-icons-last-check';
const ENABLED = 'themed-icons';
const DAY = 24 * 60 * 60;
const WEEK = 7 * DAY;
const MAX_INDEX = 4 * 1024;
export const MAX_PACK = 4 * 1024 * 1024;
const MAX_ICON = 32 * 1024;
const MAX_ICONS = 5000;
const TIMEOUT = 120;
const BATCH = 32;
const NAME = /^[a-z0-9][a-z0-9_-]{0,99}$/;
const KEY = /^[a-z0-9][a-z0-9._+-]{0,199}$/;
const PRIORITY = GLib.PRIORITY_LOW;

const TAGS = 'svg|g|path|rect|circle|ellipse|line|polyline|polygon';
const ATTRIBUTES = 'viewBox|width|height|d|x|y|rx|ry|cx|cy|r|x1|y1|x2|y2|points|transform|fill|stroke|opacity|' +
    'fill-opacity|stroke-opacity|fill-rule|stroke-width|stroke-linecap|stroke-linejoin|stroke-miterlimit|' +
    'stroke-dasharray|stroke-dashoffset|display|visibility';
const ELEMENT = new RegExp(`<(?:(?:/(?:${TAGS}))|(?:(?:${TAGS})(?: xmlns="http://www\\.w3\\.org/2000/svg")?` +
    `(?: (?:${ATTRIBUTES})="[A-Za-z0-9 #.,()%+-]*")* ?/?))>`, 'y');

// The shell draws these files, so only plain shapes pass: no links, scripts, styles, entities or text.
export function safeGlyph(text) {
    if (typeof text !== 'string' || text.length > MAX_ICON || !text.startsWith('<svg ') || !text.endsWith('</svg>'))
        return false;
    ELEMENT.lastIndex = 0;
    while (ELEMENT.lastIndex < text.length) {
        if (!ELEMENT.test(text))
            return false;
    }
    return true;
}

function safeMap(map, icons) {
    return !!map && typeof map === 'object' && !Array.isArray(map) &&
        Object.entries(map).every(([key, name]) => KEY.test(key) && typeof name === 'string' && Object.hasOwn(icons, name));
}

export function parseIndex(text) {
    try {
        const {format, revision, size, sha256} = JSON.parse(text);
        return format === FORMAT && Number.isSafeInteger(revision) && revision > 0 &&
            Number.isSafeInteger(size) && size > 0 && size <= MAX_PACK && /^[a-f0-9]{64}$/.test(sha256)
            ? {revision, size, sha256} : null;
    } catch {
        return null;
    }
}

// The caller still checks each icon with safeGlyph(), a few at a time.
export function parsePack(text, revision) {
    try {
        const pack = JSON.parse(text);
        const icons = Object.entries(pack.icons);
        if (pack.format !== FORMAT || pack.revision !== revision || typeof pack.notice !== 'string' ||
            !icons.length || icons.length > MAX_ICONS || !safeMap(pack.apps, pack.icons) || !safeMap(pack.web, pack.icons) ||
            !icons.every(([name, icon]) => NAME.test(name) && typeof icon.solid === 'boolean' && typeof icon.svg === 'string'))
            return null;
        return pack;
    } catch {
        return null;
    }
}

let current = null;

export function packIcon(desktop) {
    if (!current)
        return null;
    const {web, keys} = reviewedKeys(desktop);
    const name = keys.map(key => (web ? current.web : current.apps).get(key)).find(value => value);
    return name ? {name: `pack/${name}`, file: current.directory.get_child(`${name}.svg`), solid: current.solid.has(name)} : null;
}

function packRoot() {
    return Gio.File.new_for_path(GLib.build_filenamev([GLib.get_user_data_dir(), 'andromeda', 'themed-icons']));
}

function write(file, text, cancellable) {
    return io(file, 'replace_contents_bytes_async', 'replace_contents_finish', new GLib.Bytes(new TextEncoder().encode(text)),
        null, false, Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, cancellable);
}

async function read(file, cancellable) {
    const [, data] = await io(file, 'load_contents_async', 'load_contents_finish', cancellable);
    return new TextDecoder().decode(data);
}

async function removeRevision(directory) {
    for (const info of await enumerate(directory, 'standard::name', null))
        await io(directory.get_child(info.get_name()), 'delete_async', 'delete_finish', PRIORITY, null);
    await io(directory, 'delete_async', 'delete_finish', PRIORITY, null);
}

function releaseHost(uri) {
    const host = uri.get_host().toLowerCase();
    return host === 'github.com' || host.endsWith('.githubusercontent.com');
}

export class ThemedIconPack {
    constructor({settings, changed, http = new HttpFetch({timeout: 30}), network = Gio.NetworkMonitor.get_default(),
        now = () => Math.floor(Date.now() / 1000), root = packRoot()}) {
        this._settings = settings;
        this._changed = changed;
        this._http = http;
        this._network = network;
        this._now = now;
        this._root = root;
        this._cancellable = null;
        this._networkId = 0;
        this._userAsked = false;
        this._pending = null;
    }

    // Turning the switch on counts as asking, so that download may use a metered connection.
    sync({userAsked = false} = {}) {
        if (!this._settings.get_boolean(ENABLED)) {
            this._stop();
            return null;
        }
        this._userAsked ||= userAsked;
        if (!this._cancellable) {
            this._cancellable = new Gio.Cancellable();
            this._networkId = this._network.connect('network-changed', () => this._start());
        }
        return this._start();
    }

    _start() {
        if (this._pending)
            return this._pending;
        const cancellable = this._cancellable, userAsked = this._userAsked;
        this._pending = this._run(cancellable).catch(() => {}).finally(() => {
            this._pending = null;
            // Turned off and on again, or asked for, while this run was finishing.
            if (this._cancellable && (this._cancellable !== cancellable || (this._userAsked && !userAsked)))
                this._start();
        });
        return this._pending;
    }

    async _run(cancellable) {
        await this._load(cancellable);
        if (cancellable.is_cancelled() || !this._network.network_available || (this._network.network_metered && !this._userAsked))
            return;
        const now = this._now(), last = this._settings.get_int64(LAST_CHECK);
        if (!this._userAsked && last <= now && now - last < (current ? WEEK : DAY))
            return;
        const index = await this._http.get(`${BASE}index.json`, cancellable, {allow: releaseHost, limit: MAX_INDEX, reportStatus: true});
        if (cancellable.is_cancelled() || !index)
            return; // Offline or GitHub is unreachable: the next network change or sign-in tries again.
        const next = index.data && parseIndex(new TextDecoder().decode(index.data));
        if (next && next.revision >= MIN_PACK_REVISION && next.revision > (current?.revision ?? 0) &&
            !await this._install(next, cancellable))
            return;
        if (cancellable.is_cancelled())
            return;
        this._userAsked = false;
        this._settings.set_int64(LAST_CHECK, now);
    }

    // Returns false when the download should be tried again. A complete file that fails a check is not retried this week.
    async _install({revision, size, sha256}, cancellable) {
        const result = await this._http.get(`${BASE}pack-${revision}.json`, cancellable,
            {allow: releaseHost, limit: size, timeout: TIMEOUT});
        if (cancellable.is_cancelled() || !result)
            return false;
        if (result.data.length !== size || GLib.compute_checksum_for_data(GLib.ChecksumType.SHA256, result.data) !== sha256)
            return true;
        const pack = parsePack(new TextDecoder().decode(result.data), revision);
        if (!pack)
            return true;
        const directory = this._root.get_child(String(revision));
        await ensureDirectory(directory, cancellable);
        const icons = Object.entries(pack.icons);
        for (let i = 0; i < icons.length; i += BATCH) {
            const batch = icons.slice(i, i + BATCH);
            if (!batch.every(([, {svg}]) => safeGlyph(svg))) {
                await removeRevision(directory);
                return true;
            }
            await Promise.all(batch.map(([name, {svg}]) => write(directory.get_child(`${name}.svg`), svg, cancellable)));
        }
        await write(directory.get_child('NOTICE'), pack.notice, cancellable);
        const solid = icons.filter(([, icon]) => icon.solid).map(([name]) => name);
        // Written last: a revision without it is incomplete and is never used.
        await write(directory.get_child('map.json'), JSON.stringify({format: FORMAT, revision, apps: pack.apps, web: pack.web, solid}),
            cancellable);
        this._use(directory, {revision, apps: pack.apps, web: pack.web, solid});
        await this._removeOthers(revision);
        return true;
    }

    async _load(cancellable) {
        if (current)
            return;
        const infos = await enumerate(this._root, 'standard::name', cancellable).catch(() => []);
        const revisions = infos.map(info => info.get_name()).filter(name => /^[1-9]\d{0,8}$/.test(name))
            .map(Number).filter(revision => revision >= MIN_PACK_REVISION).sort((a, b) => b - a);
        for (const revision of revisions) {
            const directory = this._root.get_child(String(revision));
            try {
                const map = JSON.parse(await read(directory.get_child('map.json'), cancellable));
                const names = [...Object.values(map.apps), ...Object.values(map.web)];
                if (map.format === FORMAT && map.revision === revision && Array.isArray(map.solid) && names.every(name => NAME.test(name))) {
                    if (!cancellable.is_cancelled())
                        this._use(directory, map);
                    return;
                }
            } catch { /* An incomplete revision is downloaded again. */ }
            if (cancellable.is_cancelled())
                return;
        }
    }

    _use(directory, {revision, apps, web, solid}) {
        current = {directory, revision, apps: new Map(Object.entries(apps)), web: new Map(Object.entries(web)), solid: new Set(solid)};
        this._changed();
    }

    async _removeOthers(revision) {
        for (const info of await enumerate(this._root, 'standard::name', null)) {
            const name = info.get_name();
            if (/^\d+$/.test(name) && name !== String(revision))
                await removeRevision(this._root.get_child(name)).catch(() => {});
        }
    }

    _stop() {
        this._cancellable?.cancel();
        this._cancellable = null;
        if (this._networkId)
            this._network.disconnect(this._networkId);
        this._networkId = 0;
        this._userAsked = false;
        current = null;
    }

    destroy() {
        this._stop();
        this._http.destroy();
    }
}
