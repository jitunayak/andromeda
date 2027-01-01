import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import {UnlockDialog} from 'resource:///org/gnome/shell/ui/unlockDialog.js';

// Liquid glass on the taskbar, in the overview and on the lock screen.
// PROBE_LIQUID_WALLPAPER=<file> shows a wallpaper of your own in the screenshots.
export async function liquidOverviewProbe(ext, check, {featureReady, pixelAt, poll, probeDesktop, probeScale, shot, wait}) {
    const {_settings: settings, _features: features} = ext.stateObj;
    const keys = ['frosted-glass-enabled', 'liquid-glass-enabled', 'liquid-glass-strength', 'taskbar-position', 'desks-enabled'];
    const saved = keys.map(key => [key, settings.get_user_value(key)]);
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const background = new Gio.Settings({schema_id: 'org.gnome.desktop.background'});
    const wallpaper = GLib.getenv('PROBE_LIQUID_WALLPAPER');
    // A reset would show the installed default, which can be a day and night wallpaper that Dark theme follows.
    const wallpapers = ['picture-uri', 'picture-uri-dark'].map(key => [key, background.get_user_value(key)]);
    const restoreWallpapers = () => {
        for (const [key, value] of wallpapers) {
            if (value)
                background.set_value(key, value);
            else
                background.reset(key);
        }
    };
    let restoreScale, dialog, source;
    const pointer = global.stage.get_context().get_backend().get_default_seat()
        .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const {glassFor} = await import(`file://${ext.path}/lib/glassRegistration.js`);
    // How much brighter the taskbar's first row is than the glass a little further in, near an empty corner.
    const rim = async () => {
        const {x, y, height} = Main.layoutManager.primaryMonitor;
        const surface = features.get('taskbar').getBarActor(Main.layoutManager.primaryIndex)._surface;
        const [left, top] = surface.get_transformed_position();
        const side = surface.width < surface.height;
        const outer = side ? [Math.floor(left > x ? left : left + surface.width - 1), y + height - 60] : [x + 60, Math.floor(top)];
        const step = side && left <= x ? -5 : 5;
        const inner = side ? [outer[0] + step, outer[1]] : [outer[0], outer[1] + step];
        const b = await pixelAt(...inner);
        const brighter = async dx => {
            const a = await pixelAt(outer[0] + dx, outer[1]);
            return {rise: Math.round(a.reduce((sum, value, i) => sum + value - b[i], 0) / 3), a, b};
        };
        // At a fractional scale the 1 px line can start in the pixel before.
        const rows = [await brighter(0), ...side ? [await brighter(Math.sign(step))] : []];
        return rows.reduce((best, row) => row.rise > best.rise ? row : best);
    };
    // Without the highlight the bar has the faint line: white 13% in dark style, black 11% in light (spec 136 Rev 33).
    const isFaint = ({rise, b}, dark) => {
        const inside = b.reduce((sum, value) => sum + value, 0) / 3;
        // At a fractional scale the sampled row can be the line's second, which it covers only in part.
        const share = rise / (dark ? 0.13 * (255 - inside) : -0.11 * inside);
        return share > 0.45 && share < 1.25;
    };
    try {
        await probeDesktop(ext, check, 'liquid overview');
        restoreScale = await probeScale(check);
        if (wallpaper) {
            const uri = Gio.File.new_for_path(wallpaper).get_uri();
            background.set_string('picture-uri', uri);
            background.set_string('picture-uri-dark', uri);
            await wait(3000);
        }
        settings.set_boolean('frosted-glass-enabled', true);
        for (const liquid of [false, true]) {
            settings.set_boolean('liquid-glass-enabled', liquid);
            const style = liquid ? 'liquid' : 'frosted';
            for (const scheme of ['prefer-dark', 'default']) {
                iface.set_string('color-scheme', scheme);
                await wait(1500);
                await features.get('dynamic-color')?.whenIdle();
                await shot(`${style}-desktop-${scheme}`, global.stage, 0);
                const line = await rim();
                check(`liquid overview: ${style} ${scheme} taskbar rim`, liquid ? line.rise > 14 : isFaint(line, scheme === 'prefer-dark'), line);
                Main.overview.show();
                check(`liquid overview: ${style} ${scheme} opens`, await poll(() => Main.overview.visible &&
                    !Main.overview.animationInProgress, 8000, 20));
                await wait(700);
                const cards = [...features.get('desks')?._overview?._cards?.values() ?? []];
                const effect = glassFor(Main.overview._overview);
                check(`liquid overview: ${style} ${scheme} desks`, liquid ? effect?._last?.valid && !effect._failed &&
                    effect._sources.length > 1 && effect._sources.every(item => item.filled) : !effect,
                {cards: cards.length, sources: effect?._sources.map(item => item.filled), failed: effect?._failed, last: !!effect?._last});
                await shot(`${style}-overview-${scheme}`, global.stage, 0);
                // The round New desk button is only live beside the last desk, so look at both buttons from there.
                const manager = global.workspace_manager;
                const first = manager.get_active_workspace();
                manager.get_workspace_by_index(manager.n_workspaces - 1).activate(global.get_current_time());
                const ui = features.get('desks')._overview;
                const roundButton = () => [...ui._cards.values()].map(({chrome}) => chrome.add).find(button => button.reactive);
                check(`liquid overview: ${style} ${scheme} round New desk button`, await poll(roundButton, 8000, 20));
                for (const [name, button] of [['pill', ui._thumbnailAdds.get(Main.overview._overview.controls._thumbnailsBox)],
                    ['round', roundButton()]]) {
                    const fill = () => button.get_theme_node().get_background_color();
                    const rest = fill();
                    const {origin, size} = button.get_transformed_extents();
                    pointer.notify_absolute_motion(GLib.get_monotonic_time(), origin.x + size.width / 2, origin.y + size.height / 2);
                    const hovered = await poll(() => button.hover, 3000, 20);
                    await wait(200);
                    check(`liquid overview: ${style} ${scheme} ${name} New desk button lights up`, hovered && !fill().equal(rest) &&
                        (liquid ? rest.alpha < 160 : rest.alpha === 255), {hovered, rest: rest.to_string(), lit: fill().to_string()});
                    await shot(`${style}-overview-hover-${name}-${scheme}`, global.stage, 0);
                }
                const {x, y, height} = Main.layoutManager.primaryMonitor;
                pointer.notify_absolute_motion(GLib.get_monotonic_time(), x + 5, y + height / 2);
                first.activate(global.get_current_time());
                await wait(700);
                // Held partway, the desks are larger and the wallpaper behind them is only partly blurred.
                const progress = Main.overview._overview.controls._stateAdjustment;
                progress.gestureInProgress = true;
                progress.value = 0.6;
                await wait(300);
                await shot(`${style}-overview-partway-${scheme}`, global.stage, 0);
                progress.value = 1;
                progress.gestureInProgress = false;
                await wait(300);
                Main.overview.hide();
                await poll(() => !Main.overview.visible, 8000, 20);
                await wait(300);

                dialog = new UnlockDialog(Main.uiGroup);
                dialog.add_constraint(new Clutter.BindConstraint({source: Main.uiGroup, coordinate: Clutter.BindCoordinate.ALL}));
                dialog.open();
                source = new MessageTray.Source({title: 'Messages', icon_name: 'mail-unread-symbolic'});
                // Instance-only policy: never write the session's notification settings.
                Object.defineProperties(source.policy, {showInLockScreen: {get: () => true}, detailsInLockScreen: {get: () => true}});
                source.addNotification(new MessageTray.Notification({source, title: 'Trail guide', body: 'Meet at the north gate at nine',
                    acknowledged: false, privacyScope: MessageTray.PrivacyScope.USER, urgency: MessageTray.Urgency.LOW}));
                dialog._notificationsBox._sourceAdded(null, source, true);
                dialog._notificationsBox._updateVisibility();
                await wait(1500);
                await shot(`${style}-lock-${scheme}`, global.stage, 0);
                dialog._showPrompt();
                await wait(1500);
                await shot(`${style}-password-${scheme}`, global.stage, 0);
                source.destroy();
                dialog.destroy();
                source = dialog = null;
                await wait(500);
            }
        }
        // Turning it off in the open overview gives the desks their own color back.
        Main.overview.show();
        const effect = () => glassFor(Main.overview._overview);
        check('liquid overview: glass before switching off', await poll(() => !Main.overview.animationInProgress && effect()?._last?.valid, 8000, 20));
        // Only repaints of the whole monitor blur the wallpaper again, so a new wallpaper has to be one.
        const card = effect()._sources.map(({actor}) => actor.get_transformed_extents())
            .reduce((largest, rect) => rect.size.width > largest.size.width ? rect : largest);
        const spots = [[0.02, 0.1], [0.02, 0.5], [0.02, 0.9], [0.98, 0.1], [0.98, 0.5], [0.98, 0.9]].map(([dx, dy]) =>
            [Math.round(card.origin.x + card.size.width * dx), Math.round(card.origin.y + card.size.height * dy)])
            .filter(([x, y]) => x > 0 && y > 0 && x < global.stage.width && y < global.stage.height);
        const colors = async () => {
            const result = [];
            for (const spot of spots)
                result.push(await pixelAt(...spot));
            return result;
        };
        const apart = (a, b) => Math.max(...a.flatMap((color, i) => color.map((value, j) => Math.abs(value - b[i][j]))));
        const old = await colors();
        for (const key of ['picture-uri', 'picture-uri-dark'])
            background.set_string(key, Gio.File.new_for_path(`${ext.path}/data/screen-saver/drift.jpg`).get_uri());
        await wait(4000);
        const kept = await colors();
        effect().invalidate();
        await wait(500);
        const fresh = await colors();
        check('liquid overview: a new wallpaper shows through the open desks', spots.length > 1 && apart(old, fresh) > 20 &&
            apart(kept, fresh) <= 3, {spots, old, kept, fresh});
        if (wallpaper) {
            for (const [key] of wallpapers)
                background.set_string(key, Gio.File.new_for_path(wallpaper).get_uri());
        } else {
            restoreWallpapers();
        }
        await wait(4000);
        const desks = effect()._sources.map(({actor}) => actor);
        settings.set_boolean('liquid-glass-enabled', false);
        await wait(300);
        check('liquid overview: switching off in the overview', !effect() && desks.length > 1 &&
            desks.every(actor => !actor.has_style_class_name('andromeda-glass') && actor.get_theme_node().get_background_color().alpha > 0));
        settings.set_boolean('liquid-glass-enabled', true);
        check('liquid overview: switching on in the overview', await poll(() => effect()?._last?.valid, 8000, 20));
        Main.overview.hide();
        await poll(() => !Main.overview.visible, 8000, 20);
        // Desks can start again while glass is on.
        settings.set_boolean('desks-enabled', false);
        await wait(500);
        settings.set_boolean('desks-enabled', true);
        await featureReady(ext, 'desks');
        Main.overview.show();
        check('liquid overview: desks are glass after Desks was off', await poll(() => !Main.overview.animationInProgress &&
            effect()?._last?.valid && effect()._sources.length > 1, 8000, 20));
        Main.overview.hide();
        await poll(() => !Main.overview.visible, 8000, 20);
        settings.set_int('liquid-glass-strength', 0);
        await wait(500);
        const none = await rim();
        check('liquid overview: strength 0 has the faint taskbar rim of Frosted glass', isFaint(none, false), none);
        settings.set_int('liquid-glass-strength', 50);
        for (const side of ['left', 'right']) {
            settings.set_string('taskbar-position', side);
            await wait(2500);
            const line = await rim();
            await shot(`liquid-${side}`, global.stage, 0);
            // The light comes mostly from above, so an upright rim is dimmer than the bottom bar's.
            check(`liquid overview: ${side} taskbar rim`, line.rise > 7, line);
        }
    } finally {
        source?.destroy();
        dialog?.destroy();
        Main.overview.hide();
        for (const [key, value] of saved) {
            if (value)
                settings.set_value(key, value);
            else
                settings.reset(key);
        }
        iface.reset('color-scheme');
        restoreWallpapers();
        await restoreScale?.();
    }
}
