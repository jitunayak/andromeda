const WINDOW_MS = 3000;
const SIZE_STEPS = [1, .75, .5];
const MAX_PIXELS = 2300000;
// A first step above the usual sizes: the screen's own pixels, up to 4K.
const SHARP_STEP = 2;
const SHARP_PIXELS = 8300000;

export function nextMinuteDelay(time) {
    return 60000 - time % 60000 + 10;
}

export function renderSize(width, height, sizeStep = 1) {
    const cap = Math.min(1, Math.sqrt((sizeStep === SHARP_STEP ? SHARP_PIXELS : MAX_PIXELS) / (width * height)));
    const factor = cap * Math.min(1, sizeStep);
    return [Math.max(1, Math.floor(width * factor)), Math.max(1, Math.floor(height * factor))];
}

export function drawsSharp(id, width, height, onBattery) {
    return id === 'prism' && !onBattery && width * height > MAX_PIXELS;
}

export function sceneRate(id, fps, onBattery) {
    return onBattery && id !== 'seashore' && id !== 'prism' ? Math.min(fps, 15) : fps;
}

export class Pacer {
    constructor(now, sharp = false) {
        this._now = now;
        this._steps = sharp ? [SHARP_STEP, ...SIZE_STEPS] : SIZE_STEPS;
        this._step = 0;
        this.reset();
    }

    get sizeStep() {
        return this._steps[Math.min(this._step, this._steps.length - 1)];
    }

    get rateFactor() {
        return this._step >= this._steps.length ? .5 : 1;
    }

    reset() {
        this._pending = false;
        this._since = this._now();
        this._ticks = 0;
        this._skipped = 0;
    }

    painted() {
        this._pending = false;
    }

    tick() {
        this._ticks++;
        if (this._pending) {
            this._skipped++;
            return false;
        }
        this._pending = true;
        return true;
    }

    adapt(interval) {
        const now = this._now();
        const elapsed = now - this._since;
        if (elapsed < WINDOW_MS)
            return false;
        // A frame that blocks the main loop makes ticks late instead of skipped. The sharp step gives way to that too.
        const late = this.sizeStep === SHARP_STEP && this._ticks < elapsed / interval * .7;
        const slow = (late || this._skipped > this._ticks * .2) && this._step < this._steps.length;
        this._since = now;
        this._ticks = 0;
        this._skipped = 0;
        if (slow)
            this._step++;
        return slow;
    }
}
