import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {ensureActorVisibleInScrollView} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import {formatTime} from 'resource:///org/gnome/shell/misc/dateUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {bindCardScrollbar} from '../../lib/cardScrollbar.js';
import {registerGlassProvider, unregisterGlassProvider} from '../../lib/glassRegistration.js';
import {addDeviceHairline} from '../../lib/hairline.js';
import {groupHistory, searchHistory} from '../../lib/notificationHistory.js';
import {findPhoneNotificationLink} from '../../lib/phoneNotificationSections.js';
import {openNotificationSettings} from '../../lib/notificationSettings.js';
import {activateApp, findPhoneApp, openUri} from '../../lib/openPhoneApp.js';
import {hideSheet, showSheet} from '../../lib/quickInsertSheet.js';
import {QuietFocusWidget} from '../../lib/quietFocus.js';
import {addSoftShadow} from '../../lib/softShadow.js';

const HEIGHT = 640;
const PAGE = 100;

function container(actor) {
    actor.add_accessible_state(Atk.StateType.HORIZONTAL);
    return actor;
}

function box(params = {}) {
    return container(new St.BoxLayout(params));
}

function wrapped(text, styleClass) {
    const label = new St.Label({text, style_class: styleClass, x_expand: true});
    label.clutter_text.set({line_wrap: true, line_wrap_mode: Pango.WrapMode.WORD_CHAR, ellipsize: Pango.EllipsizeMode.NONE});
    return label;
}

function symbol(path, name) {
    return new Gio.FileIcon({file: Gio.File.new_for_path(`${path}/icons/${name}.svg`)});
}

export class NotificationHistoryPanel {
    constructor(feature) {
        this._feature = feature;
        this._root = null;
        this._grab = null;
        this._refreshId = 0;
        this.isOpen = false;
        this._glass = registerGlassProvider(update => this._registerGlass(update));
    }

    // anchor: the tray's {x, y, width}; the panel takes its place.
    open(anchor) {
        if (this.isOpen)
            return;
        this._destroyRoot();
        this._limit = PAGE;
        this._root = container(new QuietFocusWidget({reactive: true, accessible_name: 'Notification history'}));
        this._root.add_constraint(new Clutter.BindConstraint({source: global.stage, coordinate: Clutter.BindCoordinate.ALL}));
        Main.layoutManager.uiGroup.add_child(this._root);
        this._surfaces = container(new St.Widget());
        this._root.add_child(this._surfaces);
        this._sheet = box({orientation: Clutter.Orientation.VERTICAL, style_class: 'quick-insert-sheet', reactive: true});
        this._surfaces.add_child(this._sheet);
        addSoftShadow(this._sheet, {radius: 28});
        this._place(anchor);
        this._buildField();
        this._list = box({orientation: Clutter.Orientation.VERTICAL, style_class: 'quick-insert-list', x_expand: true});
        this._scroll = new St.ScrollView({style_class: 'quick-insert-viewport andromeda-card-scroll',
            overlay_scrollbars: true, hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC,
            x_expand: true, y_expand: true, child: this._list});
        bindCardScrollbar(this._scroll);
        this._sheet.add_child(this._scroll);
        this._buildFooter();
        if (this._glass.update)
            this._registerGlass(this._glass.update);
        this._root.connectObject('button-press-event', (_actor, event) => {
            if (!this._surfaces.contains(global.stage.get_event_actor(event)))
                this.close();
            return Clutter.EVENT_PROPAGATE;
        }, 'key-press-event', (_actor, event) => {
            if (event.get_key_symbol() !== Clutter.KEY_Escape)
                return Clutter.EVENT_PROPAGATE;
            if (this._entry.get_text()) {
                this._entry.grab_key_focus();
                this._entry.set_text('');
            } else {
                this.close();
            }
            return Clutter.EVENT_STOP;
        }, this);
        global.focus_manager.add_group(this._root);
        this.isOpen = true;
        this._render();
        this._grab = Main.pushModal(this._root, {actionMode: Shell.ActionMode.POPUP});
        if (this._grab.is_revoked()) {
            this.close(false);
            return;
        }
        this._grab.connectObject('notify::revoked', () => {
            if (this._grab?.is_revoked())
                this.close(false);
        }, this);
        Main.layoutManager.connectObject('monitors-changed', () => this.close(false), this);
        Main.sessionMode.connectObject('updated', () => this.close(false), this);
        (this._feature.enabled ? this._entry : this._turnOn).grab_key_focus();
        showSheet(this._surfaces);
    }

    _place({x, y, width}) {
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const monitor = Main.layoutManager.findMonitorForPoint(x + width / 2, y)?.index ?? Main.layoutManager.primaryIndex;
        const area = Main.layoutManager.getWorkAreaForMonitor(monitor);
        const gap = 8 * scale;
        const height = Math.min(HEIGHT * scale, area.height - 2 * gap);
        const top = Math.max(area.y + gap, Math.min(y, area.y + area.height - gap - height));
        this._surfaces.set_position(Math.round(x), Math.round(top));
        this._surfaces.set_size(Math.round(width), Math.round(height));
        this._sheet.set_size(Math.round(width), Math.round(height));
        this._surfaces.set_pivot_point(0.5, 0);
    }

    _registerGlass(update) {
        if (this._surfaces)
            update(this._surfaces, () => ({sources: [{actor: this._sheet}]}));
    }

    _buildField() {
        const field = this._field = box({style_class: 'quick-insert-field'});
        field.add_child(new St.Icon({icon_name: 'edit-find-symbolic', icon_size: 20,
            style_class: 'quick-insert-search-icon', y_align: Clutter.ActorAlign.CENTER}));
        this._entry = new St.Entry({hint_text: 'Search history', style_class: 'quick-insert-entry',
            can_focus: true, x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        field.add_child(this._entry);
        const close = this._iconButton('Close', {icon_name: 'window-close-symbolic'}, () => this.close());
        field.add_child(close);
        this._entry.clutter_text.connect('text-changed', () => {
            this._limit = PAGE;
            this._scroll.vadjustment.value = 0;
            this.refresh();
        });
        this._sheet.add_child(field);
    }

    _buildFooter() {
        this._hairline = container(new St.Widget({style_class: 'quick-insert-hairline footer'}));
        addDeviceHairline(this._hairline);
        this._sheet.add_child(this._hairline);
        const footer = box({style_class: 'quick-insert-history-footer'});
        this._clear = this._confirmButton({label: 'Clear history', confirm: 'Clear everything?'}, () => {
            this._entry.grab_key_focus();
            this._feature.clear();
        });
        footer.add_child(this._clear);
        footer.add_child(new St.Widget({x_expand: true}));
        footer.add_child(this._iconButton('Notification settings', {gicon: symbol(this._feature.path, 'tune-symbolic')}, () => {
            this.close();
            openNotificationSettings();
        }));
        this._sheet.add_child(footer);
    }

    _iconButton(accessibleName, icon, callback) {
        const button = new St.Button({style_class: 'quick-insert-end', can_focus: true, y_align: Clutter.ActorAlign.CENTER,
            accessible_name: accessibleName, child: new St.Icon({...icon, icon_size: 18})});
        button.connect('clicked', callback);
        return button;
    }

    // The first press asks, the second one acts. Leaving the button takes the question back.
    _confirmButton({label = '', icon = '', name = label, confirm}, callback) {
        const button = new St.Button({style_class: 'quick-insert-history-action', can_focus: true, track_hover: true,
            y_align: Clutter.ActorAlign.CENTER, accessible_name: name});
        let asking = false;
        const show = ask => {
            asking = ask;
            button.accessible_name = ask ? confirm : name;
            button.child = ask || !icon ? new St.Label({text: ask ? confirm : label})
                : new St.Icon({icon_name: icon, icon_size: 16});
        };
        show(false);
        button.connect('clicked', () => {
            if (asking)
                callback();
            else
                show(true);
        });
        const reset = () => {
            if (asking && !button.hover && !button.has_key_focus())
                show(false);
        };
        button.connect('notify::hover', reset);
        button.connect('key-focus-out', reset);
        return button;
    }

    refresh() {
        if (!this.isOpen || this._refreshId)
            return;
        this._refreshId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 80, () => {
            this._refreshId = 0;
            this._render();
            return GLib.SOURCE_REMOVE;
        });
    }

    _render() {
        const focus = global.stage.get_key_focus();
        const listFocus = focus && this._list.contains(focus);
        // Drop focus before its row goes away.
        if (listFocus)
            this._entry.grab_key_focus();
        this._list.destroy_all_children();
        this._turnOn = null;
        const {enabled, entries, unreadable} = this._feature;
        this._field.visible = enabled;
        this._clear.visible = enabled && (entries.length > 0 || unreadable);
        if (!enabled) {
            this._renderIntro();
            return;
        }
        if (unreadable) {
            this._list.add_child(wrapped("Andromeda couldn't read your older history, so new notifications are kept only until you sign out. " +
                'Clear history to start again.', 'quick-insert-subtitle'));
        }
        const found = searchHistory(entries, this._entry.get_text());
        if (!found.length) {
            this._message(entries.length ? 'No matching notifications' : 'No notifications yet',
                entries.length ? '' : 'New notifications are kept here for 7 days.');
            return;
        }
        const targets = new Map();
        for (const day of groupHistory(found, {limit: this._limit})) {
            this._list.add_child(new St.Label({text: day.label, style_class: 'quick-insert-section'}));
            for (const group of day.apps) {
                this._list.add_child(this._appHeader(group));
                for (const entry of group.entries)
                    this._list.add_child(this._row(entry, targets));
            }
        }
        if (found.length > this._limit) {
            const more = new St.Button({style_class: 'quick-insert-history-action', label: 'Show more', can_focus: true,
                x_align: Clutter.ActorAlign.CENTER});
            more.connect('clicked', () => {
                this._limit += PAGE;
                this.refresh();
            });
            this._list.add_child(more);
        }
    }

    _message(title, text) {
        const content = box({orientation: Clutter.Orientation.VERTICAL, style_class: 'quick-insert-history-message',
            x_expand: true, y_expand: true, y_align: Clutter.ActorAlign.CENTER});
        content.add_child(new St.Icon({icon_name: 'document-open-recent-symbolic', icon_size: 32, x_align: Clutter.ActorAlign.CENTER}));
        content.add_child(wrapped(title, 'quick-insert-title'));
        if (text)
            content.add_child(wrapped(text, 'quick-insert-subtitle'));
        this._list.add_child(content);
        return content;
    }

    _renderIntro() {
        const content = this._message('Keep a notification history?', 'Andromeda can keep the last 7 days of notifications from ' +
            'this computer and your phone. They stay on this computer. Sign-in codes it recognizes are left out.');
        this._turnOn = new St.Button({style_class: 'quick-insert-history-primary', label: 'Turn on', can_focus: true,
            x_align: Clutter.ActorAlign.CENTER});
        this._turnOn.connect('clicked', () => this._feature.turnOn());
        content.add_child(this._turnOn);
    }

    _appHeader({appKey, app, phone, entries: [{desktopId}]}) {
        const header = box({style_class: 'quick-insert-history-app'});
        const icon = phone ? symbol(this._feature.path, 'phone-symbolic')
            : desktopId && Shell.AppSystem.get_default().lookup_app(desktopId)?.get_icon();
        header.add_child(new St.Icon({...(icon ? {gicon: icon} : {icon_name: 'preferences-system-notifications-symbolic'}),
            icon_size: 20, y_align: Clutter.ActorAlign.CENTER}));
        const label = new St.Label({text: phone ? `${app} · Phone` : app, style_class: 'quick-insert-title', x_expand: true,
            y_align: Clutter.ActorAlign.CENTER});
        label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        header.add_child(label);
        const exclude = this._confirmButton({icon: 'view-conceal-symbolic', name: `Don't keep notifications from ${app}`,
            confirm: "Don't keep these?"}, () => {
            this._entry.grab_key_focus();
            this._feature.exclude(appKey, app);
        });
        this._scrollOnFocus(exclude);
        header.add_child(exclude);
        return header;
    }

    _target(entry, targets) {
        if (entry.uri)
            return () => openUri(entry.uri);
        if (!entry.phone) {
            return Shell.AppSystem.get_default().lookup_app(entry.desktopId || 'none')
                ? () => activateApp(entry.desktopId) : null;
        }
        if (!targets.has(entry.appKey))
            targets.set(entry.appKey, findPhoneApp(entry.package));
        const target = targets.get(entry.appKey);
        return target && (() => target.desktopId ? activateApp(target.desktopId) : openUri(target.uri));
    }

    _row(entry, targets) {
        const open = this._target(entry, targets);
        const content = box({orientation: Clutter.Orientation.VERTICAL, x_expand: true});
        const top = box({style_class: 'quick-insert-history-top'});
        const title = new St.Label({text: entry.title || entry.app, style_class: 'quick-insert-title', x_expand: true});
        title.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        const time = formatTime(GLib.DateTime.new_from_unix_local(Math.floor(entry.time / 1000)), {timeOnly: true}).trim();
        top.add_child(title);
        top.add_child(new St.Label({text: time, style_class: 'quick-insert-subtitle', y_align: Clutter.ActorAlign.CENTER}));
        content.add_child(top);
        if (entry.body)
            content.add_child(wrapped(entry.body, 'quick-insert-subtitle'));
        // The title can be cut off, so always say where a link goes.
        const host = entry.uri && findPhoneNotificationLink('', entry.uri)?.host;
        if (host)
            content.add_child(wrapped(`Opens ${host}`, 'quick-insert-subtitle'));
        const row = new St.Button({style_class: 'quick-insert-history-row', child: content, x_expand: true, can_focus: true,
            reactive: Boolean(open), accessible_name: [entry.title, entry.body, host && `Opens ${host}`, time].filter(Boolean).join(', ')});
        if (open) {
            row.connect('clicked', () => {
                this.close();
                open();
            });
        }
        this._scrollOnFocus(row);
        return row;
    }

    _scrollOnFocus(actor) {
        actor.connect('key-focus-in', () => {
            if (Clutter.get_current_event()?.type() !== Clutter.EventType.BUTTON_PRESS)
                ensureActorVisibleInScrollView(this._scroll, actor);
        });
    }

    close(animate = true) {
        if (!this.isOpen)
            return;
        this.isOpen = false;
        if (this._refreshId)
            GLib.source_remove(this._refreshId);
        this._refreshId = 0;
        Main.layoutManager.disconnectObject(this);
        Main.sessionMode.disconnectObject(this);
        const grab = this._grab;
        this._grab = null;
        grab.disconnectObject(this);
        Main.popModal(grab);
        hideSheet(this._surfaces, animate, () => this._destroyRoot());
    }

    _destroyRoot() {
        const root = this._root;
        this._root = null;
        this._surfaces = null;
        this._sheet = null;
        if (!root)
            return;
        root.disconnectObject(this);
        global.focus_manager.remove_group(root);
        root.destroy();
    }

    destroy() {
        this.close(false);
        this._destroyRoot();
        unregisterGlassProvider(this._glass);
    }
}
