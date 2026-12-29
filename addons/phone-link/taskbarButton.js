import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';
import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {appMenuIcon} from '../../lib/appIconMenu.js';
import {DeskIcon} from '../../lib/deskIcon.js';
import {GroupedMenu, setMenuItemIcon} from '../../lib/groupedMenu.js';
import {MOTIONS as PILL_ICON_MOTIONS} from '../../lib/taskbarIconMotion.js';
import {isUserSession} from '../../lib/sessionMode.js';
import {wantsLightClass} from '../../lib/shellStyle.js';
import {taskbarPhoneGlowAllowed} from '../../lib/taskbarDots.js';

const ALERT_OUT = 450;
const MOTION_IDS = {open: 'P3', close: 'P3', connect: 'P4', disconnect: 'P4',
    note: 'P5', arrive: 'P6', paired: 'P6'};

const PhoneSilentBadgePosition = GObject.registerClass(
class PhoneSilentBadgePosition extends Clutter.Constraint {
    vfunc_update_allocation(actor, box) {
        const face = actor.get_parent();
        const pill = face.get_parent();
        const stack = pill.get_parent();
        const button = stack.get_parent();
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const size = Math.round(16 * scale);
        const inset = 2 * scale;
        const x = stack.allocation.x1 + pill.allocation.x1 + face.allocation.x1;
        const y = stack.allocation.y1 + pill.allocation.y1 + face.allocation.y1;
        box.init_rect(Math.round(button.allocation.get_width() - x - inset - size),
            Math.round(inset - y), size, size);
    }
});

const TaskbarPhoneButton = GObject.registerClass(
class TaskbarPhoneButton extends St.Button {
    _init(settings, face, params) {
        super._init(params);
        this._settings = settings;
        this._phoneName = params.accessible_name;
        // The badge has no minimum size, and its natural size is smaller than the pill.
        const badge = this._silentBadge = new St.Bin({style_class: 'andromeda-taskbar-phone-silent',
            min_width: 0, min_height: 0, reactive: false, accessible_role: Atk.Role.REDUNDANT_OBJECT,
            child: new St.Icon({icon_name: 'notifications-disabled-symbolic',
                x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER})});
        badge.add_accessible_state(Atk.StateType.HORIZONTAL);
        Shell.util_set_hidden_from_pick(badge, true);
        badge.add_constraint(new PhoneSilentBadgePosition());
        face.add_child(badge);
        settings.connectObject('changed::phone-silent', () => this._syncSilent(), this);
        this.connect('destroy', () => settings.disconnectObject(this));
        this._syncSilent();
    }

    set phoneName(name) {
        this._phoneName = name;
        this._syncSilent();
    }

    _syncSilent() {
        const silent = this._settings.get_boolean('phone-silent');
        this._silentBadge.visible = silent;
        this.accessible_name = this._tooltipName = silent ? `${this._phoneName}, silent` : this._phoneName;
    }
});

// Phone Link's pill on one taskbar. The bar places `slot`, asks for `reserve` and
// `panelOpen`, and calls sync, stopMotion, stopAlert, popupMenu, closePanel and stop.
export class PhoneTaskbarButton {
    constructor(bar, kit) {
        this._bar = bar;
        this._kit = kit;
        const feature = bar.feature;
        const sizes = bar._sizes;
        const side = bar._side;
        const orientation = bar._orientation;
        this.reserve = sizes.phoneReserve;
        this._glyph = new DeskIcon({style_class: 'andromeda-taskbar-launcher-glyph', icon_size: sizes.pillGlyph,
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        const face = new St.Widget({layout_manager: new Clutter.BinLayout(), x_expand: true, y_expand: true});
        face.add_accessible_state(orientation);
        const fill = this._alertFill = new St.Widget({style_class: 'andromeda-taskbar-phone-alert-fill',
            x_expand: true, y_expand: true, opacity: 0, accessible_role: Atk.Role.REDUNDANT_OBJECT});
        fill.add_accessible_state(Atk.StateType.HORIZONTAL);
        Shell.util_set_hidden_from_pick(fill, true);
        fill.hide();
        face.add_child(fill);
        face.add_child(this._glyph);
        this._motion = new kit.PillIconMotion(this._glyph, orientation, sizes.pillGlyph);
        face.add_child(this._motion);
        this._alertTimeout = 0;
        const {width, height} = sizes.phonePill;
        const pill = new St.Bin({style_class: 'andromeda-taskbar-launcher-pill andromeda-taskbar-phone-pill',
            style: side ? kit.pillStyle(height, width) : kit.pillStyle(width, height),
            child: face});
        pill.add_accessible_state(orientation);
        const stack = new St.Widget({layout_manager: new Clutter.BinLayout(),
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        stack.add_accessible_state(orientation);
        // The CSS-sized pill supplies the preferred size. The glow fills that
        // box behind the pill, so its shadow reaches past the opaque fill.
        this._glow = kit.createNotificationGlow(sizes, {x_expand: true, y_expand: true});
        stack.add_child(this._glow);
        stack.add_child(pill);
        this.button = new TaskbarPhoneButton(feature._settings, face, {
            style_class: 'andromeda-taskbar-launcher andromeda-taskbar-phone',
            style: `width: ${width}px; height: ${sizes.appButton}px;`,
            can_focus: true, track_hover: true, accessible_name: 'Phone Link',
            accessible_role: Atk.Role.TOGGLE_BUTTON,
            // Googlebook keeps 8 dp around each taskbar item, so 16 between the launcher
            // pill and this one and none after it. The slot's BinLayout centers a child that
            // doesn't expand; END follows RTL. The side slot pads in CSS.
            x_expand: !side,
            x_align: side ? Clutter.ActorAlign.CENTER : Clutter.ActorAlign.END,
            y_align: Clutter.ActorAlign.CENTER,
            child: stack});
        kit.addPressSquish(this.button, stack);
        this.button._bar = bar;
        this.button.add_accessible_state(orientation);
        this._glyph.add_accessible_state(orientation);
        const {top, bottom} = sizes.sidePhonePadding;
        this.slot = new St.Bin({style_class: 'andromeda-taskbar-phone-slot', x_expand: false, child: this.button,
            style: side
                ? `width: ${sizes.thickness}px; height: ${width}px; padding: ${top}px 0 ${bottom}px 0;`
                : `width: ${sizes.phoneReserve}px; height: ${sizes.appButton}px;`});
        this.slot.add_accessible_state(orientation);
        this.button.connect('clicked', () => {
            if (feature.interactive) {
                bar._finishAlignmentSlide();
                this._phone?.toggle(this.button);
            }
        });
        this.button.connect('popup-menu', () => this.popupMenu());
        const rightClick = new Clutter.ClickGesture({
            required_button: Clutter.BUTTON_SECONDARY, recognize_on_press: true});
        rightClick.connect('recognize', () => this.popupMenu());
        this.button.add_action(rightClick);
        const longPress = new Clutter.LongPressGesture();
        longPress.connect('should-handle-sequence', (_gesture, event) =>
            event.type() === Clutter.EventType.TOUCH_BEGIN);
        longPress.connect('recognize', () => this.popupMenu());
        this.button.add_action(longPress);
        this.button.connect('notify::hover', () => this.button.hover
            ? feature.queueTooltip(this.button) : feature.queueTooltipHide(this.button));
        this.button.connectObject('notify::mapped', button => {
            if (!button.mapped)
                this.stopAlert();
        }, this);
    }

    // The bar can outlive the feature: Phone Link turned off only hides the pill.
    get _phone() { return this._bar.feature._extension._features.get('phone'); }

    get panelOpen() {
        const phone = this._phone;
        return Boolean(phone?.panelOpen && phone._panel?.button === this.button);
    }

    closePanel() {
        const phone = this._phone;
        if (phone?._panel?.button === this.button)
            phone.close(false);
    }

    // The pill's own menu (right-click, long press, Menu key).
    popupMenu() {
        const phone = this._phone;
        const bar = this._bar;
        const feature = bar.feature;
        if (!feature.interactive || !phone?._enabled)
            return;
        bar._finishAlignmentSlide();
        feature.hideTooltip();
        feature.closeMenus();
        phone.close(false);
        if (!this.menu) {
            this.menu = new PopupMenu.PopupMenu(this.button, 0.5, bar._menuSide);
            for (const name of ['andromeda-desktop-menu', 'andromeda-taskbar-menu'])
                this.menu.actor.add_style_class_name(name);
            this.menu.actor.set_style(`-boxpointer-gap: ${bar._sizes.popupGap}px;`);
            Main.uiGroup.add_child(this.menu.actor);
            this.menu.actor.hide();
            bar.menuManager.addMenu(this.menu);
            const settings = new PopupMenu.PopupMenuItem('Phone Link settings');
            setMenuItemIcon(settings, appMenuIcon('settings'));
            settings.connect('activate', () => this._phone?.openPreferences());
            const off = new PopupMenu.PopupMenuItem('Turn off Phone Link');
            setMenuItemIcon(off, appMenuIcon('mobile-off'));
            off.connect('activate', () => feature.turnOffAddon({key: 'phone-enabled', page: 'phone',
                name: 'Phone Link', icon: 'phone-symbolic'}));
            for (const item of [settings, off])
                this.menu.addMenuItem(item);
            new GroupedMenu(this.menu).setGroups([[settings, off]]);
            this.menu.connectObject('open-state-changed', (_menu, open) => {
                if (open)
                    this.stopAlert();
                feature.menuOpenChanged(open);
            }, bar);
        }
        this.menu.actor[wantsLightClass()
            ? 'add_style_class_name' : 'remove_style_class_name']('andromeda-taskbar-light');
        this.menu.open();
    }

    sync() {
        if (this._bar._destroying)
            return;
        const phone = this._phone;
        const visible = Boolean(phone?._enabled && isUserSession(Main.sessionMode));
        const changed = this.slot.visible !== visible;
        if (visible) {
            const view = phone.view;
            this.button.phoneName = view.name;
            const previousGlyph = this.glyphName;
            const glyphChanged = previousGlyph !== view.glyph;
            const pairingArrival = !glyphChanged && view.glyph === 'add-to-home-screen' &&
                view.state === 'pairing' && this._viewState !== 'pairing';
            this._viewState = view.state;
            const checked = phone.panelOpen && phone._panel.button === this.button;
            const checkedChanged = this.button.checked !== checked;
            this.button.checked = checked;

            // Resolve both changes together so a checked change cannot interrupt a glyph transition.
            if (changed || !previousGlyph) {
                this._setGlyph(view.glyph);
            } else if (glyphChanged || pairingArrival) {
                let key;
                if (view.glyph === 'add-to-home-screen')
                    key = 'arrive';
                else if (view.glyph === 'phone')
                    key = previousGlyph === 'mobile-off' ? 'connect' : 'paired';
                else if (previousGlyph === 'phone' && view.glyph === 'mobile-off')
                    key = 'disconnect';
                if (key) {
                    this.playMotion(key, view.glyph);
                } else {
                    if (this.button.mapped)
                        this._motion.stop();
                    this._setGlyph(view.glyph);
                }
            } else if (checkedChanged) {
                this.playMotion(checked ? 'open' : 'close');
            }
        }
        this.slot.visible = visible;
        if (changed && this._bar._overflow)
            this._bar._syncOverflow();
    }

    _setGlyph(glyph) {
        if (this.glyphName === glyph)
            return;
        this.glyphName = glyph;
        this._glyph.gicon = new Gio.FileIcon({file: Gio.File.new_for_path(
            `${this._bar.feature._extension.path}/icons/${glyph}-symbolic.svg`)});
    }

    playMotion(key, glyph) {
        const id = MOTION_IDS[key];
        const motion = PILL_ICON_MOTIONS[id]?.[key];
        if (!motion || this._bar._destroying || !this.glyphName || !isUserSession(Main.sessionMode) ||
            (key === 'note' && this.glyphName !== 'phone'))
            return false;
        const from = this.glyphName;
        glyph ??= motion.to ?? from;
        this._setGlyph(glyph);
        return this._bar.mapped && this._motion.play(id, key, from, glyph);
    }

    buzz() {
        if (!this.playMotion('note'))
            return false;
        const settings = St.Settings.get();
        const bar = this._bar;
        if (taskbarPhoneGlowAllowed({
            mapped: this.button.mapped,
            barShown: bar.visible && bar.mapped && !bar._hidden,
            menuOpen: this.menu?.isOpen === true,
            animations: settings.enable_animations,
            reducedMotion: settings.reducedMotion === St.ReducedMotion.REDUCE,
            highContrast: settings.high_contrast,
        })) {
            this._kit.startNotificationGlow(this._glow);
            this._startAlert();
        }
        return true;
    }

    _startAlert() {
        const fill = this._alertFill;
        fill.remove_all_transitions();
        this._cancelAlertTimeout();
        fill.show();
        this.button.add_style_class_name('andromeda-taskbar-phone-alert');
        // Start the fade on the same schedule even when the fill is already fully opaque.
        this._alertTimeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.round(adjustAnimationTime(1200)), () => {
            this._alertTimeout = 0;
            let fade;
            const clearGlyph = () => {
                fade?.disconnectObject(this);
                fade = null;
                if (!this._bar._destroying)
                    this.button.remove_style_class_name('andromeda-taskbar-phone-alert');
            };
            fill.ease({opacity: 0, duration: ALERT_OUT, mode: Clutter.AnimationMode.EASE_IN_OUT_QUAD,
                onStopped: clearGlyph, onComplete: () => fill.hide()});
            fade = fill.get_transition('opacity');
            fade?.connectObject('new-frame', timeline => {
                if (timeline.get_progress() >= 0.5)
                    clearGlyph();
            }, this);
            return GLib.SOURCE_REMOVE;
        });
        if (fill.opacity !== 255)
            fill.ease({opacity: 255, duration: 150, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
    }

    _cancelAlertTimeout() {
        if (this._alertTimeout)
            GLib.source_remove(this._alertTimeout);
        this._alertTimeout = 0;
    }

    stopAlert() {
        this._cancelAlertTimeout();
        this._alertFill.remove_all_transitions();
        this._alertFill.opacity = 0;
        this._alertFill.hide();
        this.button.remove_style_class_name('andromeda-taskbar-phone-alert');
        this._kit.stopNotificationGlow(this._glow);
    }

    stopMotion() {
        this._motion.stop();
    }

    // The bar is going away and destroys the actors itself.
    barDestroyed() {
        this._cancelAlertTimeout();
        this.closePanel();
    }

    stop() {
        this.button.disconnectObject(this);
        this.stopMotion();
        this.stopAlert();
    }
}
