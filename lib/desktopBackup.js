import GLib from 'gi://GLib';

const PATH = '/org/gnome/Shell/Extensions/Andromeda/Desktop';
const INTERFACE = 'org.gnome.Shell.Extensions.Andromeda.Desktop';
const MAX_ITEMS = 2000;
// What Add to home screen accepts, and a saved file://~.
const PLACE = /^(file:\/\/(\/|~(\/|$))|computer:\/\/\/$)/u;

const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value);
const isText = value => typeof value === 'string' && value.length > 0;
const isFileName = value => isText(value) && !/[/\0]/u.test(value) && value !== '.' && value !== '..';
const whole = (value, low, high, fallback) => Number.isInteger(value) ? Math.max(low, Math.min(high, value)) : fallback;

// Folders inside the home folder are saved as ~/… or file://~/…, so they fit another user name and don't give this one away.
function swapPrefix(value, from, to) {
    return value === from || value.startsWith(`${from}/`) ? to + value.slice(from.length) : value;
}

function swapHome(item, swapUri, swapPath) {
    if (item.type === 'place')
        item.uri = swapUri(item.uri);
    if (typeof item.config?.folder === 'string')
        item.config.folder = swapPath(swapUri(item.config.folder));
}

// A running timer, stopwatch or snooze belongs to its moment; the timer's length and the alarm's time stay.
function dropMoments({kind, config}) {
    if (kind === 'clock-stopwatch')
        delete config.state;
    if (kind === 'clock-timer' && isObject(config.state))
        config.state = {duration: config.state.duration};
    if (kind === 'clock-alarm') {
        delete config.alarmDeadline;
        if (isObject(config.alarm))
            delete config.alarm.snoozeUntil;
    }
}

function cleanItem(raw) {
    if (!isObject(raw))
        return null;
    const item = {type: raw.type};
    if (raw.type === 'widget' && isText(raw.kind)) {
        Object.assign(item, {kind: raw.kind, w: whole(raw.w, 1, 24, 1), h: whole(raw.h, 1, 24, 1),
            config: isObject(raw.config) ? {...raw.config} : {}});
        if (isText(raw.id))
            item.id = raw.id;
        dropMoments(item);
    } else if (raw.type === 'app' && isText(raw.app)) {
        item.app = raw.app;
    } else if (raw.type === 'file' && isFileName(raw.name)) {
        item.name = raw.name;
    } else if (raw.type === 'place' && PLACE.test(raw.uri)) {
        item.uri = raw.uri;
        if (isText(raw.label))
            item.label = raw.label;
    } else if (raw.type === 'folder' && Array.isArray(raw.apps)) {
        item.apps = raw.apps.filter(entry => isText(entry) || isFileName(entry?.file))
            .map(entry => typeof entry === 'string' ? entry : {file: entry.file});
        if (!item.apps.length)
            return null;
        if (typeof raw.name === 'string')
            item.name = raw.name;
    } else {
        return null;
    }
    if (raw.follows === 'drives')
        item.follows = 'drives';
    item.anchor = raw.anchor === 'end' ? 'end' : 'start';
    // A file without a cell takes a free one.
    if (raw.type !== 'file' || Number.isInteger(raw.row)) {
        item.col = whole(raw.col, 0, 1000, 0);
        item.row = whole(raw.row, 0, 1000, 0);
    }
    return item;
}

// The home screen as a backup holds it: every item, and the notes its note widgets show, without their pictures.
export function createLayout({items, notes}, home = GLib.get_home_dir()) {
    const saved = JSON.parse(JSON.stringify(items)).map(cleanItem).filter(Boolean);
    const uri = GLib.filename_to_uri(home, null);
    for (const item of saved)
        swapHome(item, value => swapPrefix(value, uri, 'file://~'), value => swapPrefix(value, home, '~'));
    const shown = new Set(saved.filter(item => item.kind === 'note').map(item => item.config.noteId));
    return {items: saved, notes: notes.filter(note => shown.has(note.id)).map(note => ({...note, image: ''}))};
}

// Null when it isn't a layout. Items that make no sense are counted in `skipped`.
export function readLayout(data, home = GLib.get_home_dir()) {
    if (!isObject(data) || !Array.isArray(data.items) || data.items.length > MAX_ITEMS ||
        data.notes !== undefined && !Array.isArray(data.notes))
        return null;
    const items = data.items.map(cleanItem).filter(Boolean);
    const uri = GLib.filename_to_uri(home, null);
    for (const item of items)
        swapHome(item, value => swapPrefix(value, 'file://~', uri), value => swapPrefix(value, '~', home));
    return {items, notes: data.notes ?? [], skipped: data.items.length - items.length};
}

// The running desktop owns the layout file, so Settings asks it instead of touching the file.
function call(bus, method, parameters, reply) {
    return new Promise((resolve, reject) => bus.call('org.gnome.Shell', PATH, INTERFACE, method, parameters,
        new GLib.VariantType(reply), 0, 10000, null, (_bus, result) => {
            try {
                resolve(bus.call_finish(result).deepUnpack()[0]);
            } catch (error) {
                reject(error);
            }
        }));
}

export async function exportDesktop(bus) {
    const layout = JSON.parse(await call(bus, 'ExportLayout', null, '(s)'));
    if (!layout)
        throw new Error('The home screen is not ready');
    return layout;
}

export async function restoreDesktop(bus, layout) {
    if (!await call(bus, 'RestoreLayout', new GLib.Variant('(s)', [JSON.stringify(layout)]), '(b)'))
        throw new Error('The home screen is not ready');
}
