// Per-user greeter export and reader with real files and no display or session bus.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import System from 'system';

import {deleteTree} from '../lib/desktopActions.js';
import {exportGreeterBlur, exportGreeterClock, knownPaletteFields, queueCacheWrite, LiveGreeterExport} from '../lib/greeterExport.js';
import {deriveGreeterPaletteData, greeterPaletteData, buildScheme} from '../lib/greeterScheme.js';
import {GREETER_ROLES, MAX_IMAGE_BYTES, MAX_USER_COVER_BYTES, greeterImageFits, greeterUsersDirectory,
    liveGreeterDirectory, NEUTRAL_GREETER_PALETTE, paletteFromData, readGreeterTheme, readGreeterUserTheme, validGreeterUid} from '../lib/greeterTheme.js';
import {Hct} from '../lib/material-color-utilities/hct/hct.js';
import {Contrast} from '../lib/material-color-utilities/contrast/contrast.js';
import {lstarFromArgb} from '../lib/material-color-utilities/utils/color_utils.js';
import {decodeImage} from '../lib/widgets/imageData.js';
import {curtainScrimOpacity} from '../lib/lockCurtainDim.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

// The export also writes the session's cache, and GLib reads XDG_CACHE_HOME only once. Rerun with one in the test root.
if (!ARGV.length) {
    const directory = GLib.dir_make_tmp('andromeda-greeter-user-test-XXXXXX');
    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
    launcher.setenv('XDG_CACHE_HOME', `${directory}/cache`, true);
    const child = launcher.spawnv(['gjs', '-m', Gio.File.new_for_uri(import.meta.url).get_path(), directory]);
    child.wait(null);
    System.exit(child.get_if_exited() ? child.get_exit_status() : 1);
}
const root = Gio.File.new_for_path(ARGV[0]);
assert(root.get_path().startsWith(`${GLib.get_tmp_dir()}/andromeda-greeter-user-test-`) &&
    GLib.get_user_cache_dir() === `${root.get_path()}/cache`, 'The greeter export test needs a cache inside its own root');

const theme = {seed: 0xff4285f4, style: 'standard', contrast: 'standard', light: true};
assert(!paletteFromData({version: 1}).exported, 'Required roles still gate shared V1 data');
assert(!paletteFromData({version: 2, ...Object.fromEntries(GREETER_ROLES.map(role => [role, '#000000']))}).exported,
    'Unknown palette versions fall back');
assert(paletteFromData(deriveGreeterPaletteData(theme)).palette.light, 'Derived light theme uses the light roles');

const tone = color => lstarFromArgb(parseInt(color.slice(1), 16));
const pairs = [['onCard', 'card'], ['onCardVariant', 'card'], ['cardError', 'card'], ['onPill', 'pill'],
    ['onSecondaryContainer', 'secondaryContainer'], ['onSignIn', 'signIn']];
for (const style of ['standard', 'vivid', 'neutral']) {
    for (const contrast of ['standard', 'medium', 'high']) {
        for (let hue = 0; hue < 360; hue += 10) {
            for (const chroma of [0, 30, 80]) {
                const seed = Hct.from(hue, chroma, 55).toInt() >>> 0;
                for (const light of [false, true]) {
                    const {palette, exported} = paletteFromData(deriveGreeterPaletteData({seed, style, contrast, light}));
                    assert(exported && palette.light === light, 'Derived records retain the scene light choice');
                    for (const [ink, fill] of pairs) {
                        const ratio = Contrast.ratioOfTones(tone(palette[ink]), tone(palette[fill]));
                        assert(ratio >= 4.5, `${style} ${contrast} ${light} hue ${hue} chroma ${chroma} ${ink}:` +
                            ` ${ratio.toFixed(3)}:1 on ${fill}`);
                    }
                }
            }
        }
    }
}
print('Per-user greeter palettes: all ink/fill pairs pass 4.5:1 across hues, styles, contrast and light/dark modes');

const repo = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const live = root.get_child('live');
const users = root.get_child('users');
const uid = new Gio.Credentials().get_unix_user();
const user = users.get_child(String(uid));
const state = user.get_child('state');
const cover = user.get_child('cover.jpg');
const palette = user.get_child('palette.json');
const foreign = users.get_child(String(uid + 1));
const write = (file, bytes) => GLib.file_set_contents(file.get_path(), bytes);
const text = file => new TextDecoder().decode(file.load_contents(null)[1]);
const record = {identity: 'a'.repeat(64), theme};
const jpeg = GLib.base64_decode(
    '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/' +
    '2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAJABADASIAAhEBAxEB/' +
    '8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAABQf/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/' +
    '9oADAMBAAIRAxEAPwCOALiMf//Z');
const spawn = Gio.SubprocessLauncher.prototype.spawnv;
const query = Gio.File.prototype.query_info_finish;
const move = Gio.File.prototype.move_async;
let writer;

try {
    GLib.setenv('PROBE_OUT', root.get_path(), true);
    GLib.setenv('PROBE_SESSION', 'gdm', true);
    GLib.unsetenv('ANDROMEDA_PROBE_GREETER_LIVE_DIR');
    GLib.unsetenv('ANDROMEDA_PROBE_GREETER_USERS_DIR');
    for (const directory of [greeterUsersDirectory(), liveGreeterDirectory()]) {
        assert(directory.startsWith(`${root.get_path()}/`) && !GLib.file_test(directory, GLib.FileTest.EXISTS),
            `A probe without greeter overrides must use missing directories under PROBE_OUT, got ${directory}`);
    }
    GLib.setenv('ANDROMEDA_PROBE_GREETER_LIVE_DIR', live.get_path(), true);
    GLib.setenv('ANDROMEDA_PROBE_GREETER_USERS_DIR', users.get_path(), true);
    for (const directory of [live, users, user, foreign])
        directory.make_directory(null);
    const coverSource = text(repo.resolve_relative_path('lib/greeterCover.js'));
    const gate = coverSource.slice(coverSource.indexOf('export function userGreeterAllowed('),
        coverSource.indexOf('function lastUidFile()')).replace('export ', '');
    const coverStatus = {high_contrast: false};
    let disabled = true;
    const settings = {get_boolean: () => disabled};
    let uidReads = 0, coverReads = 0, uploads = 0, releases = 0, pendingRead, decodeSize, textureSize;
    const loadUserCover = new Function('St', 'Gio', 'Cogl', 'global', 'lastUidFile',
        'readGreeterState', 'readGreeterUserTheme', 'curtainScrimOpacity',
        `${gate}
        ${coverSource.slice(coverSource.indexOf('function greeterScenePixelSize('),
            coverSource.indexOf('export function allocateGreeterWallpaper(')).replaceAll('export ', '')}
        return class {${coverSource.slice(coverSource.indexOf('    async _loadUserCover('),
            coverSource.indexOf('    _raise()'))}};`)({
        Settings: {get: () => coverStatus},
        ImageContent: {new_with_preferred_size(width, height) {
            textureSize = {width, height};
            return {set_bytes() { uploads++; return true; }};
        }},
    }, Gio, {PixelFormat: {}},
    {stage: {width: 3286, height: 1080, context: {get_backend: () => ({get_cogl_context() {}})}}},
    () => state, () => { uidReads++; return Promise.resolve(String(uid)); },
    (_id, _cancel, size) => {
        decodeSize = size;
        coverReads++;
        return new Promise(resolve => (pendingRead = resolve));
    }, curtainScrimOpacity);
    const startup = new loadUserCover();
    startup._backdrop = {queue_relayout() {}, layout_manager: {fill: true}};
    startup._wallpaper = {};
    startup._scrim = {opacity: 255};
    const coverResult = {image: {}, palette: {light: true}, dispose() { releases++; }};
    const cancellable = new Gio.Cancellable();
    const primary = {x: 1920, width: 1366, height: 768};
    await startup._loadUserCover(primary, 2, settings, cancellable);
    assert(!uidReads, 'A disabled user list skips the startup UID read');
    disabled = false;
    const hideDuringRead = startup._loadUserCover(primary, 2, settings, cancellable);
    await Promise.resolve();
    disabled = true;
    pendingRead(coverResult);
    await hideDuringRead;
    assert(uidReads === 1 && coverReads === 1 && releases === 1 && !uploads,
        'Disabling the list during decode releases the image without displaying it');
    disabled = false;
    const sharedUser = startup._loadUserCover(primary, 2, settings, cancellable);
    await Promise.resolve();
    pendingRead({sameAsShared: true, palette: {light: true}});
    await sharedUser;
    assert(!uploads && !startup._wallpaper.content && startup._scrim.opacity === 191 &&
        startup._backdrop.layout_manager.fill,
    'A last user on the shared wallpaper dims the shared cover with their own curtain dim');
    startup._scrim.opacity = 255;
    const showUser = startup._loadUserCover(primary, 2, settings, cancellable);
    await Promise.resolve();
    pendingRead(coverResult);
    await showUser;
    assert(uploads === 1 && releases === 2 && startup._wallpaper.content &&
        startup._scrim.opacity === curtainScrimOpacity(true) && !startup._backdrop.layout_manager.fill,
    'A valid last user’s startup cover adopts their curtain dim and its own crop in one step');
    const ownCover = startup._wallpaper.content;
    startup._scrim.opacity = 255;
    const keepImage = startup._loadUserCover(primary, 2, settings, cancellable);
    await Promise.resolve();
    pendingRead({sameAsShared: true, palette: {light: true}});
    await keepImage;
    assert(startup._wallpaper.content === ownCover && startup._scrim.opacity === 255,
        'A painted texture keeps its dim until the curtain’s image and dim replace both');
    const curtainScrim = {opacity: 191};
    const curtainTexture = {};
    const curtain = {_enabled: true, _dressed: true, _wallpaperSettled: false, _sceneReload: false, _sceneChange: null,
        _background: {content: curtainTexture}, _scrim: {child: curtainScrim}};
    startup._login = () => curtain;
    assert(startup._curtainBackdrop() === null && !startup._matchesCurtain(),
        'An unsettled curtain is never the cover’s target');
    curtain._wallpaperSettled = true;
    for (const [key, value] of [['_sceneReload', true], ['_sceneChange', {started: true}]]) {
        const saved = curtain[key];
        curtain[key] = value;
        assert(startup._curtainBackdrop() === null, `${key} holds the cover’s takeover of the curtain backdrop`);
        curtain[key] = saved;
    }
    curtain._sceneChange = {started: false};
    const target = startup._curtainBackdrop();
    assert(target.content === curtainTexture && target.dim === 191 && !startup._matchesCurtain(target),
        'The settled curtain’s own texture and scrim opacity are the target, not the shared texture or device dim');
    startup._showWallpaper(target.content, target.dim);
    assert(startup._matchesCurtain(), 'After the takeover the cover matches the curtain');
    curtainScrim.opacity = 255;
    assert(!startup._matchesCurtain(), 'A later dim change on the curtain breaks the match');
    curtainScrim.opacity = 191;
    startup._backdrop.layout_manager.fill = true;
    assert(!startup._matchesCurtain(), 'A texture zoomed for a monitor change does not match the curtain');
    curtain._background.content = null;
    assert(startup._matchesCurtain(), 'A curtain without a texture leaves the cover’s image in place');
    assert(textureSize.width === primary.width && textureSize.height === primary.height &&
        decodeSize.width === 2 * primary.width && decodeSize.height === 2 * primary.height,
    'The startup texture uses the primary monitor’s logical bounds and physical crop');

    const loginCode = text(repo.resolve_relative_path('addons/login-screen/loginScreen.js'));
    const login = {_enabled: true, _patch(target, name, wrap) { target[name] = wrap(target[name]); }};
    const dialog = {_user: {is_loaded: false, get_uid: () => 0xFFFFFFFF}, _findConflictingSession: id => id};
    let sessionQueries = 0;
    const loginManager = {getLoginManager: () => ({
        listSessions() { sessionQueries++; return Promise.resolve([['authenticated', uid]]); },
    })};
    new Function('login', 'dialog', 'LoginManager', 'validGreeterUid',
        loginCode.slice(loginCode.indexOf("        this._patch(dialog, '_findConflictingSession'"),
            loginCode.indexOf("        this._patch(dialog, '_loginScreenSessionActivated'")))
        .call(login, login, dialog, loginManager, validGreeterUid);
    assert(dialog._findConflictingSession('authenticated') === 'authenticated' && await login._sessionUid === uid,
        'The AccountsService unloaded UID falls back to the authenticated logind session');
    dialog._user = {get_uid: () => uid};
    dialog._findConflictingSession('authenticated');
    assert(login._sessionUid === null && sessionQueries === 1, 'A valid AccountsService UID skips logind lookup');

    const LoginScreen = new Function(loginCode.slice(loginCode.indexOf('export class LoginScreen {'),
        loginCode.indexOf('export class LoginScreenFeature')).replace('export class', 'return class'))();
    const bannerTransitions = new Map([['opacity', {}], ['translation-y', {}]]);
    const bannerSignals = new Map();
    const banner = {mapped: false, get_transition: name => bannerTransitions.get(name),
        connectObject(mapped, onMapped, stopped, onStopped) {
            bannerSignals.set(mapped, onMapped);
            bannerSignals.set(stopped, onStopped);
        }};
    const still = {get_transition: () => null};
    const bannerDialog = {...still, _bannerView: banner};
    let themeRetries = 0;
    const dynamicColor = {queueGreeterTheme: () => themeRetries++};
    const bannerLogin = new LoginScreen(bannerDialog, {_extension: {_features: new Map([['dynamic-color', dynamicColor]])}});
    Object.assign(bannerLogin, {_progress: still, _sheetTint: still, _sheetDim: still, _items: new Map()});
    new Function('dialog', loginCode.slice(loginCode.indexOf('        const queueGreeterTheme ='),
        loginCode.indexOf("        dialog.connectObject('transitions-completed'"))).call(bannerLogin, bannerDialog);
    assert(!bannerLogin.greeterThemeMotion, 'An unmapped banner does not defer the greeter tint');
    banner.mapped = true;
    bannerSignals.get('notify::mapped')();
    assert(bannerLogin.greeterThemeMotion && themeRetries === 1, 'A mapped banner fading in defers the greeter tint');
    bannerTransitions.delete('opacity');
    bannerSignals.get('transition-stopped::opacity')();
    assert(!bannerLogin.greeterThemeMotion && themeRetries === 2, 'The banner opacity stop retries tinting while mapped');

    const remember = new Function('Gio', 'GLib', 'validGreeterUid',
        coverSource.slice(coverSource.indexOf('function lastUidFile()'), coverSource.indexOf('export function greeterScenePixelSize'))
            .replace('export ', '') + 'return rememberGreeterUid;')(Gio,
        {get_user_config_dir: () => root.get_path(), build_filenamev: GLib.build_filenamev,
            mkdir_with_parents: GLib.mkdir_with_parents}, validGreeterUid);
    const uidFile = root.resolve_relative_path('andromeda/last-uid');
    remember(String(uid));
    assert(!uidFile.query_exists(null), 'The last-UID writer requires an integer');
    remember(uid + 1);
    assert(text(uidFile) === String(uid + 1), 'The last-UID record contains only digits');
    uidFile.set_attribute_uint32('unix::mode', 0o644, Gio.FileQueryInfoFlags.NONE, null);
    const openRecord = uidFile.read(null);
    try {
        remember(uid);
        assert(text(uidFile) === String(uid) && new TextDecoder().decode(openRecord.read_bytes(16, null).get_data()) === String(uid + 1),
            'The new UID replaces the old file atomically');
        const perms = uidFile.query_info('unix::mode', Gio.FileQueryInfoFlags.NONE, null).get_attribute_uint32('unix::mode');
        assert((perms & 0o777) === 0o600, 'The UID record is always private');
    } finally {
        openRecord.close(null);
    }
    write(live.get_child('palette.json'), JSON.stringify(deriveGreeterPaletteData(theme)));
    write(live.get_child('wallpaper'), jpeg);

    const expectFallback = async (message, id = uid) =>
        assert(await readGreeterUserTheme(id) === null, message);
    await expectFallback('Missing user directory', uid + 2);
    await expectFallback('Missing state');
    for (const invalid of [String(uid), '../0', -1, 1.5, NaN, Infinity, 0xFFFFFFFF])
        await expectFallback('Reject invalid UID', invalid);

    const setState = data => write(state, JSON.stringify(data));
    setState(record);
    await expectFallback('Missing cover falls back');
    write(cover, jpeg);
    write(foreign.get_child('state'), JSON.stringify(record));
    write(foreign.get_child('cover.jpg'), jpeg);
    await expectFallback('State owned by another uid is rejected', uid + 1);

    Gio.File.prototype.query_info_finish = function (result) {
        const info = query.call(this, result);
        const path = this.get_path();
        if (path.startsWith('/proc/self/fd/') && GLib.file_read_link(path) === cover.get_path())
            info.set_attribute_uint32('unix::uid', uid + 1);
        return info;
    };
    await expectFallback('Cover owned by another uid is rejected');
    Gio.File.prototype.query_info_finish = query;

    for (const [file, bytes, limit] of [[state, JSON.stringify(record), 64 * 1024], [cover, jpeg, MAX_USER_COVER_BYTES]]) {
        const target = root.get_child('external');
        file.move(target, Gio.FileCopyFlags.NONE, null, null);
        file.make_symbolic_link(target.get_path(), null);
        await expectFallback(`Linked ${file.get_basename()} is rejected`);
        file.delete(null);
        const fifo = Gio.Subprocess.new(['mkfifo', file.get_path()], Gio.SubprocessFlags.NONE);
        fifo.wait_check(null);
        await expectFallback(`FIFO ${file.get_basename()} is rejected without a writer`);
        file.delete(null);
        target.delete(null);
        write(file, bytes);
        const stream = file.open_readwrite(null);
        stream.truncate(limit + 1, null);
        stream.close(null);
        await expectFallback(`Oversize ${file.get_basename()} is rejected`);
        write(file, bytes);
    }
    for (const invalid of [null, {...theme, seed: -1}, {...theme, seed: 0x100000000},
        {...theme, light: 'true'}, {...theme, style: 'constructor'}, {...theme, contrast: 'constructor'},
        {...theme, style: 'unknown'}, {...theme, contrast: 'extreme'}]) {
        setState({...record, theme: invalid});
        await expectFallback('Malformed or unsupported theme falls back');
    }
    write(state, 'pending');
    await expectFallback('Pending state falls back');
    setState({...record, identity: 'bad'});
    await expectFallback('Bad artwork identity falls back');
    setState({...record, artworkRejected: true});
    await expectFallback('Rejected artwork hides a previously saved cover');
    setState(record);

    let loaderBlocked = false;
    try {
        await decodeImage(cover, 1, new Gio.Cancellable(), {mode: 'box'});
    } catch (error) {
        if (!/D-Bus error:.*Operation not permitted/su.test(error.message))
            throw error;
        loaderBlocked = true;
        print('Per-user greeter reader: Glycin sandbox denied; using a decoded pixel reply for the valid JPEG');
    }
    let helperCalls = 0;
    Gio.SubprocessLauncher.prototype.spawnv = function (argv) {
        helperCalls++;
        const file = Gio.File.new_for_uri(argv[3]);
        if (loaderBlocked && argv[5] === 'greeter-jpeg' && greeterImageFits(file, {jpegOnly: true}) &&
            file.load_contents(null)[1].join(',') === jpeg.join(',')) {
            const reply = '{"width":1,"height":1,"stride":3,"alpha":false}\n';
            return spawn.call(this, ['printf', '%b', `${reply}\\000\\000\\377`]);
        }
        return spawn.call(this, argv);
    };
    let result;
    write(cover, 'not a JPEG');
    await expectFallback('Invalid JPEG magic falls back');
    const broken = jpeg.slice(0, jpeg.findIndex((byte, index) => byte === 0xda && jpeg[index - 1] === 0xff) - 1);
    assert(broken.length > 0 && broken.length < jpeg.length, 'The corrupt fixture retains its JPEG frame header');
    write(cover, broken);
    await expectFallback('Undecodable JPEG with valid dimensions falls back');
    const oversizedCanvas = jpeg.slice();
    const frame = jpeg.findIndex((byte, index) => byte === 0xc0 && jpeg[index - 1] === 0xff);
    oversizedCanvas.set([0x20, 0x01], frame + 6);
    write(cover, oversizedCanvas);
    await expectFallback('JPEG over the native edge limit falls back');
    write(cover, jpeg);
    write(palette, JSON.stringify({version: 1, ...Object.fromEntries(GREETER_ROLES.map(role => [role, '#ff0000']))}));
    result = await readGreeterUserTheme(uid);
    assert(result?.identity === record.identity && result.image.width === 1 &&
        JSON.stringify(result.theme) === JSON.stringify(theme) &&
        JSON.stringify(result.palette) === JSON.stringify(paletteFromData(deriveGreeterPaletteData(theme)).palette),
    'Reader derives the palette from the validated theme and ignores exported hex roles');
    assert(!result.cover.equal(cover) && result.cover.query_exists(null), 'Reader returns a private snapshot');
    result.dispose();
    result.dispose();
    assert(!result.cover.query_exists(null), 'Snapshot disposal is idempotent');

    const clock = {face: 'bubble', color: 'teal', tone: 60};
    setState({...record, clockStyle: clock});
    result = await readGreeterUserTheme(uid);
    assert(['face', 'color', 'tone'].every(key => result.clockStyle[key] === clock[key]), 'Reader returns the account clock');
    result.dispose();
    setState({...record, clockStyle: {...clock, face: 'x; color: red'}});
    result = await readGreeterUserTheme(uid);
    assert(result && result.clockStyle === null, 'An invalid clock is dropped and the account theme still loads');
    result.dispose();
    setState(record);

    write(live.get_child('state'), record.identity);
    const sharedCover = live.get_child('cover.jpg');
    const userTheme = {...theme, seed: 0xffb91d47, light: false};
    const expectedUserPalette = paletteFromData(deriveGreeterPaletteData(userTheme)).palette;
    setState({...record, theme: userTheme});
    const beforeShared = helperCalls;
    result = await readGreeterUserTheme(uid);
    assert(result?.cover && !result.sameAsShared && helperCalls === beforeShared + 1,
        'Matching identity without a shared cover still decodes the user cover');
    result.dispose();
    write(sharedCover, 'not usable artwork');
    result = await readGreeterUserTheme(uid);
    assert(result?.cover && !result.sameAsShared && helperCalls === beforeShared + 2,
        'Matching identity with malformed shared artwork still decodes the user cover');
    result.dispose();
    write(sharedCover, jpeg);
    write(live.get_child('palette.json'), JSON.stringify({...deriveGreeterPaletteData(theme), artworkRejected: true}));
    result = await readGreeterUserTheme(uid);
    assert(result?.cover && !result.sameAsShared && helperCalls === beforeShared + 3,
        'Matching identity with a rejected shared export still decodes the user cover');
    result.dispose();
    write(live.get_child('palette.json'), JSON.stringify(deriveGreeterPaletteData(theme)));
    result = await readGreeterUserTheme(uid);
    assert(result?.sameAsShared && result.identity === record.identity && !result.cover &&
        JSON.stringify(result.theme) === JSON.stringify(userTheme) &&
        JSON.stringify(result.palette) === JSON.stringify(expectedUserPalette) &&
        helperCalls === beforeShared + 3, 'Shared artwork skips the decode and keeps the user’s own derived palette');
    const cancelled = new Gio.Cancellable();
    cancelled.cancel();
    assert(await readGreeterUserTheme(uid, cancelled) === null, 'Canceled reader returns the fallback');

    // Stand in only for the child so the real export and pipe run even without Glycin.
    const input = root.get_child('artwork.jpg');
    write(input, jpeg);
    const requests = [];
    let reply = ['cat', input.get_path()], onSpawn;
    Gio.SubprocessLauncher.prototype.spawnv = function (argv) {
        requests.push(argv.slice(3));
        const child = spawn.call(this, reply);
        onSpawn?.();
        return child;
    };
    const order = [];
    let cancelMove = false, temporary;
    Gio.File.prototype.move_async = function (dest, flags, priority, cancellable, progress, callback) {
        if (cancelMove && dest.equal(cover)) {
            temporary = this;
            writer.disable();
        }
        const result = move.call(this, dest, flags, priority, cancellable, progress, (file, response) => {
            order.push([dest.get_parent().get_basename(), dest.get_basename(),
                dest.get_basename() === 'state' ? text(dest) : null]);
            callback(file, response);
        });
        return result;
    };
    const warnings = [];
    writer = new LiveGreeterExport(message => warnings.push(message));
    const monitor = {width: 2560, height: 1600};
    const dark = buildScheme(theme.seed, true, theme.style, theme.contrast);
    const light = buildScheme(theme.seed, false, theme.style, theme.contrast);
    const sharedPalette = greeterPaletteData(dark, light, theme, {blur: false});
    const userPalette = deriveGreeterPaletteData(theme);
    await writer.queue(sharedPalette, input, monitor, userPalette);
    assert(requests.length === 1 && requests[0].slice(1).join() === [2560, 'cover-jpeg', 1600, 'orient', 2560].join() &&
        requests[0][0].endsWith('/artwork.jpg') && requests[0][0] !== input.get_uri() &&
        !Gio.File.new_for_uri(requests[0][0]).get_parent().query_exists(null) &&
        [cover, sharedCover].every(file => file.load_bytes(null)[0].equal(new GLib.Bytes(jpeg)) &&
            (file.query_info('unix::mode', 0, null).get_attribute_uint32('unix::mode') & 0o777) === 0o644),
    'One monitor-sized JPEG request supplies both covers verbatim with no raw pixels or output path');
    const paths = name => order.filter(([parent]) => parent === name);
    const userOrder = paths(String(uid));
    const deviceOrder = paths('live');
    assert(userOrder.map(([, name]) => name).join() === 'state,cover.jpg,palette.json,state' &&
        deviceOrder.map(([, name]) => name).join() === 'state,wallpaper,cover.jpg,palette.json,state',
    'Pending, artwork, palette and committed state are published in order for each destination');
    const exported = JSON.parse(text(state));
    assert(userOrder[0][2] === 'pending' && deviceOrder[0][2] === 'pending' &&
        JSON.stringify(exported.theme) === JSON.stringify(theme) &&
        exported.identity === text(live.get_child('state')) && !user.get_child('wallpaper').query_exists(null),
    'Per-user state pairs the theme with the same artwork identity and exports no raw wallpaper');
    assert(JSON.stringify(JSON.parse(text(live.get_child('palette.json')))) === JSON.stringify(sharedPalette),
        'The shared palette retains its legacy data');
    order.length = 0;
    await writer.queue(sharedPalette, input, monitor, {...userPalette, theme: {...theme, light: false}});
    assert(paths(String(uid)).map(([, name]) => name).join() === 'state,palette.json,state' && writer.imageWrites === 2,
        'A theme-only update commits the new theme without rewriting either cover');
    const clockStyle = {face: 'overlap', color: 'blue', tone: 40};
    order.length = 0;
    await writer.queue({...sharedPalette, clockStyle}, input, monitor, {...userPalette, clockStyle});
    assert(paths(String(uid)).map(([, name]) => name).join() === 'state,palette.json,state' && writer.imageWrites === 2,
        'A clock-only full export commits the new clock without rewriting either cover');
    const sameClock = style => ['face', 'color', 'tone'].every(key => style?.[key] === clockStyle[key]);
    assert(sameClock(JSON.parse(text(state)).clockStyle) &&
        sameClock(JSON.parse(text(live.get_child('palette.json'))).clockStyle), 'Both destinations carry the clock');
    const beforeClock = JSON.parse(text(state));
    clockStyle.face = 'analog';
    await exportGreeterClock(clockStyle);
    const {clockStyle: patchedClock, ...patchedState} = JSON.parse(text(state));
    delete beforeClock.clockStyle;
    assert(sameClock(patchedClock) && JSON.stringify(patchedState) === JSON.stringify(beforeClock) &&
        sameClock(JSON.parse(text(live.get_child('palette.json'))).clockStyle),
    'Picking a clock patches the state and shared palette and keeps their other fields');
    const committedClock = text(state);
    write(state, 'pending');
    await exportGreeterClock(clockStyle);
    assert(text(state) === 'pending', 'Picking a clock leaves a pending export alone');
    write(state, committedClock);
    await writer.queue(sharedPalette, input, monitor, {...userPalette, theme: {...theme, light: false}});

    // Only this account's own regular files are patched, and only their known fields are written back.
    const sharedFile = live.get_child('palette.json');
    const cachedFile = Gio.File.new_for_path(`${GLib.get_user_cache_dir()}/andromeda/greeter-palette.json`);
    GLib.mkdir_with_parents(cachedFile.get_parent().get_path(), 0o700);
    const saved = text(sharedFile);
    const patches = [['blur', () => exportGreeterBlur(true), data => data.blur === true],
        ['clock', () => exportGreeterClock({...clockStyle, face: 'mono'}), data => data.clockStyle?.face === 'mono']];
    const base = {...sharedPalette, blur: false, clockStyle};
    for (const [name, patch, patched] of patches) {
        const reset = () => {
            for (const file of [sharedFile, cachedFile]) {
                if (file.query_info('standard::type', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null))
                    file.delete(null);
            }
            write(sharedFile, JSON.stringify(base));
            write(cachedFile, JSON.stringify(base));
        };
        write(cachedFile, '{}');
        reset();
        await patch();
        assert([sharedFile, cachedFile].every(file => patched(JSON.parse(text(file)))), `${name}: own palettes are patched`);

        reset();
        const secret = {password: 'secret', ssh: {key: 'private'}, wallpaperUri: 'file:///home/me/private.png'};
        for (const file of [sharedFile, cachedFile])
            write(file, JSON.stringify({...base, ...secret, blurry: 1}));
        await patch();
        const [sharedData, cachedData] = [sharedFile, cachedFile].map(file => JSON.parse(text(file)));
        assert(patched(sharedData) && patched(cachedData) && Object.keys(sharedData).join() === Object.keys(base).join() &&
            cachedData.wallpaperUri === secret.wallpaperUri && !('password' in cachedData) && !('ssh' in cachedData),
        `${name}: unknown fields are dropped, and the wallpaper path stays in the private cache`);

        for (const file of [sharedFile, cachedFile]) {
            const other = file === sharedFile ? cachedFile : sharedFile;
            const target = root.get_child('private.json');
            const refused = async (what, unchanged) => {
                await patch();
                assert(unchanged() && patched(JSON.parse(text(other))),
                    `${name}: ${what} ${file.get_basename()} is left alone and the other palette is patched`);
            };
            const isType = type => file.query_info('standard::type', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null)
                .get_file_type() === type;
            reset();
            file.delete(null);
            write(target, JSON.stringify({...base, ...secret}));
            file.make_symbolic_link(target.get_path(), null);
            await refused('a linked', () => isType(Gio.FileType.SYMBOLIC_LINK) &&
                text(target) === JSON.stringify({...base, ...secret}));
            target.delete(null);

            reset();
            file.delete(null);
            Gio.Subprocess.new(['mkfifo', file.get_path()], Gio.SubprocessFlags.NONE).wait_check(null);
            await refused('a FIFO', () => isType(Gio.FileType.SPECIAL));

            reset();
            const large = `${JSON.stringify(base)}${' '.repeat(64 * 1024)}`;
            write(file, large);
            await refused('an oversized', () => text(file) === large);

            for (const [what, path] of [['a foreign', file.get_path()], ['a foreign directory\'s', file.get_parent().get_path()]]) {
                reset();
                Gio.File.prototype.query_info_finish = function (result) {
                    const info = query.call(this, result);
                    const own = this.get_path();
                    if ((own.startsWith('/proc/self/fd/') ? GLib.file_read_link(own) : own) === path)
                        info.set_attribute_uint32('unix::uid', uid + 1);
                    return info;
                };
                await refused(what, () => text(file) === JSON.stringify(base));
                Gio.File.prototype.query_info_finish = query;
            }
        }
        reset();
    }
    await exportGreeterClock(clockStyle);
    order.length = 0;
    await exportGreeterClock(clockStyle);
    assert(!order.length, 'An export that already has this clock is not rewritten');
    for (const file of [sharedFile, state, cachedFile]) {
        const {clockStyle: _old, ...rest} = JSON.parse(text(file));
        write(file, JSON.stringify(rest));
    }
    await exportGreeterClock(clockStyle);
    assert([sharedFile, state, cachedFile].every(file => sameClock(JSON.parse(text(file)).clockStyle)),
        'An export from before the clock gets it without a new full export');
    assert(knownPaletteFields({...base, version: 2}) === null && knownPaletteFields({...base, primary: 'red'}) === null &&
        knownPaletteFields([]) === null && knownPaletteFields(null) === null, 'Other versions and bad colors are not rewritten');

    // Another account may open its shared directory to everyone: a full export still stays out.
    Gio.File.prototype.query_info_finish = function (result) {
        const info = query.call(this, result);
        if (this.equal(live))
            info.set_attribute_uint32('unix::uid', uid + 1);
        return info;
    };
    order.length = 0;
    await writer.queue({...sharedPalette, blur: true}, input, monitor, {...userPalette, clockStyle});
    assert(!paths('live').length, 'A full export never writes into another account\'s shared directory');
    Gio.File.prototype.query_info_finish = query;
    write(sharedFile, saved);
    await writer.queue(sharedPalette, input, monitor, {...userPalette, theme: {...theme, light: false}});
    // A full cache write that starts while a patch is waiting to write must not be undone by it.
    const newer = {...base, primary: '#123456', wallpaperUri: 'file:///new.png'};
    for (const patchFirst of [true, false]) {
        write(cachedFile, JSON.stringify({...base, wallpaperUri: 'file:///old.png'}));
        const patchClock = () => exportGreeterClock({...clockStyle, face: 'thin'});
        const fullWrite = () => queueCacheWrite(async () => {
            await new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 20, () => {
                resolve();
                return GLib.SOURCE_REMOVE;
            }));
            write(cachedFile, JSON.stringify(newer));
        });
        let full;
        if (patchFirst) {
            // Start a full write between the patch's read and its move into place, and give it time to finish first.
            const moveNow = Gio.File.prototype.move_async;
            Gio.File.prototype.move_async = function (dest, ...args) {
                if (!dest.equal(cachedFile)) {
                    moveNow.call(this, dest, ...args);
                    return;
                }
                full = fullWrite();
                GLib.timeout_add(GLib.PRIORITY_DEFAULT, 80, () => {
                    moveNow.call(this, dest, ...args);
                    return GLib.SOURCE_REMOVE;
                });
            };
            await patchClock();
            Gio.File.prototype.move_async = moveNow;
            await full;
        } else {
            full = fullWrite();
            await Promise.all([full, patchClock()]);
        }
        const result = JSON.parse(text(cachedFile));
        assert(result.primary === newer.primary && result.wallpaperUri === newer.wallpaperUri,
            'A clock patch never brings back the previous palette or wallpaper');
        assert(patchFirst || result.clockStyle.face === 'thin', 'A patch after a full write keeps both');
    }

    for (const bad of [{identity: 'nope', theme}, {identity: 'a'.repeat(64), theme: {...theme, seed: -1}}]) {
        write(state, JSON.stringify(bad));
        await exportGreeterClock(clockStyle);
        assert(text(state) === JSON.stringify(bad), 'An invalid state waits for a full export');
    }
    write(state, JSON.stringify({identity: 'a'.repeat(64), theme: {...theme, extra: {secret: 1}}, note: 'x'}));
    await exportGreeterClock(clockStyle);
    assert(text(state) === JSON.stringify({identity: 'a'.repeat(64), theme, clockStyle}), 'A state patch keeps known fields only');

    // GDM reads the palette synchronously: it must neither block nor follow what replaced the file.
    const neutral = () => {
        const {palette: read, exported} = readGreeterTheme(live.get_path());
        return !exported && JSON.stringify(read) === JSON.stringify(NEUTRAL_GREETER_PALETTE);
    };
    const good = JSON.stringify(sharedPalette);
    write(sharedFile, good);
    assert(readGreeterTheme(live.get_path()).exported &&
        JSON.stringify(readGreeterTheme(live.get_path()).palette) === JSON.stringify(paletteFromData(sharedPalette).palette),
    'A normal palette reads as before');
    const elsewhere = root.get_child('elsewhere.json');
    write(elsewhere, good);
    sharedFile.delete(null);
    sharedFile.make_symbolic_link(elsewhere.get_path(), null);
    assert(neutral(), 'GDM ignores a linked palette');
    sharedFile.delete(null);
    Gio.Subprocess.new(['mkfifo', sharedFile.get_path()], Gio.SubprocessFlags.NONE).wait_check(null);
    assert(neutral(), 'GDM ignores a FIFO without waiting for a writer');
    sharedFile.delete(null);
    write(sharedFile, `${good}${' '.repeat(64 * 1024)}`);
    assert(neutral(), 'GDM ignores an oversized palette');
    write(sharedFile, good);
    const queryInfo = Gio.File.prototype.query_info;
    Gio.File.prototype.query_info = function (...args) {
        const info = queryInfo.apply(this, args);
        if (this.get_path().startsWith('/proc/self/fd/'))
            info.set_attribute_uint32('unix::uid', uid + 1);
        return info;
    };
    assert(neutral(), "GDM ignores a palette that isn't its directory owner's");
    Gio.File.prototype.query_info = queryInfo;
    elsewhere.delete(null);

    // Swap the wallpaper's path while it is decoded: the published image is still the decoded one.
    const swapped = root.get_child('swapped.jpg');
    const hidden = root.get_child('hidden.txt');
    write(hidden, 'private text');
    write(root.get_child('real.jpg'), jpeg);
    swapped.make_symbolic_link(root.get_child('real.jpg').get_path(), null);
    let decoded;
    onSpawn = () => {
        onSpawn = null;
        decoded = Gio.File.new_for_uri(requests.at(-1)[0]).load_contents(null)[1];
        swapped.delete(null);
        swapped.make_symbolic_link(hidden.get_path(), null);
    };
    const swapWriter = new LiveGreeterExport(message => warnings.push(message));
    await swapWriter.queue(sharedPalette, swapped, monitor, userPalette);
    assert(decoded.join() === jpeg.join() && live.get_child('wallpaper').load_contents(null)[1].join() === jpeg.join() &&
        !warnings.length, 'A linked wallpaper exports, and swapping it during the decode publishes nothing else');
    assert(!Gio.File.new_for_uri(requests.at(-1)[0]).get_parent().query_exists(null), 'The private wallpaper copy is removed');
    // A FIFO that replaces the wallpaper after its type check keeps the open stuck, like a network mount that is gone.
    const pause = ms => new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
        resolve();
        return GLib.SOURCE_REMOVE;
    }));
    const stuck = root.get_child('stuck.jpg');
    write(stuck, jpeg);
    const infoFinish = Gio.File.prototype.query_info_finish;
    let replaced = false;
    Gio.File.prototype.query_info_finish = function (result) {
        const info = infoFinish.call(this, result);
        if (!replaced && this.equal(stuck)) {
            replaced = true;
            stuck.delete(null);
            Gio.Subprocess.new(['mkfifo', stuck.get_path()], Gio.SubprocessFlags.NONE).wait_check(null);
        }
        return info;
    };
    const stuckWriter = new LiveGreeterExport(message => warnings.push(message));
    const nextWriter = new LiveGreeterExport(message => warnings.push(message));
    let stuckDone = false, nextDone = false, ticks = 0;
    const ticker = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 10, () => {
        ticks++;
        return GLib.SOURCE_CONTINUE;
    });
    const stuckExport = stuckWriter.queue(sharedPalette, stuck, monitor, userPalette).then(() => (stuckDone = true));
    const nextExport = nextWriter.queue(sharedPalette, swapped, monitor, userPalette).then(() => (nextDone = true));
    await pause(400);
    Gio.File.prototype.query_info_finish = infoFinish;
    assert(replaced && !stuckDone && !nextDone && ticks >= 10, `The main loop runs while the open is stuck, got ${ticks} ticks`);
    swapped.delete(null);
    swapped.make_symbolic_link(root.get_child('real.jpg').get_path(), null);
    const imagesBefore = nextWriter.imageWrites;
    live.get_child('state').delete(null);
    stuckWriter.disable();
    await Promise.race([Promise.all([stuckExport, nextExport]), pause(5000)]);
    assert(stuckDone && nextDone && nextWriter.imageWrites > imagesBefore && !warnings.length,
        'Canceling a stuck export lets the next one through');
    // Let the stuck open return, and check that nothing keeps its file.
    const holdsStuck = () => {
        const children = Gio.File.new_for_path('/proc/self/fd').enumerate_children('standard::name,standard::symlink-target',
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
        let held = false;
        for (let info; (info = children.next_file(null));)
            held ||= info.get_symlink_target() === stuck.get_path();
        children.close(null);
        return held;
    };
    const fifoWriter = GLib.open(stuck.get_path(), 0o4001, 0); // O_WRONLY | O_NONBLOCK
    assert(fifoWriter >= 0, 'The abandoned open is still waiting for a writer');
    GLib.close(fifoWriter);
    await pause(200);
    assert(!holdsStuck(), 'An abandoned open closes its file when it returns');
    // A FIFO that was there from the start is refused without waiting.
    await nextWriter.queue(sharedPalette, stuck, monitor, userPalette);
    assert(warnings.length === 1 && warnings.pop().includes('not a regular file'), 'A FIFO wallpaper is rejected');
    GLib.source_remove(ticker);
    nextWriter.disable();
    print('Greeter export: a stuck wallpaper open leaves the main loop running and can be canceled PASS');

    write(sharedFile, saved);
    await swapWriter.queue(sharedPalette, input, monitor, {...userPalette, theme: {...theme, light: false}});
    swapWriter.disable();
    print('Greeter reads: palette links, FIFOs, size and owner, cache write order and a swapped wallpaper PASS');

    print('Greeter export patches: ownership, links, FIFOs, size, unknown fields and older exports PASS');

    const limit = input.open_readwrite(null);
    limit.truncate(MAX_IMAGE_BYTES + 1, null);
    limit.close(null);
    await writer.queue(sharedPalette, input, monitor, userPalette);
    assert(JSON.parse(text(state)).artworkRejected && JSON.parse(text(palette)).artworkRejected &&
        warnings.length === 1, 'A failed artwork export invalidates the previous cover and publishes the rejection');
    await expectFallback('Reader falls back after a rejected export');

    write(input, jpeg);
    const large = root.get_child('large.jpg');
    write(large, jpeg);
    const stream = large.open_readwrite(null);
    stream.seek(MAX_USER_COVER_BYTES - 1, GLib.SeekType.SET, null);
    stream.get_output_stream().write_all(jpeg.slice(-2), null);
    stream.close(null);
    reply = ['cat', large.get_path()];
    await writer.queue(sharedPalette, input, {width: 1920, height: 1080}, userPalette);
    assert(writer.imageWrites === 3 && sharedCover.query_info('standard::size', 0, null).get_size() === MAX_USER_COVER_BYTES + 1 &&
        cover.load_bytes(null)[0].equal(new GLib.Bytes(jpeg)) && JSON.parse(text(state)).artworkRejected &&
        JSON.parse(text(palette)).artworkRejected, 'An oversized JPEG rejects only the user export and keeps its old cover');

    reply = ['false'];
    const committed = text(live.get_child('state'));
    await writer.queue(sharedPalette, input, monitor, userPalette);
    assert(text(live.get_child('state')) === committed && JSON.parse(text(live.get_child('palette.json'))).artworkRejected &&
        JSON.parse(text(state)).artworkRejected && writer.imageWrites === 3, 'Decode rejection precedes shared invalidation');

    const failedEncoder = root.get_child('encoder.js');
    write(failedEncoder, "import System from 'system'; System.exit(2);");
    reply = ['gjs', '-m', failedEncoder.get_path()];
    order.length = 0;
    await writer.queue(sharedPalette, input, monitor, userPalette);
    assert(paths('live').map(([, name]) => name).join() === 'state,wallpaper,palette.json' &&
        text(live.get_child('state')) === 'pending' && JSON.parse(text(live.get_child('palette.json'))).artworkRejected &&
        JSON.parse(text(state)).artworkRejected && writer.imageWrites === 3, 'Encoder failure still follows the wallpaper copy');

    GLib.setenv('ANDROMEDA_PROBE_GREETER_LIVE_DIR', root.get_child('missing-live').get_path(), true);
    reply = ['cat', input.get_path()];
    cancelMove = true;
    await writer.queue(sharedPalette, input, monitor, userPalette);
    assert(temporary && !temporary.query_exists(null) && text(state) === 'pending' && writer.imageWrites === 3,
        'Cancellation before the cover rename removes the temporary file and leaves the update pending');

    writer = new LiveGreeterExport(message => warnings.push(message));
    cancelMove = false;
    const next = root.get_child('next.jpg');
    write(next, jpeg);
    onSpawn = () => {
        onSpawn = null;
        writer.queue(sharedPalette, next, monitor, userPalette);
    };
    await writer.queue(sharedPalette, input, monitor, userPalette);
    const latest = await writer._artworkSource(next, monitor, null);
    await latest.artwork.dispose();
    assert(requests.at(-1)[0].endsWith('/next.jpg') && JSON.parse(text(state)).identity === latest.identity &&
        writer.imageWrites === 2, 'A wallpaper queued during a decode commits last with its own identity');

    GLib.setenv('ANDROMEDA_PROBE_GREETER_USERS_DIR', root.get_child('missing').get_path(), true);
    order.length = 0;
    await writer.queue(sharedPalette, input, monitor, userPalette);
    assert(!order.length && !root.get_child('missing').query_exists(null),
        'Missing export directories are a silent no-op');
} finally {
    writer?.disable();
    Gio.File.prototype.move_async = move;
    Gio.File.prototype.query_info_finish = query;
    Gio.SubprocessLauncher.prototype.spawnv = spawn;
    await deleteTree(root, null);
}
print('Per-user greeter files: export order, shared dedupe, private snapshots, and malformed/untrusted input rejection PASS');
