import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';

import {monitorNotch, watchNotchRotation} from '../../lib/notch.js';

const FAKE = 'ANDROMEDA_FAKE_NOTCH';

const StopHandle = GObject.registerClass({Signals: {stopped: {}}},
class NotchStopHandle extends GObject.Object {
    get is_recording() {
        return false;
    }

    stop() {
        this.stopped = true;
        this.emit('stopped');
    }
});

const displayConfig = (method, args) => new Promise((resolve, reject) => {
    Gio.DBus.session.call('org.gnome.Mutter.DisplayConfig', '/org/gnome/Mutter/DisplayConfig',
        'org.gnome.Mutter.DisplayConfig', method, args, null, Gio.DBusCallFlags.NONE, 5000, null, (bus, result) => {
            try {
                resolve(bus.call_finish(result).recursiveUnpack());
            } catch (error) {
                reject(error);
            }
        });
});

// Turns the only screen; 0 is upright and 2 is upside down.
async function turn(transform) {
    const [serial, [[spec, modes]], [[x, y, scale]]] = await displayConfig('GetCurrentState', null);
    const mode = modes.find(item => item[6]['is-current']);
    await displayConfig('ApplyMonitorsConfig', new GLib.Variant('(uua(iiduba(ssa{sv}))a{sv})',
        [serial, 1, [[x, y, scale, transform, true, [[spec[0], mode[0], {}]]]], {}]));
}

// Spec 166. Needs a MacBook-sized screen, e.g. MONITOR=3024x1964 PROBE_SCALE=2; other sizes skip.
// Add MONITOR2=2560x1664 for the second top bar and CLUTTER_TEXT_DIRECTION=rtl for RTL.
export async function notchProbe(ext, check, {paintFrame, poll, shot, wait, probeScale, log}) {
    const restoreScale = Number(GLib.getenv('PROBE_SCALE') || 1) !== 1 ? await probeScale(check) : null;
    const {panel, layoutManager} = Main;
    const edges = ext.stateObj._panelEdges;
    const secondary = ext.stateObj._features.get('secondary-top-bar');
    const user = Main.sessionMode.currentMode === 'user';
    const rtl = panel.get_text_direction() === Clutter.TextDirection.RTL;
    const extras = [];
    const cover = new St.Widget({style: 'background-color: #ff00ff;', reactive: false});
    const settle = async () => {
        await wait(500);
        await paintFrame();
    };
    const refresh = async () => {
        edges._syncBarSize();
        secondary?._queueRebuild();
        await settle();
    };
    const span = actor => {
        const [x, y] = actor.get_transformed_position();
        const [width, height] = actor.get_transformed_size();
        return {x1: x - layoutManager.primaryMonitor.x, x2: x - layoutManager.primaryMonitor.x + width,
            y1: y - layoutManager.primaryMonitor.y, y2: y - layoutManager.primaryMonitor.y + height};
    };
    const add = (name, box, text) => {
        const button = new PanelMenu.Button(0.5, name, true);
        button.add_child(new St.Label({text, y_align: Clutter.ActorAlign.CENTER}));
        panel.addToStatusArea(name, button, box === 'left' ? 99 : 0, box);
        extras.push(button);
    };
    const shown = () => [panel._leftBox, panel._centerBox, panel._rightBox].flatMap(box => box.get_children())
        .filter(item => item.visible && item.mapped && item.opacity > 0 && item.width > 0);
    const clear = () => {
        const {x1, x2} = edges.notch;
        return shown().map(item => ({name: item.get_first_child()?.accessible_name ?? `${item}`, ...span(item)}))
            .filter(item => item.x2 > x1 && item.x1 < x2);
    };
    const height = panel.height;
    const pointer = global.stage.context.get_backend().get_default_seat()
        .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const pick = (x, y) => global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, Math.round(x), Math.round(y));
    const {display} = global;
    let lookups = 0;
    try {
        // Any other PC: a hotplug can bring a monitor that is gone, so nothing may be looked up.
        display.get_monitor_scale = index => {
            lookups++;
            return Object.getPrototypeOf(display).get_monitor_scale.call(display, index);
        };
        check('notch: other machines look nothing up', monitorNotch(layoutManager.primaryMonitor) === null && lookups === 0);
        GLib.setenv(FAKE, 'apple,arm-platform', true);
        check('notch: a monitor that is gone is not looked up',
            monitorNotch({...layoutManager.primaryMonitor, index: 99}) === null && lookups === 0);
        GLib.unsetenv(FAKE);
        delete display.get_monitor_scale;
        check('notch: none on a normal screen', edges.notch === null);
        GLib.setenv(FAKE, 'apple,arm-platform', true);
        await refresh();
        if (!edges.notch) {
            log('notch: SKIP the screen is not the size of a MacBook with a notch');
            return;
        }
        const {notch} = edges;
        log(`notch: ${JSON.stringify({notch, before: height, after: panel.height, width: panel.width})}`);
        check('notch: the bar covers the strip', panel.height === Math.max(height, notch.height) &&
            layoutManager.panelBox.height === panel.height, {bar: panel.height, notch: notch.height});
        const primary = layoutManager.primaryMonitor;
        if (user) {
            check('notch: windows start below the bar', await poll(() =>
                layoutManager.getWorkAreaForMonitor(primary.index).y === primary.y + panel.height));
        }
        const row = span(panel._rightBox);
        check('notch: the row keeps its height and is centered', Math.abs(row.y2 - row.y1 - height) <= 1 &&
            Math.abs(row.y1 - (panel.height - row.y2)) <= 1, row);
        check('notch: nothing is behind it', clear().length === 0, clear());
        cover.set_position(primary.x + notch.x1, primary.y);
        cover.set_size(notch.x2 - notch.x1, notch.height);
        layoutManager.uiGroup.add_child(cover);
        await settle();
        await shot('notch-normal', panel, 8);

        if (user) {
            // The status side stays the same while a center item arrives and no longer fits beside it.
            const free = Math.floor(panel.width - notch.x2 - 16 - panel._rightBox.get_preferred_width(-1)[1]);
            add('notch-status', 'right', 'x');
            extras[0].get_first_child().width = Math.max(20, Math.floor(free / 2));
            await settle();
            add('notch-tight', 'center', 'x');
            extras[1].get_first_child().width = Math.floor(free / 2) + 40;
            await settle();
            const tight = shown().map(item => ({name: item.get_first_child()?.accessible_name, ...span(item)})).sort((a, b) => a.x1 - b.x1);
            check('notch: a center item never covers status items', tight.slice(1).every((box, i) => box.x1 >= tight[i].x2 - 1) &&
                ext.stateObj._features.get('panel-overflow')._hidden.length > 0, tight);
            check('notch: the tight center stays clear', clear().length === 0, clear());
            for (const button of extras.splice(0))
                button.destroy();
            await settle();

            for (let i = 0; i < 14; i++)
                add(`notch-right-${i}`, 'right', `Item number ${i}`);
            await settle();
            check('notch: extra items go to the three dots', ext.stateObj._features.get('panel-overflow')._hidden.length > 0);
            check('notch: a full status side stays clear', clear().length === 0, clear());
            await shot('notch-overflow', panel, 8);
            add('notch-center', 'center', 'Center item');
            await settle();
            const center = span(panel._centerBox);
            check('notch: a center item moves to the status side', rtl ? center.x2 <= notch.x1 : center.x1 >= notch.x2, center);
            check('notch: center and status items stay clear', clear().length === 0, clear());
            const boxes = shown().map(span).sort((a, b) => a.x1 - b.x1);
            check('notch: items do not overlap', boxes.slice(1).every((box, i) => box.x1 >= boxes[i].x2 - 1), boxes);
            add('notch-left', 'left', 'A very long item that another extension added to the clock side '.repeat(4));
            await settle();
            const left = span(panel._leftBox);
            check('notch: a long clock side stops before it', rtl ? left.x1 >= notch.x2 : left.x2 <= notch.x1, left);
            await shot('notch-crowded', panel, 8);
        }

        for (const button of [panel.statusArea.quickSettings, ...user ? [panel.statusArea.dateMenu] : []]) {
            const {x1, x2} = span(button);
            for (const y of [0, panel.height - 1]) {
                const hit = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE,
                    primary.x + Math.round((x1 + x2) / 2), primary.y + y);
                check(`notch: ${button.accessible_name} is clickable at y ${y}`, button.contains(hit), `${hit}`);
            }
        }

        if (!user) {
            // This button sits in the box itself, without a panel button's container.
            const login = [...ext.stateObj._features.get('login-screen')._dialogs.values()].map(dialog => dialog._a11y)
                .find(button => button?.mapped);
            check('notch: the login accessibility button shows', !!login);
            const {x1, x2} = span(login);
            for (const y of [0, panel.height - 1])
                check(`notch: login accessibility is clickable at y ${y}`, login.contains(pick(primary.x + (x1 + x2) / 2, primary.y + y)));
        }

        const control = user ? await ext.stateObj.featureReady('agent-control') : null;
        if (control) {
            for (const button of extras.splice(0))
                button.destroy();
            const runtime = ext.stateObj;
            const options = runtime.probeOptions;
            const enabled = !!control._controller;
            runtime.probeOptions = {...options, agentControlHeadless: false};
            if (!enabled)
                control.enable();
            const identify = control._identify;
            control._identify = () => {};
            const handle = new StopHandle();
            try {
                control._onHandle(handle, 'MetaRemoteDesktopSessionHandle');
                const stop = control._pillStop;
                check('notch: the desktop control pill shows', await poll(() => stop.mapped &&
                    control._content.opacity === 255 && !control._content.get_transition('opacity')));
                await settle();
                check('notch: the desktop control pill stays clear', clear().length === 0, clear());
                await shot('notch-stop', panel, 8);
                const {x1, x2} = span(stop);
                const x = primary.x + (x1 + x2) / 2;
                for (const y of [0, panel.height - 1])
                    check(`notch: Stop is under the pointer at y ${y}`, pick(x, primary.y + y) === stop, `${pick(x, primary.y + y)}`);
                pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, primary.y);
                await paintFrame();
                for (const state of [Clutter.ButtonState.PRESSED, Clutter.ButtonState.RELEASED])
                    pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, state);
                check('notch: a press at the top edge above Stop stops control', await poll(() => !!handle.stopped) &&
                    !control._panel.menu.isOpen);
            } finally {
                if (!handle.stopped)
                    handle.stop();
                await settle();
                control._identify = identify;
                if (!enabled)
                    control.disable();
                runtime.probeOptions = options;
            }
        }

        for (const [monitor, bar] of secondary?._bars ?? []) {
            const natural = bar.clockButton.height;
            const own = monitorNotch(monitor);
            // Only the event's title and place give way (spec 121); its icon and countdown stay.
            const badge = bar.clockButton.child.get_children().find(child => child.has_style_class_name('chromeos-glance-badge'));
            const saved = [badge.visible, ...badge.get_children().slice(1).map(child => [child, child.text, child.visible])];
            for (const [i, text] of ['A calendar event with a very long title '.repeat(12), '· A very long location '.repeat(12), 'in 5 min'].entries())
                badge.get_child_at_index(i + 1).set({text, visible: true});
            badge.show();
            await settle();
            const x1 = bar.clockButton.get_transformed_position()[0] - monitor.x, x2 = x1 + bar.clockButton.width;
            check('notch: a long second clock stops before it', rtl ? x1 >= own.x2 : x2 <= own.x1, {x1, x2, own});
            await shot('notch-second-long', bar, 8);
            badge.visible = saved.shift();
            for (const [child, text, visible] of saved)
                child.set({text, visible});
            await settle();
            check('notch: the second bar covers its strip', bar.height >= bar._notchHeight && bar._notchHeight > 0,
                {bar: bar.height, notch: bar._notchHeight, natural});
            for (const button of [bar.clockButton, bar.statusPill]) {
                const [x] = button.get_transformed_position();
                for (const y of [0, bar.height - 1]) {
                    const hit = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE,
                        Math.round(x + button.width / 2), monitor.y + y);
                    check(`notch: second bar ${button.accessible_name} is clickable at y ${y}`, button.contains(hit), `${hit}`);
                }
            }
            await shot('notch-second', bar, 8);
        }

        if (layoutManager.monitors.length === 1) {
            edges._unwatchNotch();
            edges._unwatchNotch = watchNotchRotation(() => edges._syncBarSize());
            try {
                await turn(2);
                check('notch: an upside down screen reserves nothing at the top', await poll(() => edges.notch === null &&
                    panel.height === height), {bar: panel.height});
                await turn(0);
                check('notch: it comes back upright', await poll(() => edges.notch !== null && panel.height === Math.max(height, notch.height)));
            } finally {
                await turn(0);
                await settle();
            }
        }
    } finally {
        delete display.get_monitor_scale;
        for (const button of extras)
            button.destroy();
        cover.destroy();
        GLib.unsetenv(FAKE);
        await refresh();
        check('notch: the bar returns to its size', edges.notch === null && panel.height === height,
            {before: height, after: panel.height});
        await restoreScale?.();
        await paintFrame();
    }
}
