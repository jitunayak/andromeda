import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';
import {featureReady, poll, qsPointerDevice, spawnTaskbarWindow, wait} from '../common.js';

// Top bar menus and the Phone Link panel follow a held mouse button or finger (spec 25, "Drag with a mouse or finger").
async function menuDrag(ext, check) {
    await featureReady(ext);
    const {getShadeReveal} = await import(`file://${ext.path}/lib/shadeReveal.js`);
    const features = ext.stateObj._features;
    const feature = features.get('panel-menu-reveal');
    const {dateMenu, quickSettings} = Main.panel.statusArea;
    const tray = Main.panel.statusArea[`${ext.uuid}-notifications`];
    const savedPointer = global.get_pointer().slice(0, 2);
    const pointer = qsPointerDevice();
    const touch = global.stage.context.get_backend().get_default_seat()
        .create_virtual_device(Clutter.InputDeviceType.TOUCHSCREEN_DEVICE);
    const baseline = Main.modalCount;
    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const now = () => GLib.get_monotonic_time();
    const inputs = {
        mouse: {
            down: async (x, y) => {
                pointer.notify_absolute_motion(now(), Math.round(x), Math.round(y));
                await wait(40);
                pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
            },
            move: (x, y) => pointer.notify_absolute_motion(now(), Math.round(x), Math.round(y)),
            up: () => pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED),
        },
        touch: {
            down: (x, y) => touch.notify_touch_down(now(), 0, x, y),
            move: (x, y) => touch.notify_touch_motion(now(), 0, x, y),
            up: () => touch.notify_touch_up(now(), 0),
        },
    };
    const centerOf = actor => {
        const [x, y] = actor.get_transformed_position();
        const [w, h] = actor.get_transformed_size();
        return [x + w / 2, y + h / 2];
    };
    // Moves in 16 ms steps; `hold` stops before the release, so nothing is a flick.
    const path = async (input, x, from, to, steps = 12) => {
        for (let i = 1; i <= steps; i++) {
            input.move(x, from + (to - from) * i / steps);
            await wait(16);
        }
    };
    const reveal = menu => getShadeReveal(menu);
    const settled = (menu, open) => poll(() => menu.isOpen === open && !reveal(menu)?.running, 3000, 20);
    const state = menu => ({open: menu.isOpen, progress: reveal(menu)?.progress, pulling: reveal(menu)?.pulling,
        scaleY: menu._boxPointer.scale_y, modal: Main.modalCount, baseline});
    const clean = async menu => {
        Main.panel.menuManager.activeMenu?.close({animate: false});
        await settled(menu, false);
        pointer.notify_absolute_motion(now(), 5, Math.round(global.stage.height / 2));
        await wait(250);
    };
    // A spot in the open menu that starts no other drag.
    const quietSpot = menu => {
        const [x, y] = menu.box.get_transformed_position();
        const [w, h] = menu.box.get_transformed_size();
        return [x + w / 2, y + h - 6 * scale];
    };
    try {
        for (const [kind, input] of Object.entries(inputs)) {
            for (const [name, button] of [['Quick Settings', quickSettings], ['clock', dateMenu], ['notifications', tray]]) {
                const {menu} = button;
                const label = `menu drag: ${kind}, ${name}`;
                await clean(menu);
                if (!button.mapped) {
                    check(`${label}: button is on the bar`, false);
                    continue;
                }
                const [x, y] = centerOf(button);
                // A plain click still opens, on release.
                await input.down(x, y);
                await wait(80);
                check(`${label}: a held press does not open yet`, !menu.isOpen, state(menu));
                input.up();
                check(`${label}: a click opens`, await settled(menu, true), state(menu));
                const height = reveal(menu)?.fullHeight;
                await clean(menu);

                // Slow pull, part way: the menu is where the pointer is, then goes back.
                await input.down(x, y);
                await path(input, x, y, y + 45);
                const early = state(menu);
                check(`${label}: a pull follows without finishing`, early.open && early.pulling &&
                    early.progress > 0 && early.progress < 0.3, early);
                await wait(200);
                check(`${label}: a held pull waits`, Math.abs(reveal(menu).progress - early.progress) < 0.001, state(menu));
                input.up();
                check(`${label}: a short pull goes back`, await settled(menu, false), state(menu));
                check(`${label}: a short pull leaves no grab`, Main.modalCount === baseline, state(menu));
                await clean(menu);

                // Up first, then down, held long enough to open.
                await input.down(x, y);
                await path(input, x, y, Math.max(0, y - 14), 4);
                await path(input, x, Math.max(0, y - 14), y + height * 0.5, 16);
                const half = state(menu);
                check(`${label}: up then down pulls the menu half open`, half.pulling &&
                    half.progress > 0.35 && half.progress < 0.6, {...half, height});
                await path(input, x, y + height * 0.5, y + height + 120, 12);
                const past = state(menu);
                check(`${label}: past its height the menu stretches`, past.progress === 1 && past.scaleY > 1.01, past);
                await wait(150);
                input.up();
                check(`${label}: a long pull opens`, await settled(menu, true), state(menu));
                check(`${label}: the stretch springs back`, menu._boxPointer.scale_y === 1 &&
                    Main.modalCount === baseline + 1, state(menu));

                // Down on the open menu stretches it and it stays open.
                const [qx, qy] = quietSpot(menu);
                await input.down(qx, qy - 40);
                await path(input, qx, qy - 40, qy + 60);
                const stretched = state(menu);
                check(`${label}: down on the open menu stretches it`, stretched.pulling && stretched.scaleY > 1.01, stretched);
                await wait(150);
                input.up();
                check(`${label}: and it stays open`, await settled(menu, true) && menu._boxPointer.scale_y === 1, state(menu));

                // A small push goes back, a long one closes.
                await input.down(qx, qy);
                await path(input, qx, qy, qy - 35);
                await wait(150);
                input.up();
                check(`${label}: a short push stays open`, await settled(menu, true), state(menu));
                await input.down(qx, qy);
                await path(input, qx, qy, qy - Math.min(200, height * 0.6));
                const pushed = state(menu);
                check(`${label}: a push follows`, pushed.pulling && pushed.progress < 0.95, pushed);
                await wait(150);
                input.up();
                check(`${label}: a long push closes`, await settled(menu, false), state(menu));
                check(`${label}: closing leaves no grab`, Main.modalCount === baseline, state(menu));

                // A flick opens; Escape during a pull wins and the release changes nothing.
                await clean(menu);
                await input.down(x, y);
                await path(input, x, y, y + 60, 3);
                input.up();
                check(`${label}: a flick opens`, await settled(menu, true), state(menu));
                await input.down(qx, qy);
                await path(input, qx, qy, qy - 40);
                menu.close();
                await path(input, qx, qy - 40, qy - 50, 3);
                input.up();
                check(`${label}: a close during a drag wins`, await settled(menu, false) && Main.modalCount === baseline, state(menu));
            }
        }

        // A drag that starts on a tile closes the menu without pressing the tile; a slider keeps its drag.
        const qs = quickSettings.menu;
        for (const [kind, input] of Object.entries(inputs)) {
            await clean(qs);
            qs.open({animate: false});
            await settled(qs, true);
            await wait(300);
            const find = (actor, test) => {
                if (!actor.mapped)
                    return null;
                if (test(actor))
                    return actor;
                for (const child of actor.get_children()) {
                    const found = find(child, test);
                    if (found)
                        return found;
                }
                return null;
            };
            const slider = new Slider(0.5);
            slider.set_width(200);
            qs.box.insert_child_at_index(slider, 0);
            await wait(300);
            const [sx, sy] = centerOf(slider);
            await input.down(sx, sy);
            await path(input, sx, sy, sy - 60);
            check(`menu drag: ${kind}: a slider keeps its drag`, !reveal(qs).pulling && qs.isOpen, state(qs));
            input.up();
            slider.destroy();
            await wait(300);
            const tile = find(qs.box, actor => actor instanceof St.Button && actor.reactive);
            check(`menu drag: ${kind}: found a button to start on`, !!tile);
            if (tile) {
                let clicks = 0;
                const id = tile.connect('clicked', () => clicks++);
                const [tx, ty] = centerOf(tile);
                await input.down(tx, ty);
                await path(input, tx, ty, ty - 100);
                await wait(150);
                input.up();
                const closed = await settled(qs, false);
                check(`menu drag: ${kind}: a drag from a button closes without a click`, closed && clicks === 0, {...state(qs), clicks});
                tile.disconnect(id);
            }
        }

        // The first motion past the threshold is already over a client, which would take it without a grab.
        const client = spawnTaskbarWindow(ext, 'org.probe.MenuDrag', '--title=Menu drag');
        try {
            let window;
            check('menu drag: client window mapped', await poll(() => {
                window = global.display.list_all_windows().find(item => item.get_pid() === Number(client.get_identifier()));
                return !!window?.get_compositor_private()?.mapped;
            }, 10000, 50));
            window?.maximize();
            await wait(1200);
            for (const [kind, input] of Object.entries(inputs)) {
                const {menu} = dateMenu;
                await clean(menu);
                const [x, y] = centerOf(dateMenu);
                await input.down(x, y);
                await wait(150);
                await path(input, x, y, y + 240, 4);
                const over = state(menu);
                await wait(150);
                input.up();
                check(`menu drag: ${kind}: a pull over a window opens`, over.pulling && await settled(menu, true), {over, end: state(menu)});
                const [cx, cy] = quietSpot(menu);
                await input.down(cx, cy);
                await path(input, cx, cy, cy - 200);
                input.up();
                check(`menu drag: ${kind}: a push over a window closes`, await settled(menu, false) && Main.modalCount === baseline, state(menu));
            }
        } finally {
            client.force_exit();
            await wait(500);
        }

        // Without motion there is nothing to follow, so buttons open on press as before.
        const power = feature._power.active;
        feature._power.active = true;
        feature._checkMotion();
        try {
            await clean(dateMenu.menu);
            await inputs.mouse.down(...centerOf(dateMenu));
            check('menu drag: without motion a press opens at once', await poll(() => dateMenu.menu.isOpen, 500, 10));
            inputs.mouse.up();
        } finally {
            feature._power.active = power;
            await clean(dateMenu.menu);
        }

        const second = [...features.get('secondary-top-bar')?._bars.values() ?? []][0];
        if (second) {
            for (const [kind, input] of Object.entries(inputs)) {
                const [x, y] = centerOf(second.statusPill);
                await clean(qs);
                await input.down(x, y);
                await path(input, x, y, y + 200, 16);
                const pulled = state(qs);
                const [mx] = qs.box.get_transformed_position();
                const monitor = Main.layoutManager.findMonitorForActor(second);
                check(`menu drag: ${kind}: the second bar pulls Quick Settings on its own monitor`, pulled.pulling &&
                    mx >= monitor.x && mx < monitor.x + monitor.width, {...pulled, mx, monitor: monitor.x});
                await wait(150);
                input.up();
                check(`menu drag: ${kind}: second bar opens`, await settled(qs, true), state(qs));
                await clean(qs);
            }
        }

        const [{PhonePanel}, {PhonePairing}, {PhoneFeature}] = await Promise.all([
            import(`file://${ext.path}/addons/phone-link/panel.js`),
            import(`file://${ext.path}/lib/phoneState.js`),
            import(`file://${ext.path}/addons/phone-link/phone.js`),
        ]);
        const fixture = new PhoneFeature(ext.stateObj);
        fixture._enabled = true;
        fixture._settings = ext.stateObj.getSettings();
        fixture._pairing = new PhonePairing();
        fixture._service = {status: {state: 'running', checks: {available: true, missing: [], soft: []},
            conflict: null, error: null}};
        fixture.devices = {list: [], refresh() {}, hasOutgoingPair: () => false};
        const phone = fixture._panel = new PhonePanel(fixture);
        const bar = features.get('taskbar')._bars[0];
        const anchor = bar.launcher;
        const fake = {_bar: bar, get mapped() { return anchor.mapped; }, get width() { return anchor.width; },
            get height() { return anchor.height; }, get_transformed_position: () => anchor.get_transformed_position(),
            contains: actor => anchor.contains(actor), grab_key_focus() {}, connectObject() {}, disconnectObject() {}};
        try {
            for (const [kind, input] of Object.entries(inputs)) {
                const {actor} = phone;
                const phoneState = () => ({open: phone.isOpen, visible: actor.visible, y: actor.translation_y,
                    scaleY: actor.scale_y, opacity: actor.opacity, modal: Main.modalCount});
                phone.open(fake);
                await wait(500);
                const rest = actor.translation_y;
                const [x, y] = [centerOf(actor)[0], actor.get_transformed_position()[1] + 10 * scale];
                await input.down(x, y);
                await path(input, x, y, y + 40);
                await wait(150);
                const pulled = phoneState();
                check(`menu drag: ${kind}: the phone panel follows down`, pulled.open && pulled.y > 20, pulled);
                input.up();
                await wait(700);
                check(`menu drag: ${kind}: a short phone drag springs back`, phone.isOpen && actor.translation_y === rest &&
                    actor.opacity === 255 && actor.scale_y === 1, phoneState());
                await input.down(x, y + 40);
                await path(input, x, y + 40, y - 20);
                check(`menu drag: ${kind}: the phone panel stretches up`, actor.scale_y > 1.01, phoneState());
                await wait(150);
                input.up();
                await wait(700);
                check(`menu drag: ${kind}: the phone stretch springs back`, phone.isOpen && actor.scale_y === 1, phoneState());
                await input.down(x, y);
                await path(input, x, y, y + 110);
                await wait(150);
                input.up();
                await wait(600);
                check(`menu drag: ${kind}: a phone drag down closes`, !phone.isOpen && !actor.visible &&
                    Main.modalCount === baseline, phoneState());
                phone.open(fake);
                await wait(500);
                check(`menu drag: ${kind}: the phone panel reopens in place`, actor.translation_y === 0 &&
                    actor.opacity === 255 && actor.scale_x === 1, phoneState());
                phone.close(false);
            }
        } finally {
            phone.destroy();
            fixture._panel = null;
        }
    } finally {
        inputs.mouse.up();
        Main.panel.menuManager.activeMenu?.close({animate: false});
        pointer.notify_absolute_motion(now(), ...savedPointer);
        await wait(300);
    }
    check('menu drag: no grab left', Main.modalCount === baseline, {modal: Main.modalCount, baseline});
}

export {menuDrag};
