import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {GREETER_ROLES, GREETER_OPTIONAL_ROLES, greeterUsersDirectory, liveGreeterDirectory, openWallpaper, readGreeterState,
    validateClockStyle, validateShellTheme, MAX_IMAGE_BYTES, MAX_USER_COVER_BYTES} from './greeterTheme.js';
import {loadWallpaperCover, resolveWallpaper, wallpaperInfoIdentity, WALLPAPER_IDENTITY} from './wallpaper.js';

let writes = Promise.resolve();
// The session's cached palette has two writers: a full export and a patch of single fields.
let cacheWrites = Promise.resolve();

export function queueCacheWrite(write) {
    const pending = cacheWrites.then(write);
    cacheWrites = pending.catch(() => {});
    return pending;
}

function io(object, method, finish, ...args) {
    return new Promise((resolve, reject) => object[method](...args, (source, result) => {
        try {
            resolve(source[finish](result));
        } catch (error) {
            reject(error);
        }
    }));
}

// A worker stuck on a dead mount ignores its cancellable. Stop waiting for it, so that the next export can run;
// the operation cleans up after itself if it ever returns, and `late` releases a result nobody took.
async function abandonable(promise, cancellable, late = () => {}) {
    let signalId = 0, abandoned = false;
    try {
        return await new Promise((resolve, reject) => {
            promise.then(value => abandoned ? late(value) : resolve(value), reject);
            // Also runs the callback if already canceled.
            signalId = cancellable.connect(() => {
                abandoned = true;
                reject(new GLib.Error(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED, 'Operation was canceled'));
            });
        });
    } finally {
        if (signalId)
            cancellable.disconnect(signalId);
    }
}

async function atomic(directory, name, cancellable, write) {
    const temporary = directory.get_child(`.${name}-${GLib.uuid_string_random()}`);
    let failure;
    try {
        await write(temporary);
        // copy_async preserves the source's mode, which may be private. GDM
        // needs read access even when the exporting session has a 0077 umask.
        const permissions = new Gio.FileInfo();
        permissions.set_attribute_uint32('unix::mode', 0o644);
        await io(temporary, 'set_attributes_async', 'set_attributes_finish', permissions,
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, GLib.PRIORITY_LOW, cancellable);
        await io(temporary, 'move_async', 'move_finish', directory.get_child(name),
            Gio.FileCopyFlags.OVERWRITE, GLib.PRIORITY_LOW, cancellable, null);
    } catch (error) {
        failure = error;
    }
    try {
        await io(temporary, 'delete_async', 'delete_finish', GLib.PRIORITY_LOW, null);
    } catch (error) {
        if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            failure ??= error;
    }
    if (failure)
        throw failure;
}

function writeText(directory, name, contents, cancellable) {
    return atomic(directory, name, cancellable, temporary =>
        io(temporary, 'replace_contents_bytes_async', 'replace_contents_finish',
            new GLib.Bytes(new TextEncoder().encode(contents)), null, false,
            Gio.FileCreateFlags.REPLACE_DESTINATION, cancellable));
}

// An account exports only into directories it owns, whatever their mode allows.
async function writableDirectory(path, cancellable) {
    const directory = Gio.File.new_for_path(path);
    try {
        const info = await io(directory, 'query_info_async', 'query_info_finish',
            'access::can-write,standard::type,unix::uid', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
            GLib.PRIORITY_LOW, cancellable);
        if (info.get_file_type() === Gio.FileType.DIRECTORY && info.get_attribute_boolean('access::can-write') &&
            info.get_attribute_uint32('unix::uid') === new Gio.Credentials().get_unix_user())
            return directory;
    } catch {
        // The helper may not have provisioned an export directory for this account.
    }
    return null;
}

async function completeFile(file, cancellable) {
    try {
        const info = await io(file, 'query_info_async', 'query_info_finish',
            'standard::type', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, GLib.PRIORITY_LOW, cancellable);
        return info.get_file_type() === Gio.FileType.REGULAR;
    } catch {
        return false;
    }
}

// GDM and other accounts can read these files. Copy only what an export writes, never what else a file holds.
export function knownPaletteFields(data, {privateFields = false} = {}) {
    const colour = value => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
    if (data?.version !== 1 || !GREETER_ROLES.every(role => colour(data[role])))
        return null;
    const valid = {
        version: () => true,
        blur: value => typeof value === 'boolean',
        artworkRejected: value => value === true,
        theme: validateShellTheme,
        clockStyle: validateClockStyle,
        wallpaperUri: value => privateFields && typeof value === 'string' && value.startsWith('file:'),
        ...Object.fromEntries([...GREETER_ROLES, ...GREETER_OPTIONAL_ROLES].map(role => [role, colour])),
    };
    const fields = {};
    for (const [key, value] of Object.entries(data)) {
        const result = Object.hasOwn(valid, key) && valid[key](value);
        if (result)
            fields[key] = result === true ? value : result;
    }
    return fields;
}

// Only this account's own files: another account could make its shared file a link to, or a pipe in place of, ours.
async function patchPalette(path, name, privateFields, fields) {
    try {
        const uid = new Gio.Credentials().get_unix_user();
        const directory = await writableDirectory(path, null);
        const contents = directory && await readGreeterState(directory.get_child(name).get_path(), uid, null);
        const data = contents && knownPaletteFields(JSON.parse(contents), {privateFields});
        if (!data || Object.keys(fields).every(key => JSON.stringify(data[key]) === JSON.stringify(fields[key])))
            return;
        await writeText(directory, name, `${JSON.stringify({...data, ...fields}, null, 2)}\n`, null);
    } catch {
        // Malformed JSON or a failed write: the other palette is still patched.
    }
}

async function patchPalettes(fields) {
    await patchPalette(liveGreeterDirectory(), 'palette.json', false, fields);
    await queueCacheWrite(() =>
        patchPalette(`${GLib.get_user_cache_dir()}/andromeda`, 'greeter-palette.json', true, fields));
}

export async function exportGreeterBlur(blur) {
    writes = writes.then(() => patchPalettes({blur}))
        .catch(error => console.warn(`andromeda: can't export greeter blur: ${error.message}`));
    await writes;
}

export async function exportGreeterClock(clockStyle) {
    writes = writes.then(async () => {
        await patchPalettes({clockStyle});
        const uid = new Gio.Credentials().get_unix_user();
        const directory = await writableDirectory(`${greeterUsersDirectory()}/${uid}`, null);
        const text = directory && await readGreeterState(directory.get_child('state').get_path(), uid, null);
        // A pending or rejected state gets the clock with its next full export.
        if (!text?.startsWith('{'))
            return;
        const data = JSON.parse(text);
        const theme = validateShellTheme(data.theme);
        if (!theme || typeof data.identity !== 'string' || !/^[0-9a-f]{64}$/.test(data.identity))
            return;
        const state = JSON.stringify({identity: data.identity, theme, clockStyle});
        if (state !== text)
            await writeText(directory, 'state', state, null);
    }).catch(error => console.warn(`andromeda: can't export the greeter clock: ${error.message}`));
    await writes;
}

export class LiveGreeterExport {
    constructor(warn = message => console.warn(message)) {
        this.imageWrites = 0;
        this._warn = warn;
        this._cancellable = new Gio.Cancellable();
    }

    queue(palette, file, monitor, userPalette = palette) {
        this._latest = {palette, file, monitor, userPalette};
        if (!this._work) {
            // Serialize across feature disable/reenable as well as this instance.
            const pending = writes.then(() => this._drain());
            writes = pending.catch(() => {});
            this._work = pending.finally(() => {
                this._work = null;
                // A caller can queue between the drain's return and this
                // microtask. Include that request in the original wait too.
                if (this._latest && !this._cancellable.is_cancelled()) {
                    const {palette: latest, file: image, monitor: size, userPalette: user} = this._latest;
                    return this.queue(latest, image, size, user);
                }
            });
        }
        return this._work;
    }

    async _drain() {
        while (this._latest && !this._cancellable.is_cancelled()) {
            await new Promise(resolve => {
                this._resolveIdle = resolve;
                this._idle = GLib.idle_add(GLib.PRIORITY_LOW, () => {
                    this._idle = 0;
                    this._resolveIdle = null;
                    resolve();
                    return GLib.SOURCE_REMOVE;
                });
            });
            const request = this._latest;
            this._latest = null;
            if (this._cancellable.is_cancelled())
                break;
            try {
                await this._write(request);
            } catch (error) {
                if (!this._cancellable.is_cancelled() && !this._warned) {
                    this._warned = true;
                    this._warn(`andromeda: can't export the live greeter wallpaper: ${error.message}`);
                }
            }
        }
    }

    async _write({palette, file: original, monitor, userPalette}) {
        const cancellable = this._cancellable;
        const uid = new Gio.Credentials().get_unix_user();
        const [shared, user] = await Promise.all([writableDirectory(liveGreeterDirectory(), cancellable),
            writableDirectory(`${greeterUsersDirectory()}/${uid}`, cancellable)]);
        if (!shared && !user)
            return;

        // Both destinations use the same identity and can share an in-flight decode.
        const release = ({artwork}) => artwork.dispose().catch(error =>
            console.warn(`andromeda: can't close the greeter wallpaper: ${error.message}`));
        const source = abandonable(this._artworkSource(original, monitor, cancellable), cancellable, release);
        let cover;
        const loadCover = file => cover ??= loadWallpaperCover(file, monitor.width, monitor.height, cancellable, {jpeg: true});
        // Decode and publish the same private copy, whatever happens to the wallpaper's path meanwhile.
        const results = await Promise.allSettled([
            shared && this._writeShared(shared, palette, source, loadCover, cancellable),
            user && this._writeUser(user, uid, userPalette, source, loadCover, cancellable),
        ]);
        await abandonable(source.then(release, () => {}), cancellable).catch(() => {});
        const failure = results.find(result => result.status === 'rejected');
        if (failure)
            throw failure.reason;
    }

    _publishPalette(directory, data, cancellable) {
        return writeText(directory, 'palette.json', `${JSON.stringify(data, null, 2)}\n`, cancellable);
    }

    async _writeShared(directory, palette, source, loadCover, cancellable) {
        const stateFile = directory.get_child('state');
        let state;
        try {
            const {artwork, identity} = await source;
            const previous = await readGreeterState(stateFile.get_path(), new Gio.Credentials().get_unix_user(), cancellable);
            if (previous !== identity || !await completeFile(directory.get_child('wallpaper'), cancellable) ||
                !await completeFile(directory.get_child('cover.jpg'), cancellable)) {
                const {file} = await abandonable(artwork.snapshot(), cancellable);
                const cover = await loadCover(file);
                // Invalidate the old identity before replacing either image.
                await writeText(directory, 'state', 'pending', cancellable);
                await atomic(directory, 'wallpaper', cancellable, temporary =>
                    io(file, 'copy_async', 'copy_finish', temporary, Gio.FileCopyFlags.OVERWRITE,
                        GLib.PRIORITY_LOW, cancellable, null));
                await this._writeCover(directory, cover, cancellable);
                state = identity;
            }
        } catch (error) {
            if (!cancellable.is_cancelled())
                await this._publishPalette(directory, {...palette, artworkRejected: true}, cancellable);
            throw error;
        }
        // No URI or user path in the public palette. Commit the state last so a
        // canceled/failed update always retries the image pair on the next export.
        await this._publishPalette(directory, palette, cancellable);
        if (state)
            await writeText(directory, 'state', state, cancellable);
    }

    async _writeUser(directory, uid, palette, source, loadCover, cancellable) {
        let state;
        try {
            const {artwork, identity} = await source;
            state = JSON.stringify({identity, theme: palette.theme, clockStyle: palette.clockStyle});
            const previous = await readGreeterState(directory.get_child('state').get_path(), uid, cancellable);
            let previousIdentity;
            try {
                const data = JSON.parse(previous);
                if (!data?.artworkRejected)
                    previousIdentity = data?.identity;
            } catch {
                // Pending or malformed state is rewritten with the cover.
            }
            if (previousIdentity !== identity || !await completeFile(directory.get_child('cover.jpg'), cancellable)) {
                const {file} = await abandonable(artwork.snapshot(), cancellable);
                const cover = await loadCover(file);
                await writeText(directory, 'state', 'pending', cancellable);
                await this._writeCover(directory, cover, cancellable, MAX_USER_COVER_BYTES);
            } else if (previous !== state) {
                await writeText(directory, 'state', 'pending', cancellable);
            } else {
                state = null;
            }
        } catch (error) {
            if (!cancellable.is_cancelled()) {
                await writeText(directory, 'state', 'pending', cancellable);
                await this._publishPalette(directory, {...palette, artworkRejected: true}, cancellable);
                await writeText(directory, 'state', JSON.stringify({artworkRejected: true}), cancellable);
            }
            throw error;
        }
        await this._publishPalette(directory, palette, cancellable);
        if (state)
            await writeText(directory, 'state', state, cancellable);
    }

    async _artworkSource(original, monitor, cancellable) {
        const file = await resolveWallpaper(original, cancellable);
        if (!file?.get_path())
            throw new Error('The greeter wallpaper image is unavailable');
        const artwork = await openWallpaper(file, WALLPAPER_IDENTITY, cancellable);
        try {
            const identity = wallpaperInfoIdentity(file, artwork.info);
            if (identity.at(-1) > MAX_IMAGE_BYTES)
                throw new Error('The greeter wallpaper file is too large');
            const checksum = GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256,
                JSON.stringify([original.get_uri(), identity, monitor.width, monitor.height]), -1);
            return {artwork, identity: checksum};
        } catch (error) {
            await artwork.dispose();
            throw error;
        }
    }

    async _writeCover(directory, {jpeg, pixbuf, encodeError}, cancellable, limit = null) {
        if (encodeError)
            throw encodeError;
        await atomic(directory, 'cover.jpg', cancellable, async temporary => {
            if (jpeg) {
                if (limit !== null && jpeg.get_size() > limit)
                    throw new Error('The per-user greeter cover is too large');
                return io(temporary, 'replace_contents_bytes_async', 'replace_contents_finish',
                    jpeg, null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, cancellable);
            }
            // Only the in-process fallback returns a pixbuf.
            const stream = await io(temporary, 'replace_async', 'replace_finish',
                null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, GLib.PRIORITY_LOW, cancellable);
            try {
                await new Promise((resolve, reject) => pixbuf.save_to_streamv_async(
                    stream, 'jpeg', ['quality'], ['92'], cancellable, (_source, result) => {
                        try {
                            resolve(GdkPixbuf.Pixbuf.save_to_stream_finish(result));
                        } catch (error) {
                            reject(error);
                        }
                    }));
            } finally {
                await io(stream, 'close_async', 'close_finish', GLib.PRIORITY_LOW, null);
            }
            if (limit !== null) {
                const info = await io(temporary, 'query_info_async', 'query_info_finish', 'standard::size',
                    Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, GLib.PRIORITY_LOW, cancellable);
                if (info.get_size() > limit)
                    throw new Error('The per-user greeter cover is too large');
            }
        });
        this.imageWrites++;
    }

    disable() {
        this._latest = null;
        this._cancellable.cancel();
        if (this._idle)
            GLib.source_remove(this._idle);
        this._idle = 0;
        this._resolveIdle?.();
        this._resolveIdle = null;
    }
}
