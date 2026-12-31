import Gio from 'gi://Gio';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {featureReady, poll} from '../common.js';

// Desks starts with the same count whether or not GNOME has added its empty spare workspace yet.
async function firstDeskCount(ext, check) {
    const name = 'firstDeskCount';
    const manager = global.workspace_manager;
    const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
    const mutter = new Gio.Settings({schema_id: 'org.gnome.mutter'});
    const settings = ext.stateObj._settings;
    const saved = [[wm, 'num-workspaces'], [mutter, 'dynamic-workspaces'], [settings, 'desks-saved-count'],
        [settings, 'desks-saved-dynamic'], [settings, 'desks-enabled']].map(([store, key]) => [store, key, store.get_user_value(key)]);
    const toggle = async on => {
        settings.set_boolean('desks-enabled', on);
        await featureReady(ext);
        return poll(() => ext.stateObj._features.has('desks') === on, 5000, 20);
    };
    if (!ext.stateObj._features.has('desks'))
        await toggle(true);
    const proto = Object.getPrototypeOf(ext.stateObj._features.get('desks'));
    const {enable} = proto;
    try {
        Main.overview.hide();
        const windows = global.display.list_all_windows().filter(window => !window.is_on_all_workspaces() && window.get_workspace()?.index() > 0);
        check(`${name}: no windows past the first desk`, !windows.length, windows.map(String));
        for (const [label, first, count, active, expected] of [
            ['a new user before the spare', true, 1, 0, 1],
            ['a new user with the spare', true, 2, 0, 1],
            ['a new user on the second workspace', true, 2, 1, 2],
            ['an existing user with empty desks', false, 3, 0, 3],
        ]) {
            await toggle(false);
            let started = null;
            // Set the state just before Desks reads it, so GNOME can't change it in between.
            proto.enable = function (...args) {
                mutter.set_boolean('dynamic-workspaces', first);
                if (!first)
                    wm.set_int('num-workspaces', count);
                while (manager.n_workspaces < count)
                    manager.append_new_workspace(false, global.get_current_time());
                manager.get_workspace_by_index(active).activate(global.get_current_time());
                while (manager.n_workspaces > count)
                    manager.remove_workspace(manager.get_workspace_by_index(manager.n_workspaces - 1), global.get_current_time());
                settings.set_string('desks-saved-dynamic', first ? '' : 'true');
                if (!first)
                    settings.set_int('desks-saved-count', 4);
                started = [manager.n_workspaces, manager.get_active_workspace_index()];
                return enable.apply(this, args);
            };
            await toggle(true);
            proto.enable = enable;
            check(`${name}: ${label} starts as intended`, started?.[0] === count && started[1] === active, started);
            const same = await poll(() => manager.n_workspaces === expected && wm.get_int('num-workspaces') === expected, 3000, 20);
            check(`${name}: ${label} gets ${expected}`, same && !mutter.get_boolean('dynamic-workspaces'),
                {count: manager.n_workspaces, setting: wm.get_int('num-workspaces')});
        }
        await toggle(false);
        check(`${name}: turning Desks off gives dynamic workspaces back`, mutter.get_boolean('dynamic-workspaces'));
    } finally {
        proto.enable = enable;
        for (const [store, key, value] of saved) {
            if (value)
                store.set_value(key, value);
            else
                store.reset(key);
        }
        await featureReady(ext);
    }
}

export {firstDeskCount};
