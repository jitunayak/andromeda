import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import {featureReady, log, poll, wait} from '../common.js';

// A press anywhere off the Phone Link panel closes it, whatever is under the pointer.
export async function phoneClickOff(ext, check) {
    const extension = ext.stateObj;
    const settings = extension._settings;
    const saved = ['phone-enabled', 'taskbar-always-show'].map(key => [key, settings.get_user_value(key)]);
    const seat = global.stage.context.get_backend().get_default_seat();
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const now = () => GLib.get_monotonic_time();
    const click = async (x, y, button = Clutter.BUTTON_PRIMARY) => {
        pointer.notify_absolute_motion(now(), x, y);
        await wait(80);
        pointer.notify_button(now(), button, Clutter.ButtonState.PRESSED);
        await wait(40);
        pointer.notify_button(now(), button, Clutter.ButtonState.RELEASED);
    };
    const center = actor => {
        const r = actor.get_transformed_extents();
        return [r.get_x() + r.get_width() / 2, r.get_y() + r.get_height() / 2];
    };
    const children = [];
    Main.overview.hide();
    try {
        settings.set_boolean('phone-enabled', true);
        settings.set_boolean('taskbar-always-show', true);
        const phone = await featureReady(ext, 'phone');
        const taskbar = await featureReady(ext, 'taskbar');
        const bar = () => taskbar._bars.find(item => item.monitorIndex === Main.layoutManager.primaryIndex);
        await poll(() => bar()?.addonButton?.button?.mapped && bar().addonButton.button.width > 0, 5000);
        const child = Gio.Subprocess.new(['gjs', '-m', `${ext.path}/tools/probe/taskbar-window.js`,
            'org.gnome.AndromedaPhoneClickOff'], Gio.SubprocessFlags.NONE);
        children.push(child);
        let window;
        check('phone click-off: window mapped', await poll(() => {
            window = global.display.list_all_windows().find(item => item.get_pid() === Number(child.get_identifier()));
            return window?.get_compositor_private()?.mapped;
        }, 10000));
        await wait(1000);
        const area = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
        window.move_frame(true, area.x + 60, area.y + 60);
        await wait(500);
        const frame = () => window.get_frame_rect();
        const targets = {
            desktop: () => [area.x + area.width - 40, area.y + 200],
            'window content': () => [frame().x + 180, frame().y + 180],
            'window title bar': () => [frame().x + 60, frame().y + 20],
            'bare taskbar': () => [bar().get_transformed_position()[0] + 5, center(bar())[1]],
            'top bar': () => [Main.layoutManager.primaryMonitor.width * 0.3, 10],
            launcher: () => center(bar().launcher),
            'app button': () => center([...bar()._allButtons()].find(button => button.mapped)),
            clock: () => center(Main.panel.statusArea.dateMenu),
            'quick settings': () => center(Main.panel.statusArea.quickSettings),
        };
        const pill = () => center(bar().addonButton.button);
        const open = async () => {
            await click(...pill());
            return poll(() => phone.panelOpen, 2000);
        };
        const calm = async () => {
            phone.close(false);
            taskbar.closeMenus();
            window.activate(global.get_current_time());
            await wait(700);
        };
        const modals = Main.modalCount;
        let opened = await open();
        await wait(500);
        await click(...pill());
        await wait(700);
        check('phone click-off: a second click on the pill closes it', opened && !phone.panelOpen && Main.modalCount === modals,
            {opened, open: phone.panelOpen, modals: Main.modalCount});
        opened = await open();
        await wait(500);
        await click(...pill(), Clutter.BUTTON_SECONDARY);
        await wait(700);
        check('phone click-off: a right click on the pill swaps it for the menu',
            opened && !phone.panelOpen && bar().addonButton.menu?.isOpen === true, {opened, open: phone.panelOpen});
        await calm();
        opened = await open();
        await wait(500);
        const [px, py] = phone._panel.actor.get_transformed_position();
        await click(px + 8, py + 40);
        await wait(300);
        check('phone click-off: a click inside keeps it open', opened && phone.panelOpen);
        await click(frame().x + 180, frame().y + 180);
        await wait(700);
        check('phone click-off: the window has the keyboard after the click', !phone.panelOpen &&
            global.stage.key_focus === null && global.display.focus_window === window,
            {focus: `${global.stage.key_focus}`, window: global.display.focus_window === window});
        await calm();
        for (const settle of [900, 60]) {
            for (const [name, point] of Object.entries(targets)) {
                try {
                    await click(...center(bar().addonButton.button));
                    const opened = await poll(() => phone.panelOpen, 2000);
                    await wait(settle);
                    const [x, y] = point();
                    const under = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
                    await click(x, y);
                    await wait(700);
                    const reached = {launcher: () => extension._features.get('app-drawer').isOpen,
                        clock: () => Main.panel.statusArea.dateMenu.menu.isOpen,
                        'quick settings': () => Main.panel.statusArea.quickSettings.menu.isOpen}[name]?.() ?? true;
                    check(`phone click-off: ${name} after ${settle} ms`, opened && reached && !phone.panelOpen && !phone._panel.actor.visible,
                        {opened, reached, open: phone.panelOpen, visible: phone._panel.actor.visible, x, y, under: `${under}`});
                } catch (error) {
                    log(`phone click-off: ${name}: ${error}`);
                }
                phone.close(false);
                Main.panel.closeCalendar();
                Main.panel.closeQuickSettings();
                extension._features.get('app-drawer')?.close(false);
                window.unminimize?.();
                window.activate(global.get_current_time());
                await wait(700);
            }
        }

        // Every other way out has to release the grab too.
        const free = () => !phone.panelOpen && Main.modalCount === modals &&
            global.stage.get_grab_actor() === null;
        const state = () => ({open: phone.panelOpen, modals: Main.modalCount, before: modals,
            grab: `${global.stage.get_grab_actor()}`});
        const opens = async name => {
            await calm();
            const held = await open() && Main.modalCount === modals + 1;
            check(`phone click-off: ${name}: opened with a grab`, held, state());
            await wait(500);
        };

        await opens('banner button');
        const source = new MessageTray.Source({title: 'Probe', iconName: 'dialog-warning-symbolic'});
        Main.messageTray.add(source);
        const notification = new MessageTray.Notification({source, title: 'Urgent', body: 'Probe',
            urgency: MessageTray.Urgency.CRITICAL});
        let pressed = 0;
        notification.addAction('Probe action', () => pressed++);
        source.addNotification(notification);
        const find = actor => actor.label === 'Probe action' && actor.mapped ? actor
            : actor.get_children().map(find).find(Boolean);
        let action;
        await poll(() => (action = Main.messageTray._banner && find(Main.messageTray._banner)), 5000);
        await wait(900);
        if (action)
            await click(...center(action));
        await wait(700);
        check('phone click-off: one click on an urgent banner button works it and closes the panel', pressed === 1 && free(),
            {pressed, found: Boolean(action), ...state()});
        // The action already destroyed the notification, and its empty source with it.
        if (!pressed)
            source.destroy();
        await wait(700);

        await opens('phone files');
        const {devices, _openUri: openUri} = phone;
        let atLaunch = null;
        const mounted = {id: 'probe', paired: true, connected: true, mountUri: 'file:///tmp'};
        phone.devices = {list: [mounted], mount: () => Promise.resolve('file:///tmp')};
        phone._openUri = () => { atLaunch = free(); };
        try {
            await phone.browseFiles('probe');
        } finally {
            phone.devices = devices;
            phone._openUri = openUri;
        }
        check('phone click-off: Phone files releases the grab before Files opens', atLaunch === true, state());

        await opens('file picker');
        const quickShare = extension._features.get('quick-share');
        let atPicker = null;
        extension._features.set('quick-share', {canSendToPhone: true, sendToPhone: () => { atPicker = free(); }});
        try {
            phone.sendFiles('probe');
        } finally {
            quickShare ? extension._features.set('quick-share', quickShare) : extension._features.delete('quick-share');
        }
        check('phone click-off: Send files releases the grab before the picker opens', atPicker === true, state());

        await opens('settings');
        const {openPreferences} = extension;
        let atSettings = null;
        extension.openPreferences = () => { atSettings = free(); };
        try {
            phone.openPreferences();
        } finally {
            extension.openPreferences = openPreferences;
            settings.reset('prefs-initial-page');
        }
        check('phone click-off: settings releases the grab first', atSettings === true, state());

        await opens('lock');
        Main.sessionMode.pushMode('unlock-dialog');
        await wait(700);
        check('phone click-off: locking releases the grab', free(), state());
        Main.sessionMode.popMode('unlock-dialog');
        await featureReady(ext, 'taskbar');
        await poll(() => bar()?.addonButton?.button?.mapped, 5000);
        await wait(700);

        await opens('disable');
        extension.disable();
        await wait(300);
        check('phone click-off: turning Andromeda off releases the grab', free(), state());
        extension.enable();
        const restarted = await featureReady(ext, 'phone');
        await featureReady(ext, 'taskbar');
        await wait(700);
        check('phone click-off: no grab after turning it on again', free() && !restarted.panelOpen, state());
    } finally {
        for (const child of children)
            child.force_exit();
        for (const [key, value] of saved)
            value ? settings.set_value(key, value) : settings.reset(key);
    }
}
