// Which copies Phone Link sends to a phone: gjs -m tools/phone-clipboard-test.js
import {MAX_PHONE_CLIPBOARD, phoneClipboardText, phoneClipboardTypes} from '../lib/phoneClipboard.js';

let checks = 0;
function assert(condition, message) {
    if (!condition)
        throw new Error(message);
    checks++;
}

for (const [mimes, expected, message] of [
    [['text/plain;charset=utf-8'], true, 'text'],
    [['UTF8_STRING', 'TEXT'], true, 'X11 text'],
    [['text/html', 'text/plain'], true, 'text from a web page'],
    [['image/png', 'text/plain'], true, 'spreadsheet cells also offer a picture'],
    [['image/png', 'text/html'], false, 'picture'],
    [['x-special/gnome-copied-files', 'text/plain'], false, 'files from Files'],
    [['text/uri-list', 'text/plain;charset=utf-8'], false, 'other files'],
    [[], false, 'empty clipboard'],
])
    assert(phoneClipboardTypes(mimes) === expected, message);
for (const [text, expected, message] of [
    ['hello', true, 'short text'],
    [null, false, 'no text'],
    [' \n', false, 'blank text'],
    ['a'.repeat(MAX_PHONE_CLIPBOARD), true, 'longest text'],
    ['a'.repeat(MAX_PHONE_CLIPBOARD + 1), false, 'text over the limit'],
    ['é'.repeat(MAX_PHONE_CLIPBOARD / 2 + 1), false, 'the limit counts bytes'],
])
    assert(phoneClipboardText(text) === expected, message);
print(`phone clipboard: ${checks} checks passed`);
