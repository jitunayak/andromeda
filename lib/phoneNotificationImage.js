// What a phone card shows in its circle and on its right (spec 39 I). Pure: no display, settings or D-Bus.
// KDE Connect sends one image and doesn't say which: the notification's large picture, or without one the
// app's one-color status icon.

const VISIBLE = 64;
// Smoothed edges and scaling shift a mask's color a little.
const SAME_COLOR = 24;
const SAMPLES = 64;

// 'glyph' for a one-color mask, 'picture' for anything else, null when nothing would show. RGBA, not premultiplied.
export function phoneImageLook({pixels, width, height, stride}) {
    const step = Math.max(1, Math.floor(Math.min(width, height) / SAMPLES));
    const low = [255, 255, 255], high = [0, 0, 0];
    let clear = false, visible = false;
    for (let y = 0; y < height; y += step) {
        for (let x = 0; x < width; x += step) {
            const at = y * stride + x * 4;
            if (pixels[at + 3] < VISIBLE) {
                clear = true;
                continue;
            }
            visible = true;
            for (let i = 0; i < 3; i++) {
                low[i] = Math.min(low[i], pixels[at + i]);
                high[i] = Math.max(high[i], pixels[at + i]);
            }
        }
    }
    if (!visible)
        return null;
    return clear && high.every((value, i) => value - low[i] <= SAME_COLOR) ? 'glyph' : 'picture';
}

// look: phoneImageLook's result, or null without a usable image (none sent, or not checked yet).
// photo: the app's picture is a photo: a chat, or an app that is known to send photos.
// app: whether the app's own icon was found on this computer.
// appThemed: that icon is a themed mask, not an installed app's color icon.
// tinted: whether themed notification icons are on.
// circle: 'image', 'app', 'letter' or 'phone'. When in doubt, the image is the app's icon.
// A phone status icon is a one-color mask (the phone never sends the launcher icon), so it follows the
// themed toggle too: while off it is skipped for the letter or phone glyph instead of looking tinted.
export function phoneCardImages({look = null, photo = false, app = false, name = '',
    appThemed = false, tinted = true}) {
    if (look === 'picture' && !photo)
        return {circle: 'image', thumbnail: false};
    const letter = phoneAppLetter(name);
    const appIcon = app && (tinted || !appThemed);
    // Without a name there is nothing to put in the circle instead of the photo.
    if (look === 'picture' && !appIcon && !letter)
        return {circle: 'image', thumbnail: false};
    const circle = appIcon ? 'app' : look === 'glyph' && tinted ? 'image' : letter ? 'letter' : 'phone';
    return {circle, thumbnail: look === 'picture'};
}

const segmenter = new Intl.Segmenter();

export function phoneAppLetter(name) {
    for (const {segment} of segmenter.segment(name ?? '')) {
        if (/[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(segment))
            return segment.toLocaleUpperCase();
    }
    return '';
}
