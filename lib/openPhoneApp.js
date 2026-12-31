import Gio from 'gi://Gio';
import Shell from 'gi://Shell';

import {phoneAppTarget} from './phoneApps.js';

export function findPhoneApp(packageName) {
    const installed = Shell.AppSystem.get_default().get_installed()
        .filter(info => info.should_show())
        .map(info => ({id: info.get_id(), name: info.get_display_name()}));
    return phoneAppTarget(packageName, installed);
}

// Resolves to whether something opened it. Web addresses only.
export function openUri(uri) {
    if (!/^https?:\/\//i.test(uri))
        return Promise.resolve(false);
    return new Promise((resolve, reject) => {
        Gio.AppInfo.launch_default_for_uri_async(uri, global.create_app_launch_context(0, -1), null, (_source, result) => {
            try {
                resolve(Gio.AppInfo.launch_default_for_uri_finish(result));
            } catch (error) {
                reject(error);
            }
        });
    }).catch(() => {
        // The error text contains the address.
        console.warn('andromeda: could not open a link from the phone');
        return false;
    });
}

// Null when it isn't installed. Shell doesn't tell whether starting it worked.
export function activateApp(desktopId) {
    const app = Shell.AppSystem.get_default().lookup_app(desktopId);
    app?.activate();
    return app;
}
