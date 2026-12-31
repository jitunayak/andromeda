// Contact sheet of a built icon pack: gjs -m tools/icon-pack-sheet.js <pack.json> <out.png> [light|dark] [name prefix]
// Checks and draws each icon as the Shell does.
import Cairo from 'cairo';
import Gdk from 'gi://Gdk?version=4.0';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Rsvg from 'gi://Rsvg';
import {generateThemedMask} from '../lib/themedGlyph.js';
import {safeGlyph} from '../lib/themedIconPack.js';

const [input, out, scheme = 'light', prefix = ''] = ARGV;
const COLORS = {light: {page: '#eef0f7', disc: '#d8e2ff', glyph: '#2b4678', text: '#1a1b20'},
    dark: {page: '#121318', disc: '#283141', glyph: '#adc6ff', text: '#e3e2e9'}}[scheme];
const DISC = 56, BOX = DISC * 0.6;

function pixbuf(text, size = 256) {
    const handle = Rsvg.Handle.new_from_data(new TextEncoder().encode(text));
    const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, size, size), cr = new Cairo.Context(surface);
    handle.render_document(cr, new Rsvg.Rectangle({x: 0, y: 0, width: size, height: size}));
    cr.$dispose();
    return Gdk.pixbuf_get_from_surface(surface, 0, 0, size, size);
}

function mask(text, monochrome, solid = false) {
    const image = pixbuf(text);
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

const {icons, apps, web} = JSON.parse(new TextDecoder().decode(Gio.File.new_for_path(input).load_contents(null)[1]));
const label = new Map([...Object.entries(web), ...Object.entries(apps)].map(([key, name]) => [name, key]));
const names = Object.keys(icons).filter(name => name.startsWith(prefix));
const COLUMNS = 24, cellW = DISC + 12, cellH = DISC + 20;
const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, COLUMNS * cellW + 12, Math.ceil(names.length / COLUMNS) * cellH + 12);
const cr = new Cairo.Context(surface);
cr.setSourceRGB(...rgb(COLORS.page).map(v => v / 255));
cr.paint();
names.forEach((name, i) => {
    const {svg, solid} = icons[name], x = 12 + i % COLUMNS * cellW, y = 12 + Math.floor(i / COLUMNS) * cellH;
    disc(cr, x, y);
    if (!safeGlyph(svg)) {
        print(`Refused: ${name}`);
        return;
    }
    const glyph = mask(svg, true, solid);
    if (!glyph.mask.some(alpha => alpha > 40))
        print(`Empty: ${name}`);
    drawMask(cr, x, y, glyph);
    cr.setSourceRGB(...rgb(COLORS.text).map(v => v / 255));
    cr.selectFontFace('Sans', Cairo.FontSlant.NORMAL, Cairo.FontWeight.NORMAL);
    cr.setFontSize(8);
    cr.moveTo(x, y + DISC + 11);
    cr.showText(label.get(name).split('.').at(-1).slice(0, 13));
});
surface.writeToPNG(out);
print(`${names.length} icons`);
