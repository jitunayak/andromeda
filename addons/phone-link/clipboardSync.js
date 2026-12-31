import Meta from 'gi://Meta';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {phoneClipboardText, phoneClipboardTypes} from '../../lib/phoneClipboard.js';
import {isUserSession} from '../../lib/sessionMode.js';
import {copyPrivateText, isClipboardSecret, isOwnCopy, isPasswordMarker,
    isPrivateClipboardOwner, showCopied} from '../clipboard/clipboard.js';

const CLIPBOARD = St.ClipboardType.CLIPBOARD;

// Shares copied text with connected phones. Passwords, sign-in codes and text
// Andromeda copies for itself stay here. Never log what was copied.
export class PhoneClipboard {
    constructor(devices, settings) {
        this._devices = devices;
        this._settings = settings;
        this._readSerial = 0;
    }

    enable() {
        this._enabled = true;
        this._selection = global.display.get_selection();
        this._selectionId = this._selection.connect('owner-changed', (_selection, type, owner) => {
            if (type === Meta.SelectionType.SELECTION_CLIPBOARD)
                this._copied(owner);
        });
        this._receivedId = this._devices.connect('clipboard-received', (_devices, id, text) => this._received(id, text));
    }

    get _active() {
        return this._enabled && this._settings.get_boolean('phone-clipboard-sync') &&
            this._devices.clipboardSync && isUserSession(Main.sessionMode);
    }

    get _phones() {
        return this._devices.list.filter(device => device.paired && device.connected);
    }

    _copied(owner) {
        const serial = ++this._readSerial;
        if (!owner || !this._active || isPrivateClipboardOwner(owner) || !this._phones.length)
            return;
        const clipboard = St.Clipboard.get_default();
        const mimes = clipboard.get_mimetypes(CLIPBOARD) ?? [];
        if (mimes.some(isPasswordMarker) || !phoneClipboardTypes(mimes))
            return;
        clipboard.get_text(CLIPBOARD, (_clipboard, text) => {
            if (serial !== this._readSerial || !this._active || !phoneClipboardText(text) ||
                isClipboardSecret(text) || isOwnCopy(text))
                return;
            for (const {id} of this._phones)
                this._devices.sendClipboard(id, text);
        });
    }

    _received(id, text) {
        // KDE Connect doesn't say whether the text is a password, so keep it out of
        // clipboard history. A private copy is also never sent back.
        // History leaves it out, so the message is the only sign that it arrived.
        if (this._active && this._phones.some(phone => phone.id === id)) {
            copyPrivateText(text);
            showCopied('Text from your phone copied');
        }
    }

    disable() {
        this._enabled = false;
        this._selection.disconnect(this._selectionId);
        this._devices.disconnect(this._receivedId);
    }
}
