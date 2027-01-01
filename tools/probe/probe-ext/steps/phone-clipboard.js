import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {allocatedBounds, featureReady, log, mode, poll, shot, wait} from '../common.js';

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
        const fromPhone = () => getClipboardEntries().recent.filter(entry => entry.text === 'probe from phone');
        check('phone clipboard: text from the phone is the newest item in clipboard history',
            getClipboardEntries().recent[0]?.text === 'probe from phone' && fromPhone().length === 1);
        receive(devices, 'phone', 'probe from phone');
        await wait(250);
        check('phone clipboard: the same text again stays one item and is not sent back',
            fromPhone().length === 1 && !sent.length);
        receive(devices, 'away', 'probe stranger');
        settings.set_boolean('phone-clipboard-sync', false);
        receive(devices, 'phone', 'probe while off');
        check('phone clipboard: text is refused from other devices and while sync is off',
            await clipboardText() === 'probe from phone');
        await wait(250);
        check('phone clipboard: refused text is not in clipboard history', getClipboardEntries().recent.every(entry =>
            !['probe stranger', 'probe while off', 'probe from phone while locked'].includes(entry.text)));
    } finally {
        sync.disable();
        if (saved)
            settings.set_value('phone-clipboard-sync', saved);
        else
            settings.reset('phone-clipboard-sync');
        copyPrivateText(savedClipboard ?? '');
    }
}

// The real on-screen message for text from a stand-in phone. Repeat at PROBE_SCALE=1|1.6666667|2 and
// PROBE_TEXT_SCALE=1|1.5 with MONITOR=2560x1600; PROBE_MODE=shots saves phone-copied-*.png.
async function phoneCopiedMessage(ext, check) {
    if (Main.sessionMode.currentMode !== 'user') {
        log('phone-copied: SKIP user-only sync');
        return;
    }
    const MESSAGE = 'Text from your phone copied';
    await featureReady(ext, 'clipboard');
    await featureReady(ext, 'osd');
    const [{PhoneClipboard}, {copyPrivateText}] = await Promise.all([
        import(`file://${ext.path}/addons/phone-link/clipboardSync.js`),
        import(`file://${ext.path}/addons/clipboard/clipboard.js`),
    ]);
    const settings = ext.stateObj._settings;
    const saved = settings.get_user_value('phone-clipboard-sync');
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const savedScheme = desktop.get_user_value('color-scheme');
    const savedClipboard = await new Promise(resolve =>
        St.Clipboard.get_default().get_text(CLIPBOARD, (_clipboard, text) => resolve(text)));
    let receive;
    const devices = {
        clipboardSync: true,
        list: [{id: 'phone', paired: true, connected: true}, {id: 'away', paired: true, connected: false}],
        connect(_name, callback) {
            receive = callback;
            return 1;
        },
        disconnect() {},
        sendClipboard() {},
    };
    const windows = () => ext.stateObj._features.get('osd')._windows;
    const shown = () => windows().filter(osd => osd.actor.visible);
    const hide = async () => {
        Main.osdWindowManager.hideAll();
        await poll(() => !shown().length, 2000, 20);
    };
    const quiet = async (name, arrive) => {
        await hide();
        arrive();
        await wait(250);
        check(`phone copied: no message ${name}`, !shown().length);
    };
    const sync = new PhoneClipboard(devices, settings);
    sync.enable();
    try {
        settings.reset('phone-clipboard-sync');
        await quiet('while sync is off', () => receive(devices, 'phone', 'probe secret'));
        settings.set_boolean('phone-clipboard-sync', true);
        await quiet('for a phone that is not connected', () => receive(devices, 'away', 'probe secret'));
        await quiet('for an unknown phone', () => receive(devices, 'stranger', 'probe secret'));
        Object.defineProperty(Main.sessionMode, 'currentMode', {configurable: true, get: () => 'unlock-dialog'});
        try {
            await quiet('while locked', () => receive(devices, 'phone', 'probe secret'));
        } finally {
            delete Main.sessionMode.currentMode;
        }
        const index = global.display.get_current_monitor();
        const monitor = Main.layoutManager.monitors[index];
        Object.defineProperty(monitor, 'inFullscreen', {configurable: true, get: () => true});
        try {
            await quiet('over a fullscreen app', () => receive(devices, 'phone', 'probe secret'));
        } finally {
            delete monitor.inFullscreen;
        }

        for (const scheme of ['default', 'prefer-dark']) {
            desktop.set_string('color-scheme', scheme);
            await ext.stateObj._features.get('dynamic-color')?.whenIdle();
            await wait(200);
            for (const rtl of [false, true]) {
                await hide();
                const osd = windows()[index];
                const direction = osd.actor.get_text_direction();
                osd.actor.set_text_direction(rtl ? Clutter.TextDirection.RTL : Clutter.TextDirection.LTR);
                for (let i = 0; i < 5; i++)
                    receive(devices, 'phone', `probe secret ${i}`);
                await poll(() => osd.actor.visible, 2000, 20);
                // Hold it like a resting pointer while the card widens from its icon.
                osd._onEnter();
                await poll(() => osd.actor.opacity === 255 && !osd.actor.get_transition('opacity') &&
                    !osd._opening && !osd._widthTimeline, 2000, 20);
                await wait(300);
                const tag = `${scheme === 'default' ? 'light' : 'dark'}-${rtl ? 'rtl' : 'ltr'}`;
                check(`phone copied ${tag}: five arrivals show one message without the text`, shown().length === 1 &&
                    shown()[0] === osd && osd.label.visible && osd.label.text === MESSAGE, shown().map(item => item.label?.text));
                const card = allocatedBounds(osd.actor), label = allocatedBounds(osd.label);
                const [, natural] = osd.label.clutter_text.get_preferred_width(-1);
                const area = Main.layoutManager.monitors[index];
                check(`phone copied ${tag}: the whole message fits its card and the screen`,
                    label.x >= card.x && label.right <= card.right + 0.5 && label.y >= card.y && label.bottom <= card.bottom + 0.5 &&
                        osd.label.width + 0.5 >= natural && !osd.label.clutter_text.get_layout().is_ellipsized() &&
                        card.x >= area.x && card.right <= area.x + area.width, {card, label, natural});
                if (mode === 'shots')
                    await shot(`phone-copied-${tag}`, osd.actor);
                osd.actor.set_text_direction(direction);
                osd._onLeave();
            }
        }
        check('phone copied: the message goes away by itself', await poll(() => !shown().length, 4000, 50));
    } finally {
        sync.disable();
        Main.osdWindowManager.hideAll();
        if (saved)
            settings.set_value('phone-clipboard-sync', saved);
        else
            settings.reset('phone-clipboard-sync');
        if (savedScheme)
            desktop.set_value('color-scheme', savedScheme);
        else
            desktop.reset('color-scheme');
        copyPrivateText(savedClipboard ?? '');
    }
}

export {phoneClipboard, phoneCopiedMessage};
