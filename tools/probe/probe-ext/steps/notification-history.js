import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as NotificationDaemon from 'resource:///org/gnome/shell/ui/notificationDaemon.js';
import {allocatedBounds, featureReady, paintFrame, poll, shot, wait} from '../common.js';

const KEYS = ['notification-history-enabled', 'notification-history-excluded', 'notification-history-since'];

async function notificationHistory(ext, check) {
    let tray = await featureReady(ext, 'notifications');
    const feature = await featureReady(ext, 'notification-history');
    const settings = ext.stateObj._settings;
    let {menu} = tray._panel;
    const saved = KEYS.map(key => [key, settings.get_user_value(key)]);
    const file = Gio.File.new_for_path(`${GLib.get_user_data_dir()}/andromeda/notification-history.json`);
    const sources = [];
    const add = (source, title, body, id = null) => {
        const notification = new MessageTray.Notification({source, title, body, acknowledged: true});
        if (id) {
            notification.id = id;
            notification._serialized = new GLib.Variant('a{sv}', {category: new GLib.Variant('s', 'x-andromeda-phone-app:Reddit')});
        }
        source.addNotification(notification);
        return notification;
    };
    const buttons = actor => actor.get_children().flatMap(child => [...(child instanceof St.Button ? [child] : []), ...buttons(child)]);
    const rows = () => feature._panel._list.get_children().filter(child => child.has_style_class_name('quick-insert-history-row'));
    const named = name => buttons(feature._panel._sheet).find(button => button.accessible_name === name);
    const openHistory = async () => {
        menu.open({animate: false});
        await poll(() => menu.isOpen && menu.actor.mapped && tray._settled(), 4000);
        await paintFrame();
        tray._historyButton.emit('clicked', 1);
        await wait(300);
        await paintFrame();
    };
    try {
        for (const key of KEYS)
            settings.reset(key);
        menu.open({animate: false});
        await poll(() => menu.isOpen && menu.actor.mapped && tray._settled(), 4000);
        await paintFrame();
        const history = allocatedBounds(tray._historyButton);
        const dnd = allocatedBounds(tray._dndButton);
        check('notification-history: footer is History, then Do Not Disturb, without settings',
            history.right <= dnd.x && !tray._settingsButton.visible && Math.abs(history.width - dnd.width) <= 1, {history, dnd});
        await shot('notification-history-footer', global.stage, 0);
        menu.close({animate: false});

        const early = new MessageTray.Source({title: 'Early app', iconName: 'mail-unread-symbolic'});
        Main.messageTray.add(early);
        add(early, 'Before turning on', 'Not kept');
        // Longer than the delay before a save.
        await wait(1600);
        check('notification-history: keeps and stores nothing while off', !feature.entries.length && !feature._store &&
            !feature._sources.size && !file.query_exists(null));
        early.destroy(MessageTray.NotificationDestroyedReason.REPLACED);

        await openHistory();
        const panel = feature._panel;
        check('notification-history: off by default, and the panel offers to turn it on', panel.isOpen && !menu.isOpen &&
            !settings.get_boolean(KEYS[0]) && panel._turnOn?.mapped && !panel._field.visible && !file.query_exists(null));
        await shot('notification-history-intro', global.stage, 0);
        panel._turnOn.emit('clicked', 1);
        await wait(250);
        check('notification-history: turning it on shows the list', settings.get_boolean(KEYS[0]) && panel._field.visible && !panel._turnOn);

        const computer = new MessageTray.Source({title: 'Probe app', iconName: 'mail-unread-symbolic'});
        const phone = new NotificationDaemon.GtkNotificationDaemonAppSource('org.gnome.Andromeda.Phone', {emit_signal() {}});
        sources.push(computer, phone);
        for (const source of sources)
            Main.messageTray.add(source);
        const long = 'A long body that wraps over several lines so that the row has to grow. '.repeat(5);
        const first = add(computer, 'Backup finished', long);
        add(computer, 'Sign in', 'Your verification code is 482913');
        for (let i = 0; i < 12; i++)
            add(phone, `Post ${i}`, 'Something new', `probe|0|com.reddit.frontpage|${i}|null|10`);
        await poll(() => rows().length === 13, 3000);
        await paintFrame();
        const text = JSON.stringify(feature.entries);
        check('notification-history: keeps computer and phone notifications, not codes', rows().length === 13 &&
            !text.includes('482913') && text.includes('Backup finished'), {rows: rows().length});
        check('notification-history: phone rows open, rows with nothing to open do not react',
            rows().filter(row => row.reactive).length === 12);
        const adjustment = panel._scroll.vadjustment;
        // `width` can still be the unwrapped text's.
        const natural = panel._list.get_preferred_height(panel._list.allocation.get_width())[1];
        check('notification-history: wrapped rows keep their whole scroll range', Math.abs(adjustment.upper - natural) <= 2,
            {upper: adjustment.upper, natural});
        const sheet = allocatedBounds(panel._sheet);
        check('notification-history: controls stay inside the panel', buttons(panel._sheet).filter(button => button.mapped)
            .every(button => allocatedBounds(button).x >= sheet.x && allocatedBounds(button).right <= sheet.right));
        await shot('notification-history-list', global.stage, 0);
        const wrappedRow = rows().find(row => row.accessible_name.startsWith('Backup'));
        wrappedRow.grab_key_focus();
        await wait(300);
        await shot('notification-history-wrapped', global.stage, 0);

        panel._entry.grab_key_focus();
        panel._entry.set_text('backup');
        await poll(() => rows().length === 1, 2000);
        check('notification-history: search', rows().length === 1);
        panel._entry.set_text('');
        await poll(() => rows().length === 13, 2000);

        await poll(() => file.query_exists(null), 4000);
        const mode = file.query_exists(null) && file.query_info('unix::mode', Gio.FileQueryInfoFlags.NONE, null)
            .get_attribute_uint32('unix::mode') & 0o777;
        check('notification-history: the file is private', mode === 0o600, {mode});

        first.title = 'Backup failed';
        await poll(() => rows().some(row => row.accessible_name.startsWith('Backup failed')), 2000);
        check('notification-history: an update keeps one row', rows().length === 13 &&
            rows().some(row => row.accessible_name.startsWith('Backup failed')));

        panel.close();
        await poll(() => !panel._root, 2000);
        // Locked: nothing the lock screen hides is written down until it is unlocked.
        Main.sessionMode.pushMode('unlock-dialog');
        let whileLocked;
        try {
            await wait(300);
            // Even one the lock screen may show, beside one it hides.
            const shown = add(computer, 'Private while locked', 'Only after unlocking');
            shown.privacyScope = MessageTray.PrivacyScope.SYSTEM;
            await wait(1600);
            const [, bytes] = file.load_contents(null);
            whileLocked = JSON.stringify(feature.entries) + new TextDecoder().decode(bytes);
        } finally {
            Main.sessionMode.popMode('unlock-dialog');
        }
        // Unlocking builds a new tray.
        tray = await featureReady(ext, 'notifications');
        ({menu} = tray._panel);
        check('notification-history: a hidden notification is not recorded while locked', !whileLocked.includes('Private while locked'));
        check('notification-history: it is recorded after unlocking',
            await poll(() => feature.entries.some(entry => entry.title === 'Private while locked'), 3000));
        const passing = add(computer, 'Soon transient', 'Text');
        const kept = feature.entries.some(entry => entry.title === 'Soon transient');
        passing.isTransient = true;
        await wait(100);
        passing.isTransient = false;
        check('notification-history: one that stops being transient is recorded again',
            await poll(() => feature.entries.some(entry => entry.title === 'Soon transient'), 2000));
        passing.isTransient = true;
        check('notification-history: one that becomes transient is removed',
            kept && await poll(() => !feature.entries.some(entry => entry.title === 'Soon transient'), 2000));
        Main.messageTray._removeSource(computer);
        add(computer, 'App turned off', 'Text');
        check('notification-history: an app whose notifications are off is not recorded',
            !feature.entries.some(entry => entry.title === 'App turned off'));
        Main.messageTray._addSource(computer);
        add(computer, 'App turned on', 'Text');
        check('notification-history: nor is what it got meanwhile, once they are on again',
            feature.entries.some(entry => entry.title === 'App turned on') &&
            !feature.entries.some(entry => entry.title === 'App turned off'));

        // An update that is still queued must not survive Clear, and neither must a file that couldn't be changed.
        await wait(1600);
        const before = new TextDecoder().decode(file.load_contents(null)[1]);
        const changing = add(computer, 'Changing', 'Text');
        changing.body = 'Queued before clearing';
        feature.clear();
        await wait(200);
        check('notification-history: a queued update does not survive Clear', !feature.entries.length);
        check('notification-history: clearing deletes the file', await poll(() => !file.query_exists(null), 4000));
        feature.disable();
        await wait(300);
        GLib.file_set_contents(file.get_path(), before);
        feature.enable();
        const atStart = feature.entries.length;
        await wait(1600);
        check('notification-history: a file from before Clear never comes back', before.includes('Backup failed') && !atStart &&
            !feature.entries.length && !file.query_exists(null),
            {atStart, titles: feature.entries.map(entry => [entry.title, entry.body.slice(0, 30), entry.time - feature._since])});
        // Clear while the file is being read, then turned off at once.
        add(computer, 'Kept for a slow load', 'Text');
        await poll(() => file.query_exists(null), 4000);
        feature.disable();
        await wait(300);
        feature.enable();
        feature.clear();
        feature.disable();
        await wait(300);
        feature.enable();
        await wait(1600);
        check('notification-history: Clear during loading holds after a restart',
            !feature.entries.some(entry => entry.title === 'Kept for a slow load'));
        // What came while its app was turned off or left out stays out after signing in again, as does what was
        // cleared and then changed by its app. What was saved keeps its entry, and still follows updates.
        const lasting = new MessageTray.Source({title: 'Lasting app', iconName: 'mail-unread-symbolic'});
        sources.push(lasting);
        Main.messageTray.add(lasting);
        const wiped = add(lasting, 'Cleared', 'Text');
        feature.clear();
        wiped.iconName = 'mail-read-symbolic';
        const known = add(lasting, 'Saved before', 'Text');
        Main.messageTray._removeSource(lasting);
        add(lasting, 'While turned off', 'Text');
        Main.messageTray._addSource(lasting);
        settings.set_value(KEYS[1], new GLib.Variant('a{ss}', {'phone:com.reddit.frontpage': 'Reddit'}));
        const leftOut = add(phone, 'While left out', 'Something new', 'probe|0|com.reddit.frontpage|70|null|10');
        settings.reset(KEYS[1]);
        leftOut.notify('body');
        await wait(100);
        check('notification-history: what came while an app was left out stays out once it is kept again',
            !feature.entries.some(entry => entry.title === 'While left out'));
        await wait(1600);
        feature.disable();
        await wait(300);
        feature.enable();
        await wait(1600);
        const titles = () => feature.entries.map(entry => entry.title);
        check('notification-history: signing in again adds nothing that was turned off, left out or cleared',
            titles().join() === 'Saved before', titles());
        known.title = 'Saved and updated';
        check('notification-history: a saved one still follows updates',
            await poll(() => titles().join() === 'Saved and updated', 2000), titles());
        // Turned off and on in Settings while Andromeda is off.
        add(computer, 'Before off and on', 'Text');
        await poll(() => file.query_exists(null), 4000);
        feature.disable();
        await wait(300);
        settings.set_boolean(KEYS[0], false);
        settings.reset(KEYS[2]);
        settings.set_boolean(KEYS[0], true);
        feature.enable();
        await wait(1600);
        check('notification-history: off and on starts again', !feature.entries.some(entry => entry.title === 'Before off and on'));
        // A folder that is a link: nothing behind it is deleted.
        feature.disable();
        await wait(300);
        const folder = file.get_parent();
        const aside = Gio.File.new_for_path(`${folder.get_path()}-probe`);
        folder.move(aside, Gio.FileCopyFlags.NONE, null, null);
        folder.make_symbolic_link(aside.get_path(), null);
        const behind = aside.get_child('notification-history.json');
        GLib.file_set_contents(behind.get_path(), 'not ours');
        settings.set_boolean(KEYS[0], false);
        feature.enable();
        await wait(300);
        const untouched = behind.query_exists(null) && Boolean(feature._retryId);
        feature.disable();
        const retryGone = !feature._retryId;
        folder.delete(null);
        aside.move(folder, Gio.FileCopyFlags.NONE, null, null);
        file.delete(null);
        check('notification-history: a linked folder is left alone, and tried again later', untouched && retryGone);
        settings.set_boolean(KEYS[0], true);
        feature.enable();
        await wait(300);
        feature.clear();
        // What a restart does: everything in the tray is there before the recorder is.
        feature.disable();
        feature.enable();
        await wait(1600);
        check('notification-history: a restart does not bring cleared notifications back', !feature.entries.length,
            feature.entries.map(entry => entry.title));

        // A file it can't read is never written over.
        feature.disable();
        await wait(300);
        const damaged = '{"schema":1,"entries":[';
        GLib.file_set_contents(file.get_path(), damaged);
        feature.enable();
        await wait(300);
        const readBack = () => new TextDecoder().decode(file.load_contents(null)[1]);
        add(phone, 'After damage', 'Something new', 'probe|0|com.reddit.frontpage|50|null|10');
        await wait(1600);
        check('notification-history: a damaged file is left alone', feature.unreadable && readBack() === damaged);
        feature.clear();
        check('notification-history: clearing gives the damaged file up', await poll(() => !file.query_exists(null), 4000) && !feature.unreadable);
        for (let i = 0; i < 2; i++)
            add(phone, i ? `New ${'long title '.repeat(12)} https://www.example.com/a` : 'New', 'Something new', `probe|0|com.reddit.frontpage|6${i}|null|10`);
        await openHistory();
        await poll(() => rows().length === 2, 3000);
        check('notification-history: the panel works after a restart', rows().length === 2, {rows: rows().length});
        check('notification-history: a row says where its link goes, also when the title is cut off',
            rows().filter(row => row.accessible_name.includes('Opens example.com')).length === 1);
        await paintFrame();
        await shot('notification-history-link', global.stage, 0);

        const exclude = named("Don't keep notifications from Reddit");
        exclude.emit('clicked', 1);
        check('notification-history: leaving an app out asks first', rows().length === 2 && exclude.accessible_name === "Don't keep these?");
        exclude.emit('clicked', 1);
        await poll(() => rows().length === 0, 2000);
        add(phone, 'Another post', 'Something new', 'probe|0|com.reddit.frontpage|99|null|10');
        await wait(250);
        check('notification-history: a left out app is removed and stays out', rows().length === 0);

        feature._panel.close();
        check('notification-history: closing gives the keyboard back', await poll(() => !feature._panel._root && Main.modalCount === 0, 2000));
        settings.set_boolean(KEYS[0], false);
        check('notification-history: turning it off deletes the file', await poll(() => !file.query_exists(null), 4000));
        // Turned off or reset while Andromeda wasn't running.
        feature.disable();
        GLib.file_set_contents(file.get_path(), '{}');
        feature.enable();
        check('notification-history: a file from before it was turned off is deleted at the start',
            await poll(() => !file.query_exists(null), 4000));

        // The daemon's phone cards: a click with nowhere to go must not clear the phone.
        const phoneFeature = ext.stateObj._features.get('phone');
        if (phoneFeature) {
            const game = add(phone, 'Your turn', 'Play now', 'probe|0|com.example.game|1|null|10');
            await wait(100);
            game.activate();
            await wait(100);
            check('phone click: a card with nowhere to open stays', phone.notifications.includes(game));
            menu.open({animate: false});
            await wait(700);
            await shot('phone-open-on-phone', global.stage, 0);
        }
    } finally {
        feature._panel.close(false);
        menu.close({animate: false});
        for (const source of sources)
            source.destroy(MessageTray.NotificationDestroyedReason.REPLACED);
        for (const [key, value] of saved) {
            if (value)
                settings.set_value(key, value);
            else
                settings.reset(key);
        }
    }
}

export {notificationHistory};
