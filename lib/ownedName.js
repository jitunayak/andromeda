import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const REOPEN_DELAY = 5;

// A bus name on a connection of its own that exports one object. A Flatpak app that may talk to a name may
// call everything on the connection that owns it, and Shell's own connection has all of Shell and Mutter.
// Queues behind another owner. Opens again if the bus closes the connection.
export class OwnedName {
    constructor(name, path, xml, implementation, {acquired, lost}) {
        Object.assign(this, {name, path, connection: null, _acquired: acquired, _lost: lost});
        this.object = Gio.DBusExportedObject.wrapJSObject(xml, implementation);
        this._owner = this._closed = this._reopen = 0;
        this._cancellable = new Gio.Cancellable();
        this._open();
    }

    get uniqueName() {
        return this.connection?.get_unique_name() ?? null;
    }

    _open() {
        const {AUTHENTICATION_CLIENT, MESSAGE_BUS_CONNECTION} = Gio.DBusConnectionFlags;
        Gio.DBusConnection.new_for_address(Gio.dbus_address_get_for_bus_sync(Gio.BusType.SESSION, null),
            AUTHENTICATION_CLIENT | MESSAGE_BUS_CONNECTION, null, this._cancellable, (_source, result) => {
                let connection;
                try {
                    connection = Gio.DBusConnection.new_for_address_finish(result);
                } catch (error) {
                    if (!this._cancellable.is_cancelled())
                        logError(error, `Opening a connection for ${this.name}`);
                    return;
                }
                if (this._cancellable.is_cancelled()) {
                    connection.close(null, null);
                    return;
                }
                this.connection = connection;
                // Before the name, so the first call finds it.
                this.object.export(connection, this.path);
                this._closed = connection.connect('closed', () => this._onClosed());
                this._owner = Gio.bus_own_name_on_connection(connection, this.name, Gio.BusNameOwnerFlags.NONE,
                    () => {
                        if (this.connection === connection)
                            this._acquired();
                    }, () => {
                        if (this.connection === connection)
                            this._lost();
                    });
            });
    }

    _onClosed() {
        this._release();
        this._lost();
        this._reopen = GLib.timeout_add_seconds_once(GLib.PRIORITY_DEFAULT, REOPEN_DELAY, () => {
            this._reopen = 0;
            this._open();
        });
    }

    _release() {
        const {connection} = this;
        if (!connection)
            return;
        this.connection = null;
        connection.disconnect(this._closed);
        Gio.bus_unown_name(this._owner);
        this.object.unexport();
        if (!connection.is_closed())
            connection.close(null, null);
    }

    destroy() {
        this._cancellable.cancel();
        if (this._reopen)
            GLib.source_remove(this._reopen);
        this._reopen = 0;
        this._release();
    }
}
