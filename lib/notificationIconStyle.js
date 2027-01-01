// Notification app icons use the app's symbolic glyph on the accent circle while the
// notification switch is on, independently of desktop icon theming.
export const NOTIFICATION_COLOR_ICON_CLASS = 'andromeda-notification-color-icons';

export function tintedNotificationIcons(settings) {
    return settings.get_boolean('themed-icons-notifications');
}
