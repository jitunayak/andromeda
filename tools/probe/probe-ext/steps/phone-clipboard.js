import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {featureReady, log, poll, wait} from '../common.js';

const CLIPBOARD = St.ClipboardType.CLIPBOARD;

async function phoneClipboard(ext, check) {
    if (Main.sessionMode.currentMode !== 'user') {
        log('phone-clipboard: SKIP user-only sync');
        return;
    }
    await featureReady(ext, 'clipboard');
    const [{PhoneClipboard}, {copyPrivateText, getClipboardEntries, ignoreNextCopy}] = await Promise.all([
        import(`file://${ext.path}/addons/phone-link/clipboardSync.js`),
        import(`file://${ext.path}/addons/clipboard/clipboard.js`),
    ]);
    const settings = ext.stateObj._settings;
    const saved = settings.get_user_value('phone-clipboard-sync');
    const clipboard = St.Clipboard.get_default();
    const clipboardText = () => new Promise(resolve =>
        clipboard.get_text(CLIPBOARD, (_clipboard, text) => resolve(text)));
    const savedClipboard = await clipboardText();
    const sent = [];
    let receive;
    const phone = {id: 'phone', paired: true, connected: true};
    const devices = {
        clipboardSync: true,
        list: [phone, {id: 'away', paired: true, connected: false}],
        connect(_name, callback) {
            receive = callback;
            return 1;
        },
        disconnect() {},
        sendClipboard: (id, text) => sent.push(`${id}:${text}`),
    };
    const own = (mime, text) => global.display.get_selection().set_owner(Meta.SelectionType.SELECTION_CLIPBOARD,
        Meta.SelectionSourceMemory.new(mime, new GLib.Bytes(new TextEncoder().encode(text))));
    const stays = async (name, copy) => {
        sent.length = 0;
        copy();
        await wait(250);
        check(`phone clipboard: ${name} stays on the computer`, !sent.length);
    };
    const sync = new PhoneClipboard(devices, settings);
    sync.enable();
    try {
        settings.reset('phone-clipboard-sync');
        await stays('text while sync is off, the default,', () => clipboard.set_text(CLIPBOARD, 'probe off'));
        settings.set_boolean('phone-clipboard-sync', true);
        clipboard.set_text(CLIPBOARD, 'probe copy');
        await poll(() => sent.length, 4000, 20);
        check('phone clipboard: copied text goes only to the connected phone', sent.join() === 'phone:probe copy');
        await stays('text Andromeda copies for itself', () => copyPrivateText('probe private'));
        await stays('a sign-in code', () => {
            ignoreNextCopy('482913', null, {ownerChange: true});
            clipboard.set_text(CLIPBOARD, '482913');
        });
        await stays('a copied file', () => own('text/uri-list', 'file:///etc/hostname\r\n'));
        await stays('text over the limit', () => clipboard.set_text(CLIPBOARD, 'a'.repeat(64 * 1024 + 1)));
        devices.clipboardSync = false;
        await stays('text with an older phone service', () => clipboard.set_text(CLIPBOARD, 'probe older'));
        devices.clipboardSync = true;
        Object.defineProperty(Main.sessionMode, 'currentMode', {configurable: true, get: () => 'unlock-dialog'});
        try {
            await stays('text copied while locked', () => clipboard.set_text(CLIPBOARD, 'probe locked'));
            receive(devices, 'phone', 'probe from phone while locked');
        } finally {
            delete Main.sessionMode.currentMode;
        }
        check('phone clipboard: text from the phone is refused while locked', await clipboardText() === 'probe locked');

        sent.length = 0;
        receive(devices, 'phone', 'probe from phone');
        check('phone clipboard: text from the phone is on the clipboard', await clipboardText() === 'probe from phone');
        await wait(250);
        check('phone clipboard: text from the phone is not sent back', !sent.length);
        const {pinned, recent} = getClipboardEntries();
        check('phone clipboard: text from the phone is not in clipboard history',
            [...pinned, ...recent].every(entry => entry.text !== 'probe from phone'));
        receive(devices, 'away', 'probe stranger');
        settings.set_boolean('phone-clipboard-sync', false);
        receive(devices, 'phone', 'probe while off');
        check('phone clipboard: text is refused from other devices and while sync is off',
            await clipboardText() === 'probe from phone');
    } finally {
        sync.disable();
        if (saved)
            settings.set_value('phone-clipboard-sync', saved);
        else
            settings.reset('phone-clipboard-sync');
        copyPrivateText(savedClipboard ?? '');
    }
}

export {phoneClipboard};
