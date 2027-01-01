// No display, settings or D-Bus: gjs -m tools/phone-notification-image-test.js
import {phoneAppLetter, phoneCardImages, phoneImageLook} from '../lib/phoneNotificationImage.js';
import {phoneAppName, phoneAppSendsPhotos} from '../lib/phoneApps.js';

const assert = (value, message) => { if (!value) throw new Error(message); };
const image = (paint, width = 96, height = 96, stride = width * 4 + 8) => {
    const pixels = new Uint8Array(stride * height);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++)
            pixels.set(paint(x, y), y * stride + x * 4);
    }
    return phoneImageLook({pixels, width, height, stride});
};
const inside = (x, y) => Math.hypot(x - 48, y - 48) < 30;
assert(image((x, y) => inside(x, y) ? [255, 255, 255, 255] : [0, 0, 0, 0]) === 'glyph', 'a white mask is a status icon');
assert(image((x, y) => inside(x, y) ? [30, 120, 60, 90 + x] : [255, 0, 0, 20]) === 'glyph', 'faint edges do not add a color');
assert(image((x, y) => inside(x, y) ? [x * 2, y * 2, 90, 255] : [0, 0, 0, 0]) === 'picture', 'a round photo is a picture');
assert(image((x, y) => inside(x, y) ? [180, 180, 180, 255] : [110, 110, 110, 255]) === 'picture', 'a gray stand-in portrait is a picture');
assert(image(() => [20, 90, 200, 255]) === 'picture', 'a plain square is not a mask');
assert(image(() => [255, 255, 255, 10]) === null, 'nothing visible');
assert(image((x, y) => x < 500 && y < 500 ? [255, 255, 255, 255] : [0, 0, 0, 0], 1024, 1024) === 'glyph', 'large images are sampled');
assert(image((x, y) => [x * 80, y * 80, 0, 255], 3, 2) === 'picture', 'tiny images');

const same = (options, circle, thumbnail, message) => {
    const result = phoneCardImages(options);
    assert(result.circle === circle && result.thumbnail === thumbnail, `${message}: ${JSON.stringify(result)}`);
    assert(!(result.circle === 'image' && result.thumbnail), `${message}: one image twice`);
};
same({look: 'picture', photo: true, app: true, name: 'Chat'}, 'app', true, 'photo, app found');
same({look: 'picture', photo: true, name: 'Chat'}, 'letter', true, 'photo, app not found');
same({look: 'picture', photo: true}, 'image', false, 'photo without an app name stays in the circle');
same({look: 'picture', app: true, name: 'Shop'}, 'image', false, 'a doubtful picture stays in the circle');
same({look: 'glyph', photo: true, app: true, name: 'Chat'}, 'app', false, 'status icon, app found');
same({look: 'glyph', photo: true, name: 'Chat'}, 'image', false, 'status icon, app not found');
same({app: true, name: 'Chat'}, 'app', false, 'no image, app found');
same({name: 'Chat'}, 'letter', false, 'no image');
same({}, 'phone', false, 'nothing known');
same({app: true, appThemed: true, name: 'Chat'}, 'app', false, 'themed app icon while notification theming is on');
same({app: true, appThemed: true, name: 'Chat', tinted: false}, 'letter', false,
    'themed app icon ignored while notification theming is off');
same({look: 'glyph', name: 'Paytm', tinted: false}, 'letter', false,
    'a phone status mask falls back to the app letter when notification theming is off');
same({look: 'glyph', name: '', tinted: false}, 'phone', false,
    'a phone status mask without an app name falls back to the phone glyph when notification theming is off');
same({app: true, appThemed: true, look: 'glyph', name: 'Chat', tinted: false}, 'letter', false,
    'phone status icon replaces the ignored themed app icon with the letter');
same({app: true, appThemed: false, look: 'glyph', name: 'Chat', tinted: false}, 'app', false,
    'installed app color icon stays over the phone status mask with notification theming off');
same({look: 'picture', photo: true, app: true, appThemed: true, name: 'Chat', tinted: false}, 'letter', true,
    'photo stays on the right when the themed app icon is off');

assert(phoneAppLetter('messages') === 'M' && phoneAppLetter(' "élan"') === 'É' && phoneAppLetter('微信') === '微' &&
    phoneAppLetter('3CX') === '3' && phoneAppLetter('🪐 Space') === '🪐' && phoneAppLetter('--') === '' &&
    phoneAppLetter(undefined) === '', 'first letters');
assert(phoneAppSendsPhotos('com.google.android.youtube') && !phoneAppSendsPhotos('com.example') && !phoneAppSendsPhotos(''), 'photo apps');
assert(phoneAppName('com.whatsapp') === 'WhatsApp' && phoneAppName('constructor') === '', 'names');
print('Phone card images: status icon or picture, circle, thumbnail and letters PASS');
