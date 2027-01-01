// SPDX-FileCopyrightText: GSConnect Developers https://github.com/GSConnect
// SPDX-License-Identifier: GPL-2.0-or-later
// Port of src/shell/notification.js for GNOME 51's notification objects and tray.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gly from 'gi://Gly?version=2';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as NotificationDaemon from 'resource:///org/gnome/shell/ui/notificationDaemon.js';

import {isUserSession} from '../../lib/sessionMode.js';
import {holdStable} from '../../lib/a11y.js';
import {styleNotificationCardAction} from '../../lib/notificationCardContent.js';
import {addOverflowButton, removeEmptyNotificationButtonRow, wrapNotificationAddAction} from '../../lib/notificationOverflow.js';
import {findPhoneNotificationLink, HIDDEN_PHONE_CODE_BODY, isHiddenPhoneNotification, phoneNotificationApp} from '../../lib/phoneNotificationSections.js';
import {activateApp, findPhoneApp, openUri, phoneAppIcon} from '../../lib/openPhoneApp.js';
import {phoneAppSendsPhotos, phonePackage} from '../../lib/phoneApps.js';
import {phoneAppLetter, phoneCardImages, phoneImageLook} from '../../lib/phoneNotificationImage.js';
import {canOpenQuickShareLink} from '../../lib/quickShare.js';

const APP_ID = 'org.gnome.Andromeda.Phone';
const APP_PATH = '/org/gnome/Andromeda/Phone';
const PHONE_ICON = new Gio.FileIcon({file: Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_parent()
    .get_child('icons').get_child('phone-symbolic.svg')});
const DEVICE_REGEX = /^([^|]+)\|([\s\S]+)$/;
const REPLY_REGEX = /^([^|]+)\|([\s\S]+)\|([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i;
// Set by the daemon (features/notifications.rs) on a chat or a notification that can be replied to.
const CHAT_KEY = 'x-andromeda-chat';
const ICON_CACHE_SIZE = 64;
const BUZZ_INTERVAL_US = 1500 * 1000;
const WITHDRAWAL_WINDOW_US = 1000 * 1000;
const WITHDRAWAL_CACHE_SIZE = 256;
const STOCK_BUTTONS = 3;
// How long a card waits to see that its app or link has opened.
const OPEN_WAIT_S = 20;
// The daemon's own cards. Everything else came from an app on the phone.
const DAEMON_CARDS = new Set(['pair-request', 'call', 'battery-low']);

// done: 'glyph' or 'picture', or null for an image that can't be shown.
function decodeIcon(bytes, cancellable, done) {
    const loader = Gly.Loader.new_for_bytes(bytes);
    loader.set_accepted_memory_formats(Gly.MemoryFormatSelection.R8G8B8A8);
    loader.load_async(cancellable, (source, result) => {
        let image;
        try {
            image = source.load_finish(result);
        } catch {
            done(null);
            return;
        }
        if (cancellable.is_cancelled()) {
            done(null);
            return;
        }
        // Loading can read just the header. Decode the first frame in glycin's sandbox.
        image.next_frame_async(cancellable, (source, result) => {
            let look = null;
            try {
                const frame = source.next_frame_finish(result);
                look = phoneImageLook({pixels: frame.get_buf_bytes().toArray(), width: frame.get_width(),
                    height: frame.get_height(), stride: frame.get_stride()});
            } catch {
                // An undecodable icon gets the phone glyph.
            }
            done(look);
        });
    });
}

export class PhoneNotifications {
    constructor(settings) {
        this._settings = settings;
        this._active = false;
        this._notifications = new Map();
        this._sources = new Set();
        this._remote = new Map();
        this._recentlyWithdrawn = new Map();
        this._lastBuzz = -Infinity;
        this._editing = new Map();
        this._replies = new Map();
        this._iconChecks = new Map();
        this._iconResults = new Map();
        this._appIcons = new Map();
        this._unhookAction = null;
        // Set by PhoneFeature: true while its panel shows pairing requests itself.
        this.panelShowsPairing = null;
        this.buzzPhonePills = null;
        this.expandPhoneStack = null;
        this.syncCards = null;
    }

    enable() {
        if (this._active)
            return;
        this._active = true;
        this._bannerSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
        const syncSilent = () => this._silent = this._settings.get_boolean('phone-silent');
        this._settings.connectObject('changed::phone-silent', syncSilent,
            'changed::themed-icons-notifications', () => this.syncCards?.(), this);
        syncSilent();
        const feature = this;
        Shell.AppSystem.get_default().connectObject('installed-changed', () => {
            this._appIcons.clear();
            this.syncCards?.();
        }, this);
        // Andromeda wraps addNotification on source instances. Observe the public
        // signal instead; adding an action updates cards already in its tray too.
        this._unhookAction = wrapNotificationAddAction(original => function (action) {
            if (!feature._active)
                return original.call(this, action);
            return feature._addAction(this, action, original);
        });
        Main.messageTray.connectObject('source-added', (_tray, source) => this._watchSource(source), this);
        for (const source of Main.messageTray.getSources())
            this._watchSource(source);
    }

    _watchSource(source) {
        if (!this._active || !(source instanceof NotificationDaemon.GtkNotificationDaemonAppSource) || this._sources.has(source))
            return;
        this._sources.add(source);
        source.connectObject('notification-added', (_source, notification) => this._watch(source, notification, true),
            'destroy', () => {
                source.disconnectObject(this);
                this._sources.delete(source);
            }, this);
        for (const notification of source.notifications)
            this._watch(source, notification);
    }

    _watch(source, notification, added = false) {
        if (!this._active || this._notifications.has(notification))
            return;
        const own = source._appId === APP_ID;
        // Without an app icon the daemon falls back to the device's icon name
        // ('smartphone'), which no installed theme has, so the card drew a
        // missing-image thumbnail. Use Andromeda's own phone glyph instead.
        if (own && notification.gicon instanceof Gio.ThemedIcon &&
            notification.gicon.get_names().every(name => /^(smartphone|phone|tablet)(-symbolic)?$/.test(name)))
            notification.gicon = PHONE_ICON;
        const match = own && (REPLY_REGEX.exec(notification.id) ?? DEVICE_REGEX.exec(notification.id));
        const record = {reply: null, link: null, linkIdle: 0, addingLink: false,
            destroy: 0, hide: 0, phoneApp: notification.phoneApp, iconCheck: null, look: null, mirrored: false, opening: null};
        let key, buzz;
        if (match) {
            if (isHiddenPhoneNotification(notification.body))
                notification.body = HIDDEN_PHONE_CODE_BODY;
            notification.phoneApp = phoneNotificationApp(notification._serialized?.lookup_value('category', null)?.unpack());
            [, notification.deviceId, notification.remoteId, notification.requestReplyId] = match;
            // An app can come without a name.
            record.mirrored = Boolean(notification.phoneApp || phonePackage(notification.remoteId)) &&
                !notification._defaultAction && !DAEMON_CARDS.has(notification.remoteId);
            const silent = this._silent && notification.remoteId !== 'call' && notification.remoteId !== 'pair-request';
            if (added && silent)
                notification.urgency = MessageTray.Urgency.LOW;
            key = `${notification.deviceId}|${notification.remoteId}`;
            const previous = this._remote.get(key);
            const now = GLib.get_monotonic_time();
            this._pruneWithdrawals(now);
            const withdrawnAt = this._recentlyWithdrawn.get(key);
            this._recentlyWithdrawn.delete(key);
            const recentlyWithdrawn = withdrawnAt !== undefined && now - withdrawnAt <= WITHDRAWAL_WINDOW_US;
            buzz = added && !silent && notification.remoteId !== 'pair-request' && !previous && !recentlyWithdrawn;
            this._remote.set(key, notification);
            previous?.destroy(MessageTray.NotificationDestroyedReason.REPLACED);
        }
        this._notifications.set(notification, record);
        record.destroy = notification.connect('destroy', (_notification, reason) => {
            this._notifications.delete(notification);
            this._unwatchLink(notification, record, false);
            record.iconCheck?.notifications.delete(notification);
            if (record.hide)
                GLib.source_remove(record.hide);
            if (key && this._remote.get(key) === notification) {
                this._remote.delete(key);
                if (reason !== MessageTray.NotificationDestroyedReason.DISMISSED)
                    this._rememberWithdrawal(key);
            }
            notification.disconnect(record.destroy);
            if (!this._active || reason !== MessageTray.NotificationDestroyedReason.DISMISSED)
                return;
            if (own && match)
                this._deviceAction(notification.deviceId, 'closeNotification', new GLib.Variant('s', notification.remoteId));
        });
        if (notification.requestReplyId) {
            record.reply = notification.addAction('Reply', () => {
                if (this._active)
                    this._openReply(notification);
            });
        }
        if (match)
            this._orderActions(notification);
        if (match && notification.remoteId !== 'pair-request' && notification.remoteId !== 'call')
            this._watchLink(notification, record);
        if (record.mirrored)
            this._overrideActivation(notification);
        if (notification.remoteId === 'pair-request' && this.panelShowsPairing?.())
            this._hide(notification);
        if (own && notification.gicon instanceof Gio.BytesIcon)
            this._checkIcon(notification, record);
        if (buzz) {
            const now = GLib.get_monotonic_time();
            if (now - this._lastBuzz >= BUZZ_INTERVAL_US &&
                this._bannerSettings.get_boolean('show-banners') && this.buzzPhonePills?.())
                this._lastBuzz = now;
        }
    }

    // Stock connects to the app before it sends an action, so the close that follows a click overtook it and
    // the phone never got the action. Send both on the same connection, in order.
    _orderActions(notification) {
        const feature = this;
        // stock: ui/notificationDaemon.js GtkNotificationDaemonNotification
        notification._activateAction = function (actionId, target) {
            const [id, action, , parameter] = actionId === 'app.device' && target?.get_type_string() === '(ssbv)'
                ? target.deepUnpack() : [];
            if (!feature._active || action !== 'activateNotification')
                return Object.getPrototypeOf(this)._activateAction.call(this, actionId, target);
            feature._deviceAction(id, action, parameter);
            Main.overview.hide();
            Main.panel.closeCalendar();
        };
    }

    _watchLink(notification, record) {
        const queue = () => this._queueLink(notification, record);
        notification.connectObject('notify::title', queue, 'notify::body', queue,
            'action-removed', (_notification, action) => {
                if (!record.link)
                    return;
                if (action === record.link.action)
                    record.link.action = null;
                queue();
            }, this);
        this._syncLink(notification, record);
    }

    _queueLink(notification, record) {
        if (record.linkIdle)
            return;
        record.linkIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            record.linkIdle = 0;
            this._syncLink(notification, record);
            return GLib.SOURCE_REMOVE;
        });
    }

    _findLink(notification) {
        const {title, body} = notification;
        if (body === HIDDEN_PHONE_CODE_BODY || isHiddenPhoneNotification(body))
            return null;
        return findPhoneNotificationLink(title, body);
    }

    _syncLink(notification, record) {
        const found = this._findLink(notification);
        const current = record.link;
        const overflow = notification.actions.length - Number(Boolean(current?.action)) >= STOCK_BUTTONS;
        if (current?.action && found?.uri === current.uri && overflow === current.overflow)
            return;

        this._removeLink(notification, record, true);
        if (!found)
            return;

        const {uri, host} = found;
        const link = record.link = {uri, host, action: null, overflow};
        record.addingLink = true;
        try {
            const action = notification.addAction(host.length > 30 ? 'Open link' : `Open ${host}`,
                () => {});
            this._overrideOpenAction(notification, action);
            link.action = action;
            action.andromedaAccessibleName = `Open link to ${host}`;
        } finally {
            record.addingLink = false;
        }
        if (!record.mirrored)
            this._overrideActivation(notification);
    }

    _overrideActivation(notification) {
        const feature = this;
        const original = notification.activate;
        // stock: ui/messageTray.js Notification
        notification.activate = function activate() {
            if (feature._active && this.activate === activate && isUserSession(Main.sessionMode)) {
                if (feature._expandLinkStack(this))
                    return;
                const record = feature._notifications.get(this);
                if (record && feature._open(this, record))
                    return;
                if (record?.mirrored) {
                    // Dismissing it would clear it on the phone too, with nothing opened.
                    feature._showOpenOnPhone(this);
                    return;
                }
            }
            return original.call(this);
        };
    }

    // Opens the link or app of a card. False when there is nothing to open. Dismissing the card clears it
    // on the phone too, so that waits until something has opened.
    _open(notification, record) {
        if (record.opening)
            return true;
        const uri = this._linkUri(notification, record);
        const target = uri ? {uri} : record.mirrored ? findPhoneApp(phonePackage(notification.remoteId)) : null;
        if (!target)
            return false;
        const {title, body} = notification;
        const opening = record.opening = {app: null, timer: 0};
        // opened: null when it isn't known.
        const finish = opened => {
            if (record.opening !== opening)
                return;
            this._stopOpening(record);
            if (!isUserSession(Main.sessionMode))
                return;
            // Text that arrived meanwhile hasn't been seen: keep that card.
            if (opened && notification.title === title && notification.body === body)
                MessageTray.Notification.prototype.activate.call(notification);
            else if (opened === false)
                this._showOsd("Couldn't open it. The notification is still here.");
        };
        opening.timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, OPEN_WAIT_S, () => {
            opening.timer = 0;
            finish(null);
            return GLib.SOURCE_REMOVE;
        });
        if (target.uri) {
            openUri(target.uri).then(finish);
            return true;
        }
        try {
            const app = opening.app = activateApp(target.desktopId);
            // Shell doesn't report a failed start. A window is the proof.
            app?.connectObject('windows-changed', () => app.get_n_windows() && finish(true), record);
            if (!app || app.get_n_windows())
                finish(Boolean(app));
        } catch {
            finish(false);
        }
        return true;
    }

    _stopOpening(record) {
        const {opening} = record;
        record.opening = null;
        if (opening?.timer)
            GLib.source_remove(opening.timer);
        opening?.app?.disconnectObject(record);
    }

    _expandLinkStack(notification) {
        return this.expandPhoneStack?.(notification);
    }

    _showOpenOnPhone(notification) {
        this._showOsd(`Open ${notification.phoneApp || 'it'} on your phone`);
    }

    _showOsd(text) {
        const monitor = global.display.get_current_monitor();
        if (!Main.layoutManager.monitors[monitor]?.inFullscreen)
            Main.osdWindowManager.showOne(monitor, PHONE_ICON, text);
    }

    // The link to open, or null while there is none or it is about to change.
    _linkUri(notification, record) {
        const uri = record.link?.uri;
        return uri && canOpenQuickShareLink(uri) &&
            (!record.linkIdle || this._findLink(notification)?.uri === uri) ? uri : null;
    }

    // Stock dismisses the card right after a button's callback. The Open button waits as a click does.
    _overrideOpenAction(notification, action) {
        const feature = this;
        const original = action.activate;
        // stock: ui/messageTray.js Action
        action.activate = function (...args) {
            const record = feature._notifications.get(notification);
            if (feature._active && record?.link?.action === action && isUserSession(Main.sessionMode)) {
                feature._open(notification, record);
                return;
            }
            original.apply(this, args);
        };
    }

    _removeLink(notification, record, removeAction) {
        const link = record.link;
        if (!link)
            return;
        record.link = null;
        if (!record.mirrored)
            delete notification.activate;
        if (removeAction && link.action)
            notification.removeAction(link.action);
    }

    _unwatchLink(notification, record, removeAction) {
        notification.disconnectObject(this);
        if (record.linkIdle)
            GLib.source_remove(record.linkIdle);
        record.linkIdle = 0;
        this._stopOpening(record);
        this._removeLink(notification, record, removeAction);
        if (record.mirrored)
            delete notification.activate;
    }

    _addAction(message, action, original) {
        const notification = message.notification;
        const record = this._notifications.get(notification);
        const link = record?.link;
        if (link && record.addingLink && !link.action && action === notification.actions.at(-1)) {
            link.action = action;
            action.andromedaAccessibleName = `Open link to ${link.host}`;
        }
        const overflow = link && notification.actions.length > STOCK_BUTTONS;
        const existing = link && message._actions.get(link.action);
        if (overflow && existing && existing.get_parent() === message._buttonBox) {
            // Make room before stock handles a late phone action.
            addOverflowButton(message, link.action, {position: 'after-copy'});
            link.overflow = true;
        }
        if (notification?.requestReplyId && action.label === 'Reply')
            return this._addReply(message, action);

        const result = original.call(message, action);
        if (link?.action !== action)
            return result;

        let button;
        if (overflow) {
            button = addOverflowButton(message, action, {position: 'after-copy'});
        } else {
            const row = message._buttonBox;
            button = message._actions.get(action);
            const first = row.get_first_child();
            const copyFirst = notification.actions.some(item => item.andromedaPrimary && message._actions.get(item) === first);
            row.set_child_at_index(button, copyFirst ? 1 : 0);
            const releaseRow = holdStable(row);
            // Copy also listens for removal with the stock row as its owner.
            const owner = {};
            const destroyId = row.connect('destroy', () => notification.disconnectObject(owner));
            notification.connectObject('action-removed', (_notification, removed) => {
                if (removed !== action)
                    return;
                notification.disconnectObject(owner);
                row.disconnect(destroyId);
                releaseRow();
                removeEmptyNotificationButtonRow(message);
            }, owner);
        }
        button.can_focus = true;
        styleNotificationCardAction(button, false, action.andromedaAccessibleName);
        return result;
    }

    _rememberWithdrawal(key) {
        // A changed reply token gives the replacement a new GTK notification ID.
        const now = GLib.get_monotonic_time();
        this._pruneWithdrawals(now);
        if (this._recentlyWithdrawn.size === WITHDRAWAL_CACHE_SIZE)
            this._recentlyWithdrawn.delete(this._recentlyWithdrawn.keys().next().value);
        // Re-insert so the map stays in time order for the pruning loop.
        this._recentlyWithdrawn.delete(key);
        this._recentlyWithdrawn.set(key, now);
    }

    _pruneWithdrawals(now) {
        for (const [key, withdrawnAt] of this._recentlyWithdrawn) {
            if (now - withdrawnAt <= WITHDRAWAL_WINDOW_US)
                break;
            this._recentlyWithdrawn.delete(key);
        }
    }

    // What the card shows: {circle, gicon, glyph, size, letter, thumbnail}. See lib/phoneNotificationImage.js.
    cardImages(notification) {
        const record = this._notifications.get(notification);
        const packageName = phonePackage(notification.remoteId);
        const appCard = !DAEMON_CARDS.has(notification.remoteId);
        if (packageName && !this._appIcons.has(packageName))
            this._appIcons.set(packageName, phoneAppIcon(packageName));
        const app = this._appIcons.get(packageName);
        const name = appCard ? notification.phoneApp : '';
        const tinted = this._settings.get_boolean('themed-icons-notifications');
        const images = phoneCardImages({look: record?.look, app: Boolean(app), appThemed: Boolean(app?.glyph),
            name, tinted, photo: Boolean(notification.requestReplyId || phoneAppSendsPhotos(packageName) ||
                notification._serialized?.lookup_value(CHAT_KEY, null)?.unpack())});
        // A one-color mask takes the circle's foreground color and keeps some room around it; a picture fills the circle.
        const glyph = images.circle === 'app' ? app.glyph : images.circle === 'image' && record.look === 'glyph';
        const tint = glyph && tinted;
        const size = glyph ? 24 : images.circle === 'image' ? 40 : 20;
        return {...images, glyph, tint, size, letter: phoneAppLetter(name),
            gicon: images.circle === 'app' ? app.gicon : images.circle === 'image' ? notification.gicon : PHONE_ICON};
    }

    _setLook(notification, record, look) {
        record.look = look;
        // Shell sets a notification's time to now when one of its properties changes, so don't notify one here.
        if (look)
            this.syncCards?.();
        else
            notification.gicon = PHONE_ICON;
    }

    _checkIcon(notification, record) {
        const icon = notification.gicon;
        const bytes = icon.get_bytes();
        const hash = GLib.compute_checksum_for_bytes(GLib.ChecksumType.SHA256, bytes);
        const cached = this._iconResults.get(hash);
        if (cached !== undefined) {
            this._setLook(notification, record, cached);
            return;
        }
        const pending = this._iconChecks.get(hash);
        if (pending) {
            record.iconCheck = pending;
            pending.notifications.set(notification, icon);
            return;
        }
        const check = record.iconCheck = {cancellable: new Gio.Cancellable(), notifications: new Map([[notification, icon]])};
        this._iconChecks.set(hash, check);
        decodeIcon(bytes, check.cancellable, look => {
            if (!this._active || this._iconChecks.get(hash) !== check)
                return;
            this._iconChecks.delete(hash);
            if (this._iconResults.size === ICON_CACHE_SIZE)
                this._iconResults.delete(this._iconResults.keys().next().value);
            this._iconResults.set(hash, look);
            for (const [notification, icon] of check.notifications) {
                const record = this._notifications.get(notification);
                if (!record)
                    continue;
                record.iconCheck = null;
                if (notification.gicon === icon)
                    this._setLook(notification, record, look);
            }
        });
    }

    // The open panel already shows the daemon's pairing request with its key and
    // Accept/Reject, so its notification is a duplicate.
    hidePairRequests() {
        for (const notification of this._notifications.keys()) {
            if (notification.remoteId === 'pair-request')
                this._hide(notification);
        }
    }

    _hide(notification) {
        const record = this._notifications.get(notification);
        if (!record || record.hide)
            return;
        // The tray never banners an acknowledged notification. Destroy it after
        // addNotification has finished emitting; REPLACED doesn't reach the phone.
        notification.acknowledged = true;
        record.hide = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            record.hide = 0;
            notification.destroy(MessageTray.NotificationDestroyedReason.REPLACED);
            return GLib.SOURCE_REMOVE;
        });
    }

    _deviceAction(id, action, parameter) {
        const target = new GLib.Variant('(ssbv)', [id, action, true, parameter]);
        const platform = {'desktop-startup-id': new GLib.Variant('s', `_TIME${global.get_current_time()}`)};
        Gio.DBus.session.call(APP_ID, APP_PATH, 'org.freedesktop.Application', 'ActivateAction',
            new GLib.Variant('(sava{sv})', ['device', [target], platform]), null,
            Gio.DBusCallFlags.NO_AUTO_START, -1, null, (connection, result) => {
                try {
                    connection.call_finish(result);
                } catch (error) {
                    console.warn(`andromeda: Phone Link notification action: ${error.message}`);
                }
            });
    }

    _reply(notification, text) {
        this._deviceAction(notification.deviceId, 'replyNotification',
            new GLib.Variant('(ssa{ss})', [notification.requestReplyId, text, {}]));
    }

    _openReply(notification) {
        const views = this._replies.get(notification);
        const message = [...(views?.keys() ?? [])].find(view => view.mapped) ?? views?.keys().next().value;
        if (message) {
            message.expand?.(false);
            views.get(message)();
        }
    }

    _addReply(message, action) {
        if (!message._buttonBox) {
            message._buttonBox = new St.BoxLayout({style_class: 'notification-buttons-bin', x_expand: true});
            message.setActionArea(message._buttonBox);
            global.focus_manager.add_group(message._buttonBox);
        }
        const box = new St.BoxLayout({x_expand: true});
        const button = new St.Button({label: 'Reply', style_class: 'notification-button', x_expand: true, can_focus: true});
        const entry = new St.Entry({hint_text: 'Type a message', style_class: 'chat-response',
            x_expand: true, can_focus: true, visible: false});
        entry.clutter_text.editable = false;
        box.add_child(button);
        box.add_child(entry);
        const open = () => {
            if (!this._active)
                return;
            button.hide();
            entry.show();
            // Fill what the other buttons leave (stylesheet.css fixes the width it starts from).
            box.x_expand = true;
            if (Main.messageTray._banner === message)
                Main.messageTray._ensureBannerFocused();
            entry.grab_key_focus();
        };
        button.connectObject('clicked', open, box);
        const views = this._replies.get(message.notification) ?? new Map();
        this._replies.set(message.notification, views);
        views.set(message, open);
        box.connect('destroy', () => {
            views.delete(message);
            if (!views.size)
                this._replies.delete(message.notification);
        });
        entry.clutter_text.connectObject('key-focus-in', () => {
            if (!this._active)
                return;
            entry.clutter_text.editable = true;
            this._startEditing(box, message);
        }, 'key-focus-out', () => {
            entry.clutter_text.editable = false;
            this._stopEditing(box);
        }, GObject.ConnectFlags.AFTER, box);
        box.connect('destroy', () => {
            if (entry.clutter_text.has_key_focus())
                global.stage.set_key_focus(null);
            this._stopEditing(box);
        });
        entry.clutter_text.connectObject('activate', () => {
            if (!this._active || !message.notification || !entry.text.trim())
                return;
            this._reply(message.notification, entry.text);
            message.close();
        }, box);
        // Stock _removeAction destroys this entire box, including its entry.
        message._actions.set(action, box);
        message._buttonBox.add_child(box);
    }

    _startEditing(box, message) {
        this._stopEditing(box);
        if (!this._active || Main.messageTray._banner !== message)
            return;
        const editing = {message, source: 0};
        this._editing.set(box, editing);
        // Andromeda pauses its own timer on reply focus. Refresh the expiry
        // only when this card is using the stock banner timer.
        if (!this._bannerTimerOwned) {
            Main.messageTray._updateNotificationTimeout(2000);
            editing.source = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
                if (!this._active || Main.messageTray._banner !== message) {
                    this._editing.delete(box);
                    return GLib.SOURCE_REMOVE;
                }
                Main.messageTray._updateNotificationTimeout(2000);
                return GLib.SOURCE_CONTINUE;
            });
        }
    }

    setBannerTimerOwned(owned) {
        if (owned === this._bannerTimerOwned)
            return;
        this._bannerTimerOwned = owned;
        for (const [box, {message}] of [...this._editing])
            this._startEditing(box, message);
    }

    _stopEditing(box) {
        const source = this._editing.get(box)?.source;
        if (source)
            GLib.source_remove(source);
        this._editing.delete(box);
    }

    disable() {
        this._active = false;
        this._settings.disconnectObject(this);
        this.panelShowsPairing = null;
        this.buzzPhonePills = null;
        this.expandPhoneStack = null;
        this.syncCards = null;
        this._bannerSettings = null;
        this._lastBuzz = -Infinity;
        for (const check of this._iconChecks.values()) {
            check.notifications.clear();
            check.cancellable.cancel();
        }
        this._iconChecks.clear();
        this._iconResults.clear();
        this._appIcons.clear();
        Shell.AppSystem.get_default().disconnectObject(this);
        for (const box of this._editing.keys())
            this._stopEditing(box);
        Main.messageTray.disconnectObject(this);
        for (const source of this._sources)
            source.disconnectObject(this);
        this._sources.clear();
        for (const [notification, record] of this._notifications) {
            notification.disconnect(record.destroy);
            // Open's removal cleans up the row once Reply is gone.
            if (record.reply && notification.actions.includes(record.reply))
                notification.removeAction(record.reply);
            this._unwatchLink(notification, record, true);
            delete notification._activateAction;
            if (record.phoneApp === undefined)
                delete notification.phoneApp;
            else
                notification.phoneApp = record.phoneApp;
            if (record.hide)
                GLib.source_remove(record.hide);
        }
        this._notifications.clear();
        this._remote.clear();
        this._recentlyWithdrawn.clear();
        this._replies.clear();
        this._unhookAction?.();
        this._unhookAction = null;
    }
}
