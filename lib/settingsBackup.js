import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {readLayout} from './desktopBackup.js';
import {RESET_KEYS} from './settingsReset.js';
import {ANDROMEDA, SHORTCUT_GROUPS} from './shortcutCatalog.js';

const FORMAT = 'andromeda-settings';
const VERSION = 1;

// Settings rows a backup never holds, so a file can't grant access or point Glint at a server.
export const NOT_BACKED_UP = [
    'agents-access', 'agents-grants', 'extension-guard-developer-mode',
    'local-model-name', 'local-model-server',
    // Moments and retired choices that mean nothing on another computer.
    'assistant', 'glance-dismissed', 'magic-pointer-follows-assistant', 'notification-history-since', 'screen-saver-battery-time',
];

// Choices made outside Andromeda Settings, which Reset all settings keeps.
export const ARRANGED_KEYS = [
    'drawer-layout', 'drawer-layout-custom', 'qs-tiles', 'taskbar-desk-pill-always-show', 'taskbar-desk-pill-show-name',
    'files-bookmark-icons', 'files-column-auto-fit', 'files-column-view-active', 'files-column-width-chars',
    'files-preview-pane-visible', 'files-preview-width-chars', 'files-show-system-drives', 'files-sidebar-hidden',
    'focus-dnd', 'focus-duration', 'focus-long-break', 'focus-pinned', 'focus-pomodoro', 'focus-rounds', 'focus-short-break',
    'keep-display-on-duration',
];

export const BACKUP_KEYS = [...RESET_KEYS.filter(key => !NOT_BACKED_UP.includes(key)), ...ARRANGED_KEYS].sort();

// GNOME's own shortcuts that the Keyboard shortcuts page edits.
const STOCK_SHORTCUTS = SHORTCUT_GROUPS.flatMap(group => group.rows)
    .filter(row => row.editable && row.schema !== ANDROMEDA);

// GNOME's own settings with a row in Andromeda Settings: Dark theme, Animations and Window buttons.
const INTERFACE = 'org.gnome.desktop.interface';
const STOCK_ROWS = [
    {schema: INTERFACE, key: 'color-scheme'},
    {schema: INTERFACE, key: 'enable-animations'},
    {schema: 'org.gnome.desktop.wm.preferences', key: 'button-layout'},
];

export class BackupError extends Error {
    constructor(reason) {
        super(reason);
        this.reason = reason; // 'invalid' or 'newer'
    }
}

function stockSettings(schemaId) {
    const schema = Gio.SettingsSchemaSource.get_default().lookup(schemaId, true);
    return schema && new Gio.Settings({settings_schema: schema});
}

function* targets(settings, stock) {
    // Stock shortcuts first: Super+V has to be free before the clipboard tries to take it.
    const opened = new Map();
    const stockTargets = function* (rows) {
        for (const {schema, key} of rows) {
            if (!opened.has(schema))
                opened.set(schema, stock(schema));
            if (opened.get(schema)?.settings_schema.has_key(key))
                yield {group: schema, key, settings: opened.get(schema)};
        }
    };
    yield* stockTargets(STOCK_SHORTCUTS);
    for (const key of BACKUP_KEYS)
        yield {group: ANDROMEDA, key, settings};
    // After the Dark theme schedule: a restored scheme would count as an override of the old one.
    yield* stockTargets(STOCK_ROWS);
}

// The value to save, or null. Power Saver borrows Dark theme and Animations, so their own values are saved. While a
// schedule runs Dark theme, light or dark is only the time of day; without one it is always saved, even unchanged.
function savedValue({group, key, settings: source}, settings) {
    if (group === INTERFACE && key === 'color-scheme') {
        if (settings.get_string('dark-theme-schedule') !== 'none')
            return null;
        const own = settings.get_string('dark-theme-power-saver-restore');
        return own ? GLib.Variant.new_string(own) : source.get_value(key);
    }
    if (group === INTERFACE && key === 'enable-animations' && settings.get_boolean('power-saver-animations-restore'))
        return GLib.Variant.new_boolean(true);
    return source.get_user_value(key);
}

// Only changed settings are saved, as GVariant text, so an unchanged one keeps following Andromeda's defaults.
// `desktop` is the home screen from exportDesktop(), or null to leave it out.
export function createBackup(settings, andromeda, desktop = null, stock = stockSettings) {
    const saved = {};
    for (const target of targets(settings, stock)) {
        const value = savedValue(target, settings);
        if (value)
            (saved[target.group] ??= {})[target.key] = value.print(false);
    }
    return `${JSON.stringify({format: FORMAT, version: VERSION, andromeda, settings: saved,
        ...desktop && {desktop}}, null, 2)}\n`;
}

const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value);

function parseValue(settings, key, text) {
    if (typeof text !== 'string')
        return null;
    const schemaKey = settings.settings_schema.get_key(key);
    try {
        const value = GLib.Variant.parse(schemaKey.get_value_type(), text, null, null);
        return schemaKey.range_check(value) ? value : null;
    } catch {
        return null;
    }
}

// Checks the whole file before anything is written. `skipped` counts saved values this version can't use.
// `desktop` is null when the file has no home screen; then the current one stays.
export function readBackup(text, settings, stock = stockSettings) {
    let data;
    try {
        data = JSON.parse(text);
    } catch {
        throw new BackupError('invalid');
    }
    if (!isObject(data) || data.format !== FORMAT || !Number.isInteger(data.version) || data.version < 1)
        throw new BackupError('invalid');
    if (data.version > VERSION)
        throw new BackupError('newer');
    if (!isObject(data.settings) || !Object.values(data.settings).every(isObject))
        throw new BackupError('invalid');
    const desktop = data.desktop === undefined ? null : readLayout(data.desktop);
    if (data.desktop !== undefined && !desktop)
        throw new BackupError('invalid');

    let left = Object.values(data.settings).reduce((count, group) => count + Object.keys(group).length, 0);
    const changes = [];
    for (const {group, key, settings: target} of targets(settings, stock)) {
        const saved = Object.hasOwn(data.settings, group) ? data.settings[group] : {};
        if (!Object.hasOwn(saved, key)) {
            // No light or dark in the file means a schedule decides it.
            if (key !== 'color-scheme')
                changes.push({settings: target, key, value: null});
            continue;
        }
        const value = parseValue(target, key, saved[key]);
        if (!value)
            continue; // Counted as skipped, and the current value stays.
        left--;
        changes.push({settings: target, key, value});
    }
    return {changes, desktop, skipped: left + (desktop?.skipped ?? 0)};
}

export function applyBackup({changes}) {
    const batches = new Map();
    for (const {settings, key, value} of changes) {
        if (!batches.has(settings)) {
            const batch = new Gio.Settings({settings_schema: settings.settings_schema, backend: settings.backend});
            batch.delay();
            batches.set(settings, batch);
        }
        const batch = batches.get(settings);
        if (!batch.is_writable(key))
            continue;
        if (value)
            batch.set_value(key, value);
        else
            batch.reset(key);
    }
    for (const batch of batches.values())
        batch.apply();
}
