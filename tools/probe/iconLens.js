import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const APPS = ['org.gnome.Nautilus', 'org.gnome.Epiphany', 'org.gnome.Ptyxis', 'org.gnome.TextEditor', 'org.gnome.Software',
    'org.gnome.Settings', 'org.gnome.DiskUtility', 'org.gnome.Logs', 'org.gnome.Yelp', 'org.gnome.Extensions', 'org.gnome.Calculator',
    'org.gnome.Characters', 'org.gnome.clocks', 'org.gnome.Weather', 'org.gnome.Maps', 'org.gnome.Loupe'];

// In the dark style with Themed icons off, the taskbar uses plain white masks on both Liquid glass and a solid bar (spec 136 Rev 30).
// PROBE_LIQUID_WALLPAPER=<file> uses a wallpaper of your own. PROBE_ICON_LENS_COST=1 also times frames with and without lenses.
export async function iconLensProbe(ext, check, {log, poll, probeDesktop, probeScale, shot, wait}) {
    const {glassStats} = await import(`file://${ext.path}/lib/glass.js`);
    const {_settings: settings, _features: features} = ext.stateObj;
    const keys = ['frosted-glass-enabled', 'liquid-glass-enabled', 'liquid-glass-strength', 'themed-icons', 'app-icon-shape', 'app-icon-circles',
        'taskbar-always-show', 'desktop-icons-enabled'];
    const saved = keys.map(key => [key, settings.get_user_value(key)]);
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const background = new Gio.Settings({schema_id: 'org.gnome.desktop.background'});
    const scheme = iface.get_user_value('color-scheme');
    const favorites = global.settings.get_strv('favorite-apps');
    const now = () => GLib.get_monotonic_time();
    const bar = () => features.get('taskbar')._bars[Main.layoutManager.primaryIndex];
    const plates = () => [...bar().buttons.values()].map(button => button._iconPlate).filter(plate => plate.mapped);
    const effects = () => plates().flatMap(plate => plate._plateLayer.get_effects().filter(effect => effect._lens));
    // An icon that fills its shape has no mask to draw.
    const lensed = () => plates().filter(plate => plate._plate.mapped);
    const plainWhite = () => lensed().length > 0 && lensed().every(({_plate}) => {
        const [found, color] = _plate.get_theme_node().lookup_color('-andromeda-plate-color', false);
        return found && color.red === 255 && color.green === 255 && color.blue === 255 && color.alpha === 255;
    }) && effects().every(effect => !effect._drawn && !effect._solidDrawn);
    const glyphs = () => plates().filter(plate => plate.hasGlyph).length;
    const redraw = async () => {
        const before = glassStats.lenses;
        bar()._glassEffect.redraw();
        await wait(120);
        return glassStats.lenses - before;
    };
    let restoreScale, child = null, patch = null, tickId = 0;
    const signals = [];
    try {
        await probeDesktop(ext, check, 'icon lens');
        restoreScale = await probeScale(check);
        const wallpaper = GLib.getenv('PROBE_LIQUID_WALLPAPER');
        if (wallpaper) {
            for (const key of ['picture-uri', 'picture-uri-dark'])
                background.set_string(key, Gio.File.new_for_path(wallpaper).get_uri());
            await wait(3000);
        }
        global.settings.set_strv('favorite-apps', APPS.map(id => `${id}.desktop`));
        // The desktop's icons are lenses too (desktopLens), and would be counted here.
        settings.set_boolean('desktop-icons-enabled', false);
        settings.set_boolean('app-icon-circles', true);
        settings.set_boolean('themed-icons', true);
        settings.set_boolean('frosted-glass-enabled', true);
        settings.set_boolean('liquid-glass-enabled', true);
        settings.set_int('liquid-glass-strength', 50);
        const ready = await poll(() => plates().length > 2 && plates().every(plate => plate._plate.has_style_class_name('andromeda-themed-icon')) &&
            bar()._glassEffect?._sources[0].filled, 15000, 50);
        check('icon lens: themed icons on a glass taskbar', ready, {plates: plates().length});
        await wait(1500);
        for (const dark of [true, false]) {
            iface.set_string('color-scheme', dark ? 'prefer-dark' : 'default');
            await poll(() => bar()._glassEffect?._sources[0].style.dark === dark, 15000, 50);
            await features.get('dynamic-color')?.whenIdle();
            await wait(1500);
            for (const shape of dark ? ['circle', 'square', 'cookie4', 'cookie7', 'arch'] : ['circle', 'cookie7']) {
                settings.set_string('app-icon-shape', shape);
                await wait(500);
                const drawn = await redraw();
                check(`icon lens: every ${shape} mask is a lens, ${dark ? 'dark' : 'light'}`, drawn >= lensed().length &&
                    effects().length === plates().length && effects().every(effect => !effect._failed), {drawn, plates: plates().length, masks: lensed().length, glyphs: glyphs()});
                const name = `icon-lens-${dark ? 'dark' : 'light'}-${shape}`;
                const live = glassStats.lenses;
                await shot(name, bar(), 40);
                check(`icon lens: a screenshot has them too, ${dark ? 'dark' : 'light'} ${shape}`, glassStats.lenses - live >= lensed().length,
                    {drawn: glassStats.lenses - live});
            }
            settings.set_boolean('themed-icons', false);
            for (const shape of ['circle', 'square']) {
                settings.set_string('app-icon-shape', shape);
                const color = await poll(() => !glyphs() && lensed().length > 0, 5000, 50);
                await wait(700);
                const masks = lensed().length;
                const drawn = await redraw();
                check(`icon lens: color icons on ${shape} ${dark ? 'white masks' : 'light lenses'}`,
                    color && (dark ? drawn === 0 && plainWhite() : drawn >= masks) &&
                    effects().every(effect => !effect._failed), {drawn, plates: plates().length, masks});
                if (!dark) {
                    // Rec. 709 luma of the tint.
                    const lumas = effects().filter(effect => effect._plate.mapped && !effect._icon.isSymbolic)
                        .map(({_colors: {lens: [r, g, b]}}) => r * 0.2126 + g * 0.7152 + b * 0.0722);
                    check(`icon lens: light tint on ${shape} lenses`, lumas.length > 0 &&
                        lumas.every(luma => luma > 0.6 && luma < 0.97), {lumas});
                }
                const symbolics = effects().filter(effect => effect._plate.mapped && effect._icon.isSymbolic);
                check(`icon lens: symbolic icons on ${shape} ${dark ? 'white masks' : 'light lenses'}`,
                    symbolics.length > 0 && (dark ? plainWhite() : symbolics.every(effect => !effect._colors.symbolic)),
                    {symbolic: symbolics.length});
                await shot(`icon-lens-color-${dark ? 'dark' : 'light'}-${shape}`, bar(), 40);
            }
            settings.set_boolean('themed-icons', true);
            await poll(() => glyphs() > 0, 5000, 50);
            if (dark)
                check('icon lens: turning Themed icons back on restores dark lenses', await redraw() >= lensed().length);
            settings.set_string('app-icon-shape', 'circle');
            await wait(700);
        }
        const allocations = glassStats.allocations;

        // A maximized window makes the bar solid, and the masks solid disks that keep the lens's light.
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
        if (display)
            launcher.setenv('WAYLAND_DISPLAY', display, true);
        launcher.unsetenv('DISPLAY');
        launcher.setenv('GDK_BACKEND', 'wayland', true);
        child = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/taskbar-window.js`, 'org.gnome.AndromedaIconLens']);
        const find = () => global.display.list_all_windows().find(item => item.get_pid() === Number(child.get_identifier()));
        await poll(() => find()?.get_compositor_private()?.mapped, 10000, 50);
        const window = find();
        await wait(800);
        const settled = async solid => {
            const reached = await poll(() => bar()._glassEffect._sources[0].filled !== solid, 5000, 10);
            await wait(1200);
            return reached;
        };
        window.maximize();
        const solid = await settled(true);
        Main.uiGroup.queue_redraw();
        const before = glassStats.lenses;
        await wait(200);
        check('icon lens: no glass behind the masks on the solid bar of a maximized window', solid && glassStats.lenses === before,
            {solid, lenses: glassStats.lenses - before});
        const redrawSolid = async () => {
            const count = glassStats.solidLenses;
            bar().queue_redraw();
            await wait(200);
            return glassStats.solidLenses - count;
        };
        for (const dark of [true, false]) {
            iface.set_string('color-scheme', dark ? 'prefer-dark' : 'default');
            await poll(() => bar()._glassEffect?._sources[0].style.dark === dark, 15000, 50);
            await features.get('dynamic-color')?.whenIdle();
            for (const themed of [true, false]) {
                settings.set_boolean('themed-icons', themed);
                await poll(() => glyphs() > 0 === themed, 5000, 50);
                await wait(1500);
                const name = `${themed ? 'themed' : 'color'} icons, ${dark ? 'dark' : 'light'}`;
                const drawn = await redrawSolid();
                const plain = dark && !themed;
                check(`icon lens: ${plain ? 'plain white disks' : 'solid disks keep their light'}, ${name}`,
                    (plain ? drawn === 0 && plainWhite() : drawn >= lensed().length) &&
                    effects().every(effect => !effect._failed), {drawn, masks: lensed().length});
                if (!plain) {
                    const drawnDisks = effects().filter(effect => effect._plate.mapped && !effect._icon.isSymbolic);
                    const whites = drawnDisks.filter(effect => effect._colors.solid.every(value => value === 1)).length;
                    check(`icon lens: only color icons have a white disk, ${name}`,
                        drawnDisks.length > 0 && whites === (themed ? 0 : drawnDisks.length), {whites, disks: drawnDisks.length});
                }
                await shot(`icon-lens-maximized-${dark ? 'dark' : 'light'}-${themed ? 'themed' : 'color'}`, bar(), 40);
            }
        }
        settings.set_boolean('themed-icons', true);
        settings.set_int('liquid-glass-strength', 0);
        await wait(300);
        check('icon lens: plain masks on a solid bar at strength 0', await redrawSolid() === 0);
        settings.set_int('liquid-glass-strength', 50);
        await wait(300);
        window.unmaximize();
        const glass = await settled(false);
        const back = await redraw();
        check('icon lens: lenses again after unmaximize', glass && back >= lensed().length, {glass, back});
        await shot('icon-lens-unmaximized', bar(), 40);

        // A bar that hides automatically slides over the window, so it keeps its glass and its lenses (Rev 19).
        window.maximize();
        await settled(true);
        settings.set_boolean('taskbar-always-show', false);
        await poll(() => bar() && !bar()._alwaysShow, 5000, 20);
        await wait(1500);
        const hidden = !bar().visible;
        bar()._setShown(true);
        const revealing = bar();
        revealing._setShown = () => {};
        const shown = await poll(() => revealing.visible && revealing.translation_y === 0, 3000, 10);
        await wait(700);
        const over = await redraw();
        check('icon lens: an auto-hide bar is glass over a maximized window', hidden && shown && window.is_maximized() &&
            revealing._glassEffect?._sources[0].filled && !revealing._glassEffect._solid && over >= lensed().length,
        {hidden, shown, filled: revealing._glassEffect?._sources[0].filled, solid: revealing._glassEffect?._solid, over});
        await shot('icon-lens-auto-hide', revealing, 60);
        delete revealing._setShown;
        settings.set_boolean('taskbar-always-show', true);
        const docked = await poll(() => bar()?._alwaysShow && bar()._glassEffect?._solid, 5000, 20);
        check('icon lens: an always-shown bar is still solid there', docked);
        child.force_exit();
        child = null;
        await wait(800);
        check('icon lens: no textures of their own', glassStats.allocations - allocations <= 4, {allocations: glassStats.allocations - allocations});

        settings.set_boolean('liquid-glass-enabled', false);
        await wait(500);
        check('icon lens: plain masks on frosted glass', await redraw() === 0);
        settings.set_boolean('liquid-glass-enabled', true);
        settings.set_int('liquid-glass-strength', 0);
        await wait(500);
        check('icon lens: plain masks at strength 0', await redraw() === 0);
        settings.set_int('liquid-glass-strength', 50);
        await wait(500);
        await redraw();
        const held = effects().filter(effect => effect._drawn).length;
        bar().hide();
        check('icon lens: hidden icons keep no picture of the glass', held > 0 && [...bar().buttons.values()].every(button =>
            button._iconPlate._plateLayer.get_effects().every(effect => !effect._drawn && !effect._solidDrawn)), {held});
        bar().show();
        await wait(500);

        if (GLib.getenv('PROBE_ICON_LENS_COST')) {
            // Whole frames: from the start of a view's paint until the GPU has finished it.
            let start = 0, sample = null;
            signals.push(global.stage.connect('before-paint', (_stage, view) => {
                if (sample) {
                    view.get_framebuffer().finish();
                    start = now();
                }
            }), global.stage.connect('after-paint', (_stage, view) => {
                if (sample && start) {
                    const cpu = now() - start;
                    view.get_framebuffer().finish();
                    sample.push([cpu, now() - start]);
                    start = 0;
                }
            }));
            const lensOn = on => {
                for (const effect of effects())
                    effect.enabled = on;
            };
            const {x, y, height} = Main.layoutManager.primaryMonitor;
            const {width} = Main.layoutManager.primaryMonitor;
            const median = values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
            const p95 = values => values.sort((a, b) => a - b)[Math.floor(values.length * 0.95)];
            const scenarios = {
                'whole bar repaints': () => {
                    patch = new St.Widget({x, y: y + height - 60, width, height: 60, style: 'background-color: #e04040;'});
                    global.window_group.add_child(patch);
                    let tick = 0;
                    return () => patch.set_style(`background-color: ${++tick % 2 ? '#e04040' : '#40a0e0'};`);
                },
                'one icon moves': () => {
                    const [plate] = plates();
                    let tick = 0;
                    return () => (plate._plateLayer.translation_y = ++tick % 8);
                },
                'a solid bar repaints': () => {
                    bar()._glassEffect.setSolid(true);
                    return () => bar().queue_redraw();
                },
                'nothing on the bar changes': () => {
                    patch = new St.Widget({x: x + 200, y: y + 200, width: 300, height: 200, style: 'background-color: #e04040;'});
                    global.window_group.add_child(patch);
                    let tick = 0;
                    return () => patch.set_style(`background-color: ${++tick % 2 ? '#e04040' : '#40a0e0'};`);
                },
            };
            for (const [name, begin] of Object.entries(scenarios)) {
                const results = {lens: [], plain: []};
                const each = begin();
                tickId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 16, () => {
                    each();
                    return GLib.SOURCE_CONTINUE;
                });
                const counted = glassStats.lenses;
                for (let round = 0; round < 12; round++) {
                    const on = round % 4 === 0 || round % 4 === 3;
                    lensOn(on);
                    await wait(250);
                    sample = [];
                    await wait(1500);
                    results[on ? 'lens' : 'plain'].push(...sample);
                    sample = null;
                }
                lensOn(true);
                GLib.source_remove(tickId);
                tickId = 0;
                patch?.destroy();
                patch = null;
                bar()._glassEffect.setSolid(false);
                plates()[0]._plateLayer.translation_y = 0;
                const summary = Object.fromEntries(Object.entries(results).map(([kind, frames]) => [kind, {frames: frames.length,
                    cpuUs: median(frames.map(([cpu]) => cpu)), totalUs: median(frames.map(([, total]) => total)),
                    p95Us: p95(frames.map(([, total]) => total))}]));
                log(`icon lens cost: ${name}, ${plates().length} icons ${JSON.stringify({...summary, lenses: glassStats.lenses - counted})}`);
                check(`icon lens: measured ${name}`, Object.values(results).every(frames => frames.length > 100));
                await wait(400);
            }
            // At rest nothing may paint because of the lenses.
            sample = [];
            const idle = glassStats.lenses;
            await wait(3000);
            log(`icon lens cost: idle 3 s ${JSON.stringify({frames: sample.length, lenses: glassStats.lenses - idle})}`);
            sample = null;
        }
    } finally {
        for (const id of signals)
            global.stage.disconnect(id);
        if (tickId)
            GLib.source_remove(tickId);
        patch?.destroy();
        child?.force_exit();
        global.settings.set_strv('favorite-apps', favorites);
        if (scheme)
            iface.set_value('color-scheme', scheme);
        else
            iface.reset('color-scheme');
        for (const [key, value] of saved) {
            if (value)
                settings.set_value(key, value);
            else
                settings.reset(key);
        }
        await restoreScale?.();
    }
}
