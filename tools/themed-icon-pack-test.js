// No display, Shell or network: gjs -m tools/themed-icon-pack-test.js [pack directory]
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {MAX_PACK, packIcon, parseIndex, parsePack, safeGlyph, ThemedIconPack} from '../lib/themedIconPack.js';
import {reviewedKeys} from '../lib/themedIconLookup.js';

let checks = 0;
function assert(value, message) {
    if (!value)
        throw new Error(message);
    checks++;
}

const open = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16">';
const glyph = `${open}<g fill="none"><path d="M1 2L3-4" stroke="#000" /></g></svg>`;
assert(safeGlyph(glyph), 'plain shapes pass');
for (const [bad, why] of [
    [`${open}<script>1</script></svg>`, 'a script'], [`${open}<image href="file:///etc/passwd" /></svg>`, 'an image'],
    [`${open}<path d="M0 0" onload="x" /></svg>`, 'an event handler'], [`${open}<path fill="url(http://x)" /></svg>`, 'a url'],
    [`${open}<use href="#a" /></svg>`, 'a reference'], [`${open}text</svg>`, 'text'], [`${open}&lt;</svg>`, 'an entity'],
    [`<!DOCTYPE svg>${glyph}`, 'a doctype'], [`${open}<!-- x --></svg>`, 'a comment'], [`${open}<path style="fill:red" /></svg>`, 'a style'],
    [`${open}${'<g />'.repeat(8000)}</svg>`, 'a huge file'], [null, 'nothing'],
])
    assert(!safeGlyph(bad), `${why} is refused`);

const encode = text => new TextEncoder().encode(text);
function build(revision, changes = {}) {
    const text = JSON.stringify({format: 1, revision, apps: {'com.example.app': 'one'}, web: {example: 'two'},
        icons: {one: {svg: glyph, solid: true}, two: {svg: glyph, solid: false}}, notice: 'Credits', ...changes});
    const data = encode(text);
    return {text, data, index: JSON.stringify({format: 1, revision, size: data.length,
        sha256: GLib.compute_checksum_for_data(GLib.ChecksumType.SHA256, data)})};
}
assert(parsePack(build(3).text, 3) && !parsePack(build(3).text, 4), 'a pack must be the revision the index named');
assert(!parsePack(build(3, {apps: {'com.example.app': 'missing'}}).text, 3), 'an app cannot point to a missing icon');
assert(!parsePack(build(3, {icons: {'../one': {svg: glyph, solid: true}}, apps: {}, web: {}}).text, 3), 'icon names cannot leave the folder');
assert(!parsePack(build(3, {apps: {'com.example.app': 'constructor'}}).text, 3), 'inherited names are not icons');
assert(!parsePack('{', 3) && !parseIndex('{') && !parseIndex('{"format":2,"revision":1,"size":1,"sha256":""}'), 'broken files are refused');
assert(!parseIndex(JSON.stringify({format: 1, revision: 1, size: MAX_PACK + 1, sha256: 'a'.repeat(64)})), 'an oversized pack is refused');
assert(reviewedKeys({name: 'Example', startupWMClass: 'crx_x'}).web && !reviewedKeys({id: 'a.desktop'}).web, 'web apps are told apart');

const root = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-icon-pack-XXXXXX'));
function removeTree(file) {
    if (file.query_file_type(Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null) === Gio.FileType.DIRECTORY) {
        for (const info of file.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null))
            removeTree(file.get_child(info.get_name()));
    }
    file.delete(null);
}

class Fixture {
    constructor({enabled = true, last = 0, now = 1_000_000} = {}) {
        this.values = {'themed-icons': enabled, 'themed-icons-last-check': last};
        this.requests = [];
        this.answers = {};
        this.changes = 0;
        this.time = now;
        this.network = {network_available: true, network_metered: false, connect: (_name, callback) => {
            this.online = callback;
            return 1;
        }, disconnect: () => {
            this.online = null;
        }};
        this.pack = new ThemedIconPack({root, network: this.network, now: () => this.time, changed: () => this.changes++,
            settings: {get_boolean: key => this.values[key], get_int64: key => this.values[key], set_int64: (key, value) => {
                this.values[key] = value;
            }}, http: {destroy() {}, get: async (address, _cancellable, options) => {
                const name = address.split('/').at(-1);
                this.requests.push(name);
                assert(address.startsWith('https://github.com/kentallenduke/andromeda/releases/download/themed-icons-1/'), 'only the release is asked');
                assert(!options.allow(GLib.Uri.parse('https://example.com/', GLib.UriFlags.NONE)), 'redirects stay on GitHub');
                return this.answers[name] ?? null;
            }}});
    }

    serve({index, data}, revision) {
        this.answers = {'index.json': {data: encode(index)}, [`pack-${revision}.json`]: {data}};
    }
}
const app = {id: 'com.example.app.desktop'}, webApp = {name: 'Example', startupWMClass: 'crx_x'};
const has = path => root.resolve_relative_path(path).query_exists(null);

async function run() {
    const off = new Fixture({enabled: false});
    assert(off.pack.sync() === null && !off.requests.length, 'nothing is downloaded while Themed icons is off');

    const first = new Fixture();
    first.serve(build(3), 3);
    await first.pack.sync({userAsked: true});
    assert(first.requests.join() === 'index.json,pack-3.json' && first.changes === 1, 'turning it on downloads the pack once');
    assert(packIcon(app)?.solid && packIcon(app).file.query_exists(null) && packIcon(webApp)?.solid === false &&
        !packIcon({id: 'example.desktop'}) && !packIcon({name: 'com.example.app', startupWMClass: 'crx_x'}), 'native and web apps use their own maps');
    assert(has('3/NOTICE') && first.values['themed-icons-last-check'] === 1_000_000, 'credits are kept beside the icons');
    first.time += 3600;
    await first.pack.sync();
    assert(first.requests.length === 2, 'it does not ask again within a week');
    first.time += 8 * 24 * 3600;
    first.serve(build(5), 5);
    await first.pack.sync();
    assert(first.requests.length === 4 && has('5/map.json') && !has('3') && first.changes === 2, 'a newer pack replaces the old one');
    first.time += 8 * 24 * 3600;
    first.serve(build(4), 4);
    await first.pack.sync();
    assert(first.requests.length === 5 && !has('4'), 'an older pack is never installed');
    first.pack.destroy();
    assert(!packIcon(app) && !first.online, 'turning it off stops using the pack');

    const again = new Fixture({last: 1_000_000});
    await again.pack.sync();
    assert(!again.requests.length && packIcon(app)?.file.get_path().includes('/5/') && again.changes === 1, 'the next sign-in loads it from disk');
    const good = build(6);
    for (const [answer, why] of [
        [{index: good.index, data: encode(good.text.replace('Credits', 'Changed'))}, 'a changed file'],
        [{index: good.index, data: good.data.slice(1)}, 'a short file'],
        [build(6, {icons: {one: {svg: `${open}<script /></svg>`, solid: true}, two: {svg: glyph, solid: true}}}), 'an unsafe icon'],
    ]) {
        again.time += 8 * 24 * 3600;
        again.serve(answer, 6);
        await again.pack.sync();
        assert(!has('6') && packIcon(app)?.file.get_path().includes('/5/'), `${why} keeps the current icons`);
    }
    again.pack.destroy();
    removeTree(root.get_child('5'));

    const metered = new Fixture();
    metered.network.network_metered = true;
    metered.serve(build(7), 7);
    await metered.pack.sync();
    assert(!metered.requests.length, 'an automatic check waits on a metered connection');
    await metered.pack.sync({userAsked: true});
    assert(packIcon(app), 'turning it on downloads over a metered connection too');
    metered.pack.destroy();
    removeTree(root.get_child('7'));

    const offline = new Fixture();
    offline.network.network_available = false;
    await offline.pack.sync({userAsked: true});
    assert(!offline.requests.length && !packIcon(app) && !offline.values['themed-icons-last-check'], 'offline keeps the bundled icons');
    offline.network.network_available = true;
    offline.serve(build(7), 7);
    offline.online();
    await offline.pack._pending;
    assert(packIcon(app), 'it downloads once the connection is back');
    offline.pack.destroy();
    removeTree(root.get_child('7'));

    const missing = new Fixture();
    missing.answers = {'index.json': {status: 404}};
    await missing.pack.sync();
    await missing.pack.sync();
    assert(missing.requests.length === 1 && !packIcon(app), 'an unpublished pack is not asked for again that day');
    missing.pack.destroy();

    const toggled = new Fixture();
    toggled.serve(build(8), 8);
    const pending = toggled.pack.sync({userAsked: true});
    toggled.values['themed-icons'] = false;
    toggled.pack.sync();
    await pending;
    assert(!packIcon(app), 'turning it off during a download leaves the bundled icons');
    toggled.values['themed-icons'] = true;
    await toggled.pack.sync({userAsked: true});
    await toggled.pack._pending;
    assert(packIcon(app), 'turning it back on finishes the download');
    toggled.pack.destroy();

    // A built pack, when its folder is given: every icon must pass the checks the Shell makes.
    if (ARGV[0]) {
        const read = name => new TextDecoder().decode(Gio.File.new_for_path(`${ARGV[0]}/${name}`).load_contents(null)[1]);
        const index = parseIndex(read('index.json')), text = read(`pack-${index.revision}.json`), pack = parsePack(text, index.revision);
        assert(pack && encode(text).length === index.size, 'the built pack is valid');
        for (const [name, {svg}] of Object.entries(pack.icons))
            assert(safeGlyph(svg), `${name} passes`);
        print(`Built pack: ${Object.keys(pack.icons).length} icons`);
    }
}

const loop = new GLib.MainLoop(null, false);
let failure = null;
run().catch(error => {
    failure = error;
}).finally(() => loop.quit());
loop.run();
removeTree(root);
if (failure)
    throw failure;
print(`Themed icon pack: ${checks} checks passed.`);
