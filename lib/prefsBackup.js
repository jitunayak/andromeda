import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {io} from './appColors.js';
import {exportDesktop, restoreDesktop} from './desktopBackup.js';
import {applyBackup, BackupError, createBackup, readBackup} from './settingsBackup.js';

const MAX_SIZE = 8 * 1024 * 1024;
const ERRORS = {
    invalid: "This file isn't an Andromeda settings backup, or it's damaged. Nothing was changed.",
    newer: 'This backup comes from a newer version of Andromeda. Update Andromeda, then try again. Nothing was changed.',
};

export function restoredTitle(skipped) {
    if (!skipped)
        return 'Settings restored';
    return skipped === 1 ? "Settings restored. 1 item didn't fit this version"
        : `Settings restored. ${skipped} items didn't fit this version`;
}

async function loadBackup(file) {
    const info = await io(file, 'query_info_async', 'query_info_finish', 'standard::type,standard::size',
        Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, null);
    if (info.get_file_type() !== Gio.FileType.REGULAR || info.get_size() > MAX_SIZE)
        throw new BackupError('invalid');
    const [, bytes] = await io(file, 'load_contents_async', 'load_contents_finish', null);
    try {
        return new TextDecoder('utf-8', {fatal: true}).decode(bytes);
    } catch {
        throw new BackupError('invalid');
    }
}

export function createBackupGroup(settings, pages, version, {Adw, Gtk, bus = Gio.DBus.session}) {
    const row = (title, subtitle, label, run) => {
        const button = new Gtk.Button({label, valign: Gtk.Align.CENTER});
        const result = new Adw.ActionRow({title, subtitle});
        result.add_suffix(button);
        result.activatable_widget = button;
        button.connect('clicked', async () => {
            button.sensitive = false;
            try {
                await run(button.get_root());
            } catch (error) {
                console.warn(`${title}: ${error.message}`);
            } finally {
                button.sensitive = true;
            }
        });
        return result;
    };
    const filters = () => {
        const store = new Gio.ListStore({item_type: Gtk.FileFilter});
        const filter = new Gtk.FileFilter({name: 'Andromeda settings backups'});
        filter.add_suffix('json');
        store.append(filter);
        return store;
    };
    // Dismissing the chooser rejects too; it needs no message.
    const choose = async (dialog, method, window) => {
        try {
            return await io(dialog, method, `${method}_finish`, window, null);
        } catch {
            return null;
        }
    };
    const toast = (window, title) => window.add_toast(new Adw.Toast({title, timeout: 3}));
    const fail = (window, body) => {
        const dialog = new Adw.AlertDialog({heading: "Couldn't restore settings", body});
        dialog.add_response('close', 'Close');
        dialog.present(window);
    };

    const backUp = async window => {
        const date = GLib.DateTime.new_now_local().format('%Y-%m-%d');
        const file = await choose(new Gtk.FileDialog({title: 'Back up settings', modal: true, filters: filters(),
            initial_name: `andromeda-settings-${date}.json`}), 'save', window);
        if (!file)
            return;
        // Until the next sign-in after an update, the running desktop may not know how to hand over its layout.
        const desktop = await exportDesktop(bus).catch(error => {
            console.warn(`Back up home screen: ${error.message}`);
            return null;
        });
        try {
            const bytes = new GLib.Bytes(new TextEncoder().encode(createBackup(settings, version, desktop)));
            if (bytes.get_size() > MAX_SIZE)
                throw new Error('The backup is too large to restore');
            await io(file, 'replace_contents_bytes_async', 'replace_contents_finish', bytes, null, false,
                Gio.FileCreateFlags.PRIVATE, null);
            toast(window, desktop ? 'Settings backed up' : 'Settings backed up without the home screen');
        } catch (error) {
            console.warn(`Back up settings: ${error.message}`);
            toast(window, "Couldn't save the backup");
        }
    };

    const restore = async window => {
        const file = await choose(new Gtk.FileDialog({title: 'Restore settings', modal: true, filters: filters()}),
            'open', window);
        if (!file)
            return;
        let backup;
        try {
            backup = readBackup(await loadBackup(file), settings);
        } catch (error) {
            fail(window, ERRORS[error.reason] ?? "The file couldn't be read. Nothing was changed.");
            return;
        }
        const dialog = new Adw.AlertDialog({heading: 'Restore these settings?',
            body: (backup.desktop
                ? 'Your settings, shortcuts, home screen, widgets, app order and Quick Settings tiles are replaced by the ones in the file. ' +
                    'Files on your desktop, your notes, Stash pins, clipboard history and desk names stay. '
                : 'Your settings, shortcuts, app order and Quick Settings tiles are replaced by the ones in the file. ' +
                    "The file has no home screen, so yours stays, and so do Stash pins, clipboard history and desk names. ") +
                "Developer mode, agent access and model servers aren't in backups, so they stay as they are."});
        dialog.add_response('cancel', 'Cancel');
        dialog.add_response('restore', 'Restore');
        dialog.default_response = dialog.close_response = 'cancel';
        dialog.set_response_appearance('restore', Adw.ResponseAppearance.DESTRUCTIVE);
        dialog.connect('response', async (_dialog, response) => {
            if (response !== 'restore')
                return;
            try {
                applyBackup(backup);
            } catch (error) {
                console.warn(`Restore settings: ${error.message}`);
                toast(window, "Couldn't restore settings");
                return;
            }
            try {
                if (backup.desktop)
                    await restoreDesktop(bus, backup.desktop);
                toast(window, restoredTitle(backup.skipped));
            } catch (error) {
                console.warn(`Restore home screen: ${error.message}`);
                toast(window, 'Settings restored, but not the home screen');
            }
        });
        dialog.present(window);
    };

    return pages._group('Backup', [
        row('Back up settings', 'Save your settings, home screen, shortcuts and app order to a file. It can include your Time to leave address and text from your widgets', 'Back up…', backUp),
        row('Restore settings', 'Use a file you saved with Back up settings', 'Restore…', restore),
    ]);
}
