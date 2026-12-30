// Contact sheet of the installed apps' themed icons: gjs -m tools/themed-icons-sheet.js <out.png> [light|dark] [changed|ours|all] [older checkout]
// Uses the real lookup and mask code. Needs no Shell; reads the display only for GTK's icon theme.
import Cairo from 'cairo';
import Gdk from 'gi://Gdk?version=4.0';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import Rsvg from 'gi://Rsvg';
import {appIcon} from '../lib/appIconOverrides.js';
import {generateThemedMask} from '../lib/themedGlyph.js';
import {findChromiumMonochrome, isDeveloperIcon, isWebApp, lawnicon, shippedThemedIcon, solidIcon, themedIconNames, tracesWell} from '../lib/themedIconLookup.js';

const [out, scheme = 'light', filter = 'changed', older = ''] = ARGV;
const COLORS = {light: {page: '#eef0f7', disc: '#d8e2ff', glyph: '#2b4678', text: '#1a1b20'},
    dark: {page: '#121318', disc: '#283141', glyph: '#adc6ff', text: '#e3e2e9'}}[scheme];
const DISC = 80, BOX = DISC * 0.6;
Gtk.init();
const theme = new Gtk.IconTheme({theme_name: 'Adwaita'});

function pixbuf(path, size = 256) {
    if (!path.endsWith('.svg'))
        return GdkPixbuf.Pixbuf.new_from_file_at_size(path, size, size);
    const handle = Rsvg.Handle.new_from_file(path);
    const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, size, size), cr = new Cairo.Context(surface);
    handle.render_document(cr, new Rsvg.Rectangle({x: 0, y: 0, width: size, height: size}));
    cr.$dispose();
    return Gdk.pixbuf_get_from_surface(surface, 0, 0, size, size);
}

function square(image) {
    if (image.get_width() === 256 && image.get_height() === 256)
        return image;
    const canvas = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, true, 8, 256, 256);
    canvas.fill(0);
    image.copy_area(0, 0, image.get_width(), image.get_height(), canvas,
        (256 - image.get_width()) >> 1, (256 - image.get_height()) >> 1);
    return canvas;
}

function mask(path, monochrome, solid = false) {
    const image = square(pixbuf(path));
    const work = generateThemedMask({pixels: image.get_pixels(), width: 256, height: 256,
        channels: image.get_n_channels(), rowstride: image.get_rowstride()}, BOX, {monochrome, solid});
    let next;
    do
        next = work.next();
    while (!next.done);
    return next.value;
}

const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
function disc(cr, x, y) {
    cr.setSourceRGB(...rgb(COLORS.disc).map(v => v / 255));
    cr.arc(x + DISC / 2, y + DISC / 2, DISC / 2, 0, 2 * Math.PI);
    cr.fill();
}

function drawMask(cr, x, y, {mask: alpha, size}) {
    const bytes = new Uint8Array(size * size * 4), color = rgb(COLORS.glyph);
    for (let i = 0; i < alpha.length; i++)
        bytes.set([...color, alpha[i]], i * 4);
    const image = GdkPixbuf.Pixbuf.new_from_bytes(new GLib.Bytes(bytes), GdkPixbuf.Colorspace.RGB, true, 8, size, size, size * 4);
    Gdk.cairo_set_source_pixbuf(cr, image, Math.round(x + (DISC - size) / 2), Math.round(y + (DISC - size) / 2));
    cr.paint();
}

function drawColor(cr, x, y, path, share) {
    const size = Math.round(DISC * share), image = pixbuf(path, size);
    Gdk.cairo_set_source_pixbuf(cr, image, x + (DISC - image.get_width()) / 2, y + (DISC - image.get_height()) / 2);
    cr.paint();
}

function iconFile(name) {
    return theme.lookup_icon(name, null, 256, 1, Gtk.TextDirection.NONE, 0).get_file()?.get_path();
}

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_path();
const themeSymbolic = desktop => themedIconNames(desktop).filter(name => theme.has_icon(name)).map(iconFile)[0];
const apps = [];
for (const info of Gio.AppInfo.get_all().filter(app => app.should_show())) {
    const gicon = info.get_icon();
    const desktop = {id: info.get_id(), name: info.get_name(), startupWMClass: info.get_startup_wm_class() ?? '',
        exec: info.get_string('Exec') ?? '', iconNames: gicon instanceof Gio.ThemedIcon ? gicon.get_names() : []};
    const color = gicon instanceof Gio.FileIcon ? gicon.get_file().get_path()
        : theme.has_icon(desktop.iconNames[0] ?? '') ? iconFile(desktop.iconNames[0]) : null;
    if (!color)
        continue;
    const shipped = (appIcon(info, {symbolic: true, fallback: false})?.get_file() ??
        shippedThemedIcon(desktop)?.file)?.get_path();
    const symbolic = themeSymbolic(desktop);
    const browser = isWebApp(desktop) ? (await findChromiumMonochrome(desktop.exec, GLib.get_user_config_dir(), null))?.get_path() : null;
    // The older checkout says which of our glyphs already existed for the "before" disc.
    const existed = shipped && (!older || GLib.file_test(shipped.replace(root, older), GLib.FileTest.EXISTS));
    const monochrome = (existed ? shipped : null) ?? symbolic ?? browser;
    const developer = !isWebApp(desktop) && !appIcon(info, {symbolic: true, fallback: false}) &&
        isDeveloperIcon(symbolic) ? symbolic : browser;
    const solid = developer ? null : solidIcon(desktop)?.file.get_path();
    const lawn = developer || solid || shipped ? null : lawnicon(desktop)?.file.get_path();
    const kind = developer ? 'developer' : solid ? 'solid' : lawn ? 'Lawnicons' : shipped ? 'ours' : symbolic ? 'symbolic' : tracesWell(desktop) ? 'traced' : 'color';
    apps.push({name: desktop.name, color, monochrome, after: developer ?? solid ?? lawn ?? shipped ?? symbolic, kind, solid: !!(developer ?? solid)});
}
apps.sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
const counts = {};
for (const {kind} of apps)
    counts[kind] = (counts[kind] ?? 0) + 1;
print(JSON.stringify(counts));

const shown = apps.filter(({kind}) => filter === 'all' || (filter === 'ours' ? ['ours'] : ['Lawnicons', 'color', 'ours']).includes(kind));
const discs = 3, columns = 4, cellW = discs * (DISC + 10) + 40, cellH = DISC + 46, top = 50;
const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, columns * cellW + 20, Math.ceil(shown.length / columns) * cellH + top);
const cr = new Cairo.Context(surface);
cr.setSourceRGB(...rgb(COLORS.page).map(v => v / 255));
cr.paint();
const text = (string, x, y, size) => {
    cr.setSourceRGB(...rgb(COLORS.text).map(v => v / 255));
    cr.selectFontFace('Sans', Cairo.FontSlant.NORMAL, Cairo.FontWeight.NORMAL);
    cr.setFontSize(size);
    cr.moveTo(x, y);
    cr.showText(string);
};
text('Each app: color icon, before (Rev 17), after (Rev 18)', 20, 32, 18);
shown.forEach((app, i) => {
    const x = 20 + i % columns * cellW, y = top + Math.floor(i / columns) * cellH, step = DISC + 10;
    drawColor(cr, x, y, app.color, 0.8);
    disc(cr, x + step, y);
    drawMask(cr, x + step, y, mask(app.monochrome ?? app.color, !!app.monochrome));
    disc(cr, x + 2 * step, y);
    if (app.after)
        drawMask(cr, x + 2 * step, y, mask(app.after, true, app.solid));
    else if (app.kind === 'traced')
        drawMask(cr, x + 2 * step, y, mask(app.color, false));
    else
        drawColor(cr, x + 2 * step, y, app.color, 0.6);
    text(`${app.name.slice(0, 24)} (${app.kind})`, x, y + DISC + 20, 13);
});
surface.writeToPNG(out);
