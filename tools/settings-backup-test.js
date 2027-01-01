// Run with: gjs -m tools/settings-backup-test.js
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';

import {createLayout, readLayout} from '../lib/desktopBackup.js';
import {DesktopStore} from '../lib/desktopStore.js';
import {createBackupGroup, restoredTitle} from '../lib/prefsBackup.js';
import {ARRANGED_KEYS, BACKUP_KEYS, NOT_BACKED_UP, applyBackup, createBackup, readBackup} from '../lib/settingsBackup.js';
import {RESET_KEYS} from '../lib/settingsReset.js';
import {ANDROMEDA, MEDIA_KEYS, WM_KEYS} from '../lib/shortcutCatalog.js';

const ROOT = GLib.path_get_dirname(GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]));

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

function reason(run) {
    try {
        run();
    } catch (error) {
        return error.reason;
    }
    return null;
}

const directory = GLib.dir_make_tmp('andromeda-settings-backup-XXXXXX');
try {
    Gio.File.new_for_path(`${directory}/stock.gschema.xml`).replace_contents(`<schemalist>
        <schema id="${WM_KEYS}" path="/test/wm/">
            <key name="close" type="as"><default>['&lt;Alt&gt;F4']</default></key>
            <key name="minimize" type="as"><default>['&lt;Super&gt;h']</default></key>
            <key name="panel-run-dialog" type="as"><default>['&lt;Alt&gt;F2']</default></key>
        </schema>
        <schema id="org.gnome.desktop.interface" path="/test/interface/">
            <key name="color-scheme" type="s"><choices><choice value="default"/><choice value="prefer-dark"/></choices><default>'default'</default></key>
            <key name="enable-animations" type="b"><default>true</default></key>
        </schema>
        <schema id="org.gnome.desktop.wm.preferences" path="/test/preferences/">
            <key name="button-layout" type="s"><default>'appmenu:close'</default></key>
        </schema></schemalist>`, null, false, Gio.FileCreateFlags.NONE, null);
    Gio.Subprocess.new(['glib-compile-schemas', '--strict', `--targetdir=${directory}`, `${ROOT}/schemas`],
        Gio.SubprocessFlags.NONE).wait_check(null);
    const schema = Gio.SettingsSchemaSource.new_from_directory(directory, null, false).lookup(ANDROMEDA, false);
    GLib.mkdir_with_parents(`${directory}/stock`, 0o700);
    Gio.Subprocess.new(['glib-compile-schemas', '--strict', `--targetdir=${directory}/stock`, directory],
        Gio.SubprocessFlags.NONE).wait_check(null);
    const stockSource = Gio.SettingsSchemaSource.new_from_directory(`${directory}/stock`, null, false);
    const stockSchema = stockSource.lookup(WM_KEYS, false);

    // Every key is a reset or arranged one, and what may not travel stays out.
    assert(BACKUP_KEYS.every(key => schema.has_key(key)), 'every backed up key is in the schema');
    assert(NOT_BACKED_UP.every(key => RESET_KEYS.includes(key) && !BACKUP_KEYS.includes(key)), 'left out keys are real and left out');
    assert(ARRANGED_KEYS.every(key => !RESET_KEYS.includes(key)), 'arranged keys are only the ones Reset keeps');
    assert(new Set(BACKUP_KEYS).size === BACKUP_KEYS.length, 'no key twice');

    const computer = () => {
        const wm = new Gio.Settings({settings_schema: stockSchema, backend: Gio.memory_settings_backend_new()});
        return {
            wm, settings: new Gio.Settings({settings_schema: schema, backend: Gio.memory_settings_backend_new()}),
            // Other stock schemas are missing here, as on a system without them.
            stock: id => id === WM_KEYS ? wm : null,
        };
    };
    const from = computer();
    from.settings.set_boolean('themed-icons', true);
    from.settings.set_boolean('themed-icons-drawer', true);
    from.settings.set_boolean('themed-icons-notifications', false);
    from.settings.set_string('taskbar-position', 'left');
    from.settings.set_double('animation-scale', 0.5);
    from.settings.set_strv('clipboard-shortcut', []);
    from.settings.set_string('drawer-layout', '[{"app":"café.desktop"}]');
    from.settings.set_value('files-bookmark-icons', new GLib.Variant('a{ss}', {"file:///it's": 'folder'}));
    from.settings.set_boolean('extension-guard-developer-mode', true);
    from.settings.set_string('glance-travel-start-address', '1 Example Street');
    from.settings.set_string('local-model-server', 'http://192.0.2.1:8080');
    from.settings.set_string('setup-stage', 'finished');
    from.wm.set_strv('close', ['<Super>w']);
    from.wm.set_strv('panel-run-dialog', ['<Super>r']);
    const text = createBackup(from.settings, 'test', null, from.stock);
    const data = JSON.parse(text);
    assert(!/192\.0\.2\.1|developer-mode|setup-stage|panel-run-dialog/.test(text),
        'servers, permissions, state and shortcuts from other pages stay out of the file');
    assert(!('bar-size' in data.settings[ANDROMEDA]), 'an unchanged setting is not saved');

    const to = computer();
    to.settings.set_string('bar-size', 'compact');
    to.settings.set_strv('tote-pinned', ['file:///tmp/pinned']);
    to.settings.set_string('local-model-server', 'http://127.0.0.1:1');
    to.wm.set_strv('minimize', ['<Super>m']);
    const backup = readBackup(text, to.settings, to.stock);
    assert(to.settings.get_string('taskbar-position') === 'bottom', 'reading a file changes nothing');
    applyBackup(backup);
    assert(backup.skipped === 0, 'everything fits');
    for (const key of BACKUP_KEYS) {
        const [a, b] = [from, to].map(({settings}) => settings.get_user_value(key)?.print(true));
        assert(a === b, `${key} is the same on both computers: ${a} ${b}`);
    }
    assert(to.wm.get_strv('close').join() === '<Super>w' && to.wm.get_user_value('minimize') === null,
        'stock shortcuts from the Keyboard shortcuts page match too');
    assert(to.wm.get_user_value('panel-run-dialog') === null, 'other stock shortcuts are left alone');
    assert(to.settings.get_strv('tote-pinned').length === 1 && to.settings.get_string('local-model-server') === 'http://127.0.0.1:1',
        'what backups leave out stays');

    // Time to leave and GNOME's own rows.
    assert(to.settings.get_string('glance-travel-start-address') === '1 Example Street', 'the Time to leave address travels');
    {
        const INTERFACE = 'org.gnome.desktop.interface', PREFERENCES = 'org.gnome.desktop.wm.preferences';
        const desk = () => {
            const base = computer();
            const open = id => new Gio.Settings({settings_schema: stockSource.lookup(id, false), backend: Gio.memory_settings_backend_new()});
            const own = {[INTERFACE]: open(INTERFACE), [PREFERENCES]: open(PREFERENCES)};
            return {settings: base.settings, look: own[INTERFACE], windows: own[PREFERENCES], stock: id => own[id] ?? base.stock(id)};
        };
        const move = (a, b) => applyBackup(readBackup(createBackup(a.settings, 'test', null, a.stock), b.settings, b.stock));
        const a = desk(), b = desk();
        a.settings.set_string('dark-theme-schedule', 'none');
        a.look.set_boolean('enable-animations', false);
        a.windows.set_string('button-layout', 'close:appmenu');
        b.look.set_string('color-scheme', 'prefer-dark');
        const order = [];
        b.settings.connect('changed::dark-theme-schedule', () => order.push('schedule'));
        b.look.connect('changed::color-scheme', () => order.push('scheme'));
        move(a, b);
        assert(b.look.get_string('color-scheme') === 'default' && !b.look.get_boolean('enable-animations') &&
            b.windows.get_string('button-layout') === 'close:appmenu', 'an unchanged Light theme, Animations and window buttons travel');
        assert(order.join() === 'schedule,scheme', `the schedule is off before light or dark is set: ${order}`);

        // Power Saver has them for now.
        a.look.set_string('color-scheme', 'prefer-dark');
        a.settings.set_string('dark-theme-power-saver-restore', 'default');
        a.settings.set_boolean('power-saver-animations-restore', true);
        move(a, b);
        assert(b.look.get_string('color-scheme') === 'default' && b.look.get_boolean('enable-animations'), "Power Saver's values stay behind");

        // A schedule decides light or dark itself.
        a.settings.set_string('dark-theme-power-saver-restore', '');
        a.settings.set_string('dark-theme-schedule', 'sunset');
        assert(!createBackup(a.settings, 'test', null, a.stock).includes('color-scheme'), "a schedule's current side is not saved");
        move(a, b);
        assert(b.look.get_string('color-scheme') === 'default' && b.settings.get_string('dark-theme-schedule') === 'sunset',
            'and restoring leaves it to the schedule');
        a.look.reset('enable-animations');
        a.settings.reset('power-saver-animations-restore');
        a.windows.reset('button-layout');
        move(a, b);
        assert(b.look.get_boolean('enable-animations') && b.windows.get_user_value('button-layout') === null, 'unchanged ones go back to default');
    }

    // Wrong files.
    for (const bad of ['', 'nope', '[]', 'null', '{}', '{"format":"other","version":1,"settings":{}}',
        '{"format":"andromeda-settings","version":"1","settings":{}}', '{"format":"andromeda-settings","version":1}',
        '{"format":"andromeda-settings","version":1,"settings":{"x":[]}}'])
        assert(reason(() => readBackup(bad, to.settings, to.stock)) === 'invalid', `refused: ${bad}`);
    assert(reason(() => readBackup('{"format":"andromeda-settings","version":2}', to.settings, to.stock)) === 'newer',
        'a newer format says so');

    // Values that don't fit are counted and leave the current value; a file can't slip in a left out key.
    const odd = readBackup(JSON.stringify({format: 'andromeda-settings', version: 1, settings: {
        [ANDROMEDA]: {
            'taskbar-position': "'middle'", 'themed-icons': "'yes'", 'app-icon-circles': true, 'bar-size': "'normal'",
            'from-the-future': 'true', 'extension-guard-developer-mode': 'true', 'agents-access': 'true',
        },
        [MEDIA_KEYS]: {logout: "['<Super>l']"},
        'org.gnome.desktop.lockdown': {'disable-lock-screen': 'true'},
    }}), to.settings, to.stock);
    applyBackup(odd);
    assert(odd.skipped === 8, `skipped: ${odd.skipped}`);
    assert(to.settings.get_string('taskbar-position') === 'left' && to.settings.get_boolean('themed-icons') &&
        to.settings.get_string('bar-size') === 'normal', 'wrong values keep the current ones and good ones apply');
    assert(!to.settings.get_boolean('extension-guard-developer-mode') && !to.settings.get_boolean('agents-access'),
        'a hand-made file grants nothing');

    // The home screen: made portable, without moments, pictures or notes that aren't on it.
    const live = {
        items: [
            {type: 'widget', kind: 'note', anchor: 'start', col: 0, row: 0, w: 2, h: 2, config: {noteId: 'a', text: 'Milk', pinned: true}},
            {type: 'widget', kind: 'clock-timer', anchor: 'end', col: 2, row: 1, w: 2, h: 2, config: {state: {duration: 60000, deadline: 5}}},
            {type: 'widget', kind: 'clock-alarm', col: 0, row: 4, w: 2, h: 2, config: {alarm: {hour: 8, snoozeUntil: 9}, alarmDeadline: 9}},
            {type: 'widget', kind: 'photos', col: 4, row: 4, w: 2, h: 2, config: {folder: '/home/ann/Pictures'}},
            {type: 'place', uri: 'file:///home/ann', label: 'Home', anchor: 'end', col: 0, row: 0},
            {type: 'place', uri: 'file:///home/anna/x', col: 0, row: 1}, {type: 'place', uri: 'computer:///', col: 0, row: 2},
            {type: 'folder', name: 'Apps', apps: ['one.desktop', {file: 'web.desktop'}], col: 3, row: 3},
            {type: 'app', app: 'two.desktop', col: 1, row: 1, follows: 'drives'}, {type: 'file', name: 'new.txt'},
        ],
        notes: [{id: 'a', text: 'Milk', image: 'x.png'}, {id: 'b', text: 'Private'}],
    };
    const before = JSON.stringify(live), layout = createLayout(live, '/home/ann');
    assert(JSON.stringify(live) === before, 'saving leaves the live layout alone');
    assert(!/Private|x\.png|home\/ann[/"]|deadline|Deadline|snooze/.test(JSON.stringify(layout)), JSON.stringify(layout));
    const moved = readLayout(JSON.parse(JSON.stringify(layout)), '/home/bo b');
    assert(moved.skipped === 0 && moved.items.length === live.items.length, 'every item comes back');
    assert(moved.items[4].uri === 'file:///home/bo%20b' && moved.items[5].uri === 'file:///home/anna/x' &&
        moved.items[3].config.folder === '/home/bo b/Pictures', 'folders at home follow the new home');
    assert(moved.items[1].config.state.duration === 60000 && moved.items[2].config.alarm.hour === 8 && !('row' in moved.items[9]),
        'timer length and alarm time stay, and an unplaced file stays unplaced');
    const strange = readLayout({items: [null, {type: 'drive'}, {type: 'file', name: '../x'}, {type: 'place', uri: 'smb://host/x'},
        {type: 'widget'}, {type: 'folder', apps: [1, {file: 'a/b'}]}, {type: 'app', app: 'a.desktop', col: 'x', row: -4, command: 'rm'}]});
    assert(strange.skipped === 6 && JSON.stringify(strange.items) === '[{"type":"app","app":"a.desktop","anchor":"start","col":0,"row":0}]',
        `odd items are counted and dropped: ${JSON.stringify(strange)}`);
    for (const bad of [null, [], {}, {items: {}}, {items: [], notes: {}}])
        assert(readLayout(bad) === null, 'not a layout');
    assert(reason(() => readBackup('{"format":"andromeda-settings","version":1,"settings":{},"desktop":[]}', to.settings, to.stock)) === 'invalid',
        'a damaged home screen refuses the whole file');

    // Restoring into the store that the running desktop keeps.
    {
        const store = new DesktopStore(Gio.File.new_for_path(`${directory}/desktop.json`), {lookupWidget: () => ({})});
        await store.load();
        const mine = store.createNote(false, {text: 'Mine'});
        store.notes.notes.push({...mine, id: 'a', text: 'Newer'});
        store.items.push({type: 'file', name: 'new.txt', col: 5, row: 5}, {type: 'file', name: 'web.desktop', col: 6, row: 5},
            {type: 'file', name: 'mine.txt', col: 7, row: 5});
        const placed = [];
        store.reset(['new.txt', 'web.desktop', 'mine.txt'], {seed: moved.items, notes: moved.notes, positionFile: item => placed.push(item.name)});
        assert(placed.join() === 'new.txt,mine.txt', `files outside the backup, or without a cell in it, get a free one: ${placed}`);
        assert(store.items.filter(item => item.name === 'new.txt').length === 1 && !store.items.some(item => item.name === 'web.desktop'),
            'no file is on the home screen twice');
        assert(store.notes.text('a') === 'Newer' && store.notes.get(mine.id), 'notes that are still here keep their text');
        store.deleteNote('a');
        store.reset([], {seed: readLayout(layout).items, notes: layout.notes});
        assert(store.notes.text('a') === 'Milk' && store.items[0].config.noteId === 'a', 'a missing note comes back');
        assert(store.flush() && JSON.parse(new TextDecoder().decode(store.file.load_contents(null)[1])).items.length === store.items.length,
            'the restored layout is what gets saved');
    }

    // The two rows, with real files and stand-in widgets.
    class Widget {
        constructor(props) { Object.assign(this, props); this.handlers = {}; this.responses = []; }
        add_suffix() {}
        connect(name, callback) { this.handlers[name] = callback; }
        add_response(id) { this.responses.push(id); }
        set_response_appearance() {}
        present() { dialogs.push(this); }
    }
    const Filter = GObject.registerClass(class Filter extends GObject.Object {
        constructor() { super(); }
        add_suffix() {}
    });
    let picked = null;
    const pick = (_window, _cancellable, callback) => callback(chooser, null);
    const finish = () => {
        if (!picked)
            throw new Error('Dismissed');
        return picked;
    };
    const chooser = {save: pick, open: pick, save_finish: finish, open_finish: finish};
    const dialogs = [], toasts = [];
    const window = {add_toast: toast => toasts.push(toast.title)};
    // Stands in for the running desktop; null is one that doesn't answer.
    let shellLayout = layout;
    const restored = [];
    const bus = {
        call(_name, _path, _interface, method, parameters, _reply, _flags, _timeout, _cancellable, callback) {
            callback(bus, {method, parameters});
        },
        call_finish({method, parameters}) {
            if (!shellLayout)
                throw new Error('No such method');
            if (method === 'ExportLayout')
                return new GLib.Variant('(s)', [JSON.stringify(shellLayout)]);
            restored.push(JSON.parse(parameters.deepUnpack()[0]));
            return new GLib.Variant('(b)', [true]);
        },
    };
    const rows = createBackupGroup(from.settings, {_group: (_title, children) => children}, 'test', {
        Adw: {ActionRow: Widget, AlertDialog: Widget, Toast: Widget, ResponseAppearance: {}},
        bus, Gtk: {Button: Widget, FileFilter: Filter, FileDialog: function () { return chooser; }, Align: {}},
    });
    const click = async row => {
        const button = row.activatable_widget;
        button.get_root = () => window;
        await button.handlers.clicked();
        assert(button.sensitive, 'the button works again');
    };
    const [backUp, restore] = rows;
    await click(backUp);
    await click(restore);
    assert(!dialogs.length && !toasts.length, 'dismissing the chooser does nothing');
    picked = Gio.File.new_for_path(`${directory}/backup.json`);
    await click(backUp);
    assert(toasts.at(-1) === 'Settings backed up', `saved: ${toasts}`);
    assert((picked.query_info('unix::mode', 0, null).get_attribute_uint32('unix::mode') & 0o777) === 0o600, 'only the user can read it');
    from.settings.set_string('taskbar-position', 'right');
    await click(restore);
    assert(dialogs.at(-1).heading === 'Restore these settings?' && dialogs.at(-1).default_response === 'cancel', 'restore asks first');
    dialogs.at(-1).handlers.response(null, 'cancel');
    assert(!restored.length, 'Cancel keeps the home screen');
    assert(from.settings.get_string('taskbar-position') === 'right', 'Cancel changes nothing');
    assert(dialogs.at(-1).body.includes('home screen, widgets'), 'the dialog says the home screen is replaced');
    await dialogs.at(-1).handlers.response(null, 'restore');
    assert(restored.length === 1 && restored[0].items.length === layout.items.length, 'the desktop gets the layout');
    assert(from.settings.get_string('taskbar-position') === 'left' && toasts.at(-1) === 'Settings restored', 'Restore applies the file');
    shellLayout = null;
    await dialogs.at(-1).handlers.response(null, 'restore');
    assert(toasts.at(-1) === 'Settings restored, but not the home screen', 'a desktop that refuses is reported');
    await click(backUp);
    assert(toasts.at(-1) === 'Settings backed up without the home screen', 'a backup without it says so');
    await click(restore);
    assert(dialogs.at(-1).body.includes('has no home screen'), 'and so does restoring it');
    await dialogs.at(-1).handlers.response(null, 'restore');
    assert(restored.length === 1 && toasts.at(-1) === 'Settings restored', 'the current home screen stays');
    picked.replace_contents(new Uint8Array([0xff, 0xfe, 0x00]), null, false, 0, null);
    await click(restore);
    assert(dialogs.at(-1).heading === "Couldn't restore settings" && dialogs.at(-1).body.includes("isn't an Andromeda settings backup"),
        'a wrong file says so');
    picked = Gio.File.new_for_path(`${directory}/missing/backup.json`);
    await click(restore);
    assert(dialogs.at(-1).body.includes("couldn't be read"), 'an unreadable file says so');
    await click(backUp);
    assert(toasts.at(-1) === "Couldn't save the backup", 'a failed save says so');
    assert(restoredTitle(1).includes('1 item ') && restoredTitle(2).includes('2 items '), 'skipped items are counted');
} finally {
    Gio.Subprocess.new(['rm', '-r', '--', directory], Gio.SubprocessFlags.NONE).wait(null);
}
print('Settings backup tests passed');
