// No display, session bus or user settings: gjs -m tools/notification-icon-style-test.js
import {NOTIFICATION_COLOR_ICON_CLASS, tintedNotificationIcons} from '../lib/notificationIconStyle.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

const settings = value => ({get_boolean(key) {
    assert(key === 'themed-icons-notifications', `reads the notification key, not ${key}`);
    return value;
}});

assert(NOTIFICATION_COLOR_ICON_CLASS === 'andromeda-notification-color-icons', 'the color icon class name is stable');
assert(tintedNotificationIcons(settings(true)) === true, 'the notification switch alone turns tinted icons on');
assert(tintedNotificationIcons(settings(false)) === false, 'the notification switch alone turns tinted icons off');
