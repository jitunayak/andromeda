export const INTRO_EASE = [0.4, 0, 0.2, 1];
// INTRO_EASE over 500 ms after a 100 ms delay, as one 600 ms movement.
export const PROMPT_EASE = [0.5, 0, 0.333, 1];

export function introTiming(kind, duration) {
    if (duration !== undefined)
        return {coverDuration: duration, scene: null};
    if (kind === 'desktop') {
        const coverDuration = 1300;
        return {coverDuration, wallpaperDuration: 2600,
            scene: {delay: coverDuration + 500, settle: 3600, overlayDelay: 2000}};
    }
    if (kind === 'lock') {
        return {coverDuration: 150, wallpaperDuration: 2600,
            scene: {delay: 350, settle: 3600, overlayDelay: 1500}};
    }
    return {coverDuration: 2800, scene: {delay: 0, settle: 3400, overlayDelay: 2100}};
}
