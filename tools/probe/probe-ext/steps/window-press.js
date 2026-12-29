import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {featureReady, poll, wait} from '../common.js';

// Mutter hands a press on a client window straight to the client, before any event filter, unless
// Shell holds a grab. Quick note takes no grab, so check that it still notices the press.
export async function windowPress(ext, check) {
    const seat = global.stage.context.get_backend().get_default_seat();
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const now = () => GLib.get_monotonic_time();
    const child = Gio.Subprocess.new(['gjs', '-m', `${ext.path}/tools/probe/taskbar-window.js`,
        'org.gnome.AndromedaWindowPress'], Gio.SubprocessFlags.NONE);
    const quickSettings = Main.panel.statusArea.quickSettings.menu;
    const {_quickNote: note} = await featureReady(ext, 'quick-settings');
    let window;
    try {
        check('window press: window mapped', await poll(() => (window = global.get_window_actors().find(actor => actor.mapped &&
            actor.meta_window.get_pid() === Number(child.get_identifier()))?.meta_window), 10000));
        const area = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
        window.move_to_monitor(Main.layoutManager.primaryIndex);
        window.move_frame(true, area.x + 40, area.y + 60);
        await wait(700);
        const frame = window.get_frame_rect();
        const press = async (x, y) => {
            pointer.notify_absolute_motion(now(), x, y);
            await wait(80);
            pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
            await wait(40);
            pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
            await wait(500);
        };
        for (const [name, x, y] of [['window', frame.x + 100, frame.y + 180],
            ['desktop', area.x + area.width / 2, area.y + area.height - 150]]) {
            quickSettings.open({animate: false});
            await wait(300);
            note.tile.emit('clicked', 1);
            const opened = await poll(() => note._open && note._card.opacity === 255 &&
                note.editor.entry.clutter_text.has_key_focus(), 3000);
            await wait(400);
            await press(x, y);
            check(`window press: a click on the ${name} closes Quick note`, opened && !note._open && !note._card.visible &&
                global.stage.get_key_focus() === null, {opened, open: note._open, focus: `${global.stage.get_key_focus()}`,
                window: global.display.focus_window === window});
            note.close(false);
        }
    } finally {
        note.close(false);
        child.force_exit();
    }
}
