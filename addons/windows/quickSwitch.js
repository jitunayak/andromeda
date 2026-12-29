import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from '../../lib/st.js';

import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {liveAppIcon} from '../../lib/appIdentity.js';
import {settleChildStyles} from '../../lib/childStyles.js';
import {deskName} from '../../lib/desksSettings.js';
import {EdgeFadeEffect} from '../../lib/edgeFade.js';
import {firstSelection, quickSwitchWindows, sameAppWindows} from '../../lib/quickSwitchWindows.js';
import {isLightShell, wantsLightClass, connectShellStyle, disconnectShellStyle} from '../../lib/shellStyle.js';
import {cubicBezier} from '../../lib/easing.js';
import {registerGlassProvider, unregisterGlassProvider} from '../../lib/glassRegistration.js';
import {RevealBounds, RoundedBoxClip} from '../../lib/roundedClip.js';
import {subtractBar, taskbarEdge, taskbarTable} from '../../lib/taskbarGeometry.js';
import {ShadowPreparation} from '../../lib/shadowPreparation.js';
import {addSoftShadow, removeSoftShadow} from '../../lib/softShadow.js';
import {easeActor, motionTime, STANDARD_DECELERATE} from '../../lib/motion.js';
import {setReactiveQuiet} from '../../lib/quietReactive.js';
import {QuietFocusWidget} from '../../lib/quietFocus.js';
import {previewCorners, setCloneHost} from '../../lib/windowCorners.js';

const BINDINGS = ['switch-applications', 'switch-applications-backward',
    'switch-windows', 'switch-windows-backward', 'switch-group', 'switch-group-backward'];
const PREFIX = 'andromeda-quick-switch';
const POPUP_DELAY_TIMEOUT = 150;
const SHADOW_BLUR = 40;
const SHADOW_RADIUS = 28;
const CARD_WIDTH = 168;
const CARD_HEIGHT = 276;
const SPACING = 16;
const FADE = 56;
const INSET = 17; // 16 padding inside the 1px stroke.
const RING = 8; // 3px stroke with its inner edge 5px outside the card.
const BUTTON_WIDTH = 36;
const clamp = value => Math.max(0, Math.min(1, value));
const standard = cubicBezier(0.2, 0, 0, 1);
const accelerate = cubicBezier(0.3, 0, 0.8, 0.15);
const decelerate = cubicBezier(0.05, 0.7, 0.1, 1);
// Android's emphasized path joins these two cubics at (1/6, 0.4).
const emphasized = value => value < 1 / 6
    ? 0.4 * accelerate(value * 6) : 0.4 + 0.6 * decelerate((value - 1 / 6) * 6 / 5);

function container(actor) {
    actor.add_accessible_state(Atk.StateType.HORIZONTAL);
    return actor;
}

function styleStop() {
    return new Clutter.Actor({width: 0, height: 0, reactive: false});
}

function primaryModifier(mask) {
    let primary = 0;
    for (; mask; mask >>>= 1)
        primary = primary ? primary * 2 : 1;
    return primary;
}

const SwitchSurface = GObject.registerClass(
class SwitchSurface extends St.Widget {
    _init() {
        super._init({style_class: PREFIX, visible: false, reactive: true});
        container(this);
        this.inner = container(new St.Widget());
        this.add_child(this.inner);
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        // Positions already include the stroke and padding. Keep the fixed-size
        // cards independent of St's CSS content-box and minimum-size adjustments.
        this.inner.allocate(new Clutter.ActorBox({x1: 0, y1: 0,
            x2: box.get_width(), y2: box.get_height()}));
    }
});

const WindowThumbnail = GObject.registerClass(
class WindowThumbnail extends St.Widget {
    _init(window, scale, glass) {
        super._init({style_class: `${PREFIX}-thumbnail`, clip_to_allocation: true});
        container(this);
        const source = window.get_compositor_private();
        if (source) {
            this._clone = new Clutter.Clone({source});
            this.add_child(this._clone);
            setCloneHost(source, this, 'plain');
        }
        const radius = 16 * scale;
        const offscreen = () => new RoundedBoxClip(radius, {local: true});
        // Glass flattens the panel. Copying from that buffer would wrap it in JS, which can keep it alive until the next collection.
        const clip = glass ? offscreen() : previewCorners(Main.layoutManager.primaryIndex, {radius}, offscreen);
        this.add_effect_with_name(`${PREFIX}-clip`, clip);
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        if (!this._clone?.source)
            return;
        const width = box.get_width(), height = box.get_height();
        const source = this._clone.source;
        const scale = Math.max(width / Math.max(1, source.width), height / Math.max(1, source.height));
        const w = source.width * scale, h = source.height * scale;
        this._clone.allocate(new Clutter.ActorBox({x1: (width - w) / 2, y1: (height - h) / 2,
            x2: (width + w) / 2, y2: (height + h) / 2}));
    }
});

export class QuickSwitchFeature {
    constructor(extension, settings) {
        this._extension = extension;
        this._settings = settings;
    }

    enable() {
        this._enabled = true;
        this.isOpen = false;
        this._root = this._row = null;
        this._delayId = this._modifierLater = 0;
        this._timeline = this._widthTimeline = null;
        this._switch = null;
        this._fade = this._fadeStrips = this._fadeStrengths = null;
        this._switcherSettings = new Gio.Settings({schema_id: 'org.gnome.shell.app-switcher'});
        this._wmSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
        this._switcherSettings.connectObject('changed::current-workspace-only', () => {
            if (this.isOpen)
                this._updateWindows(false);
        }, this);
        this._cards = [];
        this._shadowPreparation = new ShadowPreparation(SHADOW_BLUR, SHADOW_RADIUS);
        this._glass = registerGlassProvider(update => {
            if (this._row)
                this._registerGlass(update);
        });
        this._stockHandler = Main.wm._startSwitcher.bind(Main.wm);
        // Retained callbacks must still work after the feature has been disabled.
        this._handler = (...args) => this._enabled ? this._startSwitcher(...args) : this._stockHandler(...args);
        for (const name of BINDINGS)
            Main.wm.setCustomKeybindingHandler(name, Shell.ActionMode.NORMAL, this._handler);
        Main.layoutManager.connectObject('monitors-changed', () => this.close(false),
            'system-modal-opened', () => this.close(false), this);
        // A strut change (e.g. the shelf leaving always-show) moves the popup instead of closing it.
        global.display.connectObject('workareas-changed', () => {
            if (this._panel)
                this._place();
        }, this);
        global.workspace_manager.connectObject('active-workspace-changed', () => {
            if (this.isOpen)
                this.close(false);
        }, this);
        this._themeContext = St.ThemeContext.get_for_stage(global.stage);
        this._themeContext.connectObject('notify::scale-factor', () => this.close(false), this);
        this._settings.connectObject('changed::taskbar-always-show', () => this.close(false),
            'changed::taskbar-position', () => this.close(false), this);
        connectShellStyle(() => this._syncStyle(), this);
    }

    _startSwitcher(_display, _window, _event, binding) {
        const backward = binding.is_reversed();
        if (this.isOpen) {
            this._move(backward ? -1 : 1, true);
            return;
        }
        this.close(false);
        this._scale = this._themeContext.scale_factor;
        const focused = global.display.focus_window?.find_root_ancestor();
        // A window just moved to another desk can keep the focus.
        this._focused = focused?.located_on_workspace(global.workspace_manager.get_active_workspace()) ? focused : null;
        this._windows = [];
        this._switchFocused = false;
        this._sameApp = ['switch-group', 'switch-group-backward'].includes(binding.get_name());
        this._updateWindows(backward);
        this._modifierMask = primaryModifier(binding.get_mask());
        this._root = container(new QuietFocusWidget({reactive: true, can_focus: true, accessible_name: 'Recent windows'}));
        this._root.add_constraint(new Clutter.BindConstraint({source: global.stage,
            coordinate: Clutter.BindCoordinate.ALL}));
        this._panel = new SwitchSurface();
        // Plain actors keep the root's first and last visible children stable.
        this._root.add_child(styleStop());
        this._root.add_child(this._panel);
        this._root.add_child(styleStop());
        this._content = this._panel.inner;
        Main.uiGroup.add_child(this._root);
        this._place();
        this._select(this._selectedIndex);
        this._keyController = new Clutter.KeyController();
        this._keyController.connectObject('key-press', controller => this._keyPress(controller),
            'modifier-change', () => {
                // The event's state is its own device's: another keyboard (or a
                // virtual one going away) reports no Alt while Alt is still held.
                // Read the seat's state, as stock's switcher does on key release.
                if (this.isOpen && this._modifierReleased())
                    this._finish();
                return Clutter.EVENT_STOP;
            }, this);
        this._root.add_action(this._keyController);
        this._root.connectObject('captured-event', (_actor, event) => {
            if (event.type() === Clutter.EventType.SCROLL) {
                if (this.isOpen)
                    this._scroll(event);
                return Clutter.EVENT_STOP;
            }
            if (!this.isOpen)
                return Clutter.EVENT_PROPAGATE;
            const actor = global.stage.get_event_actor(event);
            if (event.type() === Clutter.EventType.MOTION && this._panel.visible) {
                if (actor && this._switch && this._switch.contains(actor)) {
                    this._mouseActive = false;
                    return Clutter.EVENT_PROPAGATE;
                }
                this._mouseActive = true;
                const index = actor ? this._cards.findIndex(card => card.button.contains(actor)) : -1;
                if (index >= 0)
                    this._select(index, true, this._row.get_transition('translation-x') ? null : {duration: 200});
            } else if (event.type() === Clutter.EventType.BUTTON_PRESS && (!actor || !this._panel.contains(actor))) {
                this.close();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        }, this);
        this.isOpen = true;
        this._grab = Main.pushModal(this._root, {actionMode: Shell.ActionMode.POPUP});
        if (this._grab.is_revoked()) {
            this.close(false);
            return;
        }
        this._grab.connectObject('notify::revoked', () => this.close(false), this);
        this._root.grab_key_focus();
        // Alt may already have been released before we took the grab.
        if (this._modifierReleased()) {
            this._finish();
            return;
        }
        this._modifierLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._modifierLater = 0;
            if (this._modifierReleased())
                this._finish();
            return GLib.SOURCE_REMOVE;
        });
        this._delayId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, POPUP_DELAY_TIMEOUT, () => {
            this._delayId = 0;
            if (this._modifierReleased()) {
                this._finish();
            } else {
                this._scale = this._themeContext.scale_factor;
                this._buildControls();
                this._buildCards();
                this._syncStyle();
                settleChildStyles(this._panel);
                this._place();
                this._select(this._selectedIndex);
                Main.osdWindowManager.hideAll();
                if (this._glass.update)
                    this._registerGlass(this._glass.update);
                this._panel.show();
                this._animate(true);
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    // The panel fades as a whole, so it is both the glass host and its source (spec 136 Rev 8).
    _registerGlass(update) {
        update(this._panel, () => ({flatten: true, sources: [{actor: this._panel}]}));
    }

    _modifierReleased() {
        return this._modifierMask !== 0 && !(global.get_pointer()[2] & this._modifierMask);
    }

    _updateWindows(backward) {
        this._clearCards();
        this._mouseActive = false;
        this._scrollOffset = 0;
        this._workspace = global.workspace_manager.get_active_workspace();
        this._currentOnly = this._switcherSettings.get_boolean('current-workspace-only');
        this._windows = quickSwitchWindows(global.display.get_tab_list(Meta.TabList.NORMAL_ALL_MRU, null),
            this._focused, this._workspace, this._currentOnly);
        if (this._sameApp) {
            const tracker = Shell.WindowTracker.get_default();
            this._windows = sameAppWindows(this._windows, this._focused, window => tracker.get_window_app(window));
        }
        for (const window of this._windows)
            window.connectObject('unmanaged', () => this.close(false), this);
        this._selectedIndex = firstSelection(this._windows, this._focused, backward);
        if (!this._row)
            return;
        this._syncSwitch();
        this._buildCards();
        this._place(true);
        this._select(this._selectedIndex);
    }

    _buildControls() {
        this._viewport = container(new St.Widget({clip_to_allocation: true}));
        // The scroll buttons show and hide with overflow; stops keep the ends still.
        this._content.add_child(styleStop());
        if (global.workspace_manager.n_workspaces > 1) {
            this._switchRing = container(new St.Widget({style_class: `${PREFIX}-track-ring`}));
            this._content.add_child(this._switchRing);
            this._switch = new St.BoxLayout({style_class: `${PREFIX}-track`, reactive: true,
                accessible_name: 'Windows to show', accessible_role: Atk.Role.PANEL});
            this._content.add_child(this._switch);
            this._switch.add_child(styleStop());
            this._segments = ['All desks', 'Current desk'].map((label, index) => {
                const button = new St.Button({label, style_class: `${PREFIX}-segment`, toggle_mode: true,
                    accessible_role: Atk.Role.RADIO_BUTTON});
                button.connectObject('clicked', () => this._chooseDesk(index === 1), this);
                this._switch.add_child(button);
                return button;
            });
            this._switch.add_child(styleStop());
            this._syncSwitch();
        }
        this._content.add_child(this._viewport);
        if (this._glass.update) {
            this._fade = new EdgeFadeEffect(FADE * this._scale);
            this._viewport.add_effect(new RevealBounds());
            this._viewport.add_effect(this._fade);
        } else {
            this._fadeStrips = ['left', 'right'].map(side => {
                const strip = new St.Widget({style_class: `${PREFIX}-fade ${PREFIX}-fade-${side}`,
                    reactive: false, opacity: 0});
                this._content.add_child(strip);
                return strip;
            });
        }
        this._row = container(new St.Widget());
        this._viewport.add_child(this._row);
        this._row.connectObject('notify::translation-x', () => this._syncFade(), this);
        // Keep the same child pseudo-classes on every card slot.
        this._rowEnd = styleStop();
        this._row.add_child(styleStop());
        this._row.add_child(this._rowEnd);
        this._back = this._scrollButton(-1, 'go-previous-symbolic', 'Scroll left');
        this._forward = this._scrollButton(1, 'go-next-symbolic', 'Scroll right');
        this._content.add_child(styleStop());
    }

    _chooseDesk(currentOnly) {
        if (this.isOpen && currentOnly !== this._currentOnly)
            this._switcherSettings.set_boolean('current-workspace-only', currentOnly);
        this._syncSwitch();
    }

    _syncSwitch() {
        if (this._switch) {
            this._segments[0].checked = !this._currentOnly;
            this._segments[1].checked = this._currentOnly;
        }
    }

    _focusSwitch(focused) {
        if (focused === this._switchFocused)
            return;
        this._switchFocused = focused;
        if (focused)
            this._switchRing.add_style_pseudo_class('focus');
        else if (this._switch)
            this._switchRing.remove_style_pseudo_class('focus');
    }

    _buildCards() {
        const scale = this._scale;
        const tracker = Shell.WindowTracker.get_default();
        for (const [index, window] of this._windows.entries()) {
            const slot = container(new St.Widget({x: (RING + index * (CARD_WIDTH + SPACING)) * scale,
                y: RING * scale, width: CARD_WIDTH * scale, height: CARD_HEIGHT * scale}));
            this._row.insert_child_below(slot, this._rowEnd);
            const ring = container(new St.Widget({style_class: `${PREFIX}-ring`,
                x: -RING * scale, y: -RING * scale,
                width: (CARD_WIDTH + 2 * RING) * scale, height: (CARD_HEIGHT + 2 * RING) * scale}));
            slot.add_child(ring);
            const desk = window.located_on_workspace(this._workspace) || window.is_on_all_workspaces()
                ? null : deskName(this._wmSettings, window.get_workspace().index());
            const button = new St.Button({style_class: `${PREFIX}-card`, track_hover: true,
                can_focus: true, width: CARD_WIDTH * scale, height: CARD_HEIGHT * scale,
                accessible_name: window.get_title() ?? 'Window'});
            slot.add_child(button);
            const overlay = container(new St.Widget());
            button.set_child(overlay);
            const preview = new WindowThumbnail(window, scale, !!this._glass.update);
            preview.set_size(CARD_WIDTH * scale, CARD_HEIGHT * scale);
            overlay.add_child(preview);
            const icon = liveAppIcon(tracker.get_window_app(window), 52, 'application-x-executable');
            icon.set_position((CARD_WIDTH - 52) / 2 * scale, (CARD_HEIGHT - 52) / 2 * scale);
            overlay.add_child(icon);
            const title = new St.Label({style_class: `${PREFIX}-title`, text: window.get_title() ?? 'Window',
                x: 8 * scale, width: (CARD_WIDTH - 16) * scale});
            title.add_constraint(new Clutter.AlignConstraint({source: overlay,
                align_axis: Clutter.AlignAxis.Y_AXIS, factor: 1}));
            title.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            title.clutter_text.single_line_mode = true;
            overlay.add_child(title);
            let badge = null;
            if (desk) {
                badge = new St.BoxLayout({style_class: `${PREFIX}-desk`});
                badge.add_child(new St.Icon({gicon: Gio.icon_new_for_string(`${this._extension.path}/icons/desk-symbolic.svg`),
                    icon_size: 14, y_align: Clutter.ActorAlign.CENTER}));
                const label = new St.Label({text: desk, y_align: Clutter.ActorAlign.CENTER});
                label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
                label.clutter_text.single_line_mode = true;
                badge.add_child(label);
                overlay.add_child(badge);
                button.accessible_name = `${title.text}, ${desk}`;
            }
            button.connectObject('clicked', () => {
                this._select(index, true);
                this._finish();
            }, 'notify::hover', () => {
                if (button.hover && this._mouseActive)
                    this._select(index, true);
                else if (!button.hover && index === this._selectedIndex) {
                    ring.remove_style_pseudo_class('hover');
                    ring.add_style_pseudo_class('focus');
                }
            }, this);
            window.connectObject('notify::title', () => {
                title.text = window.get_title() ?? 'Window';
                button.accessible_name = desk ? `${title.text}, ${desk}` : title.text;
            }, 'size-changed', () => preview.queue_relayout(), this);
            this._cards.push({window, button, ring, preview, badge});
        }
        if (!this._windows.length) {
            const empty = container(new St.BoxLayout({style_class: `${PREFIX}-empty`,
                orientation: Clutter.Orientation.VERTICAL, x: RING * scale, y: RING * scale,
                width: CARD_WIDTH * scale, height: CARD_HEIGHT * scale,
                x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER}));
            empty.add_child(new St.Icon({icon_name: 'view-restore-symbolic', icon_size: 32,
                x_align: Clutter.ActorAlign.CENTER, y_expand: true, y_align: Clutter.ActorAlign.END}));
            empty.add_child(new St.Label({text: 'No recent items', x_align: Clutter.ActorAlign.CENTER,
                y_expand: true, y_align: Clutter.ActorAlign.START}));
            this._row.insert_child_below(empty, this._rowEnd);
        }
    }

    _clearCards() {
        for (const window of this._windows)
            window.disconnectObject(this);
        for (const {button} of this._cards)
            button.disconnectObject(this);
        this._cards = [];
        if (this._row) {
            for (const child of this._row.get_children().slice(1, -1))
                child.destroy();
        }
    }

    _scrollButton(direction, icon, name) {
        const button = container(new St.Button({style_class: `${PREFIX}-scroll`, accessible_name: name,
            can_focus: true, width: BUTTON_WIDTH * this._scale, height: 64 * this._scale,
            child: new St.Icon({icon_name: icon, icon_size: 20})}));
        button.connectObject('clicked', () => this._scrollBy(direction), this);
        this._content.add_child(button);
        return button;
    }

    _place(animate = false) {
        this._stopWidthAnimation();
        if (this._row) {
            this._row.remove_transition('translation-x');
            this._row.translation_x = 0;
        }
        const monitor = Main.layoutManager.primaryMonitor;
        const area = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
        const scale = this._scale;
        const edge = taskbarEdge(this._settings);
        const bar = this._extension._features.get('taskbar')?.getBarRect(Main.layoutManager.primaryIndex);
        const side = bar && edge !== 'bottom';
        const available = side ? subtractBar(area, bar, edge) : area;
        this._totalWidth = Math.max(1, this._windows.length) * (CARD_WIDTH + SPACING) - SPACING;
        let trackWidth = 0, trackHeight = 0;
        if (this._switch) {
            this._switch.ensure_style();
            for (const button of this._segments) {
                button.ensure_style();
                button.set_size(-1, -1);
            }
            const segmentWidth = Math.max(116 * scale,
                ...this._segments.map(button => Math.ceil(button.get_preferred_width(-1)[1])));
            const segmentHeight = Math.max(34 * scale,
                ...this._segments.map(button => Math.ceil(button.get_preferred_height(segmentWidth)[1])));
            for (const button of this._segments)
                button.set_size(segmentWidth, segmentHeight);
            this._switch.queue_relayout();
            trackWidth = Math.ceil(this._switch.get_preferred_width(-1)[1]);
            trackHeight = Math.ceil(this._switch.get_preferred_height(trackWidth)[1]);
            this._switchRing.set_size(trackWidth + 10 * scale, trackHeight + 10 * scale);
        }
        for (const {badge} of this._cards) {
            if (!badge)
                continue;
            badge.ensure_style();
            for (const child of badge.get_children())
                child.ensure_style();
            badge.width = -1;
            const width = Math.min(152 * scale, Math.ceil(badge.get_preferred_width(-1)[1]));
            badge.set_position(Math.round((CARD_WIDTH * scale - width) / 2), 12 * scale);
            badge.width = width;
        }
        const width = Math.min(Math.max(this._totalWidth, trackWidth / scale) + 2 * INSET,
            (side ? available.width : monitor.width) / scale - 32);
        const overflow = width < this._totalWidth + 2 * INSET;
        const buttons = overflow ? 2 * (BUTTON_WIDTH + SPACING) : 0;
        // Keep the scroll position up to date through key repeats before the row exists.
        this._viewWidth = width - 2 * INSET - buttons;
        if (!this._row)
            return;
        const extra = trackHeight ? trackHeight + SPACING * scale : 0;
        const height = (CARD_HEIGHT + 2 * INSET) * scale + extra;
        // The auto-hidden shelf reserves no work area. Use its shown height.
        const barTop = side ? available.y + available.height
            : Math.min(area.y + area.height,
                monitor.y + monitor.height - taskbarTable(this._settings, monitor).thickness * scale);
        const bounds = side ? available : monitor;
        const center = bounds.x + bounds.width / 2;
        this._panel.y = Math.max(bounds.y + 16 * scale, barTop - 24 * scale - height);
        this._panel.height = height;
        this._content.height = height;
        const target = Math.round(width * scale);
        const viewportWidth = (Math.min(this._viewWidth, this._totalWidth) + 2 * RING) * scale;
        const y = (INSET - RING) * scale + extra;
        const rowHeight = (CARD_HEIGHT + 2 * RING) * scale;
        this._viewport.y = y;
        this._viewport.height = rowHeight;
        if (this._fadeStrips) {
            for (const strip of this._fadeStrips)
                strip.set_size(FADE * scale, rowHeight);
        }
        const resize = size => {
            this._panel.x = Math.round(center - size / 2);
            this._panel.width = this._content.width = this._panelWidth = size;
            // Keep the cards centered between the scroll buttons while the panel grows or shrinks.
            const shown = Math.min(viewportWidth, size - (2 * (INSET - RING) + buttons) * scale);
            const x = Math.round((size - shown) / 2);
            this._viewport.x = x;
            this._viewport.width = this._shownWidth = shown;
            if (this._fadeStrips) {
                this._fadeStrips[0].set_position(x, y);
                this._fadeStrips[1].set_position(x + shown - FADE * scale, y);
            }
            this._placeRow();
            this._syncFade();
            this._forward.x = size - (INSET + BUTTON_WIDTH) * scale;
            if (this._switch) {
                const x = Math.round((size - trackWidth) / 2);
                this._switch.set_position(x, INSET * scale);
                this._switchRing.set_position(x - 5 * scale, (INSET - 5) * scale);
            }
        };
        const duration = animate && St.Settings.get().reduced_motion !== St.ReducedMotion.REDUCE
            ? adjustAnimationTime(motionTime(150)) : 0;
        if (duration && target !== this._panelWidth) {
            const start = this._panelWidth;
            this._widthTimeline = new Clutter.Timeline({actor: this._panel, duration});
            this._widthTimeline.connectObject('new-frame', timeline => {
                const progress = standard(clamp(timeline.get_elapsed_time() / duration));
                resize(Math.round(start + (target - start) * progress));
            }, 'completed', () => {
                this._stopWidthAnimation();
                resize(target);
            }, this);
            resize(start);
            this._widthTimeline.start();
        } else {
            resize(target);
        }
        this._row.set_size((this._totalWidth + 2 * RING) * scale, rowHeight);
        this._back.set_position(INSET * scale, (height + extra - 64 * scale) / 2);
        this._forward.y = (height + extra - 64 * scale) / 2;
        this._back.visible = this._forward.visible = overflow;
    }

    _placeRow() {
        let offset = this._scrollOffset * this._scale;
        // The panel can still be too narrow for the selected card.
        if (this._widthTimeline && this._selectedIndex >= 0) {
            const right = this._selectedIndex * (CARD_WIDTH + SPACING) + CARD_WIDTH + 2 * RING;
            offset = Math.max(offset, right * this._scale - this._shownWidth);
        }
        const x = -Math.round(offset);
        this._row.x = x;
        return x;
    }

    _drawnX() {
        // The fixed x survives a queued relayout, even between two events in one frame.
        return this._row.get_fixed_position()[1] + this._row.translation_x;
    }

    _syncFade() {
        const scale = this._scale;
        const overflow = (this._totalWidth + 2 * RING) * scale - this._shownWidth;
        const x = this._drawnX();
        const left = overflow > 0 ? clamp(-x / (FADE * scale)) : 0;
        const right = overflow > 0 ? clamp((overflow + x) / (FADE * scale)) : 0;
        this._fadeStrengths = [left, right];
        if (this._fade) {
            if (this._fade.enabled !== (overflow > 0))
                this._fade.enabled = overflow > 0;
            if (this._fade.enabled) {
                this._fade.setGeometry(this._shownWidth, (CARD_HEIGHT + 2 * RING) * scale);
                this._fade.setStrengths(left, right);
            }
        } else {
            this._fadeStrips[0].opacity = Math.round(255 * left);
            this._fadeStrips[1].opacity = Math.round(255 * right);
        }
    }

    _stopWidthAnimation() {
        if (!this._widthTimeline)
            return;
        this._widthTimeline.disconnectObject(this);
        this._widthTimeline.stop();
        this._widthTimeline.set_actor(null);
        this._widthTimeline = null;
    }

    _syncStyle() {
        if (!this._row)
            return;
        if (wantsLightClass())
            this._panel.add_style_class_name(`${PREFIX}-light`);
        else
            this._panel.remove_style_class_name(`${PREFIX}-light`);
        removeSoftShadow(this._panel);
        addSoftShadow(this._panel, {radius: SHADOW_RADIUS,
            layers: [{x: 0, y: 10, blur: SHADOW_BLUR, alpha: isLightShell() ? 0.1 : 0.2}]});
    }

    _select(index, hover = false, slide = null) {
        if (hover)
            this._focusSwitch(false);
        this._selectedIndex = index;
        for (const [i, card] of this._cards.entries()) {
            card.ring.remove_style_pseudo_class('focus');
            card.ring.remove_style_pseudo_class('hover');
            if (i === index)
                card.ring.add_style_pseudo_class(hover ? 'hover' : 'focus');
        }
        // A card passing under the pointer must leave the scroll target alone.
        if (hover && !slide)
            return;
        if (index >= 0) {
            const left = index * (CARD_WIDTH + SPACING);
            const margin = hover ? 0 : Math.min(FADE, Math.max(0, (this._viewWidth - CARD_WIDTH) / 2));
            this._scrollOffset = Math.max(left + CARD_WIDTH + margin - this._viewWidth,
                Math.min(left - margin, this._scrollOffset));
        }
        this._syncScroll(slide);
    }

    _move(direction, wrap = false) {
        this._focusSwitch(false);
        this._mouseActive = false;
        const count = this._windows.length;
        if (!count)
            return;
        const next = this._selectedIndex + direction;
        this._select(wrap ? (next + count) % count : Math.max(0, Math.min(count - 1, next)),
            false, {duration: 200, limit: CARD_WIDTH + SPACING});
    }

    _scrollBy(direction) {
        const step = CARD_WIDTH + SPACING;
        const page = Math.max(1, Math.floor((this._viewWidth - 2 * FADE + SPACING) / step));
        const fromEnd = direction > 0 ? this._scrollOffset === 0
            : this._scrollOffset === this._totalWidth - this._viewWidth;
        // If the next card is still in the far fade, leave it clear of the near fade on the next page.
        const inset = fromEnd && page * step + CARD_WIDTH + FADE > this._viewWidth ? FADE : 0;
        this._scrollOffset += direction * (page * step - inset);
        this._syncScroll({duration: 300});
    }

    _scroll(event) {
        if (!this._panel.visible || this._totalWidth <= this._viewWidth)
            return;
        const direction = event.get_scroll_direction();
        const smooth = direction === Clutter.ScrollDirection.SMOOTH;
        // Mutter sends each wheel movement as emulated smooth scroll, sometimes followed by a discrete notch.
        const wheel = event.get_scroll_source() === Clutter.ScrollSource.WHEEL;
        if (wheel ? !smooth : event.get_flags() & Clutter.EventFlags.FLAG_POINTER_EMULATED)
            return;
        const [dx, dy] = smooth ? event.get_scroll_delta() : [0, 0];
        const delta = direction === Clutter.ScrollDirection.UP || direction === Clutter.ScrollDirection.LEFT ? -1
            : direction === Clutter.ScrollDirection.DOWN || direction === Clutter.ScrollDirection.RIGHT ? 1
                : Math.abs(dx) > Math.abs(dy) ? dx : dy;
        if (!delta)
            return;
        // Cards that now come under the pointer are selected through their hover.
        const actor = global.stage.get_event_actor(event);
        if (actor && this._panel.contains(actor))
            this._mouseActive = true;
        if (smooth && !wheel) {
            if (this._row.get_transition('translation-x'))
                this._scrollOffset = -this._drawnX() / this._scale;
            this._scrollOffset += delta * 10;
            this._syncScroll();
        } else {
            this._scrollOffset += delta * (CARD_WIDTH + SPACING);
            this._syncScroll({duration: 200});
        }
    }

    _syncScroll(slide = null) {
        const max = Math.max(0, this._totalWidth - this._viewWidth);
        this._scrollOffset = Math.max(0, Math.min(max, this._scrollOffset));
        if (!this._row)
            return;
        const row = this._row;
        const drawn = this._drawnX();
        row.remove_transition('translation-x');
        const x = this._placeRow();
        const settings = St.Settings.get();
        if (slide && this._panel.visible && !this._widthTimeline &&
            settings.enable_animations && settings.reduced_motion !== St.ReducedMotion.REDUCE) {
            const limit = (slide.limit ?? Infinity) * this._scale;
            row.translation_x = Math.round(Math.clamp(drawn - x, -limit, limit));
            if (row.translation_x)
                easeActor(row, {translation_x: 0, duration: slide.duration}, STANDARD_DECELERATE);
        } else {
            row.translation_x = 0;
        }
        this._syncFade();
        this._back.reactive = this._back.can_focus = this._scrollOffset > 0;
        this._forward.reactive = this._forward.can_focus = this._scrollOffset < max;
        this._back.opacity = this._back.reactive ? 255 : 80;
        this._forward.opacity = this._forward.reactive ? 255 : 80;
    }

    _keyPress(controller) {
        if (!this.isOpen)
            return Clutter.EVENT_PROPAGATE;
        const [, symbol, keycode] = controller.get_key();
        const [, pressed, latched, locked] = controller.get_state();
        const state = pressed | latched | locked;
        const action = global.display.get_keybinding_action(keycode, state);
        if (symbol === Clutter.KEY_Escape) {
            this.close();
        } else if (symbol === Clutter.KEY_Tab || symbol === Clutter.KEY_ISO_Left_Tab) {
            this._move(state & Clutter.ModifierType.SHIFT_MASK || symbol === Clutter.KEY_ISO_Left_Tab ? -1 : 1, true);
        } else if ([Meta.KeyBindingAction.SWITCH_APPLICATIONS, Meta.KeyBindingAction.SWITCH_WINDOWS,
            Meta.KeyBindingAction.SWITCH_GROUP].includes(action)) {
            this._move(1, true);
        } else if ([Meta.KeyBindingAction.SWITCH_APPLICATIONS_BACKWARD, Meta.KeyBindingAction.SWITCH_WINDOWS_BACKWARD,
            Meta.KeyBindingAction.SWITCH_GROUP_BACKWARD].includes(action)) {
            this._move(-1, true);
        } else if (this._switch && symbol === Clutter.KEY_Up) {
            this._mouseActive = false;
            this._focusSwitch(true);
        } else if (this._switch && symbol === Clutter.KEY_Down) {
            this._focusSwitch(false);
        } else if (this._switchFocused && [Clutter.KEY_Left, Clutter.KEY_Right].includes(symbol)) {
            const rtl = this._switch.get_text_direction() === Clutter.TextDirection.RTL;
            this._chooseDesk((symbol === Clutter.KEY_Right) !== rtl);
        } else if ([Clutter.KEY_Left, Clutter.KEY_Up].includes(symbol)) {
            this._move(-1);
        } else if ([Clutter.KEY_Right, Clutter.KEY_Down].includes(symbol)) {
            this._move(1);
        } else if ([Clutter.KEY_Return, Clutter.KEY_KP_Enter, Clutter.KEY_space].includes(symbol)) {
            this._finish();
        }
        return Clutter.EVENT_STOP;
    }

    _finish() {
        const window = this._windows[this._selectedIndex];
        this.close();
        if (window)
            Main.activateWindow(window);
    }

    _animate(opening) {
        this._stopAnimation();
        const settings = St.Settings.get();
        const length = motionTime(opening ? 500 : 333);
        const duration = settings.reduced_motion === St.ReducedMotion.REDUCE ? 0 : adjustAnimationTime(length);
        if (!duration) {
            if (opening) {
                this._panel.opacity = this._content.opacity = 255;
                this._content.translation_x = this._content.translation_y = 0;
            } else {
                this._destroyPopup();
            }
            return;
        }
        const fromY = this._content.translation_y;
        const fromAlpha = this._panel.opacity;
        const frame = elapsed => {
            this._panel.opacity = Math.round(255 * (opening ? clamp(elapsed / motionTime(83)) : fromAlpha / 255 * (1 - clamp(elapsed / motionTime(83)))));
            if (opening) {
                this._content.translation_x = -32 * this._scale * (1 - emphasized(elapsed / motionTime(500)));
                this._content.translation_y = -40 * this._scale * (1 - decelerate(elapsed / motionTime(333)));
                this._content.opacity = Math.round(255 * clamp((elapsed - motionTime(83)) / motionTime(83)));
            } else {
                this._content.translation_y = fromY + (-40 * this._scale - fromY) * accelerate(elapsed / motionTime(333));
            }
        };
        frame(0);
        this._timeline = new Clutter.Timeline({actor: this._panel, duration});
        this._timeline.connectObject('new-frame', timeline => frame(timeline.get_elapsed_time() / duration * length),
            'completed', () => {
                this._stopAnimation();
                frame(length);
                if (!opening)
                    this._destroyPopup();
            }, this);
        this._timeline.start();
    }

    _stopAnimation() {
        if (!this._timeline)
            return;
        this._timeline.disconnectObject(this);
        this._timeline.stop();
        this._timeline.set_actor(null);
        this._timeline = null;
    }

    close(animate = true) {
        if (!this._root)
            return;
        this._stopWidthAnimation();
        const wasOpen = this.isOpen;
        this.isOpen = false;
        if (this._delayId)
            GLib.source_remove(this._delayId);
        this._delayId = 0;
        if (this._modifierLater)
            global.compositor.get_laters().remove(this._modifierLater);
        this._modifierLater = 0;
        if (this._grab) {
            this._grab.disconnectObject(this);
            Main.popModal(this._grab);
            this._grab = null;
        }
        setReactiveQuiet(this._root, false);
        if (this._panel)
            setReactiveQuiet(this._panel, false);
        for (const card of this._cards)
            card.button.reactive = false;
        if (this._switch) {
            for (const button of this._segments)
                button.reactive = false;
        }
        if (this._back)
            this._back.reactive = false;
        if (this._forward)
            this._forward.reactive = false;
        if (animate && wasOpen && this._panel?.visible)
            this._animate(false);
        else
            this._destroyPopup();
    }

    _destroyPopup() {
        this._stopAnimation();
        this._clearCards();
        if (this._switch) {
            for (const button of this._segments)
                button.disconnectObject(this);
        }
        this._switch = this._switchRing = this._segments = this._rowEnd = null;
        this._focused = this._workspace = null;
        this._keyController?.disconnectObject(this);
        this._root?.disconnectObject(this);
        this._row?.disconnectObject(this);
        this._back?.disconnectObject(this);
        this._forward?.disconnectObject(this);
        this._root?.destroy();
        this._root = this._panel = this._content = this._row = this._viewport = null;
        this._back = this._forward = this._keyController = this._fade = null;
        this._fadeStrips = this._fadeStrengths = null;
        this._windows = [];
    }

    disable() {
        this._enabled = false;
        this.close(false);
        unregisterGlassProvider(this._glass);
        this._shadowPreparation.destroy();
        for (const name of BINDINGS)
            Main.wm.setCustomKeybindingHandler(name, Shell.ActionMode.NORMAL, this._stockHandler);
        Main.layoutManager.disconnectObject(this);
        global.display.disconnectObject(this);
        global.workspace_manager.disconnectObject(this);
        this._themeContext?.disconnectObject(this);
        this._switcherSettings.disconnectObject(this);
        this._switcherSettings = this._wmSettings = null;
        this._settings.disconnectObject(this);
        disconnectShellStyle(this);
        this._themeContext = null;
    }
}
