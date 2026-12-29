import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {EventEmitter} from 'resource:///org/gnome/shell/misc/signals.js';

import {addonSlot} from './slots.js';

export const focusAvailability = new EventEmitter();

export function focusFeature(extension = Main.extensionManager?.lookup('andromeda@kent')?.stateObj) {
    const feature = addonSlot(extension?._features, 'focus-mode');
    return feature?.enabled ? feature : null;
}
