// Which copies Phone Link sends to a phone. connectd refuses longer text too.
export const MAX_PHONE_CLIPBOARD = 64 * 1024;

const FILE_TYPES = ['x-special/gnome-copied-files', 'text/uri-list'];
const TEXT_TYPES = ['text/plain', 'text/plain;charset=utf-8', 'utf8_string', 'string'];

export function phoneClipboardTypes(mimes) {
    const types = mimes.map(mime => mime.toLowerCase());
    return types.some(type => TEXT_TYPES.includes(type)) && !types.some(type => FILE_TYPES.includes(type));
}

export function phoneClipboardText(text) {
    return Boolean(text?.trim()) && new TextEncoder().encode(text).length <= MAX_PHONE_CLIPBOARD;
}
