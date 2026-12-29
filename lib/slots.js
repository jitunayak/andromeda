import Gio from 'gi://Gio';

// Where addons plug into the core, and the only core file that names them. The core asks for a slot, never for an addon by name,
// and gets null when the addon is off or this edition doesn't include it.
const FEATURE_SLOTS = {
    'desktop-icons': 'desktop',
    'dictation': 'rambler',
    'display-awake': 'keep-display-on',
    'focus-mode': 'focus',
    'fullscreen': 'fullscreen-front',
    'monitor-brightness': 'ddc-brightness',
    'notification-history': 'notification-history',
    'notification-sections': 'phone',
    'pixel-shift': 'burn-in-shift',
    'sign-in-screen': 'login-screen',
    'taskbar-button': 'phone',
    'tiling': 'window-tiling',
    'uninstall': 'app-uninstall',
};

// The enabled feature that fills a slot.
export function addonSlot(features, name) {
    const feature = FEATURE_SLOTS[name];
    if (!feature)
        throw new Error(`Unknown slot: ${name}`);
    return features?.get(feature) ?? null;
}

// Waits for an addon that was just turned on. Rejects when it can't start here.
export function addonReady(extension, name) {
    return extension.featureReady(FEATURE_SLOTS[name]);
}

// Addon code the core uses directly.
const MODULES = {
    'battery-care': 'addons/system-care/batteryCare.js',
    'desk-ai': 'addons/desk-ai/deskAi.js',
    'dictation': 'addons/dictation/rambler.js',
    'dictation-intro': 'addons/dictation/dictationIntro.js',
    'drawer-extras': 'addons/drawer-extras/drawerExtras.js',
    'drawer-translate': 'addons/drawer-translate/drawerTranslate.js',
};
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();

// The addon's module, or the stand-in when this edition doesn't include it or it's broken.
// Callers wait for it at the top of their file, so it must never import its way back to
// them (tools/check-components.py).
export async function addonModule(name, standIn = null) {
    const path = MODULES[name];
    if (!path)
        throw new Error(`Unknown addon module: ${name}`);
    if (!root.resolve_relative_path(path).query_exists(null))
        return standIn;
    try {
        return await import(`../${path}`);
    } catch (error) {
        logError(error, `Andromeda addon ${name} didn't load`);
        return standIn;
    }
}
