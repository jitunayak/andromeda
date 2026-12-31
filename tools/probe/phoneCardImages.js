// The app's icon in a phone card's circle and a photo on its right (spec 39 I).
import Cairo from 'gi://cairo';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as NotificationDaemon from 'resource:///org/gnome/shell/ui/notificationDaemon.js';

const DEVICE = {id: 'probe-images', name: 'Pixel', paired: true, connected: true, battery: {level: 72}};

// The phone always sends a PNG.
function png(paint) {
    const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, 96, 96);
    const cr = new Cairo.Context(surface);
    paint(cr);
    cr.$dispose();
    const [file, stream] = Gio.File.new_tmp('andromeda-probe-XXXXXX.png');
    stream.close(null);
    surface.writeToPNG(file.get_path());
    const [, bytes] = file.load_contents(null);
    file.delete(null);
    return new Gio.BytesIcon({bytes: new GLib.Bytes(bytes)});
}

const fill = (cr, [r, g, b], x, y, w, h) => {
    cr.setSourceRGB(r, g, b);
    cr.rectangle(x, y, w, h);
    cr.fill();
};
const disc = (cr, [r, g, b], x, y, radius) => {
    cr.setSourceRGB(r, g, b);
    cr.arc(x, y, radius, 0, 2 * Math.PI);
    cr.fill();
};
const face = back => png(cr => {
    fill(cr, back, 0, 0, 96, 96);
    disc(cr, [0.18, 0.44, 0.56], 48, 96, 34);
    disc(cr, [0.54, 0.29, 0.2], 48, 42, 19);
});
const art = () => png(cr => {
    fill(cr, [0.95, 0.65, 0.25], 0, 0, 96, 96);
    fill(cr, [0.48, 0.18, 0.29], 0, 58, 96, 38);
    disc(cr, [1, 0.95, 0.84], 70, 26, 12);
});
const logo = () => png(cr => {
    fill(cr, [0.13, 0.36, 0.47], 0, 0, 96, 96);
    fill(cr, [1, 1, 1], 26, 38, 44, 36);
});
const mask = () => png(cr => {
    disc(cr, [1, 1, 1], 48, 44, 30);
    fill(cr, [1, 1, 1], 26, 56, 14, 28);
});

export async function phoneCardImagesProbe(ext, check, {featureReady, paintFrame, poll, probeDesktop, probeScale, shot, wait}) {
    const {_settings: settings, _features: features} = ext.stateObj;
    const prefix = 'phone card images';
    const glassKeys = ['frosted-glass-enabled', 'liquid-glass-enabled'];
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const scheme = desktop.get_string('color-scheme');
    const saved = glassKeys.map(key => settings.get_user_value(key));
    let restoreScale, source = null, phone, tray, savedDevices, savedAction;
    try {
        await probeDesktop(ext, check, prefix);
        restoreScale = await probeScale(check);
        await featureReady(ext, 'notifications');
        tray = features.get('notifications');
        phone = features.get('phone');
        savedDevices = phone.devices;
        savedAction = phone._notifications._deviceAction;
        phone.devices = {get list() { return [DEVICE]; }};
        phone._notifications._deviceAction = () => {};
        source = new NotificationDaemon.GtkNotificationDaemonAppSource('org.gnome.Andromeda.Phone', {emit_signal() {}});
        Main.messageTray.add(source);
        const sections = tray._addonSections;
        const now = GLib.DateTime.new_now_local();
        let count = 0;
        const times = new Map();
        const post = (packageName, app, title, body, gicon, {chat = false, actions = [], remote = null, ...props} = {}) => {
            const notification = new MessageTray.Notification({source, title, body, acknowledged: true,
                urgency: MessageTray.Urgency.LOW, datetime: now.add_seconds(-count),
                gicon: gicon ?? new Gio.ThemedIcon({name: 'phone-symbolic'}), ...props});
            notification.id = `${DEVICE.id}|${remote ?? `0|${packageName}|${++count}|null|10001`}`;
            // As the daemon posts it.
            notification._serialized = new GLib.Variant('a{sv}', {
                category: new GLib.Variant('s', `x-andromeda-phone-app:${app}`),
                ...chat ? {'x-andromeda-chat': new GLib.Variant('b', true)} : {},
            });
            for (const label of actions)
                notification.addAction(label, () => {});
            source.addNotification(notification);
            // Shell sets the time to now on every change above.
            notification.datetime = props.datetime ?? now.add_seconds(-count - 1);
            times.set(notification, notification.datetime.format_iso8601());
            return notification;
        };
        const cards = {
            video: post('com.google.android.youtube', 'YouTube', 'Linux Weekly', 'The best desktop tricks of 2026, in ten minutes', art(),
                {actions: ['Play', 'Watch later']}),
            chat: post('org.example.chat', 'Messages', 'Maya', 'Are we still on for tonight? I can bring dessert, and the long version of the story from last week.',
                face([0.94, 0.72, 0.63]), {chat: true, actions: ['Mark as read']}),
            shop: post('org.example.shop', 'Corner Shop', 'Free delivery until midnight', 'Your basket is waiting.', logo()),
            code: post('org.example.sms', 'Texts', 'Sign-in', 'Sensitive notification content hidden', mask(), {chat: true}),
            none: post('org.example.plain', 'Bakery', 'Order ready', 'Pick it up before six.', null),
            glyph: post('com.discord', 'Discord', 'Server update', 'Two new events.', mask()),
            broken: post('org.example.broken', 'Weather', 'Rain soon', 'In twenty minutes.',
                new Gio.BytesIcon({bytes: new GLib.Bytes(new Uint8Array([1, 2, 3, 4]))}), {chat: true}),
            battery: post('', 'Battery', 'Battery is low', '15% remaining', null, {remote: 'battery-low'}),
            group: post('org.example.team', 'Team', 'Ana', 'The slides are up.', face([0.7, 0.85, 0.7]), {chat: true}),
            group2: post('org.example.team', 'Team', 'Ben', 'Thanks! I will read them on the train.', face([0.7, 0.75, 0.95]), {chat: true}),
        };
        tray._queueSync();
        tray._panel.menu.open();
        const look = notification => {
            const message = sections.messages.get(notification);
            const state = message && tray._messages.get(message);
            if (!state?.phoneIcon)
                return {};
            const {image = state.phoneIcon.actor, letter, ink} = state.phoneIcon;
            return {message, state, letter: letter?.visible ? letter.text : null, image: image?.visible ? image.gicon : null,
                glyph: ink?.enabled, thumbnail: state.thumbnail.visible && message._icon.visible,
                own: image?.visible && image.gicon === notification.gicon};
        };
        const settle = async () => {
            await wait(500);
            await poll(() => !tray._popupMotion.running && !tray._removalMotion.running &&
                ![...sections.sections.values()].some(item => item.motion.running), 3000);
            await paintFrame();
        };
        await poll(() => look(cards.group2).thumbnail && look(cards.chat).thumbnail, 5000);
        await settle();
        const is = (name, notification, test) => {
            const {message: _message, state: _state, image, ...rest} = look(notification);
            const seen = {...rest, image: image?.constructor.name};
            check(`${prefix}: ${name}`, test(look(notification)), seen);
        };
        const section = sections.sections.get(DEVICE.id);
        is('a video shows its app glyph and artwork', cards.video, l => l.glyph && !l.own && l.thumbnail);
        is('a chat shows its app letter and the photo', cards.chat, l => l.letter === 'M' && l.thumbnail);
        is('a shop logo stays in the circle, once', cards.shop, l => l.own && !l.thumbnail);
        is('a hidden code keeps the status icon', cards.code, l => l.own && !l.thumbnail);
        is('no image shows the first letter', cards.none, l => l.letter === 'B' && !l.thumbnail);
        is('a known app keeps one icon', cards.glyph, l => l.glyph && !l.own && !l.thumbnail);
        is('an image that fails to decode shows the letter', cards.broken, l => l.letter === 'W' && !l.thumbnail);
        is('the battery card keeps the phone', cards.battery, l => !l.letter && !l.glyph && !l.thumbnail);
        is('a folded group shows its newest photo', cards.group, l => l.letter === 'T' && l.thumbnail);
        check(`${prefix}: checking an image keeps the card's time and place`,
            [cards.video, cards.chat, cards.shop, cards.glyph].every(card => card.datetime.format_iso8601() === times.get(card)) &&
            section.getRows().indexOf(look(cards.video).message) < section.getRows().indexOf(look(cards.chat).message));
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const bounds = actor => {
            const [x, y] = actor.get_transformed_position();
            const [w, h] = actor.get_transformed_size();
            return {x, y, w, h, right: x + w, bottom: y + h};
        };
        const apart = (a, b) => a.right <= b.x + 0.5 || b.right <= a.x + 0.5 || a.bottom <= b.y + 0.5 || b.bottom <= a.y + 0.5;
        const geometry = name => {
            for (const key of ['video', 'chat', 'group']) {
                const {message, state} = look(cards[key]);
                const photo = bounds(message._icon), circle = bounds(state.circle.child), card = bounds(message);
                const rtl = message.get_text_direction() === Clutter.TextDirection.RTL;
                const body = message._bodyLabel;
                const text = bounds(body);
                check(`${prefix}: ${key} geometry ${name}`,
                    Math.abs(photo.w - 48 * scale) <= 1 && Math.abs(photo.h - 48 * scale) <= 1 && (state.row || Math.abs(circle.w - 40 * scale) <= 1 && (rtl ? photo.x < circle.x : photo.x > circle.right)) &&
                    photo.x >= card.x && photo.right <= card.right &&
                    apart(photo, text) && (!state.expand.visible || apart(photo, bounds(state.expand))) && photo.bottom <= card.bottom - 8 * scale,
                    {photo, circle, text, card, pill: bounds(state.expand), rtl});
            }
            const {state} = look(cards.chat);
            if (state.phoneIcon.letter) {
                const letter = bounds(state.phoneIcon.letter), circle = bounds(state.circle.child);
                check(`${prefix}: letter fits its circle ${name}`, letter.h <= circle.h + 1 && letter.w <= circle.w &&
                    Math.abs(letter.x + letter.w / 2 - circle.x - circle.w / 2) <= 1, {letter, circle});
            }
        };
        for (const [key, size] of [['shop', 40], ['code', 24], ['video', 24]]) {
            const {phoneIcon} = look(cards[key]).state;
            const image = phoneIcon.image ?? phoneIcon.actor;
            check(`${prefix}: ${key} circle image is ${size} px`, Math.abs(bounds(image).w - size * scale) <= 1, bounds(image));
        }
        const list = tray._panel.menu.actor;
        geometry('folded');
        await shot('phone-card-images', list, 8);
        for (const key of ['video', 'chat'])
            sections.messages.get(cards[key]).expand(false);
        section.setGroupExpanded('Team', true);
        await settle();
        geometry('expanded');
        const header = section.groupHeaders.get('Team');
        check(`${prefix}: the open group's header shows the app`, header.visible && header.icon.letter?.visible && header.icon.letter.text === 'T');
        check(`${prefix}: open rows keep their photos`, [cards.group, cards.group2].every(card => look(card).thumbnail && look(card).state.row));
        await shot('phone-card-images-expanded', list, 8);
        for (const liquid of [false, true]) {
            settings.set_boolean('frosted-glass-enabled', true);
            settings.set_boolean('liquid-glass-enabled', liquid);
            await poll(() => !!features.get('frosted-glass')?._renderer, 5000);
            await settle();
            geometry(liquid ? 'liquid' : 'frosted');
            await shot(`phone-card-images-${liquid ? 'liquid' : 'frosted'}`, list, 8);
        }
        for (const key of glassKeys)
            settings.reset(key);
        desktop.set_string('color-scheme', 'prefer-dark');
        await wait(1500);
        await settle();
        const ink = look(cards.video).state.phoneIcon.image?.get_theme_node().get_foreground_color();
        check(`${prefix}: dark style`, !!ink, ink && [ink.red, ink.green, ink.blue]);
        await shot('phone-card-images-dark', list, 8);
        desktop.set_string('color-scheme', scheme);
        await wait(1000);
        // The phone changed this chat's picture.
        cards.chat.gicon = logo();
        phone._notifications._checkIcon?.(cards.chat, phone._notifications._notifications.get(cards.chat));
        await settle();
        is('a changed picture keeps the layout', cards.chat, l => l.letter === 'M' && l.thumbnail);
        tray._panel.menu.close({animate: false});
        await wait(400);
        if (tray._notificationSettings.get_boolean('show-banners')) {
            const notice = post('org.example.chat', 'Messages', 'Maya', 'On my way now.', face([0.94, 0.72, 0.63]),
                {chat: true, acknowledged: false, urgency: MessageTray.Urgency.NORMAL, datetime: now.add_seconds(5)});
            const banner = () => tray._messages.get(Main.messageTray._banner);
            const shown = await poll(() => Main.messageTray._banner?.notification === notice && banner()?.thumbnail.visible, 4000);
            await wait(500);
            check(`${prefix}: the banner matches`, shown && banner().phoneIcon.letter?.text === 'M' && Main.messageTray._banner._icon.visible,
                {shown, banner: Main.messageTray._banner?.notification?.title});
            if (Main.messageTray._banner)
                await shot('phone-card-images-banner', Main.messageTray._banner, 24);
        }
    } finally {
        tray?._panel.menu.close({animate: false});
        source?.destroy();
        if (savedDevices) {
            phone.devices = savedDevices;
            phone._notifications._deviceAction = savedAction;
            phone.emit('changed');
        }
        desktop.set_string('color-scheme', scheme);
        glassKeys.forEach((key, i) => saved[i] ? settings.set_value(key, saved[i]) : settings.reset(key));
        await wait(300);
        await restoreScale?.();
    }
}
