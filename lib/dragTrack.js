// Pure arithmetic for panels that follow a mouse or finger. Positions grow toward open.
const COMMIT = 56;
const FLICK = 0.5; // logical px per ms
const WINDOW = 100;

export class DragTrack {
    constructor(time, position) {
        this._samples = [[time, position]];
    }

    move(time, position) {
        this._samples.push([time, position]);
        while (this._samples.length > 2 && this._samples[0][0] < time - WINDOW)
            this._samples.shift();
    }

    // Px per ms. A pointer held still before the release has no speed left.
    velocity(time) {
        const [lastTime, last] = this._samples.at(-1);
        const [firstTime, first] = this._samples.find(([at]) => at >= time - WINDOW) ?? [lastTime, last];
        // Events queued behind a slow frame can share a timestamp.
        return first === last ? 0 : (last - first) / Math.max(16, lastTime - firstTime);
    }
}

// Whether the panel ends open. `travel` runs from the press; `size` is the panel's extent.
export function dragOpens({open, travel, velocity, size, scale = 1}) {
    const commit = Math.min(COMMIT * scale, size / 3);
    if (Math.abs(velocity) >= FLICK * scale)
        return velocity > 0 || open && travel >= 0;
    return open ? travel > -commit : travel >= commit;
}
