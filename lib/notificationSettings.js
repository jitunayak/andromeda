import Gio from 'gi://Gio';

export function openNotificationSettings() {
    try {
        Gio.Subprocess.new(['gnome-control-center', 'notifications'], Gio.SubprocessFlags.NONE);
    } catch (error) {
        console.error(`andromeda: unable to open notification settings: ${error.message}`);
    }
}
