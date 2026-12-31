// Pure rules for holding something still before dragging it (spec 63 Rev 3).
const GROWTH = 48;
const MAX_GROWTH = 0.06;
const VERTICAL_RATIO = 1.5;

// A held window grows by the same distance whatever its size, but a small one never by more than 6%.
export function holdScale(width, height, unit) {
    return 1 + Math.min(MAX_GROWTH, GROWTH * unit / Math.max(width, height, 1));
}

// What a finger that moves on a desk's preview before the hold wants.
export function stripTouchIntent(dx, dy, overflows) {
    if (Math.abs(dy) > VERTICAL_RATIO * Math.abs(dx))
        return 'swipe';
    return overflows ? 'scroll' : 'drag';
}

// A finger resting on an app icon lifts it. Moving on drags the icon, and letting go opens its menu.
// `longPress` must be on the same actor as the drag's start gesture.
export function holdToDrag(longPress, startGesture, lift, openMenu, owner) {
    longPress.can_not_cancel(startGesture);
    longPress.connectObject('recognize', () => lift(true), 'end', () => {
        lift(false);
        openMenu();
    }, 'cancel', () => lift(false), owner);
}
