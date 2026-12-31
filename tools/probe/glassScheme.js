import Gio from 'gi://Gio';

import {glassScreenReader} from './bannerGlass.js';

// The taskbar's glass takes its new tint on the screen when the style changes between light and dark (spec 136 Rev 15).
export async function glassSchemeProbe(ext, check, {featureReady, poll, probeDesktop, probeScale, wait}) {
    const {glassFor} = await import(`file://${ext.path}/lib/glassRegistration.js`);
    const {_settings: settings, _features: features} = ext.stateObj;
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const keys = ['frosted-glass-enabled', 'liquid-glass-enabled'];
    const saved = keys.map(key => [key, settings.get_user_value(key)]);
    const scheme = desktop.get_user_value('color-scheme');
    let restoreScale, screen = null;
    try {
        await probeDesktop(ext, check, 'glass scheme');
        restoreScale = await probeScale(check);
        const colors = await featureReady(ext, 'dynamic-color');
        screen = await glassScreenReader(ext, {glassFor, poll});
        settings.set_boolean('frosted-glass-enabled', true);
        for (const liquid of [false, true]) {
            settings.set_boolean('liquid-glass-enabled', liquid);
            for (const next of ['default', 'prefer-dark', 'default']) {
                const dark = next === 'prefer-dark';
                const name = `${liquid ? 'liquid' : 'frosted'} taskbar, ${dark ? 'dark' : 'light'}`;
                desktop.set_string('color-scheme', next);
                const bar = features.get('taskbar')._bars[0];
                const source = () => glassFor(bar._background)?._sources[0];
                const ready = await poll(() => colors._installedSet?.data.variant === (dark ? 'dark' : 'light') &&
                    source()?.filled && source().style.dark === dark, 15000, 20);
                check(`glass scheme: ${name} takes the new style`, ready,
                    {variant: colors._installedSet?.data.variant, filled: source()?.filled, style: source()?.style});
                if (!ready)
                    continue;
                await colors.whenIdle();
                await wait(1500); // The wallpaper fades to its other version behind the glass.
                const result = await screen.compare(bar._background, bar._surface, 260, 8);
                check(`glass scheme: ${name} shows the new tint on the screen`, result.most <= 3, result);
            }
        }
    } finally {
        screen?.destroy();
        for (const [key, value] of saved) {
            if (value)
                settings.set_value(key, value);
            else
                settings.reset(key);
        }
        if (scheme)
            desktop.set_value('color-scheme', scheme);
        else
            desktop.reset('color-scheme');
        await features.get('dynamic-color')?.whenIdle();
        await restoreScale?.();
    }
}
