import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {DragTrack, dragOpens} from './dragTrack.js';
import {resetPopupAnchor} from './popupAnchor.js';

const THRESHOLD = 12;
const BAR_REACH = 96;
const SCROLL_PAN = 'StScrollView pan';

const isPress = event => event.type() === Clutter.EventType.TOUCH_BEGIN ||
    event.type() === Clutter.EventType.BUTTON_PRESS && event.get_button() === Clutter.BUTTON_PRIMARY;
const themeScale = () => St.ThemeContext.get_for_stage(global.stage).scale_factor;

// A one-pointer pan over an open panel, for mouse and touch. Recognition cancels the click under
// it. Sliders, entries and draggable rows keep their own drags, and a list a finger can still
// scroll scrolls first. Callbacks: prepare(event) returns {axis} or null; canBegin(delta);
// begin(event, delta) returns false to give up; update(event, delta); end(event, delta, cancelled).
export class SurfaceDrag {
    constructor(actor, callbacks) {
        this._actor = actor;
        this._callbacks = callbacks;
        this._active = false;
        this._scrolls = [];
        this._pan = new Clutter.PanGesture({begin_threshold: THRESHOLD, min_n_points: 1, max_n_points: 1,
            required_button: Clutter.BUTTON_PRIMARY});
        this._pan.connectObject(
            'should-handle-sequence', (_pan, event) => this._prepare(event),
            'may-recognize', () => this._wants(this._pan),
            'recognize', () => {
                const event = this._pan.get_point_event(-1);
                this._active = true;
                if (!callbacks.begin(event, this._delta(event)))
                    this.cancel();
            },
            'pan-update', () => {
                if (!this._active)
                    return;
                const event = this._pan.get_point_event(-1);
                callbacks.update(event, this._delta(event));
            },
            'end', () => this._finish(false),
            'cancel', () => this._finish(true),
            'notify::state', () => {
                if ([Clutter.GestureState.WAITING, Clutter.GestureState.CANCELLED,
                    Clutter.GestureState.COMPLETED].includes(this._pan.state))
                    this._releaseScrolls();
            }, this);
        // The gesture leaves with its actor; never touch it afterwards.
        actor.connectObject('destroy', () => this.destroy(true), this);
        actor.add_action_full('andromeda-surface-drag', Clutter.EventPhase.CAPTURE, this._pan);
    }

    _prepare(event) {
        if (!isPress(event))
            return false;
        this._releaseScrolls();
        const context = this._callbacks.prepare(event);
        if (!context)
            return false;
        this._axis = context.axis;
        this._start = event.get_coords();
        this._touch = event.type() === Clutter.EventType.TOUCH_BEGIN;
        for (let actor = global.stage.get_event_actor(event); actor && actor !== this._actor; actor = actor.get_parent()) {
            if (actor instanceof St.Entry || actor instanceof Clutter.Text && actor.editable)
                return false;
            const actions = actor.get_actions().filter(action => action.enabled);
            // A sideways pan (a notification's swipe) decides by direction instead.
            if (actions.some(action => action instanceof St.DndStartGesture ||
                action instanceof Clutter.PanGesture && action.get_name() !== SCROLL_PAN &&
                    action.pan_axis !== Clutter.PanAxis.X))
                return false;
            if (this._touch && actor instanceof St.ScrollView)
                this._scrolls.push([actor, actions.find(action => action.get_name() === SCROLL_PAN)]);
        }
        for (const [, action] of this._scrolls)
            action?.connectObject('may-recognize', () => !this._wants(action), this);
        return true;
    }

    _delta(event) {
        const [x, y] = event.get_coords();
        return this._axis === 'x' ? x - this._start[0] : y - this._start[1];
    }

    _wants(gesture) {
        const event = gesture.get_point_event(-1);
        const [x, y] = event.get_coords();
        const [dx, dy] = [x - this._start[0], y - this._start[1]];
        const [along, across] = this._axis === 'x' ? [dx, dy] : [dy, dx];
        if (Math.abs(along) <= Math.abs(across) || !this._callbacks.canBegin(along))
            return false;
        return this._axis === 'x' || !this._scrolls.some(([scroll]) => {
            const {value, lower, upper, page_size: page} = scroll.vadjustment;
            return along < 0 ? value < upper - page - 1 : value > lower + 1;
        });
    }

    _releaseScrolls() {
        for (const [, action] of this._scrolls)
            action?.disconnectObject(this);
        this._scrolls = [];
    }

    _finish(cancelled) {
        if (!this._active)
            return;
        this._active = false;
        const event = this._pan.get_point_event(-1);
        this._callbacks.end(event, event ? this._delta(event) : 0, cancelled);
    }

    cancel() {
        this._active = false;
        this._pan.cancel();
    }

    destroy(destroyed = false) {
        if (!this._pan)
            return;
        this._releaseScrolls();
        this._pan.disconnectObject(this);
        if (!destroyed) {
            this._actor.disconnectObject(this);
            this._actor.remove_action(this._pan);
        }
        if (this._active) {
            this._active = false;
            this._callbacks.end(null, 0, true);
        }
        this._pan = null;
    }
}

// One drag of a menu's reveal, from the claim to the release. The menu's edge follows the
// pointer 1:1, and past its full height the menu stretches like the touchpad swipe.
class RevealPull {
    constructor(reveal, open, track, travel) {
        this._reveal = reveal;
        this._open = open;
        this._origin = travel;
        this._from = reveal.progress;
        this._track = track;
    }

    get _height() { return Math.max(1, this._reveal.fullHeight); }

    // False once something else (Esc, a click, reduced motion) took the menu.
    move(travel) {
        const progress = this._from + (travel - this._origin) / this._height;
        if (!this._reveal.pull(progress))
            return false;
        this._reveal.stretch(Math.max(0, progress - 1) * this._height);
        return true;
    }

    end(event, travel, cancelled) {
        if (!this._reveal.pulling)
            return;
        if (cancelled || !event) {
            this._reveal.release(this._open, 0);
            return;
        }
        const velocity = this._track.velocity(event.get_time());
        const open = dragOpens({open: this._open, travel, velocity, size: this._height, scale: themeScale()});
        this._reveal.release(open, velocity * 1000 / this._height);
    }
}

// Drags an open menu: up closes it, down stretches it.
export class MenuDrag {
    constructor(menu, revealFor) {
        let pull = null;
        let track = null;
        this._drag = new SurfaceDrag(menu.actor, {
            prepare: () => menu.isOpen && menu._boxPointer._arrowSide === St.Side.TOP &&
                (revealFor(menu)?.draggable ?? false) ? {axis: 'y'} : null,
            canBegin: () => menu.isOpen && !!revealFor(menu),
            begin: (event, delta) => {
                const reveal = revealFor(menu);
                const open = reveal?.target === 1;
                if (!reveal?.beginPull())
                    return false;
                track = new DragTrack(event.get_time(), delta);
                pull = new RevealPull(reveal, open, track, delta);
                return true;
            },
            update: (event, delta) => {
                track.move(event.get_time(), delta);
                if (!pull.move(delta))
                    this._drag.cancel();
            },
            end: (event, delta, cancelled) => pull.end(event, delta, cancelled),
        });
    }

    destroy() {
        this._drag.destroy();
    }
}

const sources = new WeakMap();

// For buttons outside Main.panel. `open` opens the menu under that button.
export function setMenuSource(button, source) {
    sources.set(button, source);
}

// Drags a closed menu out of its top bar button. Opening moves the grab to the menu, which cancels
// every gesture on the button, so an event filter follows the pointer instead. Filters run when an
// event arrives, but the stage delivers it with the next frame, to the actor under the pointer by
// then: a flick can have left the bar, and its button never gets the press. So the filter finds the
// button itself, and opens the menu after the frame that delivered the press. Opened earlier, the
// late press would land outside the new grab and close the menu.
export class MenuSourceDrag {
    constructor(revealFor) {
        this._revealFor = revealFor;
        this._gestures = new Map();
        this._press = null;
        this._startId = 0;
        this._frameId = 0;
        this._grab = null;
        this._filter = Clutter.Event.add_filter(null, event => this._follow(event));
    }

    _sourceAt(x, y) {
        const grab = global.stage.get_grab_actor();
        for (let actor = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y); actor; actor = actor.get_parent()) {
            const own = Main.panel.contains(actor) && actor.menu instanceof PopupMenu.PopupMenu &&
                actor.menu.sourceActor === actor;
            const source = own ? {menu: actor.menu, button: actor} : sources.get(actor);
            if (source)
                return grab && !grab.contains(actor) || source.menu.isOpen ? null : {...source, actor};
        }
        return null;
    }

    // Stock buttons open on press. A drag has to come first, so a button that can be dragged
    // opens on release. Decided per press: without motion there is no drag and nothing changes.
    _deferClick(button, draggable) {
        const gesture = button._clickGesture;
        if (!gesture?.enabled)
            return false;
        if (!this._gestures.has(button) && draggable && gesture.recognize_on_press) {
            this._gestures.set(button, gesture);
            button.connectObject('destroy', () => this._gestures.delete(button), this);
        }
        if (this._gestures.has(button))
            gesture.recognize_on_press = !draggable;
        return true;
    }

    _follow(event) {
        const types = Clutter.EventType;
        const type = event.type();
        if (isPress(event)) {
            this._record(event);
            return Clutter.EVENT_PROPAGATE;
        }
        const press = this._press;
        if (!press || press.ended)
            return Clutter.EVENT_PROPAGATE;
        const touch = press.slot !== null;
        const move = type === (touch ? types.TOUCH_UPDATE : types.MOTION);
        const end = touch ? type === types.TOUCH_END || type === types.TOUCH_CANCEL
            : type === types.BUTTON_RELEASE && event.get_button() === Clutter.BUTTON_PRIMARY;
        if (!move && !end || touch && (event.get_source_device() !== press.device ||
            event.get_event_sequence().get_slot() !== press.slot))
            return Clutter.EVENT_PROPAGATE;
        if (end) {
            press.ended = event;
            press.cancelled = type === types.TOUCH_CANCEL;
            // A finished flick waits for its press to be delivered.
            if (press.pull || !press.dragged)
                this._end();
            // The stage saw the press, so it always gets the release too.
            return Clutter.EVENT_PROPAGATE;
        }
        const [x, y] = event.get_coords();
        if (!press.dragged && y < press.top) {
            press.top = y;
            press.x = x;
        }
        press.travel = y - press.top;
        press.track.move(event.get_time(), y);
        press.dragged ||= press.travel >= THRESHOLD && press.travel > Math.abs(x - press.x);
        if (press.pull) {
            if (!press.pull.move(press.travel))
                this._drop();
            // The menu under the pointer must not light up its rows on the way.
            return Clutter.EVENT_STOP;
        }
        if (press.dragged && press.delivered)
            this._queueStart();
        return Clutter.EVENT_PROPAGATE;
    }

    _record(event) {
        this._cancel();
        const [x, y] = event.get_coords();
        // Only a press near a monitor's top edge can be on a top bar.
        if (!Main.layoutManager.monitors.some(monitor => x >= monitor.x && x < monitor.x + monitor.width &&
            y >= monitor.y && y < monitor.y + BAR_REACH * themeScale()))
            return;
        const source = this._sourceAt(x, y);
        const draggable = !!source && !!this._revealFor(source.menu);
        if (source?.button && !this._deferClick(source.button, draggable) || !draggable)
            return;
        // `top` is the highest point so far: a drag may go up first and come down after.
        this._press = {x, top: y, travel: 0, device: event.get_source_device(),
            slot: event.get_event_sequence()?.get_slot() ?? null, track: new DragTrack(event.get_time(), y),
            source, delivered: false, dragged: false, pull: null, ended: null, cancelled: false};
        // Mutter hands a mouse that leaves the bar to the window under it, unless Shell holds a grab.
        if (this._press.slot === null)
            this._grab = global.stage.grab(source.actor);
        this._press.destroyId = source.actor.connect('destroy', () => {
            this._press.destroyId = 0;
            this._cancel();
        });
        this._frameId = global.stage.connect('after-update', () => {
            this._dropFrame();
            this._press.delivered = true;
            if (this._press.dragged)
                this._queueStart();
        });
    }

    _dropFrame() {
        if (this._frameId)
            global.stage.disconnect(this._frameId);
        this._frameId = 0;
    }

    // Lets go of the press and everything held for it. Returns it for its last use.
    _drop() {
        if (this._startId)
            GLib.source_remove(this._startId);
        this._startId = 0;
        this._dropFrame();
        this._ungrab();
        const press = this._press;
        this._press = null;
        if (press?.destroyId)
            press.source.actor.disconnect(press.destroyId);
        return press;
    }

    _ungrab() {
        const grab = this._grab;
        this._grab = null;
        grab?.dismiss();
    }

    // Not from inside the frame or a filter.
    _queueStart() {
        this._startId ||= GLib.idle_add(GLib.PRIORITY_HIGH, () => {
            this._startId = 0;
            this._start();
            return GLib.SOURCE_REMOVE;
        });
    }

    _start() {
        const press = this._press;
        const {menu, open} = press.source;
        // A press that stayed on the button can have clicked meanwhile.
        if (menu.isOpen || press.cancelled) {
            this._drop();
            return;
        }
        if (open)
            open();
        else
            resetPopupAnchor(menu);
        const reveal = this._revealFor(menu);
        if (!reveal?.beginPull()) {
            this._drop();
            return;
        }
        // The menu holds its own grab from here.
        this._ungrab();
        press.pull = new RevealPull(reveal, false, press.track, press.travel);
        if (press.ended)
            this._end();
    }

    _end() {
        const {pull, ended, travel, cancelled} = this._drop();
        pull?.end(ended, travel, cancelled);
    }

    _cancel() {
        this._drop()?.pull?.end(null, 0, true);
    }

    destroy() {
        this._cancel();
        Clutter.Event.remove_filter(this._filter);
        for (const [button, gesture] of this._gestures) {
            button.disconnectObject(this);
            gesture.recognize_on_press = true;
        }
        this._gestures.clear();
    }
}
