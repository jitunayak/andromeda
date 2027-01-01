export const GLASS_SIGMA = 36;
export const GLASS_LUMA = [0.2126, 0.7152, 0.0722];
const MAX_IDLE_CHAINS = 4;

export function glassLuminance(rgb) {
    return rgb.reduce((sum, channel, i) => sum + channel * GLASS_LUMA[i], 0);
}

export function kawaseParams(sigma) {
    const levels = Math.max(1, Math.min(6, Math.floor(Math.log2(Math.max(2, sigma / 1.5)))));
    const offset = Math.max(1, sigma / 2 ** levels);
    return {levels, offset};
}

// Include the furthest tap and linear filtering at every level.
export function kawaseMargin(levels, offset) {
    return Math.ceil((offset * 0.5 + 0.5) * (2 ** levels - 1) +
        (offset + 0.5) * (2 ** (levels + 1) - 4) + 2);
}

export function captureRectangle(rect, view, scale, width, height, margin) {
    const left = (rect.x - view.x) * scale;
    const top = (rect.y - view.y) * scale;
    const right = left + rect.width * scale;
    const bottom = top + rect.height * scale;
    if (right <= 0 || bottom <= 0 || left >= width || top >= height)
        return null;
    return {x1: Math.max(0, Math.floor(left) - margin),
        y1: Math.max(0, Math.floor(top) - margin),
        x2: Math.min(width, Math.ceil(right) + margin),
        y2: Math.min(height, Math.ceil(bottom) + margin)};
}

export function damageRectangle(rect, area, view, scale) {
    const inset = Number(!Number.isInteger(scale));
    const left = rect.x - view.x;
    const top = rect.y - view.y;
    const right = left + rect.width;
    const bottom = top + rect.height;
    const x1 = Math.floor(left * scale) <= area.x1 ? area.x1 : Math.ceil((left + inset) * scale);
    const y1 = Math.floor(top * scale) <= area.y1 ? area.y1 : Math.ceil((top + inset) * scale);
    const x2 = Math.ceil(right * scale) >= area.x2 ? area.x2 : Math.floor((right - inset) * scale);
    const y2 = Math.ceil(bottom * scale) >= area.y2 ? area.y2 : Math.floor((bottom - inset) * scale);
    return x2 > x1 && y2 > y1 ? {x1, y1, x2, y2} : null;
}

export function roundCaptureSize(size) {
    return Math.ceil(size / 64) * 64;
}

export function reserveCaptureHeight(rect, allocated, reserved, {origin, padding, top, bottom, pin, fromBottom}) {
    const height = Math.max(rect.height, allocated, reserved);
    const fullHeight = height + padding;
    const pinnedTop = fromBottom ? pin - fullHeight : pin;
    const y = Math.max(top, Math.min(pinnedTop, bottom - fullHeight)) + rect.y - origin;
    return {...rect, height, y};
}

// The capture area of a surface that moves or grows: it stays put until the surface comes near its edge, and the
// spare room lets the last blur cover the surface while a new area fills.
export function roamingBounds(slack) {
    let area = null;
    return rect => {
        const guard = slack / 2;
        if (!area || rect.x - guard < area.x || rect.y - guard < area.y ||
            rect.x + rect.width + guard > area.x + area.width || rect.y + rect.height + guard > area.y + area.height)
            area = {x: rect.x - slack, y: rect.y - slack, width: rect.width + 2 * slack, height: rect.height + 2 * slack};
        return area;
    };
}

export function sameValues(a, b) {
    return a?.length === b.length && a.every((value, i) => value === b[i]);
}

// Liquid glass (experimental): 0 is exactly Frosted glass, 0.5 the intended look and 1 the strongest.
// Lengths are logical pixels.
export function liquidParams(strength, dark) {
    const frosted = dark ? 0.52 : 0.58;
    return {
        sigma: Math.max(3, GLASS_SIGMA * (5 / GLASS_SIGMA) ** (2 * strength)),
        tint: Math.max(dark ? 0.2 : 0.24, frosted - (dark ? 0.44 : 0.48) * strength),
        bend: 90 * strength,
        rim: 22,
        calmTint: Math.max(frosted + 0.04 - (dark ? 0.44 : 0.48) * strength, 0.56),
        shine: Math.min(1, 2 * strength),
    };
}

// For a surface with text straight on the glass: blurred further and tinted more, as behind the text in Quick Settings,
// but over all of it, which costs no more than the usual blur. It still ends at Frosted glass.
export function readableParams(params, strength, dark) {
    return {...params, sigma: Math.max(params.sigma, 15),
        tint: Math.max(params.tint, Math.min(params.calmTint, (dark ? 0.52 : 0.58) + 0.08 * strength))};
}

// How a shape of this size bends what's behind it: how far, how deep its rim is, and the corners the rim follows.
// A thin surface has less room to bend in. A surface with corner pieces has square corners, where its rims would meet
// in a crease that a piece can't continue, so there (`joined`) the rim turns round the corner instead.
export function liquidLens({bend, rim, scale}, {width, height}, radii, joined) {
    const room = Math.min(width, height) / 2;
    const depth = Math.min(rim * scale, room);
    return {bend: Math.min(bend * scale, room), rim: depth,
        radii: radii.map(radius => Math.max(Math.min(radius, width / 2, height / 2), joined ? depth : 0))};
}

// A lens set into the glass, such as the mask of an app icon: half the bend of a surface. It starts as the solid mask at
// strength 0 and keeps enough of its color for the icon on it, and more for a symbolic icon, whose dark ink needs the white
// mask. Logical pixels.
// In the light style a see-through mask is as gray as the glass behind it, so there it's a nearly solid disk with a glass edge.
export function iconLensParams(strength, size, {symbolic = false, light = false} = {}) {
    const room = size / 2;
    const shine = Math.min(1, 2 * strength);
    if (light)
        return {tint: Math.max(0.88, 1 - strength), bend: 3 * shine, rim: Math.min(7, room), shine, shadow: 0.2 * shine};
    return {
        tint: Math.max(symbolic ? 0.62 : 0.46, 1 - strength),
        bend: Math.min(90 * strength, room) / 2,
        rim: Math.min(22, room),
        shine,
        shadow: 0,
    };
}

// One Kawase level leaves its five taps visible in a light blur, so liquid glass always runs two.
export function liquidKawase(sigma) {
    const {levels} = kawaseParams(sigma);
    return levels > 1 ? kawaseParams(sigma) : {levels: 2, offset: Math.max(1, sigma / 4)};
}

export class GlassChainPool {
    constructor() {
        this._idle = new Map();
    }

    take(key) {
        const chain = this._idle.get(key);
        this._idle.delete(key);
        return chain ?? null;
    }

    put(key, chain) {
        this._idle.delete(key);
        this._idle.set(key, chain);
        if (this._idle.size > MAX_IDLE_CHAINS)
            this._idle.delete(this._idle.keys().next().value);
    }

    clear() {
        this._idle.clear();
    }
}
