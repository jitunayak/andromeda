"""Exercise the fake over private socket pairs, including in a sandbox."""

from concurrent.futures import ThreadPoolExecutor
import os
from pathlib import Path
import runpy
import socket
import subprocess
import sys

import gi

gi.require_version('Gdm', '1.0')
from gi.repository import Gdm, Gio, GioUnix, GLib


FAKE = Path(__file__).with_name('fake-gdm.py')
SESSION = '/org/gnome/DisplayManager/Session'


def connect(fd, server):
    stream = Gio.SimpleIOStream.new(GioUnix.InputStream.new(fd, True),
                                    GioUnix.OutputStream.new(os.dup(fd), True))
    flags = Gio.DBusConnectionFlags
    if server:
        return Gio.DBusConnection.new_sync(stream, Gio.dbus_generate_guid(),
                                           flags.AUTHENTICATION_SERVER | flags.AUTHENTICATION_ALLOW_ANONYMOUS |
                                           flags.DELAY_MESSAGE_PROCESSING, None, None)
    return Gio.DBusConnection.new_sync(stream, None, flags.AUTHENTICATION_CLIENT, None, None)


def serve(fd):
    fake = runpy.run_path(str(FAKE))
    loop = fake['parent_loop']()
    connection = connect(fd, True)
    fake['new_session'](None, connection)
    connection.start_message_processing()
    loop.run()


def parent(fd):
    with subprocess.Popen([sys.executable, '-B', __file__, 'serve', str(fd)], pass_fds=(fd,)) as child:
        os.close(fd)
        os.read(0, 1)
        # Leave the server running to test its parent-death watch.
        os._exit(0)


def verify(connection):
    verifier = Gdm.UserVerifierProxy.new_sync(connection, Gio.DBusProxyFlags.NONE, None, SESSION, None)
    signals = []
    verifier.connect('g-signal', lambda proxy, sender, name, args: signals.append((name, args.unpack())))
    service = 'gdm-password'
    for password, result in [('wrong', 'VerificationFailed'), ('andromeda-probe', 'VerificationComplete')]:
        verifier.call_begin_verification_for_user_sync(service, 'probe', None)
        assert receive(signals) == ('ConversationStarted', (service,))
        assert receive(signals) == ('SecretInfoQuery', (service, 'Password: '))
        verifier.call_answer_query_sync(service, password, None)
        assert receive(signals) == (result, (service,))
        if result == 'VerificationFailed':
            assert receive(signals) == ('ConversationStopped', (service,))
    for unavailable in ('gdm-fingerprint', 'gdm-smartcard'):
        verifier.call_begin_verification_for_user_sync(unavailable, 'probe', None)
        assert receive(signals) == ('ServiceUnavailable', (unavailable, ''))
        assert receive(signals) == ('ConversationStopped', (unavailable,))


def receive(signals):
    while not signals:
        GLib.MainContext.default().iteration(True)
    return signals.pop(0)


def pair():
    client, server = socket.socketpair()
    with ThreadPoolExecutor(1) as pool:
        pending = pool.submit(connect, server.detach(), True)
        return connect(client.detach(), False), pending.result()


def test_proxy():
    fake = runpy.run_path(str(FAKE))
    client, downstream = pair()
    upstream, host = pair()
    fake['bridge'](downstream, upstream, 'unix:path=/probe')
    downstream.start_message_processing()
    host.start_message_processing()
    name = 'org.gnome.DisplayManager'
    path = '/org/gnome/DisplayManager/Manager'
    manager = name + '.Manager'

    def call(destination, interface, method, params=None, object_path=path):
        return client.call_sync(destination, object_path, interface, method, params, None,
                                Gio.DBusCallFlags.NONE, 2000, None).unpack()

    for method in ('RegisterDisplay', 'RegisterSession'):
        assert call(name, manager, method) == ()
    assert call(name, manager, 'OpenSession') == ('unix:path=/probe',)
    assert call(name, manager, 'OpenReauthenticationChannel', GLib.Variant('(s)', ('probe',))) == ('unix:path=/probe',)
    assert call(name, 'org.freedesktop.DBus.Properties', 'Get',
                GLib.Variant('(ss)', (manager, 'Version'))) == ('51.0',)
    dbus = 'org.freedesktop.DBus'
    owner, = call(dbus, dbus, 'GetNameOwner', GLib.Variant('(s)', (name,)), '/org/freedesktop/DBus')
    assert call(owner, manager, 'OpenSession') == ('unix:path=/probe',)
    try:
        call(name, 'org.freedesktop.DBus.Peer', 'Ping', object_path='/')
    except GLib.Error as error:
        assert error.matches(Gio.dbus_error_quark(), Gio.DBusError.UNKNOWN_METHOD)
    else:
        raise AssertionError('Unsupported GDM call reached the upstream peer')
    # A real peer handles non-GDM traffic, including the reply serial.
    assert call('org.freedesktop.login1', 'org.freedesktop.DBus.Peer', 'Ping', object_path='/') == ()
    client.close_sync(None)
    host.close_sync(None)


def test():
    client, server = socket.socketpair()
    with subprocess.Popen([sys.executable, '-B', __file__, 'parent', str(server.fileno())],
                          pass_fds=(server.fileno(),), stdin=subprocess.PIPE) as process:
        server.close()
        connection = connect(client.detach(), False)
        verify(connection)
        process.stdin.close()
        assert process.wait(timeout=5) == 0
        while not connection.is_closed():
            GLib.MainContext.default().iteration(True)


if __name__ == '__main__':
    if len(sys.argv) > 1:
        {'parent': parent, 'serve': serve}[sys.argv[1]](int(sys.argv[2]))
    else:
        test()
        test_proxy()
        print('fake GDM: PASS')
