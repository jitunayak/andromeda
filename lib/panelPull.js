import Clutter from 'gi://Clutter';
import St from 'gi://St';

import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import {POPUP_ANIMATION_TIME} from 'resource:///org/gnome/shell/ui/boxpointer.js';

import {DragTrack, dragOpens} from './dragTrack.js';
import {SurfaceDrag} from './menuDrag.js';
import {motionTime, scaleStiffness} from './motion.js';
import {spring} from './spring.js';
import {animationsEnabled} from './titlePan.js';

const SETTLE = 400;

// Drags a panel that hangs from a bar toward that bar to close it. It follows the pointer;
// pulled the other way it stretches, like Quick Settings, and springs back on release.
export class PanelPull {
    constructor(actor, edge, close) {
        this._actor = actor;
        this._close = close;
        this._drag = new SurfaceDrag(actor, {
            prepare: () => {
                this._edge = edge();
                return this._edge ? {axis: this._edge === 'bottom' ? 'y' : 'x'} : null;
            },
            canBegin: () => edge() === this._edge,
            begin: (event, delta) => {
                this._stopSettle();
                // Take over an opening or settling panel where it is.
                actor.remove_all_transitions();
                actor.opacity = 255;
                this._origin = delta - this._offset * this._sign;
                this._track = new DragTrack(event.get_time(), -delta * this._sign);
                return true;
            },
            update: (event, delta) => {
                this._track.move(event.get_time(), -delta * this._sign);
                if (animationsEnabled())
                    this._apply((delta - this._origin) * this._sign);
            },
            end: (event, delta, cancelled) => this._end(event, delta, cancelled),
        });
        this._offset = 0;
    }

    // Toward the bar is positive.
    get _sign() { return this._edge === 'left' ? -1 : 1; }

    get _size() { return Math.max(1, this._edge === 'bottom' ? this._actor.height : this._actor.width); }

    _apply(offset) {
        this._offset = offset;
        const vertical = this._edge === 'bottom';
        const out = Math.max(0, offset);
        const pull = Math.max(0, -offset);
        this._actor[vertical ? 'translation_y' : 'translation_x'] = Math.round(out * this._sign);
        this._actor.set_pivot_point(this._edge === 'left' ? 0 : this._edge === 'right' ? 1 : 0.5, vertical ? 1 : 0.5);
        const stretch = 1 + 0.12 * pull / (pull + 120);
        this._actor.set_scale(vertical ? 1 : stretch, vertical ? stretch : 1);
        this._actor.opacity = Math.round(255 * (1 - 0.6 * Math.min(1, out / this._size)));
    }

    _end(event, delta, cancelled) {
        const velocity = event && !cancelled ? this._track.velocity(event.get_time()) : 0;
        const stays = cancelled || dragOpens({open: true, travel: -delta * this._sign, velocity, size: this._size,
            scale: St.ThemeContext.get_for_stage(global.stage).scale_factor});
        if (stays) {
            this._settle();
            return;
        }
        this._close();
        // The close fades and hides the panel; keep it moving the way it was thrown.
        if (animationsEnabled() && this._actor.visible) {
            this._actor.ease_property(this._edge === 'bottom' ? 'translation-y' : 'translation-x',
                Math.round((Math.max(0, this._offset) + this._size / 4) * this._sign),
                {duration: POPUP_ANIMATION_TIME, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        }
    }

    _settle() {
        const from = this._offset;
        if (!from || !this._actor.mapped || !animationsEnabled()) {
            this.reset();
            return;
        }
        const timeline = this._timeline = new Clutter.Timeline({actor: this._actor,
            duration: adjustAnimationTime(motionTime(SETTLE))});
        timeline.connectObject('new-frame', (_timeline, elapsed) =>
            this._apply(from * (1 - spring(scaleStiffness(380), 0.9, elapsed / 1000)[0])),
        'completed', () => this.reset(), this);
        timeline.start();
    }

    _stopSettle() {
        this._timeline?.disconnectObject(this);
        this._timeline?.stop();
        this._timeline = null;
    }

    reset() {
        this._stopSettle();
        this._offset = 0;
        this._actor.remove_transition('translation-x');
        this._actor.remove_transition('translation-y');
        this._actor.set({translation_x: 0, translation_y: 0, scale_x: 1, scale_y: 1, opacity: 255});
    }

    destroy() {
        this._drag.destroy();
        this._stopSettle();
    }
}
