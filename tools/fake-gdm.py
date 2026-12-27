#!/usr/bin/python3
"""Probe-only GDM peer and system bus proxy. Never forward GDM to the host."""

import argparse
import os
import signal

import gi

gi.require_version('Gdm', '1.0')
from gi.repository import Gdm, Gio, GLib, GLibUnix


NAME = 'org.gnome.DisplayManager'
DBUS = 'org.freedesktop.DBus'
ROOT = '/org/gnome/DisplayManager'
SESSION = ROOT + '/Session'
MANAGER = ROOT + '/Manager'
OWNER = ':999999.1'
PASSWORD = 'andromeda-probe'
SERVICE = 'gdm-password'
VERIFIER = Gdm.UserVerifier.interface_info()
CLIENT = Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT


def address(path):
    return 'unix:path=' + Gio.dbus_address_escape_value(path)


def listen(path, callback):
    server = Gio.DBusServer.new_sync(address(path), Gio.DBusServerFlags.AUTHENTICATION_REQUIRE_SAME_USER,
                                     Gio.dbus_generate_guid(), None, None)
    server.connect('new-connection', callback)
    server.start()
    return server


class Session:
    def __init__(self, connection):
        self.connection = connection
        self.question = None
        for interface in (VERIFIER, Gdm.Greeter.interface_info(),
                          Gdm.UserVerifierChoiceList.interface_info(),
                          Gdm.UserVerifierCustomJSON.interface_info()):
            connection.register_object(SESSION, interface, self.call, None, None)

    def emit(self, name, *args):
        body = GLib.Variant('(' + 's' * len(args) + ')', args)
        self.connection.emit_signal(None, SESSION, VERIFIER.name, name, body)

    def call(self, connection, sender, path, interface, method, params, invocation):
        if method == 'GetTimedLoginDetails':
            invocation.return_value(GLib.Variant('(bsi)', (False, '', 0)))
            return
        invocation.return_value(None)
        if method == 'Cancel':
            self.question = None
        elif method in ('BeginVerification', 'BeginVerificationForUser'):
            service = params.get_child_value(0).get_string()
            if service != SERVICE:
                self.emit('ServiceUnavailable', service, '')
                self.emit('ConversationStopped', service)
                return
            self.emit('ConversationStarted', service)
            self.question = 'password' if method == 'BeginVerificationForUser' else 'username'
            self.ask()
        elif method == 'AnswerQuery':
            if params.get_child_value(0).get_string() != SERVICE or not self.question:
                return
            if self.question == 'username':
                self.question = 'password'
                self.ask()
                return
            self.question = None
            if params.get_child_value(1).get_string() == PASSWORD:
                self.emit('VerificationComplete', SERVICE)
            else:
                self.emit('VerificationFailed', SERVICE)
                # Shell 51 retries on ConversationStopped.
                self.emit('ConversationStopped', SERVICE)

    def ask(self):
        if self.question == 'username':
            self.emit('InfoQuery', SERVICE, 'Username: ')
        else:
            self.emit('SecretInfoQuery', SERVICE, 'Password: ')


def new_session(server, connection):
    Session(connection)
    return True


def manager_reply(message, address):
    method = message.get_member()
    if message.get_path() == MANAGER:
        version = GLib.Variant('s', '51.0')
        if method == 'GetAll':
            return GLib.Variant('(a{sv})', ({'Version': version},))
        if method == 'Get':
            return GLib.Variant('(v)', (version,))
        if method in ('RegisterDisplay', 'RegisterSession'):
            return GLib.Variant('()', ())
        if method in ('OpenSession', 'OpenReauthenticationChannel'):
            return GLib.Variant('(s)', (address,))
    return None


def local_reply(message, peer_address):
    destination = message.get_destination()
    interface = message.get_interface() or ''
    path = message.get_path() or ''
    if destination in (NAME, OWNER) or interface.startswith(NAME) or path.startswith(ROOT):
        sender = OWNER
        body = manager_reply(message, peer_address)
    elif destination == DBUS and message.get_signature() == 's' and message.get_body().unpack()[0] in (NAME, OWNER):
        sender = DBUS
        body = None
        if message.get_member() == 'GetNameOwner':
            body = GLib.Variant('(s)', (OWNER,))
        elif message.get_member() == 'NameHasOwner':
            body = GLib.Variant('(b)', (True,))
    else:
        return False, None

    if message.get_message_type() != Gio.DBusMessageType.METHOD_CALL:
        return True, None
    if body is None:
        reply = message.new_method_error_literal('org.freedesktop.DBus.Error.UnknownMethod',
                                                 'Unsupported probe GDM method')
    else:
        reply = message.new_method_reply()
        reply.set_body(body)
    reply.set_sender(sender)
    return True, reply


def bridge(client, upstream, peer_address):
    # One upstream connection per client. Forward Hello, signals, replies and
    # Unix FDs with their original serials so logind and other services work.
    client.connect('closed', lambda *_: upstream.close(None, None))
    upstream.connect('closed', lambda *_: client.close(None, None))

    def forward(connection, message, incoming, target):
        if not incoming:
            return message
        if connection == client:
            handled, reply = local_reply(message, peer_address)
            if handled:
                if reply is not None:
                    client.send_message(reply, Gio.DBusSendMessageFlags.NONE)
                return None
        target.send_message(message, Gio.DBusSendMessageFlags.PRESERVE_SERIAL)
        return None

    upstream.add_filter(forward, client)
    client.add_filter(forward, upstream)


def proxy(path, upstream_address, peer_address):
    def connect(server, client):
        upstream = Gio.DBusConnection.new_for_address_sync(upstream_address, CLIENT, None, None)
        bridge(client, upstream, peer_address)
        return True

    return listen(path, connect)


def parent_loop():
    loop = GLib.MainLoop()
    parent = os.getppid()
    if parent == 1:
        raise SystemExit
    parent_fd = os.pidfd_open(parent)
    GLibUnix.fd_add_full(GLib.PRIORITY_DEFAULT, parent_fd, GLib.IOCondition.IN,
                         lambda *_: loop.quit())
    GLibUnix.signal_add(GLib.PRIORITY_DEFAULT, signal.SIGTERM, loop.quit)
    return loop


def check(directory):
    # Exercise the same native client as Shell before starting any probe.
    if os.environ.get('DBUS_SYSTEM_BUS_ADDRESS') != address(os.path.join(directory, 'gdm-bus')):
        raise SystemExit('Missing private GDM bus address')
    bus = Gio.bus_get_sync(Gio.BusType.SYSTEM, None)
    owner = bus.call_sync(DBUS, '/org/freedesktop/DBus', DBUS, 'GetNameOwner',
                          GLib.Variant('(s)', (NAME,)), None, Gio.DBusCallFlags.NONE, 2000, None)
    if owner.unpack() != (OWNER,):
        raise SystemExit('Missing probe GDM manager')
    client = Gdm.Client()
    verifier = client.open_reauthentication_channel_sync('probe', None)
    if not isinstance(verifier, Gdm.UserVerifierProxy):
        raise SystemExit('Missing probe verifier')
    verifier.call_begin_verification_for_user_sync(SERVICE, 'probe', None)
    verifier.call_cancel_sync(None)
    greeter = client.get_greeter_sync(None)
    greeter.call_get_timed_login_details_sync(None)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('directory')
    parser.add_argument('--system-proxy', action='store_true')
    parser.add_argument('--check', action='store_true')
    args = parser.parse_args()
    if args.check:
        return check(args.directory)
    loop = parent_loop()
    peer = listen(os.path.join(args.directory, 'gdm-peer'), new_session)
    endpoint = peer.get_client_address()
    if args.system_proxy:
        upstream = Gio.dbus_address_get_for_bus_sync(Gio.BusType.SYSTEM, None)
        bus = proxy(os.path.join(args.directory, 'gdm-bus'), upstream, endpoint)
        endpoint = bus.get_client_address()
    print(endpoint, flush=True)
    loop.run()


if __name__ == '__main__':
    main()
