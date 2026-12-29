import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import {featureReady, poll, wait, withoutFeature} from '../common.js';

// Shell places a new card below the apps with an urgent one. That count follows every way an urgent card can go (spec 03,
// Rev 2026-12-29 b), also across lock and with the feature off.
async function notificationUrgentOrder(ext, check) {
    const {CRITICAL, NORMAL} = MessageTray.Urgency;
    const {DISMISSED, EXPIRED} = MessageTray.NotificationDestroyedReason;
    const view = (await featureReady(ext, 'notifications'))._view;
    const sources = new Set();
    const source = title => {
        const item = new MessageTray.Source({title, icon_name: 'mail-unread-symbolic'});
        sources.add(item);
        item.connect('destroy', () => sources.delete(item));
        Main.messageTray.add(item);
        return item;
    };
    const add = (item, title, urgency = NORMAL, params = {}) => {
        const notification = new MessageTray.Notification({source: item, title, body: 'Probe', acknowledged: true, urgency, ...params});
        item.addNotification(notification);
        return notification;
    };
    const groups = () => [...view._notificationSourceToGroup.values()].filter(group => group.hasUrgent).length;
    const order = () => view.messages.map(group => group.source?.title);
    const count = (name, expected) => check(`urgent order: ${name}`, view._nUrgent === expected && groups() === expected,
        {count: view._nUrgent, groups: groups(), expected});
    const first = async (name, title) => {
        await wait(600);
        check(`urgent order: ${name}`, order()[0] === title, order());
    };
    // With the feature off Shell keeps the count itself, so it has to be a plain value again.
    const plain = () => 'value' in Object.getOwnPropertyDescriptor(view, '_nUrgent');
    const banner = () => Main.messageTray._banner;
    try {
        count('no urgent card at the start', 0);
        const alert = source('Alert');
        const alerts = ['one', 'two', 'three'].map(title => add(alert, title, CRITICAL));
        count('three urgent cards of one app count once', 1);
        const second = source('Second alert');
        const other = add(second, 'other', CRITICAL);
        count('a second app adds one', 2);
        add(source('Plain'), 'plain');
        await wait(600);
        check('urgent order: a plain card goes below both', order().slice(0, 3).join() === 'Second alert,Alert,Plain', order());
        alerts.pop().destroy(DISMISSED);
        count('the app still has urgent cards', 2);
        for (const notification of alerts.splice(0))
            notification.destroy(DISMISSED);
        count('its last urgent card is gone', 1);

        other.urgency = NORMAL;
        count('a card that stops being urgent', 0);
        other.urgency = CRITICAL;
        count('a card that becomes urgent again', 1);
        other.set({title: 'updated', body: 'Updated'});
        count('an updated urgent card', 1);
        add(second, 'plain in the same app');
        other.destroy(EXPIRED);
        count('the app keeps a plain card', 0);
        add(source('Newest'), 'newest');
        await first('a new card goes on top once no urgent one is left', 'Newest');

        const held = source('Held');
        const gone = source('Gone while locked');
        add(held, 'held', CRITICAL);
        add(gone, 'gone', CRITICAL);
        Main.sessionMode.pushMode('unlock-dialog');
        try {
            check('urgent order: the lock turns the tray off', await poll(() => !ext.stateObj._features.get('notifications'), 5000));
            check('urgent order: Shell has its own count while locked', plain() && view._nUrgent === 2, {count: view._nUrgent});
            gone.destroy(EXPIRED);
        } finally {
            Main.sessionMode.popMode('unlock-dialog');
        }
        check('urgent order: the same list comes back', (await featureReady(ext, 'notifications'))._view === view);
        count('an app that left while locked is not counted', 1);

        await withoutFeature(ext, ['notifications'], async () => {
            check('urgent order: turning the tray off leaves the right count', await poll(plain, 5000) && view._nUrgent === 1,
                {count: view._nUrgent, groups: groups()});
            // Shell takes a changed urgency off its count, which must not go below zero.
            for (const notification of [...held.notifications])
                notification.urgency = NORMAL;
            check('urgent order: Shell counts down to zero from there', view._nUrgent === 0, {count: view._nUrgent});
        });
        await featureReady(ext, 'notifications');
        count('turning the tray back on', 0);

        const loud = source('Banner');
        add(loud, 'banner', CRITICAL, {acknowledged: false});
        check('urgent order: an urgent banner shows', await poll(() => banner()?.notification.source === loud &&
            Main.messageTray._notificationState === MessageTray.State.SHOWN, 5000));
        await withoutFeature(ext, ['notifications'], async () => {
            check('urgent order: turning the tray off under an urgent banner', await poll(plain, 5000) && view._nUrgent === 1,
                {count: view._nUrgent, groups: groups()});
        });
        await featureReady(ext, 'notifications');
        loud.destroy(EXPIRED);
        check('urgent order: the urgent banner leaves', await poll(() => !banner(), 5000));
        count('the urgent banner is gone', 0);
        add(source('Last'), 'last');
        await first('a new card goes on top at the end', 'Last');
    } finally {
        for (const item of [...sources])
            item.destroy(EXPIRED);
        await wait(600);
    }
}

export {notificationUrgentOrder};
