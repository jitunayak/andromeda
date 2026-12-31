import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {glassScreenReader} from './bannerGlass.js';

// The layout picker that drops down while a window is dragged is glass like other panels (spec 136 Rev 17).
export async function layoutPickerGlassProbe(ext, check, {poll, probeDesktop, probeScale, shot, wait}) {
    const {glassFor} = await import(`file://${ext.path}/lib/glassRegistration.js`);
    const {LayoutPicker, pickerGeometry} = await import(`file://${ext.path}/lib/layoutPicker.js`);
    const {_settings: settings, _features: features} = ext.stateObj;
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const background = new Gio.Settings({schema_id: 'org.gnome.desktop.background'});
    const keys = ['frosted-glass-enabled', 'liquid-glass-enabled'];
    const saved = keys.map(key => [key, settings.get_user_value(key)]);
    const scheme = iface.get_user_value('color-scheme');
    let restoreScale, screen = null, picker = null;
    try {
        await probeDesktop(ext, check, 'layout picker glass');
        restoreScale = await probeScale(check);
        const wallpaper = GLib.getenv('PROBE_LIQUID_WALLPAPER');
        if (wallpaper) {
            for (const key of ['picture-uri', 'picture-uri-dark'])
                background.set_string(key, Gio.File.new_for_path(wallpaper).get_uri());
            await wait(3000);
        }
        screen = await glassScreenReader(ext, {glassFor, poll});
        const show = async () => {
            const scale = features.get('window-tiling')?._scale() ?? 1;
            const monitor = Main.layoutManager.primaryMonitor;
            picker = new LayoutPicker(scale);
            Main.layoutManager.uiGroup.add_child(picker);
            picker.place(pickerGeometry(monitor, scale, Main.panel.height));
            picker.setState('shown');
            picker.select('left');
            await wait(700);
        };
        for (const dark of [true, false]) {
            iface.set_string('color-scheme', dark ? 'prefer-dark' : 'default');
            for (const mode of ['frosted', 'liquid', 'off']) {
                settings.set_boolean('frosted-glass-enabled', mode !== 'off');
                settings.set_boolean('liquid-glass-enabled', mode === 'liquid');
                await features.get('dynamic-color')?.whenIdle();
                await wait(1000);
                await show();
                const name = `${mode}, ${dark ? 'dark' : 'light'}`;
                const effect = glassFor(picker);
                if (mode === 'off') {
                    check(`layout picker glass: solid with glass ${name}`, !effect && picker.get_theme_node().get_background_color().alpha === 255);
                } else {
                    const alpha = picker._targets[1].target.get_theme_node().get_background_color().alpha;
                    check(`layout picker glass: filled and see-through, ${name}`, !!effect?._sources[0].filled && alpha > 0 && alpha < 255,
                        {filled: effect?._sources[0].filled, alpha});
                    if (effect) {
                        const result = await screen.compare(picker, picker, 180, 4);
                        check(`layout picker glass: on the screen after its fade, ${name}`, result.most <= 3, result);
                    }
                }
                await shot(`layout-picker-${mode}-${dark ? 'dark' : 'light'}`, picker, 40);
                picker.destroy();
                picker = null;
            }
        }
    } finally {
        picker?.destroy();
        screen?.destroy();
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
