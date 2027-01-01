import Gio from 'gi://Gio';
import GdkPixbuf from 'gi://GdkPixbuf';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {featureReady, log, paintFrame, poll, shellErrorsMatching, shellLogOffset, shot, wait} from '../common.js';

async function themedIcons(ext, check) {
    const {isLightShell, wantsLightClass} = await import(`file://${ext.path}/lib/shellStyle.js`);
    const settings = ext.stateObj._settings;
    const taskbar = ext.stateObj._features.get('taskbar');
    const desktop = ext.stateObj._features.get('desktop');
    const drawer = ext.stateObj._features.get('app-drawer');
    if (!taskbar || !desktop || !drawer) {
        log('themed-icons: SKIP desktop/taskbar/drawer unavailable');
        return;
    }
    const {IconPlate} = await import(`file://${ext.path}/lib/iconPlate.js`);
    const saved = new Map(['themed-icons', 'themed-icons-drawer', 'app-icon-circles', 'desktop-icons-enabled',
        'desktop-add-new-apps', 'dynamic-color-enabled', 'dynamic-color-apps']
        .map(key => [key, settings.get_value(key)]));
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const scheme = iface.get_value('color-scheme');
    const favorites = global.settings.get_strv('favorite-apps');
    await desktop.ready;
    const items = JSON.parse(JSON.stringify(desktop._store.items));
    const system = Shell.AppSystem.get_default();
    const stamp = GLib.get_monotonic_time();
    const directory = `${GLib.get_user_data_dir()}/applications`;
    GLib.mkdir_with_parents(directory, 0o755);
    const png = Gio.File.new_for_path(`${directory}/andromeda-themed-web-${stamp}.png`);
    const files = [png];
    const webId = `andromeda-themed-web-${stamp}.desktop`;
    const colorId = `andromeda-themed-color-${stamp}.desktop`;
    const packId = `andromeda-themed-pack-${stamp}.desktop`;
    const packRevision = Gio.File.new_for_path(`${GLib.get_user_data_dir()}/andromeda/themed-icons/999999`);
    const symbolicId = `andromeda-themed-symbolic-${stamp}.desktop`;
    const logOffset = shellLogOffset();
    const extras = [];
    let palette = null, seed = null;
    const isThemed = view => !!view?._glyph?.content && !!view._glyphResult?.mask &&
        !(view._glyph instanceof St.Icon) && view._icon.opacity === 0 &&
        view._plate.visible && view._plate.has_style_class_name('andromeda-themed-icon');
    const normal = view => !view._glyph && view._icon.opacity === (view._raster ? 0 : 255) &&
        !view._plate.has_style_class_name('andromeda-themed-icon') &&
        view._plate.visible === (settings.get_boolean('app-icon-circles') && view.kind !== 'full');
    const barView = id => taskbar._bars[Main.layoutManager.primaryIndex]?.buttons.get(id)?._iconPlate;
    const desktopView = id => {
        const item = desktop._store.items.find(value => value.type === 'app' && value.app === id);
        return desktop._actors.get(item)?._content.get_first_child();
    };
    try {
        settings.set_boolean('desktop-add-new-apps', false);
        settings.set_boolean('themed-icons', false);
        settings.set_boolean('themed-icons-drawer', false);
        settings.set_boolean('app-icon-circles', true);
        settings.set_boolean('desktop-icons-enabled', true);
        Main.overview.hide();
        drawer.close(false);
        const pixels = new Uint8Array(256 * 256 * 4);
        for (let y = 0; y < 256; y++) {
            for (let x = 0; x < 256; x++) {
                const logo = x >= 88 && x < 168 && y >= 48 && y < 208;
                pixels.set(logo ? [255, 255, 255, 255] : [37, 105, 175, 255], (y * 256 + x) * 4);
            }
        }
        GdkPixbuf.Pixbuf.new_from_bytes(new GLib.Bytes(pixels), GdkPixbuf.Colorspace.RGB,
            true, 8, 256, 256, 256 * 4).savev(png.get_path(), 'png', [], []);
        for (const [id, icon] of [[webId, png.get_path()], [colorId, png.get_path()], [packId, png.get_path()], [symbolicId, 'folder']]) {
            const file = Gio.File.new_for_path(`${directory}/${id}`);
            files.push(file);
            GLib.file_set_contents(file.get_path(), `[Desktop Entry]\nType=Application\n` +
                // NuPhyIO is on the reviewed list of web apps whose generated glyph reads well.
                `Name=${id === webId ? 'NuPhyIO' : `Themed icons probe ${id}`}\nExec=true\nIcon=${icon}\n` +
                ([symbolicId, packId].includes(id) ? '' : `StartupWMClass=crx_andromeda_probe_${id === webId ? 'web' : 'color'}\n`));
        }
        // GAppInfoMonitor reports new .desktop files about 5 s after they are written.
        check('themed-icons: fixture apps installed', await poll(() =>
            [webId, colorId, packId, symbolicId].every(id => system.lookup_app(id)), 15000));
        const symId = system.lookup_app('org.gnome.Nautilus.desktop') ? 'org.gnome.Nautilus.desktop' : symbolicId;
        const ids = [symId, webId];
        global.settings.set_strv('favorite-apps', ids);
        for (const id of ids)
            desktop.addApp(id);
        check('themed-icons: taskbar and desktop app views ready', await poll(() =>
            ids.every(id => barView(id) && desktopView(id)), 5000));
        const original = ids.flatMap(id => [barView(id), desktopView(id)]);
        const colorIcons = original.map(view => view._icon);
        // As if downloaded earlier: turning the setting on loads it from disk, with or without a network.
        packRevision.make_directory_with_parents(null);
        GLib.file_set_contents(packRevision.get_child('pack-probe.svg').get_path(),
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path d="M2 2h12v12h-12z" /></svg>');
        GLib.file_set_contents(packRevision.get_child('map.json').get_path(), JSON.stringify({format: 1, revision: 999999,
            apps: {[packId.replace(/\.desktop$/, '')]: 'pack-probe'}, web: {}, solid: ['pack-probe']}));
        settings.set_boolean('themed-icons', true);
        check('themed-icons: existing desktop and taskbar apps themed', await poll(() =>
            original.every(isThemed), 5000));
        check('themed-icons: symbolic theme alpha and generated web-app ink both use mask textures',
            !!barView(symId)._glyphResult?.name && !!desktopView(symId)._glyphResult?.name &&
            original.every(view => !!view._glyphResult?.mask &&
                view._glyphResult.outlined === (view._glyphResult.solidShare > 0.55 && view._glyphResult.hollow >= 0.12)));
        check('themed-icons: solid web-app fixture is outlined with a hollow center',
            [barView(webId), desktopView(webId)].every(view => {
                const {mask, size, outlined} = view._glyphResult;
                return outlined && mask[Math.floor(size / 2) * size + Math.floor(size / 2)] === 0;
            }));
        const colorView = new IconPlate(system.lookup_app(colorId), 48, {themable: true});
        Main.uiGroup.add_child(colorView);
        extras.push(colorView);
        check('themed-icons: an app without a reviewed glyph shows its color icon on the themed disc', await poll(() =>
            !colorView._glyph && !colorView._glyphResult && colorView._plate.visible &&
            colorView._plate.has_style_class_name('andromeda-themed-icon') &&
            colorView._icon.opacity === (colorView._raster ? 0 : 255), 5000));
        const packView = new IconPlate(system.lookup_app(packId), 48, {themable: true});
        Main.uiGroup.add_child(packView);
        extras.push(packView);
        check('themed-icons: a glyph from the downloaded pack is drawn solid', await poll(() => isThemed(packView) &&
            packView._glyphResult.name === 'pack/pack-probe' && !packView._glyphResult.outlined, 5000));
        drawer._queueRefresh();
        check('themed-icons: drawer has the same apps', await poll(() =>
            ids.every(id => drawer._appButtons.get(id)?._iconPlate), 5000));
        const drawerViews = ids.map(id => drawer._appButtons.get(id)._iconPlate);
        await poll(() => false, 1000);
        check('themed-icons: drawer apps keep normal plates', drawerViews.every(normal));
        check('themed-icons: glyph actors use 0.60 of the disc diameter', original.every(view =>
            Math.abs(view._glyph.width - view._diameter * 0.60 * view._themeContext.scale_factor) < 0.01 &&
            Math.abs(view._glyph.height - view._glyph.width) < 0.01));
        const shortcut = new IconPlate(new Gio.FileIcon({file: png}), 48, {themable: true});
        Main.uiGroup.add_child(shortcut);
        extras.push(shortcut);
        check('themed-icons: file icons do not opt in', !shortcut._themable && normal(shortcut));
        const laptop = Gio.File.new_for_path(`${ext.path}/icons/andromeda-laptop.svg`);
        const laptopView = new IconPlate(new Gio.FileIcon({file: laptop}), 48, {themable: true, allowThemedGicon: true});
        Main.uiGroup.add_child(laptopView);
        extras.push(laptopView);
        check('themed-icons: My Computer uses the drawn laptop glyph', await poll(() =>
            laptopView._glyphResult?.name === 'andromeda-laptop-symbolic', 5000));
        const drag = taskbar._bars[Main.layoutManager.primaryIndex].buttons.get(webId).getDragActor();
        Main.uiGroup.add_child(drag);
        extras.push(drag);
        check('themed-icons: app drag opts in', await poll(() => isThemed(drag), 5000));
        const drawerDrag = drawer._appButtons.get(webId).getDragActor();
        Main.uiGroup.add_child(drawerDrag);
        extras.push(drawerDrag);
        await poll(() => false, 500);
        check('themed-icons: drawer drag keeps a normal plate', normal(drawerDrag));
        settings.set_boolean('themed-icons-drawer', true);
        // The closed drawer is off the stage: its icons get their glyph color when they map.
        check('themed-icons: the app drawer switch themes a dragged drawer app', await poll(() => isThemed(drawerDrag), 5000));
        await poll(() => drawerViews.every(view => view._glyphResult?.mask), 5000);
        drawer.open(null, Main.layoutManager.primaryIndex);
        const shown = [...drawer._appButtons.values()].map(button => button._iconPlate).filter(view => view.mapped && view._glyphResult?.mask);
        check('themed-icons: drawer apps are themed as soon as the drawer opens', shown.length > 0 && shown.every(isThemed), shown.length);
        await poll(() => drawer.isOpen && !drawer.isAnimating, 4000);
        await wait(500);
        await shot('themed-icons-drawer-switch', drawer._panel, 0);
        check('themed-icons: the open drawer is themed', drawerViews.filter(view => view.mapped).every(isThemed));
        settings.set_boolean('themed-icons-drawer', false);
        check('themed-icons: the app drawer switch off restores only the drawer',
            [...drawerViews, drawerDrag].every(normal) && original.every(isThemed));
        drawer.close(false);
        settings.set_boolean('dynamic-color-enabled', false);
        await featureReady(ext);
        // 46: with dynamic color off the shell follows Main.getStyleVariant(), which is dark for
        // 'default' (the session inherits prefer-dark); only prefer-light is light.
        for (const mode of ['default', 'prefer-light', 'prefer-dark']) {
            iface.set_string('color-scheme', mode);
            const expected = mode === 'prefer-light' ? [[216, 226, 255], [43, 70, 120]] : [[40, 49, 65], [173, 198, 255]];
            check(`themed-icons: ${mode} static fallback colors`, await poll(() => {
                // drawerDrag keeps a normal plate (checked above): it has no themed glyph.
                return [...original, drag]
                    .every(view => {
                        if (!view._plate.content || !view._glyph)
                            return false;
                        const [found, disc] = view._plate.get_theme_node().lookup_color('-andromeda-plate-color', false);
                        const ink = view._glyph.get_theme_node().get_foreground_color();
                        return found && [disc, ink].every((color, i) => [color.red, color.green, color.blue]
                            .every((value, channel) => value === expected[i][channel])) &&
                            view._glyphColor === `${expected[1].join(',')},255`;
                    });
            }));
        }
        settings.set_boolean('dynamic-color-apps', false);
        settings.set_boolean('dynamic-color-enabled', true);
        await featureReady(ext, 'dynamic-color');
        palette = ext.stateObj._features.get('dynamic-color');
        await palette.whenIdle();
        seed = palette._seed;
        const generated = barView(webId);
        for (const mode of ['default', 'prefer-dark']) {
            iface.set_string('color-scheme', mode);
            await palette.whenIdle();
            await paintFrame();
            check(`themed-icons: ${mode} scheme reaches detached app drag`,
                [drag, ...original].every(view =>
                    isLightShell() === (mode === 'default') &&
                    view.has_style_class_name('andromeda-themed-icons-light') === wantsLightClass()));
            await shot(`themed-icons-${mode}-taskbar`, barView(webId), 0);
            await shot(`themed-icons-${mode}-desktop`, desktopView(webId), 0);
            await shot(`themed-icons-${mode}-drawer`, drawer._appButtons.get(webId)._iconPlate, 0);
        }
        const textures = original.map(view => ({view, glyph: view._glyph, mask: view._glyphResult.mask,
            color: view._glyphColor, content: view._glyph.content}));
        // Capture the generated mask here: the dynamic color and scheme changes above may legitimately
        // regenerate the web app glyph (it failed at 1.667 since 11-30); only the palette change must keep it.
        const mask = generated._glyphResult.mask;
        palette._seed = seed === 0xff0000ff ? 0xffff0000 : 0xff0000ff;
        palette._queueApply();
        await palette.whenIdle();
        check('themed-icons: palette recolors symbolic and generated textures without rebuilding masks or actors',
            await poll(() => textures.every(({view, glyph, color, content}) =>
                view._glyphColor !== color && glyph.content !== content)) &&
            textures.every(({view, glyph, mask: savedMask}) => view._glyph === glyph && view._glyphResult.mask === savedMask) &&
            generated._glyphResult.mask === mask);
        for (const key of ['app-icon-circles', 'themed-icons']) {
            settings.set_boolean(key, false);
            check(`themed-icons: ${key} off restores immediately`, original.every(normal) && normal(colorView) && normal(drag) && normal(drawerDrag) &&
                original.every((view, i) => view._icon === colorIcons[i]));
            settings.set_boolean(key, true);
            check(`themed-icons: ${key} on restores themed glyphs`, await poll(() => original.every(isThemed)));
        }
        const doomed = new IconPlate(system.lookup_app(webId), 41, {themable: true});
        Main.uiGroup.add_child(doomed);
        doomed.destroy(); // Unique physical size: cancel a request before its lookup idle.
        settings.set_boolean('themed-icons', false);
        settings.set_boolean('themed-icons', true);
        await wait(200);
        check('themed-icons: destroy cancels pending glyph work', doomed._destroyed &&
            !doomed._glyphKey && !doomed._glyphColorIdle && !doomed._rasterRequest);
        check('themed-icons: live views survive repeated toggles', await poll(() => original.every(isThemed)));
    } finally {
        drawer.close(false);
        settings.set_boolean('themed-icons', false);
        for (const actor of extras)
            actor.destroy();
        if (palette && seed !== null) {
            palette._seed = seed;
            palette._queueApply();
            await palette.whenIdle();
        }
        global.settings.set_strv('favorite-apps', favorites);
        desktop._store.items = items;
        desktop._store.changed();
        desktop._queueRender();
        for (const file of ['map.json', 'pack-probe.svg'].map(name => packRevision.get_child(name)).concat(packRevision)) {
            if (file.query_exists(null))
                file.delete(null);
        }
        for (const file of files) {
            if (file.query_exists(null))
                file.delete(null);
        }
        iface.set_value('color-scheme', scheme);
        for (const [key, value] of saved)
            settings.set_value(key, value);
        await featureReady(ext);
        await ext.stateObj._features.get('dynamic-color')?.whenIdle();
        await wait(200);
    }
    const diagnostics = shellErrorsMatching(logOffset, /CRITICAL|JS ERROR|Can't update stage views/);
    check('themed-icons: no criticals or allocation warnings', !diagnostics.length, diagnostics);
}

export {themedIcons};
