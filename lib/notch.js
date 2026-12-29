import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isAppleSilicon, notchGeometry, upsideDownConnectors} from './notchGeometry.js';

const listeners = new Set();
const owner = {};
let compatible = null;
let upsideDown = new Set();
let query = null;

// Probes have no MacBook panel: this names one and accepts a virtual monitor.
const fakeMachine = () => GLib.getenv('ANDROMEDA_FAKE_NOTCH');

function machine() {
    if (compatible === null) {
        try {
            const [, bytes] = Gio.File.new_for_path('/proc/device-tree/compatible').load_contents(null);
            compatible = new TextDecoder().decode(bytes);
        } catch {
            // Only device tree machines have the file.
            compatible = '';
        }
    }
    return fakeMachine() || compatible;
}

function connectorsOf(index) {
    const manager = global.backend.get_monitor_manager();
    return manager.get_monitors().filter(monitor => fakeMachine() || monitor.is_builtin())
        .map(monitor => monitor.get_connector())
        .filter(connector => manager.get_monitor_for_connector(connector) === index);
}

// The notch on this monitor in stage px from the monitor's corner, or null. Spec 166.
export function monitorNotch(monitor) {
    // Other machines stop here, before anything about the monitor is looked up.
    if (!monitor || !isAppleSilicon(machine()))
        return null;
    // A scale or settings change during a hotplug can still bring Shell's old monitor.
    if (monitor.index >= global.display.get_n_monitors())
        return null;
    const connectors = connectorsOf(monitor.index);
    if (!connectors.length || connectors.some(connector => upsideDown.has(connector)))
        return null;
    return notchGeometry(monitor, global.display.get_monitor_scale(monitor.index),
        St.ThemeContext.get_for_stage(global.stage).scale_factor);
}

// Mutter tells a screen's rotation only over D-Bus, and only a turn by 180 degrees keeps its size.
function queryRotation() {
    query?.cancel();
    const cancellable = query = new Gio.Cancellable();
    Gio.DBus.session.call('org.gnome.Mutter.DisplayConfig', '/org/gnome/Mutter/DisplayConfig',
        'org.gnome.Mutter.DisplayConfig', 'GetCurrentState', null, null, Gio.DBusCallFlags.NONE, -1, cancellable,
        (bus, result) => {
            let logical;
            try {
                [, , logical] = bus.call_finish(result).recursiveUnpack();
            } catch (error) {
                if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    console.warn(`andromeda: screen rotation: ${error.message}`);
                return;
            }
            const next = upsideDownConnectors(logical);
            if (next.size === upsideDown.size && [...next].every(connector => upsideDown.has(connector)))
                return;
            upsideDown = next;
            for (const listener of [...listeners])
                listener();
        });
}

// Calls back when a rotation adds or removes a notch. Returns the function that stops it.
export function watchNotchRotation(listener) {
    if (!isAppleSilicon(machine()))
        return () => {};
    listeners.add(listener);
    if (listeners.size === 1) {
        Main.layoutManager.connectObject('monitors-changed', queryRotation, owner);
        queryRotation();
    }
    return () => {
        if (!listeners.delete(listener) || listeners.size)
            return;
        Main.layoutManager.disconnectObject(owner);
        query.cancel();
        query = null;
        upsideDown = new Set();
    };
}
