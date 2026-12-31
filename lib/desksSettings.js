import Gio from 'gi://Gio';

export const DESK_NAME_MAX_LENGTH = 28;

export function limitDeskName(name) {
    return [...name].slice(0, DESK_NAME_MAX_LENGTH).join('');
}

export function defaultDeskName(index) {
    return `Desktop ${index + 1}`;
}

export function isDefaultDeskName(name) {
    return name === '' || /^Desk(top)? [0-9]+$/.test(name);
}

export function deskName(settings, index) {
    const name = settings.get_strv('workspace-names')[index] ?? '';
    return isDefaultDeskName(name) ? defaultDeskName(index) : name;
}

// `lastUsed` is the index of the last desk that is active or has a window. `firstRun` means the count still
// comes from GNOME's dynamic workspaces, which may or may not have added their empty spare at the end yet.
export function startingDeskCount(count, lastUsed, firstRun) {
    return Math.max(firstRun ? count - 1 : count, lastUsed + 1, 1);
}

export function restoreDesksSettings(settings) {
    const saved = settings.get_string('desks-saved-dynamic');
    if (saved === '')
        return;
    const mutter = new Gio.Settings({schema_id: 'org.gnome.mutter'});
    const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
    if (!mutter.set_boolean('dynamic-workspaces', saved === 'true') ||
        !wm.set_int('num-workspaces', settings.get_int('desks-saved-count')))
        throw new Error('Cannot restore workspace settings');
    settings.set_string('desks-saved-dynamic', '');
    settings.set_int('desks-saved-count', 0);
}
