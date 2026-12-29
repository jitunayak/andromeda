import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {io} from './desktopStore.js';
import {decodeImage} from './widgets/imageData.js';
import {pixbufFromImage, streamPixbufFallback, withImageFallback} from './widgets/imagePixbuf.js';

const MAX_REQUESTS = 2;
const THUMBNAIL_SIZE = 256;
// A file that changed this recently may still be being copied. Its next change scans the desktop again.
export const SETTLE_SECONDS = 2;

const modifiedKey = info => `${info.get_attribute_uint64('time::modified')}:${info.get_attribute_uint32('time::modified-usec')}`;

// Files only makes previews for the folders it shows, so the desktop makes its own for files that have none.
// They go to the shared thumbnail cache. A ready one is attached to its Gio.FileInfo as
// _desktopThumbnail {key, icon}. The icon is the picture itself, not its file: St stretches a Gio.FileIcon to a
// square and caches it by path for the whole session, and a changed file's new preview keeps the old one's path.
// St draws every icon as a square, so a wide or tall picture is centered on a transparent one.
export function squarePixbuf(pixbuf) {
    const width = pixbuf.get_width(), height = pixbuf.get_height(), size = Math.max(width, height);
    if (width === height)
        return pixbuf;
    const square = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, true, 8, size, size);
    square.fill(0);
    const picture = pixbuf.get_has_alpha() ? pixbuf : pixbuf.add_alpha(false, 0, 0, 0);
    picture.copy_area(0, 0, width, height, square, Math.floor((size - width) / 2), Math.floor((size - height) / 2));
    return square;
}

export class DesktopThumbnails {
    constructor(GnomeDesktop, changed) {
        this._GnomeDesktop = GnomeDesktop;
        this._changed = changed;
        this._cancellable = new Gio.Cancellable();
        this._factory = null;
        this._infos = new Map();
        this._records = new Map();
        this._queue = [];
        this._active = 0;
        this._settleId = 0;
    }

    // infos: the visible files of the latest scan, as Gio.FileInfo.
    sync(directory, infos) {
        this._directory = directory;
        this._infos = new Map(infos.map(info => [directory.get_child(info.get_name()).get_uri(), info]));
        for (const uri of this._records.keys()) {
            if (!this._infos.has(uri))
                this._records.delete(uri);
        }
        this._update();
    }

    destroy() {
        this._cancellable.cancel();
        if (this._settleId)
            GLib.source_remove(this._settleId);
        this._settleId = 0;
        this._queue = [];
        this._infos.clear();
        this._records.clear();
        this._factory = null;
    }

    _update() {
        if (this._settleId)
            GLib.source_remove(this._settleId);
        this._settleId = 0;
        const now = GLib.DateTime.new_now_utc().to_unix();
        this._queue = [];
        for (const [uri, info] of this._infos) {
            const key = modifiedKey(info);
            const record = this._records.get(uri);
            // A changed file keeps its last picture until the new one is ready.
            info._desktopThumbnail = record?.thumbnail ?? null;
            if (record?.key === key)
                continue;
            const cached = info.get_attribute_boolean('thumbnail::is-valid')
                ? info.get_attribute_byte_string('thumbnail::path') : null;
            if (!cached && info.get_file_type() !== Gio.FileType.REGULAR)
                continue;
            const mtime = info.get_attribute_uint64('time::modified');
            if (!cached && now >= mtime && now - mtime < SETTLE_SECONDS) {
                this._settleId ||= GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, SETTLE_SECONDS, () => {
                    this._settleId = 0;
                    this._update();
                    return GLib.SOURCE_REMOVE;
                });
                continue;
            }
            this._queue.push({uri, key, mtime, cached, mime: Gio.content_type_get_mime_type(info.get_content_type() ?? '')});
        }
        this._drain();
    }

    _drain() {
        while (this._active < MAX_REQUESTS && this._queue.length) {
            const request = this._queue.shift();
            const record = {key: request.key, thumbnail: this._records.get(request.uri)?.thumbnail ?? null};
            this._records.set(request.uri, record);
            this._active++;
            this._load(request, record).catch(error => {
                if (!this._cancellable.is_cancelled())
                    console.debug(`andromeda desktop: no preview for ${request.uri}: ${error.message}`);
            }).finally(() => {
                this._active--;
                this._drain();
            });
        }
    }

    async _load({uri, key, mtime, mime, cached}, record) {
        const pixbuf = cached ? await this._read(cached) : await this._generate(uri, mime, mtime);
        this._finish(uri, record, pixbuf ? {key, icon: squarePixbuf(pixbuf)} : null);
    }

    _read(path) {
        const file = Gio.File.new_for_path(path), cancellable = this._cancellable;
        return withImageFallback('desktop thumbnail decode', cancellable, async () => pixbufFromImage(
            await decodeImage(file, THUMBNAIL_SIZE, cancellable, {mode: 'box', height: THUMBNAIL_SIZE, orient: false})),
        () => streamPixbufFallback(file, THUMBNAIL_SIZE, THUMBNAIL_SIZE, cancellable));
    }

    async _generate(uri, mime, mtime) {
        const {DesktopThumbnailFactory, DesktopThumbnailSize} = this._GnomeDesktop;
        const factory = this._factory ??= DesktopThumbnailFactory.new(DesktopThumbnailSize.LARGE);
        if (!mime || !factory.can_thumbnail(uri, mime, mtime))
            return null;
        const cancellable = this._cancellable;
        const pixbuf = await io(factory, 'generate_thumbnail_async', 'generate_thumbnail_finish', uri, mime, cancellable)
            .catch(() => null);
        if (cancellable.is_cancelled())
            return null;
        // The cache also remembers a failure, as Files does, so a broken file isn't retried at every login.
        // The picture still shows when the cache can't be written.
        const [save, finish, ...args] = pixbuf ? ['save_thumbnail_async', 'save_thumbnail_finish', pixbuf]
            : ['create_failed_thumbnail_async', 'create_failed_thumbnail_finish'];
        await io(factory, save, finish, ...args, uri, mtime, cancellable).catch(() => {});
        return pixbuf;
    }

    // The file may have changed, moved or gone while its preview was made.
    _finish(uri, record, thumbnail) {
        if (this._cancellable.is_cancelled() || this._records.get(uri) !== record || record.thumbnail === thumbnail)
            return;
        record.thumbnail = thumbnail;
        this._infos.get(uri)._desktopThumbnail = thumbnail;
        this._changed();
    }
}
