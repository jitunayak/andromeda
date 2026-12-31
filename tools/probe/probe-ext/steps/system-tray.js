import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {disableAndromeda, featureReady, out, poll, probeScale, shot, wait, waitForState} from '../common.js';

const busCall = (method, params, type) => Gio.DBus.session.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus',
    'org.freedesktop.DBus', method, params, new GLib.VariantType(type), Gio.DBusCallFlags.NONE, 1000, null).deepUnpack()[0];

function pidOf(name) {
    try {
        return busCall('GetConnectionUnixProcessID', new GLib.Variant('(s)', [name]), '(u)');
    } catch {
        return 0; // It left after ListNames.
    }
}

// Every bus connection this Shell has.
function shellConnections() {
    const own = pidOf(Gio.DBus.session.get_unique_name());
    return busCall('ListNames', null, '(as)').filter(name => name.startsWith(':') && pidOf(name) === own);
}

function ownerOf(name) {
    try {
        return busCall('GetNameOwner', new GLib.Variant('(s)', [name]), '(s)');
    } catch {
        return null;
    }
}

const SERVICES = ['org.kde.StatusNotifierWatcher', 'org.gnome.Andromeda.Widgets'];

// Each service has one connection that isn't Shell's main one, and turning off or restarting leaves none behind.
async function ownConnections(ext, check) {
    const settings = ext.stateObj._settings;
    const saved = settings.get_boolean('system-tray-enabled');
    settings.set_boolean('system-tray-enabled', true);
    const settled = () => poll(() => {
        const owners = SERVICES.map(ownerOf);
        return owners.every(Boolean) && new Set([...owners, Gio.DBus.session.get_unique_name()]).size === 3;
    }, 15000, 100);
    try {
        check('system-tray: each service has its own connection', await settled(), SERVICES.map(ownerOf));
        await wait(1000);
        const before = shellConnections();
        check('system-tray: they belong to Shell', SERVICES.every(name => before.includes(ownerOf(name))), before);
        for (let i = 0; i < 2; i++) {
            settings.set_boolean('system-tray-enabled', false);
            check('system-tray: off closes its connection', await poll(() => shellConnections().length === before.length - 1, 5000, 100),
                {before, now: shellConnections()});
            settings.set_boolean('system-tray-enabled', true);
            await settled();
            check('system-tray: on opens one again', await poll(() => shellConnections().length === before.length, 5000, 100),
                {before, now: shellConnections()});
        }
        const old = SERVICES.map(ownerOf);
        disableAndromeda();
        await waitForState(ext, 2);
        check('system-tray: Andromeda off releases both services', await poll(() => {
            const now = shellConnections();
            return SERVICES.every(name => !ownerOf(name)) && old.every(name => !now.includes(name));
        }, 5000, 100), {old, now: shellConnections()});
        Main.extensionManager.enableExtension('andromeda@kent');
        await waitForState(ext, 1);
        check('system-tray: a restart brings both back', await settled(), SERVICES.map(ownerOf));
        check('system-tray: a restart leaves no extra connection', await poll(() => shellConnections().length === before.length, 10000, 100),
            {before, now: shellConnections()});
    } finally {
        ext.stateObj._settings?.set_boolean('system-tray-enabled', saved);
    }
}

async function systemTray(ext, check) {
    const {systemTrayProbe} = await import(`file://${ext.path}/tools/probe/systemTray.js`);
    const restoreScale = Number(GLib.getenv('PROBE_SCALE') || 1) !== 1 ? await probeScale(check) : null;
    try {
        await systemTrayProbe(ext, check, {wait, poll, shot, out, featureReady});
        await ownConnections(ext, check);
    } finally {
        await restoreScale?.();
    }
}

export {systemTray};
