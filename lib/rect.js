export function sameRect(a, b) {
    return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function keepAxis(start, size, beforeStart, beforeSize, nowStart, nowSize) {
    const end = start + size;
    const beforeEnd = beforeStart + beforeSize;
    const nowEnd = nowStart + nowSize;
    let position = start;
    if (end >= beforeStart && end <= beforeEnd && end > nowEnd)
        position = nowEnd - size;
    // The near edge wins if the window is too large for both edges to fit.
    if (start >= beforeStart && start <= beforeEnd && position < nowStart)
        position = nowStart;
    return position;
}

export function keepInArea({x, y, width, height}, before, now) {
    return {
        x: keepAxis(x, width, before.x, before.width, now.x, now.width),
        y: keepAxis(y, height, before.y, before.height, now.y, now.height),
        width, height,
    };
}

export function clampToArea({x, y, width, height}, area) {
    return {
        x: Math.max(area.x, Math.min(x, area.x + area.width - width)),
        y: Math.max(area.y, Math.min(y, area.y + area.height - height)),
        width, height,
    };
}

function opensAbove({area, y}, scale, tallest) {
    return y + 8 * scale + tallest > area.y + area.height - 16 * scale;
}

// A sheet above the pointer always takes its tallest height: a shorter one would either leave a gap
// down to the pointer or move its tabs. Below the pointer, the height follows the results.
export function steadyHeight(placement, scale, height, tallest) {
    return placement.above ?? opensAbove(placement, scale, tallest) ? tallest : height;
}

// The top of a sheet opened at the pointer. The first call picks the side and the top from the
// tallest the sheet can get; later calls keep that top, so the sheet's tabs stay under the
// pointer while its height changes. It only moves up, when something taller would not fit.
export function steadyTop(placement, scale, height, tallest) {
    const {area, y: pointerY} = placement;
    const start = area.y + 16 * scale, end = area.y + area.height - 16 * scale;
    if (placement.top === undefined) {
        placement.above = opensAbove(placement, scale, tallest);
        placement.top = placement.above ? pointerY - 8 * scale - tallest : pointerY + 8 * scale;
    }
    placement.top = Math.max(start, Math.min(placement.top, end - height));
    return placement.top;
}
