// Linux doesn't report how wide the cutout is, so these are shares of the panel to keep clear. Published notch
// measurements are 11 to 12.8 %. The hole punch isn't measured: it is said to be smaller than an iPhone's
// Dynamic Island, whose 21 mm would be 7 % of the 14-inch panel.
const NOTCH = 0.13;
const HOLE_PUNCH = 0.08;
// Full panel sizes of the Apple silicon MacBooks with a cutout.
// Asahi hides the notch by default and reports a 16:10 screen instead, which isn't listed here.
const PANELS = [
    [2560, 1664, NOTCH], // Air 13
    [3024, 1964, NOTCH], // Pro 14
    [2880, 1864, NOTCH], // Air 15
    [3456, 2234, NOTCH], // Pro 16
    [3024, 1986, HOLE_PUNCH], // Pro 14, PROLED XDR (2026)
    [3472, 2266, HOLE_PUNCH], // Pro 16, PROLED XDR (2026)
];

// Mutter's transforms for a turn by 180 degrees, plain and mirrored.
const UPSIDE_DOWN = [2, 6];

export function isAppleSilicon(compatible) {
    return compatible.split('\0').includes('apple,arm-platform');
}

// From DisplayConfig's logical monitors: [x, y, scale, transform, primary, [[connector, ...]], ...].
export function upsideDownConnectors(logicalMonitors) {
    return new Set(logicalMonitors.filter(([, , , transform]) => UPSIDE_DOWN.includes(transform))
        .flatMap(([, , , , , monitors]) => monitors.map(([connector]) => connector)));
}

// Geometry is in stage px, which are physical px divided by scale and multiplied by scaleFactor.
export function notchGeometry({width, height}, scale, scaleFactor) {
    const ratio = scale / scaleFactor;
    // Fractional scales round the logical size, so it can be off by up to one logical px.
    const panel = PANELS.find(([w, h]) => Math.abs(width * ratio - w) <= ratio && Math.abs(height * ratio - h) <= ratio);
    if (!panel)
        return null;
    const [panelWidth, panelHeight, share] = panel;
    const strip = panelHeight - panelWidth * 10 / 16;
    const half = Math.ceil(panelWidth * share / 2 / ratio);
    const center = width / 2;
    return {
        height: Math.ceil(strip / scale) * scaleFactor,
        x1: Math.floor(center - half),
        x2: Math.ceil(center + half),
    };
}
