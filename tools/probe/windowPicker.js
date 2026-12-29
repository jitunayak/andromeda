import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

function displayConfig(method, args = null) {
    return new Promise((resolve, reject) => Gio.DBus.session.call('org.gnome.Mutter.DisplayConfig', '/org/gnome/Mutter/DisplayConfig',
        'org.gnome.Mutter.DisplayConfig', method, args, null, Gio.DBusCallFlags.NONE, 3000, null, (connection, result) => {
            try {
                resolve(connection.call_finish(result).deep_unpack());
            } catch (error) {
                reject(error);
            }
        }));
}

// Window mode of the screenshot UI: names, a frosted screen behind the previews, and a liquid frame only with Liquid glass.
export async function windowPickerProbe(ext, check, {featureReady, log, poll, probeDesktop, probeScale, shot, wait}) {
    const {glassFor} = await import(`file://${ext.path}/lib/glassRegistration.js`);
    const {glassStats} = await import(`file://${ext.path}/lib/glass.js`);
    const settings = ext.stateObj._settings;
    const keys = ['screen-capture-redesign', 'frosted-glass-enabled', 'liquid-glass-enabled', 'liquid-glass-strength'];
    const saved = keys.map(key => [key, settings.get_user_value(key)]);
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const scheme = iface.get_user_value('color-scheme');
    const ui = Main.screenshotUI;
    const until = async (name, predicate, detail = () => undefined) => {
        const ok = await poll(predicate, 10000, 20);
        check(`window picker: ${name}`, ok, ok ? undefined : detail());
        if (!ok)
            throw new Error(`Window picker did not reach ${name}`);
    };
    const samples = () => global.get_window_actors().filter(actor => actor.meta_window.get_wm_class()?.includes('PickerProbe') ||
        actor.meta_window.get_gtk_application_id() === 'kent.andromeda.PickerProbe');
    const {layoutManager: layout} = Main;
    const openPicker = async () => {
        await ui.open();
        ui._windowButton.checked = true;
        await wait(700);
    };
    // A preview can be in the right place and still be empty, so read the sample windows' own colors off the screen.
    const checkPreviews = async name => {
        await shot(name, ui, 0);
        const image = GdkPixbuf.Pixbuf.new_from_file(`${GLib.getenv('PROBE_OUT')}/${name}.png`);
        const pixels = image.get_pixels(), ratio = image.get_width() / global.stage.width;
        for (const win of ui._windowSelectors.flatMap(selector => selector.windows())) {
            const color = {'Files': [58, 120, 200], 'Calculator': [207, 230, 196], 'Trail guide': [255, 255, 255]}[win.accessible_name];
            if (!color)
                continue;
            const [x, y] = win.get_transformed_position();
            const at = Math.floor((y + win.height * 0.85) * ratio) * image.get_rowstride() +
                Math.floor((x + win.width / 2) * ratio) * image.get_n_channels();
            const found = [...pixels.slice(at, at + 3)];
            check(`window picker: ${name} shows ${win.accessible_name}`, found.every((value, i) => Math.abs(value - color[i]) <= 3), {found, color});
        }
    };
    const near = (a, b) => Math.abs(a - b) <= 1;
    // Every window in turn: its name, and the one frame with its sharp screen, on whichever monitor it is.
    const checkSelection = async (feature, label) => {
        const pickers = ui._windowSelectors.map(selector => [selector, feature._windowPicker._monitors.get(selector)]);
        for (const [selector, {frame, screen, names}] of pickers) {
            const area = layout.monitors[selector._monitorIndex];
            for (const win of selector.windows()) {
                win.checked = true;
                await wait(300);
                const [x, y] = win.get_transformed_position();
                const {name} = names.get(win);
                const [nx, ny] = name.get_transformed_position();
                check(`window picker: ${label} name is under its own preview`, near(nx + name.width / 2, x + win.width / 2) &&
                    ny > y + win.height && ny + name.height <= area.y + area.height && nx >= area.x && nx + name.width <= area.x + area.width,
                {monitor: selector._monitorIndex, nx, ny, x, y});
                const [fx, fy] = frame.get_transformed_position();
                check(`window picker: ${label} only this monitor shows a frame`, pickers.every(([, item]) =>
                    item.frame.visible === (item.frame === frame) && item.peek.visible === item.frame.visible));
                check(`window picker: ${label} frame is around its window`, near(fx, x - 12 * uiScale()) && near(fy, y - 12 * uiScale()), {fx, fy, x, y});
                const [sx, sy] = screen.get_transformed_position();
                const [sw, sh] = screen.get_transformed_size();
                check(`window picker: ${label} sharp screen lines up with the stage`, near(sx, 0) && near(sy, 0) &&
                    near(sw, global.stage.width) && near(sh, global.stage.height), {sx, sy, sw, sh});
            }
        }
    };
    const uiScale = () => St.ThemeContext.get_for_stage(global.stage).scale_factor;
    let restoreOutputs = null;
    const lifecycle = async feature => {
        settings.set_boolean('frosted-glass-enabled', true);
        settings.set_boolean('liquid-glass-enabled', true);
        await wait(1200);
        const picker = feature._windowPicker;
        if (layout.monitors.length > 1) {
            const second = layout.monitors.findIndex((_monitor, index) => index !== layout.primaryIndex);
            for (const actor of samples().filter(({meta_window: {title}}) => title === 'Files' || title === 'Calculator'))
                actor.meta_window.move_to_monitor(second);
            await until('two windows on the second monitor', () => samples().filter(actor => actor.meta_window.get_monitor() === second).length === 2);
            await wait(1500);
            log(`window picker: moved windows ${JSON.stringify(samples().map(actor => {
                const {x, y, width, height} = actor.meta_window.get_frame_rect();
                return [actor.meta_window.title, actor.meta_window.get_monitor(), [x, y, width, height], [actor.x, actor.y, actor.width, actor.height], actor.mapped, actor.get_resource_scale()];
            }))}`);
            await openPicker();
            check('window picker: both monitors have previews', ui._windowSelectors[second].windows().length === 2 &&
                ui._windowSelectors[layout.primaryIndex].windows().length === 3);
            await checkSelection(feature, 'two monitors');
            ui._windowSelectors[second].windows()[0].checked = true;
            await wait(400);
            await checkPreviews('window-picker-two-monitors');

            const [serial, monitors, logical, props] = await displayConfig('GetCurrentState');
            const config = logical.map(([x, y, scale, transform, primary, outputs]) => [x, y, scale, transform, primary,
                outputs.map(([connector]) => [connector, monitors.find(([spec]) => spec[0] === connector)[1]
                    .find(mode => mode[6]['is-current']?.unpack())[0], {}])]);
            const apply = (configSerial, rows) => displayConfig('ApplyMonitorsConfig', new GLib.Variant('(uua(iiduba(ssa{sv}))a{sv})',
                [configSerial, 1, rows, props['layout-mode'] ? {'layout-mode': props['layout-mode']} : {}]));
            restoreOutputs = async () => {
                restoreOutputs = null;
                const [latest] = await displayConfig('GetCurrentState');
                await apply(latest, config);
                await until('second monitor is back', () => layout.monitors.length === logical.length);
            };
            const old = [...ui._windowSelectors];
            const frames = old.map(selector => picker._monitors.get(selector).frame);
            const hosts = ext.stateObj._features.get('frosted-glass')._hosts;
            check('window picker: both monitors have glass before the unplug', [...old, ...frames].every(actor => hosts.has(actor)));
            await apply(serial, [[0, 0, ...config.find(row => row[4]).slice(2)]]);
            await until('unplugging a monitor closes the picker', () => layout.monitors.length === 1 && !ui.visible);
            await wait(500);
            check('window picker: an unplugged monitor leaves no glass behind', ![...old, ...frames].some(actor => hosts.has(actor)) &&
                !old.some(selector => picker._monitors.has(selector)));
            await openPicker();
            check('window picker: all windows are back on one monitor', ui._windowSelectors.length === 1 && ui._windowSelectors[0].windows().length === 5);
            await checkSelection(feature, 'after an unplug');
            ui.close(true);
            await wait(200);
            await restoreOutputs();
            await wait(500);
        } else {
            log('window picker: two monitors SKIP (needs MONITOR2)');
        }

        await openPicker();
        check('window picker: reopened picker is complete', ui._windowSelectors.flatMap(selector => selector.windows()).length === 5);
        await checkSelection(feature, 'reopened');
        const closing = samples().find(actor => actor.meta_window.title === 'Calculator').meta_window;
        const preview = ui._windowSelectors.flatMap(selector => selector.windows()).find(win => win.accessible_name === 'Calculator');
        preview.checked = true;
        closing.delete(global.get_current_time());
        await until('a window closes while the picker is open', () => samples().length === 4);
        await wait(300);
        check('window picker: the closed window keeps its preview', ui.visible && preview.checked && preview.visible && !!preview.windowContent);
        await checkSelection(feature, 'after a window closed');

        // Everything off at once, while the picker is open.
        ext.stateObj.disable();
        await until('Andromeda is off and the picker closed', () => !ui.visible && !feature._adapted);
        check('window picker: disabling leaves only stock actors', ui._windowSelectors.every(selector => selector.get_n_children() === 1));
        await openPicker();
        const selector = ui._windowSelectors[layout.primaryIndex];
        const container = selector._container.get_theme_node();
        const stockWindows = ui._windowSelectors.flatMap(item => item.windows());
        check('window picker: stock margins are back', container.get_margin(St.Side.TOP) === 100 * uiScale() &&
            container.get_margin(St.Side.BOTTOM) === 200 * uiScale(), {top: container.get_margin(St.Side.TOP), bottom: container.get_margin(St.Side.BOTTOM)});
        check('window picker: stock borders are back', stockWindows.length >= 4 && stockWindows.every(win => !win.child._border.style &&
            win.child._border.get_theme_node().get_border_width(St.Side.TOP) === 6 * uiScale() && win.chromeHeights().every(size => size === 0)));
        ui.close(true);
        await wait(200);
        ext.stateObj.enable();
        await featureReady(ext, 'screen-capture');
        await until('adapter after re-enabling', () => ext.stateObj._features.get('screen-capture')._adapted);
    };
    const motion = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
    const savedMotion = motion.get_string('reduced-motion');
    let restoreScale, client;
    try {
        await probeDesktop(ext, check, 'window picker');
        restoreScale = await probeScale(check);
        settings.set_boolean('screen-capture-redesign', true);
        await featureReady(ext, 'screen-capture');
        const feature = ext.stateObj._features.get('screen-capture');
        await until('adapter', () => feature._adapted);
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
        if (display)
            launcher.setenv('WAYLAND_DISPLAY', display, true);
        launcher.setenv('GDK_BACKEND', 'wayland', true);
        client = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/picker-window.js`]);
        await until('sample windows', () => samples().length === 5);
        await wait(800);
        const {primaryMonitor: monitor, primaryIndex} = Main.layoutManager;

        for (const [mode, dark, frosted, liquid] of [['liquid-dark', true, true, true], ['frosted-dark', true, true, false],
            ['solid-dark', true, false, false], ['liquid-light', false, true, true], ['solid-light', false, false, false]]) {
            iface.set_string('color-scheme', dark ? 'prefer-dark' : 'default');
            settings.set_boolean('frosted-glass-enabled', frosted);
            settings.set_boolean('liquid-glass-enabled', liquid);
            settings.set_int('liquid-glass-strength', 50);
            await wait(1200);
            await ext.stateObj._features.get('dynamic-color')?.whenIdle();
            await ui.open();
            ui._windowButton.checked = true;
            await wait(700);
            const selector = ui._windowSelectors[primaryIndex];
            const {frame, peek, names} = feature._windowPicker._monitors.get(selector);
            const windows = selector.windows();
            const effect = glassFor(selector);
            check(`window picker: ${mode} lists the sample windows only`, windows.length === 5 &&
                windows.every(win => names.get(win)?.name.text), {titles: windows.map(win => names.get(win)?.name.text)});
            check(`window picker: ${mode} glass matches the setting`, !!effect === frosted);
            if (frosted) {
                await until(`${mode} backdrop captured`, () => effect._last?.valid && effect._sources[0].filled && !effect._failed);
                check(`window picker: ${mode} backdrop is Frosted, not Liquid`, effect._liquid(true) === null);
            }
            for (const win of windows) {
                win.checked = true;
                await wait(250);
                const [x, y] = win.get_transformed_position();
                const [fx, fy] = frame.get_transformed_position();
                check(`window picker: ${mode} frame shows only with Liquid glass`, frame.visible === liquid && peek.visible === liquid);
                if (liquid) {
                    check(`window picker: ${mode} frame surrounds the selected window`, fx < x && fy < y &&
                        fx + frame.width > x + win.width && fy + frame.height > y + win.height, {fx, fy, x, y});
                    await until(`${mode} frame captured`, () => glassFor(frame)?._last?.valid && !glassFor(frame)._failed);
                }
                const {name} = names.get(win);
                const [nx, ny] = name.get_transformed_position();
                check(`window picker: ${mode} name is under its window and on the screen`, name.visible && !!name.text &&
                    win.accessible_name === name.text && Math.abs(nx + name.width / 2 - x - win.width / 2) <= 1 && name.width <= win.width + 1 && ny > y + win.height &&
                    ny + name.height <= monitor.y + monitor.height, {nx, ny, x, y, height: win.height});
            }
            const boxes = windows.map(win => {
                const [x, y] = win.get_transformed_position();
                return {x, y: y, right: x + win.width, bottom: names.get(win).name.get_transformed_position()[1] + names.get(win).name.height};
            });
            check(`window picker: ${mode} nothing overlaps`, boxes.every((a, i) => boxes.every((b, j) => i === j ||
                a.right <= b.x || b.right <= a.x || a.bottom <= b.y || b.bottom <= a.y)), {boxes});
            const bar = feature._toolbarBounds;
            check(`window picker: ${mode} previews clear the toolbar`, boxes.every(box => box.y >= bar.y + bar.height), {bar, boxes});
            windows.find(win => names.get(win).name.text === 'Files').checked = true;
            await wait(400);
            await checkPreviews(`window-picker-${mode}`);
            if (frosted) {
                // Something can still repaint behind the picker, such as a bar icon. A picker that redraws itself never gets a still second.
                const seconds = [];
                for (let i = 0; i < 4 && !seconds.includes(0); i++) {
                    const {chains} = glassStats;
                    await wait(1000);
                    seconds.push(glassStats.chains - chains);
                }
                check(`window picker: ${mode} the blur rests while nothing changes`, seconds.includes(0), {seconds});
                log(`window picker: ${mode} blurs per second ${seconds}`);
            }
            ui.close(true);
            await until(`${mode} closed`, () => !ui.visible);
            await wait(100);
            check(`window picker: ${mode} names go away with the windows`, names.size === 0);
        }
        await lifecycle(feature);
        settings.set_boolean('screen-capture-redesign', false);
        await until('disabled', () => !ext.stateObj._features.has('screen-capture'));
        await wait(200);
        check('window picker: stock selector is back', ui._windowSelectors.every(selector =>
            selector.get_n_children() === 1 && !glassFor(selector)));
    } finally {
        if (ui.visible)
            ui.close(true);
        await restoreOutputs?.();
        client?.force_exit();
        await poll(() => samples().length === 0, 5000, 20);
        for (const [key, value] of saved) {
            if (value)
                settings.set_value(key, value);
            else
                settings.reset(key);
        }
        if (scheme)
            iface.set_value('color-scheme', scheme);
        else
            iface.reset('color-scheme');
        await restoreScale?.();
        // Dynamic color starts again with Andromeda and flips reduced motion twice within about 2 s (spec 20). Ending the step
        // just before a flip reads as a leaked setting, so wait for 1.5 s without one. The value must then be the saved one.
        let quiet = 0;
        for (let i = 0; i < 200 && quiet < 30; i++) {
            await wait(50);
            const color = ext.stateObj._features.get('dynamic-color');
            quiet = !color || color._appReloadId || color._appReload || color._appReloadPending ? 0 : quiet + 1;
        }
        check('window picker: dynamic color settles and gives reduced motion back', quiet === 30 &&
            motion.get_string('reduced-motion') === savedMotion, {quiet, motion: motion.get_string('reduced-motion'), savedMotion});
    }
}
