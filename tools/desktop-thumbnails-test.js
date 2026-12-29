import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {DesktopThumbnails, squarePixbuf} from '../lib/desktopThumbnails.js';

function assert(value, message) {
    if (!value)
        throw new Error(message);
}

const root = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-desktop-thumbnails-test-XXXXXX'));
const cache = root.get_child('cached.png');
const calls = [], failed = [];
const solid = (width, height, color) => {
    const pixbuf = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, false, 8, width, height);
    pixbuf.fill(color);
    return pixbuf;
};
const first = solid(8, 8, 0xff0000ff), second = solid(8, 8, 0x0000ffff);
let picture = first, broken = false, held = null;
const factory = {
    can_thumbnail: (_uri, mime) => mime.startsWith('image/') || mime.startsWith('video/'),
    generate_thumbnail_async(uri, mime, _cancellable, callback) {
        calls.push([uri, mime]);
        if (held)
            held.push(() => callback(this, null));
        else
            callback(this, null);
    },
    generate_thumbnail_finish() {
        if (broken)
            throw new Error('broken file');
        return picture;
    },
    save_thumbnail_async(_pixbuf, _uri, _mtime, _cancellable, callback) { callback(this, null); },
    save_thumbnail_finish: () => true,
    create_failed_thumbnail_async(uri, mtime, _cancellable, callback) { failed.push([uri, mtime]); callback(this, null); },
    create_failed_thumbnail_finish: () => true,
};
const library = {DesktopThumbnailSize: {LARGE: 1}, DesktopThumbnailFactory: {new: () => factory}};
const info = (name, type, mtime, valid = false) => {
    const value = new Gio.FileInfo();
    value.set_name(name);
    value.set_file_type(Gio.FileType.REGULAR);
    value.set_content_type(type);
    value.set_attribute_uint64('time::modified', mtime);
    value.set_attribute_uint32('time::modified-usec', 0);
    value.set_attribute_boolean('thumbnail::is-valid', valid);
    if (valid)
        value.set_attribute_byte_string('thumbnail::path', cache.get_path());
    return value;
};
const settle = async ms => {
    await new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_LOW, ms, () => { resolve(); return GLib.SOURCE_REMOVE; }));
};
const shown = value => value._desktopThumbnail?.icon;
let changes = 0;
const thumbnails = new DesktopThumbnails(library, () => changes++);
try {
    const wide = squarePixbuf(solid(8, 4, 0xff0000ff));
    const alpha = y => wide.get_pixels()[y * wide.get_rowstride() + 3];
    assert(wide.get_width() === 8 && wide.get_height() === 8 && alpha(0) === 0 && alpha(2) === 255 && alpha(5) === 255 &&
        alpha(6) === 0, 'a wide picture keeps its shape, centered on a transparent square');
    first.savev(cache.get_path(), 'png', [], []);

    const photo = info('photo.jpg', 'image/jpeg', 1000), video = info('clip.mp4', 'video/mp4', 1000);
    const cached = info('cached.jpg', 'image/jpeg', 1000, true), note = info('note.txt', 'text/plain', 1000);
    thumbnails.sync(root, [photo, video, cached, note]);
    // The cached picture is read by the image decoder's own process.
    for (let i = 0; i < 100 && changes < 3; i++)
        await settle(50);
    assert(shown(photo) === first && shown(video) === first, 'photos and videos without a preview get one');
    assert(calls.length === 2 && shown(cached).get_width() === 256 && changes === 3 && !note._desktopThumbnail,
        'a valid cached preview is read instead of made again, and a type without a thumbnailer keeps its icon');

    const rescanned = info('photo.jpg', 'image/jpeg', 1000);
    thumbnails.sync(root, [rescanned]);
    await settle(50);
    assert(calls.length === 2 && rescanned._desktopThumbnail === photo._desktopThumbnail, 'a rescan reuses the ready preview');

    // The picture changes: the old one stays until the new one is ready, under another key.
    picture = second;
    held = [];
    const edited = info('photo.jpg', 'image/jpeg', 2000);
    thumbnails.sync(root, [edited]);
    const before = edited._desktopThumbnail;
    assert(shown(edited) === first && held.length === 1, 'an edited photo keeps its last picture while the new one loads');
    held.shift()();
    held = null;
    await settle(100);
    assert(shown(edited) === second && edited._desktopThumbnail.key !== before.key && changes === 4,
        'the new picture replaces the old one and changes the content key');

    // A copy in progress waits until its modification time stops moving.
    const copying = info('copy.jpg', 'image/jpeg', GLib.DateTime.new_now_utc().to_unix());
    const count = calls.length;
    thumbnails.sync(root, [copying]);
    await settle(100);
    assert(calls.length === count, 'a file that is still being written waits');
    await settle(4500);
    assert(calls.length === count + 1 && shown(copying) === second, 'a settled file gets its preview without another scan');

    broken = true;
    const bad = info('bad.jpg', 'image/jpeg', 1000);
    thumbnails.sync(root, [bad]);
    await settle(50);
    thumbnails.sync(root, [info('bad.jpg', 'image/jpeg', 1000)]);
    await settle(50);
    assert(failed.length === 1 && !bad._desktopThumbnail, 'a broken file is tried once and keeps its icon');
    broken = false;

    held = [];
    const late = info('late.jpg', 'image/jpeg', 1000), total = changes;
    thumbnails.sync(root, [late]);
    thumbnails.destroy();
    held.shift()();
    await settle(50);
    assert(!late._desktopThumbnail && changes === total, 'a preview that finishes after disable is dropped');
} finally {
    if (cache.query_exists(null))
        cache.delete(null);
    root.delete(null);
}
print('desktop-thumbnails-test: ok');
