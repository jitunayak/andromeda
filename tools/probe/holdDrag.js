import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// Spec 63 Rev 3: holding a desk, a window or an app icon still lifts it, with the mouse and with a finger, and a lifted
// desk covers what it passes over. Use MONITOR=1024x768 for the strip that scrolls under a finger.
export async function holdDragProbe(ext, check, {bouncerKeyboardDevice, featureReady, log, paintFrame, pixelAt, poll, probeDesktop, probeScale,
    shellErrorsMatching, shellLogOffset, shot, wait, windowMotionDone}) {
    if (GLib.getenv('GSETTINGS_BACKEND') !== 'keyfile')
        throw new Error('holdDrag requires the isolated keyfile backend');
    const {_settings: settings, _features: features} = ext.stateObj;
    const keys = ['desks-enabled', 'frosted-glass-enabled', 'liquid-glass-enabled', 'taskbar-always-show'];
    const saved = keys.map(key => [key, settings.get_user_value(key)]);
    const favorites = global.settings.get_user_value('favorite-apps');
    const seat = global.stage.context.get_backend().get_default_seat();
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const touch = seat.create_virtual_device(Clutter.InputDeviceType.TOUCHSCREEN_DEVICE);
    const keyboard = bouncerKeyboardDevice();
    const now = () => GLib.get_monotonic_time();
    const manager = global.workspace_manager;
    const children = [];
    const {glassFor} = await import(`file://${ext.path}/lib/glassRegistration.js`);
    const hold = global.stage.get_context().get_settings().long_press_duration + 350;
    const mouse = {
        name: 'mouse',
        down: async at => {
            for (let i = 0; i < 2; i++) {
                pointer.notify_absolute_motion(now(), ...at);
                await paintFrame();
            }
            pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        },
        move: at => pointer.notify_absolute_motion(now(), ...at),
        up: () => pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED),
    };
    const finger = {
        name: 'finger',
        down: at => touch.notify_touch_down(now(), 0, ...at),
        move: at => touch.notify_touch_motion(now(), 0, ...at),
        up: () => touch.notify_touch_up(now(), 0),
    };
    let device = null, restoreScale;
    const down = async (input, at) => {
        device = input;
        await input.down(at.map(Math.round));
    };
    const slide = async (from, to, steps = 10) => {
        for (let i = 1; i <= steps; i++) {
            device.move(from.map((value, axis) => Math.round(value + (to[axis] - value) * i / steps)));
            await wait(16);
            await paintFrame();
        }
    };
    const up = () => {
        device?.up();
        device = null;
    };
    const center = actor => {
        const {origin, size} = actor.get_transformed_extents();
        return [origin.x + size.width / 2, origin.y + size.height / 2];
    };
    const windowFor = child => global.display.list_all_windows().find(window => window.get_pid() === Number(child.get_identifier()));
    const offset = shellLogOffset();
    try {
        await probeDesktop(ext, check, 'holdDrag');
        restoreScale = await probeScale(check);
        settings.set_boolean('desks-enabled', true);
        settings.set_boolean('taskbar-always-show', true);
        settings.set_boolean('frosted-glass-enabled', true);
        settings.set_boolean('liquid-glass-enabled', false);
        global.settings.set_strv('favorite-apps', ['org.gnome.Nautilus.desktop']);
        const feature = await featureReady(ext, 'desks');
        const desks = feature ?? features.get('desks');
        const ui = desks._overview;
        while (desks.count < 3)
            desks.addDesk();
        manager.get_workspace_by_index(0).activate(global.get_current_time());
        // Windows on the first two desks. The third stays empty.
        for (let index = 0; index < 2; index++) {
            const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
            launcher.setenv('GDK_BACKEND', 'wayland', true);
            const child = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/taskbar-window.js`, `org.gnome.AndromedaHold${index}`]);
            children.push(child);
            check('holdDrag: window mapped', await poll(() => windowFor(child)?.get_compositor_private()?.mapped &&
                windowMotionDone(windowFor(child)), 10000, 30));
            windowFor(child).change_workspace_by_index(index, false);
        }
        manager.get_workspace_by_index(0).activate(global.get_current_time());
        await wait(800);
        const box = () => Main.overview._overview.controls._thumbnailsBox;
        const settled = () => !ui._deskDrag && !ui._removalGlides.size && !Main.overview.animationInProgress && ui._adjustment.value === 1 &&
            ui._canDragDesk() && box()._thumbnails.every(actor => actor.scale_x === 1 && actor.translation_x === 0);
        const show = async () => {
            Main.overview.show();
            check('holdDrag: overview open', await poll(settled, 8000, 30));
            await wait(400);
        };
        const order = () => Array.from({length: desks.count}, (_, i) => manager.get_workspace_by_index(i));
        await show();

        for (const input of [mouse, finger]) {
            const label = `holdDrag: ${input.name}`;
            const before = order();
            const [first, second, empty] = box()._thumbnails;
            await down(input, center(empty));
            await wait(150);
            check(`${label}: a short press doesn't lift the desk`, !ui._deskDrag?.started && empty.scale_x === 1);
            await wait(hold);
            check(`${label}: a held desk grows in place`, ui._deskDrag?.started && Math.abs(empty.scale_x - 1.08) < 0.001 &&
                empty.translation_x === 0, {drag: !!ui._deskDrag, scale: empty.scale_x});
            up();
            check(`${label}: letting go puts it back`, await poll(settled, 3000, 30));
            check(`${label}: without switching or moving a desk`, manager.get_active_workspace_index() === 0 &&
                order().every((desk, i) => desk === before[i]) && Main.overview.visibleTarget);

            for (const liquid of [false, true]) {
                settings.set_boolean('liquid-glass-enabled', liquid);
                await wait(700);
                const from = center(empty), over = center(second);
                const bare = await pixelAt(...from.map(Math.round));
                await down(input, from);
                await wait(hold);
                // Just short of the second desk's center, so that desk stays where it is.
                await slide(from, [over[0] + 4, over[1]]);
                await wait(400);
                const drag = ui._deskDrag;
                const lift = glassFor(drag.lift);
                const color = empty.get_theme_node().get_background_color();
                check(`${label}: a lifted desk has a surface of its own, liquid ${liquid}`, liquid
                    ? lift?._last?.valid && !lift._failed && lift._sources.length === 1 && lift._sources[0].filled &&
                        !glassFor(Main.overview._overview)._sources.some(({actor}) => actor === empty)
                    : !lift && color.alpha === 255,
                {gap: drag.gap, failed: lift?._failed, valid: lift?._last?.valid, alpha: color.alpha});
                const covered = await pixelAt(...center(empty).map(Math.round));
                log(`${label} liquid ${liquid}: empty desk ${bare}, over a window ${covered}`);
                if (input === mouse)
                    await shot(`hold-desk-${liquid ? 'liquid' : 'frosted'}`, box(), 40);
                keyboard.notify_keyval(now(), Clutter.KEY_Escape, Clutter.KeyState.PRESSED);
                keyboard.notify_keyval(now(), Clutter.KEY_Escape, Clutter.KeyState.RELEASED);
                up();
                check(`${label}: Escape puts it back, liquid ${liquid}`, await poll(settled, 3000, 30) && Main.overview.visibleTarget);
                await wait(200);
                check(`${label}: the strip has its glass back, liquid ${liquid}`,
                    !empty.has_style_class_name('andromeda-desks-thumbnail-lifted') && empty.get_parent() === box() &&
                    empty.has_style_class_name('andromeda-glass') === liquid && first.get_parent() === box());
            }

            const preview = [...desks._windows._previews.keys()].find(actor => actor.metaWindow === windowFor(children[0]));
            const rest = {parent: preview.get_parent(), next: preview.get_next_sibling(), pivot: preview.get_pivot_point()};
            const spot = center(preview);
            await down(input, spot);
            await wait(hold);
            const lifted = preview.scale_x;
            check(`${label}: a held window grows`, lifted > 1.02 && lifted <= 1.06 && !preview.inDrag, lifted);
            if (input === mouse)
                await shot('hold-window', preview, 40);
            up();
            check(`${label}: letting go puts the window back`, await poll(() => preview.scale_x === 1 && !ui._windowDrags.get(preview).lift, 3000, 30) &&
                preview.get_next_sibling() === rest.next && preview.get_pivot_point().every((value, i) => value === rest.pivot[i]));
            check(`${label}: a held window isn't opened`, Main.overview.visibleTarget);

            // Straight down: without the hold, a finger leaves the overview this way.
            await down(input, spot);
            await wait(hold);
            await slide(spot, [spot[0], spot[1] + 60]);
            check(`${label}: a held window can be dragged down`, preview.inDrag && Main.overview.visibleTarget &&
                Math.abs(ui._adjustment.value - 1) < 0.001, {drag: preview.inDrag, value: ui._adjustment.value});
            const {origin, size} = preview.get_transformed_extents();
            check(`${label}: it stays grown under the pointer`, preview.scale_x > 1 &&
                origin.x < spot[0] && origin.x + size.width > spot[0] && origin.y < spot[1] + 60 && origin.y + size.height > spot[1] + 60);
            keyboard.notify_keyval(now(), Clutter.KEY_Escape, Clutter.KeyState.PRESSED);
            keyboard.notify_keyval(now(), Clutter.KEY_Escape, Clutter.KeyState.RELEASED);
            up();
            check(`${label}: a cancelled window drag restores its size`, await poll(() => !preview.inDrag && preview.scale_x === 1 &&
                preview.get_parent() === rest.parent, 3000, 30) && Main.overview.visibleTarget);
            await wait(400);
        }

        // A finger that moves at once.
        const start = center(box()._thumbnails[2]);
        await down(finger, start);
        await slide(start, [start[0], start[1] + 40], 4);
        check('holdDrag: a downward swipe on a desk is not a desk drag', !ui._deskDrag);
        await slide([start[0], start[1] + 40], start, 4);
        await wait(150);
        up();
        await poll(() => !Main.overview.animationInProgress, 3000, 30);
        if (!Main.overview.visibleTarget)
            await show();
        while (desks.count < 14)
            desks.addDesk();
        await poll(settled, 6000, 30);
        await wait(500);
        const strip = ui._strips.get(box());
        if (strip.max > 0.5) {
            const before = order();
            ui._setStrip(box(), strip, 0);
            await wait(200);
            const from = center(box()._thumbnails[4]);
            await down(finger, from);
            await slide(from, [from[0] - 120, from[1]]);
            check('holdDrag: a finger scrolls a strip that doesn\'t fit', ui._deskDrag?.phase === 'scroll' && strip.offset > 60, strip.offset);
            up();
            await wait(500);
            check('holdDrag: scrolling moves and opens no desk', !ui._deskDrag && order().every((desk, i) => desk === before[i]) &&
                manager.get_active_workspace_index() === 0);
        } else {
            log('holdDrag: SKIP the scrolling strip needs MONITOR=1024x768');
        }
        Main.overview.hide();
        await poll(() => !Main.overview.visible && !Main.overview.animationInProgress, 5000, 30);

        // App icons: hold and let go for the menu, hold and move for a drag.
        const taskbar = features.get('taskbar');
        const icon = () => {
            const bar = taskbar.getBarActor(Main.layoutManager.primaryIndex);
            const app = Shell.AppSystem.get_default().lookup_app('org.gnome.Nautilus.desktop');
            const find = actor => actor.app === app && actor._iconPlate ? actor
                : actor.get_children().reduce((found, child) => found ?? find(child), null);
            return !taskbar._rebuildLater && bar?.mapped ? find(bar) : null;
        };
        if (await poll(icon, 4000, 30)) {
            await wait(500);
            const button = icon();
            const at = center(button._iconPlate);
            await down(finger, at);
            await wait(hold);
            check('holdDrag: a held taskbar icon grows before its menu opens', button._iconPlate.scale_x > 1.1 && !button._menu?.isOpen,
                button._iconPlate.scale_x);
            up();
            check('holdDrag: letting go opens the menu', await poll(() => button._menu?.isOpen, 2000, 30));
            button._menu?.close();
            check('holdDrag: the icon is back to its size', await poll(() => button._iconPlate.scale_x === 1, 2000, 30));
            await wait(400);
            await down(finger, at);
            await wait(hold);
            await slide(at, [at[0], at[1] - 120]);
            check('holdDrag: a held icon is dragged up, and the overview stays closed', button._dragging && !button._menu?.isOpen &&
                !Main.overview.visible, {dragging: button._dragging, overview: Main.overview.visible});
            keyboard.notify_keyval(now(), Clutter.KEY_Escape, Clutter.KeyState.PRESSED);
            keyboard.notify_keyval(now(), Clutter.KEY_Escape, Clutter.KeyState.RELEASED);
            up();
            check('holdDrag: the icon drag ends', await poll(() => !button._dragging, 3000, 30));
        } else {
            log('holdDrag: SKIP no Files icon in the taskbar');
        }
        const drawer = features.get('app-drawer');
        drawer.open();
        if (await poll(() => drawer.isOpen && !drawer.isAnimating && drawer._gridButtons.some(item => item.mapped && item.app), 8000, 30)) {
            await wait(700);
            for (const input of [mouse, finger]) {
                const label = `holdDrag: ${input.name} in the drawer`;
                const button = drawer._gridButtons.find(item => item.mapped && item.app);
                const at = center(button._iconPlate);
                await down(input, at);
                await wait(hold);
                check(`${label}: a held icon grows before its menu opens`, button._iconPlate.scale_x > 1.15 && !button._menu?.isOpen,
                    button._iconPlate.scale_x);
                up();
                check(`${label}: letting go opens the menu, not the app`, await poll(() => button._menu?.isOpen, 2000, 30) && drawer.isOpen);
                button._menu?.close();
                await wait(500);
                await down(input, at);
                await wait(hold);
                await slide(at, [at[0] + 50, at[1] + 30]);
                check(`${label}: a held icon can be dragged`, button._dragging && !button._menu?.isOpen, {dragging: button._dragging, open: drawer.isOpen});
                keyboard.notify_keyval(now(), Clutter.KEY_Escape, Clutter.KeyState.PRESSED);
                keyboard.notify_keyval(now(), Clutter.KEY_Escape, Clutter.KeyState.RELEASED);
                up();
                check(`${label}: the drag ends`, await poll(() => !button._dragging, 3000, 30));
                await wait(600);
                if (!drawer.isOpen) {
                    drawer.open();
                    await poll(() => drawer.isOpen && !drawer.isAnimating, 5000, 30);
                    await wait(500);
                }
            }
            drawer.close();
        } else {
            check('holdDrag: the drawer opens', false);
        }
        const errors = shellErrorsMatching(offset, /JS ERROR|CRITICAL|Can't update stage views/);
        check('holdDrag: no Shell errors', errors.length === 0, errors);
    } finally {
        up();
        features.get('desks')?._overview?._cancelDeskDrag(true);
        Main.overview.hide();
        await poll(() => !Main.overview.visible, 5000, 30);
        for (const child of children)
            child.force_exit();
        for (const [key, value] of saved) {
            if (value)
                settings.set_value(key, value);
            else
                settings.reset(key);
        }
        if (favorites)
            global.settings.set_value('favorite-apps', favorites);
        else
            global.settings.reset('favorite-apps');
        await restoreScale?.();
    }
}
