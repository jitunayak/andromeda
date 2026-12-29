import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// Liquid glass draws at every strength, stays on each frame while its backdrop moves and leaves nothing behind.
// PROBE_LIQUID_WALLPAPER=<file> shows a wallpaper of your own in the screenshots.
export async function liquidGlassProbe(ext, check, {poll, probeDesktop, probeScale, shot, wait}) {
    const {glassFor} = await import(`file://${ext.path}/lib/glassRegistration.js`);
    const {glassStats} = await import(`file://${ext.path}/lib/glass.js`);
    const {_settings: settings, _features: features} = ext.stateObj;
    const keys = ['frosted-glass-enabled', 'liquid-glass-enabled', 'liquid-glass-strength'];
    const saved = keys.map(key => [key, settings.get_user_value(key)]);
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const background = new Gio.Settings({schema_id: 'org.gnome.desktop.background'});
    const {menu} = Main.panel.statusArea.quickSettings;
    const effect = () => glassFor(menu._boxPointer);
    const glassy = () => menu.isOpen && effect()?._last?.valid && effect()._sources[0].filled && !effect()._failed;
    const until = async (name, predicate) => {
        const ok = await poll(predicate, 8000, 20);
        check(`liquid glass: ${name}`, ok, ok ? undefined : {failed: effect()?._failed, stats: {...glassStats}});
        if (!ok)
            throw new Error(`Liquid glass did not reach ${name}`);
    };
    const wallpaper = GLib.getenv('PROBE_LIQUID_WALLPAPER');
    let restoreScale, stripes, frameId = 0;
    try {
        await probeDesktop(ext, check, 'liquid glass');
        restoreScale = await probeScale(check);
        if (wallpaper) {
            const uri = Gio.File.new_for_path(wallpaper).get_uri();
            background.set_string('picture-uri', uri);
            background.set_string('picture-uri-dark', uri);
            await wait(3000);
        }
        settings.set_boolean('frosted-glass-enabled', true);
        settings.set_boolean('liquid-glass-enabled', true);
        await until('switch on', () => features.get('frosted-glass')?._renderer?.liquid === 0.5);
        for (const scheme of ['prefer-dark', 'default']) {
            iface.set_string('color-scheme', scheme);
            await wait(1500);
            await features.get('dynamic-color')?.whenIdle();
            menu.open({animate: false});
            for (const strength of [0, 50, 100]) {
                settings.set_int('liquid-glass-strength', strength);
                await wait(300);
                await until(`${scheme} at ${strength}`, glassy);
                await shot(`liquid-${scheme}-${strength}`, menu.box, 40);
            }
            menu.close({animate: false});
            Main.osdWindowManager.showAll(new Gio.ThemedIcon({name: 'audio-volume-high-symbolic'}), null, 0.5, 1);
            const osd = () => features.get('osd')._windows[Main.layoutManager.primaryIndex].actor;
            await until(`${scheme} volume pop-up`, () => osd().mapped && glassFor(osd())?._last?.valid && !glassFor(osd())._failed);
            await wait(400);
            await shot(`liquid-osd-${scheme}`, osd(), 40);
            Main.osdWindowManager.hideAll();
        }
        settings.set_int('liquid-glass-strength', 50);

        // Moving stripes stand in for a video: a lost capture would show here first.
        const {x, y, width, height} = Main.layoutManager.primaryMonitor;
        stripes = new Clutter.Actor({x, y, width: width * 2, height});
        for (let i = 0; i < 40; i++) {
            stripes.add_child(new St.Widget({x: i * 80, width: 40, height,
                style: `background-color: ${i % 2 ? '#e04040' : '#40a0e0'};`}));
        }
        global.window_group.add_child(stripes);
        menu.open({animate: false});
        await until('open over motion', glassy);
        const live = effect();
        const draw = live._draw;
        let frames = 0, missed = 0, slow = 0, last = 0;
        const captures = glassStats.captures;
        live._draw = function (context, source, geometry, state, direct) {
            if (direct) {
                frames++;
                if (!state?.valid)
                    missed++;
            }
            return draw.call(this, context, source, geometry, state, direct);
        };
        frameId = global.stage.connect('after-paint', () => {
            const now = GLib.get_monotonic_time();
            if (last && now - last > 33000)
                slow++;
            last = now;
            stripes.x = x - (stripes.x < x - 79 ? 0 : x - stripes.x + 3);
        });
        stripes.x -= 1;
        await wait(3000);
        global.stage.disconnect(frameId);
        frameId = 0;
        delete live._draw;
        check('liquid glass: every frame over a moving backdrop has fresh glass',
            frames > 30 && !missed && glassStats.captures - captures >= frames - 1, {frames, missed, slow, captures: glassStats.captures - captures});
        console.log(`liquid glass motion: ${JSON.stringify({frames, missed, slow})}`);
        await shot('liquid-motion', menu.box, 40);
        menu.close({animate: false});

        settings.set_boolean('liquid-glass-enabled', false);
        await until('switch off', () => features.get('frosted-glass')._renderer.liquid === null &&
            !Main.uiGroup.has_style_class_name('andromeda-liquid'));
    } finally {
        if (frameId)
            global.stage.disconnect(frameId);
        stripes?.destroy();
        menu.close({animate: false});
        for (const [key, value] of saved) {
            if (value)
                settings.set_value(key, value);
            else
                settings.reset(key);
        }
        iface.reset('color-scheme');
        if (wallpaper) {
            background.reset('picture-uri');
            background.reset('picture-uri-dark');
        }
        await restoreScale?.();
    }
}
