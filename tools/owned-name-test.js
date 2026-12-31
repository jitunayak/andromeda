// The tray watcher and the widget service on a private bus, reached directly and from behind Flatpak's own bus proxy.
// Run with: gjs -m tools/owned-name-test.js (needs xdg-dbus-proxy and dbus-run-session)
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import System, {programArgs, programInvocationName} from 'system';

import {ITEM_XML, StatusNotifierItem, StatusNotifierWatcher, WATCHER_NAME, WATCHER_PATH} from '../lib/statusNotifier.js';
import {ProviderRegistry} from '../lib/widgets/providers.js';

const WIDGETS = 'org.gnome.Andromeda.Widgets';
const SECRET = 'org.gnome.Mutter.RemoteDesktop';
const flags = Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION;

function assert(value, message) {
    if (!value)
        throw new Error(message);
}

const wait = ms => new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
    resolve();
    return GLib.SOURCE_REMOVE;
}));

async function until(message, predicate, timeout = 5000) {
    for (let time = 0; time < timeout; time += 20) {
        if (await predicate())
            return;
        await wait(20);
    }
    throw new Error(`timed out: ${message}`);
}

const connect = address => Gio.DBusConnection.new_for_address_sync(address, flags, null, null);

function call(bus, name, path, iface, method, params = null) {
    return new Promise(resolve => bus.call(name, path, iface, method, params, null, Gio.DBusCallFlags.NO_AUTO_START, 3000, null,
        (_bus, result) => {
            try {
                resolve(bus.call_finish(result).recursiveUnpack()[0] ?? 'ok');
            } catch (error) {
                resolve(`error ${Gio.DBusError.get_remote_error(error)}`);
            }
        }));
}

const busCall = (bus, method, name) => call(bus, 'org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
    method, new GLib.Variant('(s)', [name]));
const ownerOf = (bus, name) => busCall(bus, 'GetNameOwner', name);
const register = (bus, service) => call(bus, WATCHER_NAME, WATCHER_PATH, WATCHER_NAME, 'RegisterStatusNotifierItem',
    new GLib.Variant('(s)', [service]));
const items = bus => call(bus, WATCHER_NAME, WATCHER_PATH, 'org.freedesktop.DBus.Properties', 'Get',
    new GLib.Variant('(ss)', [WATCHER_NAME, 'RegisteredStatusNotifierItems']));

async function main(dir) {
    const address = GLib.getenv('DBUS_SESSION_BUS_ADDRESS');
    const session = Gio.DBus.session;
    // Stands in for what else is on Shell's connection.
    Gio.DBusExportedObject.wrapJSObject(`<node><interface name="${SECRET}"><method name="Start"><arg type="s" direction="out"/>
        </method></interface></node>`, {Start: () => 'reached'}).export(session, '/secret');
    Gio.bus_own_name_on_connection(session, SECRET, Gio.BusNameOwnerFlags.NONE, null, null);

    const seen = [];
    const newWatcher = () => new StatusNotifierWatcher(item => seen.push(`+${item.key}`), key => seen.push(`-${key}`));
    let watcher = newWatcher();
    watcher.enable();
    const widgets = new ProviderRegistry();
    widgets.enable({get_installed: () => [], connectObject() {}, disconnectObject() {}}, () => true, () => null);
    const client = connect(address);
    const connections = async () => (await call(client, 'org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
        'ListNames')).filter(name => name.startsWith(':')).length;
    for (const name of [WATCHER_NAME, WIDGETS])
        await until(`${name} is owned`, async () => (await ownerOf(client, name)).startsWith(':'));

    const socket = `${dir}/proxy`;
    const proxy = Gio.Subprocess.new(['xdg-dbus-proxy', address, socket, '--filter', `--talk=${WATCHER_NAME}`, `--talk=${WIDGETS}`,
        '--own=org.example.*'], Gio.SubprocessFlags.NONE);
    try {
        await until('the proxy is up', () => GLib.file_test(socket, GLib.FileTest.EXISTS));
        const sandbox = connect(`unix:path=${socket}`);
        for (const name of [WATCHER_NAME, WIDGETS]) {
            const owner = await ownerOf(sandbox, name);
            for (const to of [name, owner])
                assert((await call(sandbox, to, '/secret', SECRET, 'Start')).startsWith('error'), `a sandbox can't get past ${name} through ${to}`);
            assert(owner !== session.get_unique_name(), `${name} is off the main connection`);
        }
        assert((await call(sandbox, SECRET, '/secret', SECRET, 'Start')).startsWith('error'), 'nor call it by name');
        assert(await call(sandbox, WIDGETS, '/org/gnome/Andromeda/Widgets', 'org.gnome.Andromeda.Widgets1', 'Update',
            new GLib.Variant('(ss)', ['nothing', '{}'])) === 'error org.freedesktop.DBus.Error.AccessDenied', 'the widget service answers and still checks its caller');

        const signals = [];
        client.signal_subscribe(WATCHER_NAME, WATCHER_NAME, null, WATCHER_PATH, null, Gio.DBusSignalFlags.NONE,
            (_bus, _sender, _path, _iface, name) => signals.push(name.replace('StatusNotifier', '')));
        assert(await register(sandbox, '/Item') === 'ok', 'a sandboxed app registers a path');
        await until('the item arrives', () => seen.length === 1);
        const key = seen[0].slice(1);
        assert(/^:[\d.]+\/Item$/.test(key) && key !== `${client.get_unique_name()}/Item`, 'its item has its own address');
        assert((await items(client)).join() === key, 'the list has it');

        // Shell calls its items from its main connection, so the app sees that address. It must not be able to use it.
        const callers = new Set();
        sandbox.register_object('/Item', Gio.DBusNodeInfo.new_for_xml(ITEM_XML).interfaces[0],
            (_bus, sender, _path, _iface, _method, _params, invocation) => {
                callers.add(sender);
                invocation.return_value(null);
            }, null, null);
        const item = new StatusNotifierItem({name: key.split('/')[0], path: '/Item', key}, () => {});
        item.enable();
        await item.call('Activate', new GLib.Variant('(ii)', [1, 1]));
        assert(callers.has(session.get_unique_name()), 'the app learns the main connection');
        for (const caller of callers)
            assert((await call(sandbox, caller, '/secret', SECRET, 'Start')).startsWith('error'), "and can't call it back");
        item.destroy();
        assert((await register(client, 'not a name')).startsWith('error'), 'a bad address is refused');
        await register(client, '/Other');
        await until('two items', () => seen.length === 2);
        sandbox.close_sync(null);
        await until('a closed app takes its item along', () => seen.includes(`-${key}`));
        assert(signals.join() === 'ItemRegistered,ItemRegistered,ItemUnregistered', `the host signals follow: ${signals}`);

        // A second tray on the bus: ours follows it, and takes over when it goes.
        const first = await ownerOf(client, WATCHER_NAME);
        const second = newWatcher();
        seen.length = 0;
        second.enable();
        await until('the second tray follows the first', () => seen.includes(`+${client.get_unique_name()}/Other`));
        seen.length = 0;
        watcher.destroy();
        await until('the second tray takes over', async () => {
            const owner = await ownerOf(client, WATCHER_NAME);
            return owner.startsWith(':') && owner !== first && owner !== session.get_unique_name();
        });
        assert(await register(client, '/Other') === 'ok', 'and takes registrations');
        await until('its item', () => seen.at(-1) === `+${client.get_unique_name()}/Other`);
        watcher = second;

        watcher._server.connection.close_sync(null);
        await until('a closed connection drops the items', () => seen.at(-1) === `-${client.get_unique_name()}/Other`);
        await until('and opens again', async () => (await ownerOf(client, WATCHER_NAME)).startsWith(':'), 8000);
        assert(await register(client, '/Other') === 'ok', 'and works as before');

        const open = await connections();
        for (let i = 0; i < 3; i++) {
            watcher.destroy();
            watcher.enable();
        }
        await until('off and on again quickly', async () => await register(client, '/Again') === 'ok');
        await wait(300);
        assert(watcher._owns && !watcher._hostProxy, 'it never follows itself');
        assert(await connections() === open, 'and has one connection, as before');
        watcher.destroy();
        widgets.disable();
        for (const name of [WATCHER_NAME, WIDGETS])
            await until(`${name} is released`, async () => (await ownerOf(client, name)).startsWith('error'));
        assert(await connections() === open - 2, 'their connections are gone');
        watcher.enable();
        watcher.destroy();
        await wait(300);
        assert(await connections() === open - 2, 'and stay gone');
        assert((await ownerOf(client, WATCHER_NAME)).startsWith('error'), 'turned off while it opens, it stays off');
    } finally {
        proxy.force_exit();
    }
}

if (programArgs[0] === '--bus') {
    try {
        await main(programArgs[1]);
        print('owned-name-test: ok');
    } catch (error) {
        printerr(`${error.message}\n${error.stack}`);
        System.exit(1);
    }
} else if (!GLib.find_program_in_path('xdg-dbus-proxy') || !GLib.find_program_in_path('dbus-run-session')) {
    print('owned-name-test: SKIP (needs xdg-dbus-proxy and dbus-run-session)');
} else {
    const dir = GLib.dir_make_tmp('andromeda-owned-name-XXXXXX');
    const child = Gio.Subprocess.new(['timeout', '60', 'dbus-run-session', '--', 'gjs', '-m', programInvocationName, '--bus', dir],
        Gio.SubprocessFlags.NONE);
    child.wait(null);
    GLib.unlink(`${dir}/proxy`);
    GLib.rmdir(dir);
    System.exit(child.get_if_exited() ? child.get_exit_status() : 1);
}
