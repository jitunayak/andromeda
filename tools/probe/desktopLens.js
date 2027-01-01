import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const APPS = ['org.gnome.Nautilus', 'org.gnome.Settings', 'org.gnome.TextEditor', 'org.gnome.Ptyxis'];

// Desktop icons are lenses on the blurred wallpaper with Liquid glass (spec 136 Rev 21).
// PROBE_LIQUID_WALLPAPER=<file> uses a wallpaper of your own.
export async function desktopLensProbe(ext, check, {featureReady, pixelAt, poll, probeDesktop, probeScale, shot, wait}) {
    const {glassStats} = await import(`file://${ext.path}/lib/glass.js`);
    const {glassFor} = await import(`file://${ext.path}/lib/glassRegistration.js`);
    const {_settings: settings} = ext.stateObj;
    const keys = ['desktop-icons-enabled', 'frosted-glass-enabled', 'liquid-glass-enabled', 'liquid-glass-strength', 'themed-icons',
        'app-icon-shape', 'app-icon-circles'];
    const saved = keys.map(key => [key, settings.get_user_value(key)]);
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const background = new Gio.Settings({schema_id: 'org.gnome.desktop.background'});
    const scheme = iface.get_user_value('color-scheme');
    const wallpapers = ['picture-uri', 'picture-uri-dark'].map(key => [key, background.get_user_value(key)]);
    let restoreScale, desktop, savedItems, child = null;
    try {
        await probeDesktop(ext, check, 'desktop lens');
        restoreScale = await probeScale(check);
        settings.set_boolean('desktop-icons-enabled', true);
        settings.set_boolean('app-icon-circles', true);
        settings.set_boolean('themed-icons', true);
        settings.set_string('app-icon-shape', 'circle');
        settings.set_boolean('frosted-glass-enabled', true);
        settings.set_boolean('liquid-glass-enabled', false);
        settings.set_int('liquid-glass-strength', 50);
        const file = GLib.getenv('PROBE_LIQUID_WALLPAPER');
        if (file) {
            for (const [key] of wallpapers)
                background.set_string(key, Gio.File.new_for_path(file).get_uri());
        }
        desktop = await featureReady(ext, 'desktop');
        await poll(() => desktop._ready && desktop._geometry(), 10000, 50);
        await wait(2500);
        savedItems = desktop._store.items;
        const ids = APPS.map(id => `${id}.desktop`).filter(id => desktop._appSystem.lookup_app(id));
        const items = [...ids.map((app, row) => ({type: 'app', app, anchor: 'start', col: 1, row})),
            {type: 'folder', name: 'Lenses', apps: ids.slice(0, 3), anchor: 'start', col: 2, row: 0},
            {type: 'place', uri: 'file:///', anchor: 'start', col: 2, row: 1}];
        desktop._store.items = items;
        // A place shows only once a scan has found it.
        await desktop._scan();
        desktop._render();
        const icons = () => items.map(item => desktop._actors.get(item)?._content._desktopIcon).filter(icon => icon?.mapped);
        const plates = () => icons().filter(icon => (icon._plate ?? icon).mapped);
        const lenses = () => icons().flatMap(icon => (icon._plateLayer ?? icon).get_effects().filter(effect => effect._lens));
        // glassStats.lenses also counts the taskbar's lenses, so this counts what the desktop's own effects draw.
        const counting = async run => {
            const counted = {drawn: 0};
            const own = lenses();
            for (const effect of own) {
                const lens = effect._lens;
                effect._lens = (...args) => {
                    const result = lens.call(effect, ...args);
                    counted.drawn += Number(!!result);
                    return result;
                };
            }
            try {
                return await run(counted);
            } finally {
                for (const effect of own)
                    delete effect._lens;
            }
        };
        const redraw = () => counting(async counted => {
            desktop._layer.queue_redraw();
            Main.uiGroup.queue_redraw();
            await wait(150);
            return counted.drawn;
        });
        check('desktop lens: all test icons are on the desktop', await poll(() => icons().length === items.length, 5000, 50),
            {icons: icons().length, items: items.length});
        check('desktop lens: nothing extra on Frosted glass', !lenses().length && !desktop._wallpaperGlass.get_children().length,
            {icons: icons().length, lenses: lenses().length});
        settings.set_boolean('liquid-glass-enabled', true);
        const glass = () => glassFor(desktop._wallpaperGlass);
        const ready = await poll(() => glass()?.lensBackdrop(), 5000, 50);
        check('desktop lens: the wallpaper is blurred once Liquid glass is on', !!ready);
        await wait(1000);
        for (const dark of [true, false]) {
            iface.set_string('color-scheme', dark ? 'prefer-dark' : 'default');
            await wait(3500);
            for (const themed of [true, false]) {
                settings.set_boolean('themed-icons', themed);
                await wait(900);
                const drawn = await redraw();
                const folderOnly = dark && !themed;
                const masks = folderOnly ? 'only the folder mask' : `every ${themed ? 'themed' : 'color'} mask`;
                check(`desktop lens: ${masks} is a lens, ${dark ? 'dark' : 'light'}`,
                    icons().length === items.length && (folderOnly ? drawn === 1 : drawn >= plates().length) &&
                    lenses().length === items.length &&
                    lenses().every(effect => !effect._failed), {drawn, masks: plates().length, lenses: lenses().length});
                await shot(`desktop-lens-${dark ? 'dark' : 'light'}-${themed ? 'themed' : 'color'}`, desktop._actors.get(items[0]), 260);
            }
            settings.set_boolean('themed-icons', true);
        }
        await wait(900);

        // A picture of the wallpaper is only made again when it changes, not when something moves over the desktop.
        const captured = glassStats.wallpapers;
        for (let i = 0; i < 10; i++)
            await redraw();
        check('desktop lens: redraws reuse the picture', glassStats.wallpapers === captured, {again: glassStats.wallpapers - captured});

        // The picture has no windows in it: Mutter leaves the wallpaper under one unpainted.
        const icon = desktop._actors.get(items[0])._content._desktopIcon;
        const [x, y] = icon.get_transformed_position();
        const [w] = icon.get_transformed_size();
        const at = [Math.round(x + w / 2), Math.round(y + 5)];
        const before = await pixelAt(...at);
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
        if (display)
            launcher.setenv('WAYLAND_DISPLAY', display, true);
        launcher.unsetenv('DISPLAY');
        launcher.setenv('GDK_BACKEND', 'wayland', true);
        child = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/taskbar-window.js`, 'org.gnome.AndromedaDesktopLens']);
        const find = () => global.display.list_all_windows().find(item => item.get_pid() === Number(child.get_identifier()));
        const mapped = await poll(() => find()?.get_compositor_private()?.mapped, 10000, 50);
        await wait(800);
        const window = find();
        window.maximize();
        await wait(1200);
        glass().redraw();
        await wait(400);
        const again = glassStats.wallpapers;
        window.minimize();
        await wait(1200);
        const after = await pixelAt(...at);
        check('desktop lens: made under a maximized window, it still shows the wallpaper', mapped && again > captured &&
            before.every((channel, i) => Math.abs(channel - after[i]) <= 2), {before, after, again: again - captured});
        child.force_exit();
        child = null;
        await wait(500);

        // The copy that fades as the overview opens has lenses too, so the masks don't turn solid first.
        const masks = plates().length;
        const cloned = await counting(async counted => {
            Main.overview.show();
            if (!await poll(() => desktop._overviewClone && !desktop._layer.visible, 2000, 5))
                return false;
            const hidden = counted.drawn; // From here on only the copy can draw them.
            return poll(() => counted.drawn >= hidden + masks, 2000, 5);
        });
        await poll(() => !Main.overview.animationInProgress, 5000, 50);
        Main.overview.hide();
        await poll(() => !Main.overview.visible, 5000, 50);
        check('desktop lens: lenses in the copy that fades with the overview', cloned);

        // There is no HDR screen here, so only the answer for one is faked.
        const renderer = glass()._renderer;
        renderer.colorsAllowed = () => false;
        glass().redraw();
        await wait(400);
        const plain = await redraw();
        delete renderer.colorsAllowed;
        glass().redraw();
        await wait(400);
        const lensesAgain = await redraw();
        check('desktop lens: plain masks on a screen glass cannot blend in', plain === 0 && lensesAgain >= plates().length,
            {plain, lensesAgain});

        settings.set_int('liquid-glass-strength', 0);
        await wait(300);
        check('desktop lens: plain masks at strength 0', await redraw() === 0);
        settings.set_int('liquid-glass-strength', 100);
        await wait(300);
        check('desktop lens: lenses at strength 100', await redraw() >= plates().length);
        await shot('desktop-lens-strong', desktop._actors.get(items[0]), 260);
        settings.set_boolean('liquid-glass-enabled', false);
        await wait(300);
        check('desktop lens: all gone with Liquid glass off', await redraw() === 0 && !lenses().length &&
            !desktop._wallpaperGlass.get_children().length);
    } finally {
        child?.force_exit();
        if (Main.overview.visible)
            Main.overview.hide();
        if (savedItems) {
            desktop._store.items = savedItems;
            desktop._render();
        }
        for (const [source, key, value] of [...wallpapers.map(([key, value]) => [background, key, value]),
            [iface, 'color-scheme', scheme], ...saved.map(([key, value]) => [settings, key, value])]) {
            if (value)
                source.set_value(key, value);
            else
                source.reset(key);
        }
        await restoreScale?.();
    }
}
