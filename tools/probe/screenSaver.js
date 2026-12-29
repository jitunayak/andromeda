import Clutter from 'gi://Clutter';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {AuthPrompt} from 'resource:///org/gnome/shell/gdm/authPrompt.js';
import {PresenceStatus} from 'resource:///org/gnome/shell/misc/gnomeSession.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {HEIGHT, WIDTH, readback} from './windowCornersFixture.js';

const NAME = 'org.gnome.SessionManager';
const PATH = '/org/gnome/SessionManager';
const KEY = 'screen-saver-enabled';
const LOCK = 'screen-saver-lock';
const CUSTOM_LOCK = 'lock-screen-enabled';
const PREVIEW = 'screen-saver-preview-requested';
const SCENE = 'screen-saver-scene';
const now = () => GLib.get_monotonic_time();

function busCall(name, path, iface, method, args, reply) {
    return new Promise((resolve, reject) => {
        Gio.DBus.session.call(name, path, iface, method, args, new GLib.VariantType(reply),
            Gio.DBusCallFlags.NONE, -1, null, (bus, result) => {
                try {
                    resolve(bus.call_finish(result).deep_unpack()[0]);
                } catch (error) {
                    reject(error);
                }
            });
    });
}

function fakeSession() {
    const cookies = new Map();
    let sequence = 0;
    const heldReplies = [];
    const service = {
        delayIdle: false,
        get InhibitedActions() {
            return [...cookies.values()].reduce((flags, value) => flags | value, 0);
        },
        InhibitAsync([_app, _window, _reason, flags], invocation) {
            const cookie = ++sequence;
            cookies.set(cookie, flags);
            changed();
            const reply = () => invocation.return_value(new GLib.Variant('(u)', [cookie]));
            if (flags === 8 && this.delayIdle)
                heldReplies.push(reply);
            else
                reply();
        },
        Uninhibit(cookie) {
            cookies.delete(cookie);
            changed();
        },
    };
    const exported = Gio.DBusExportedObject.wrapJSObject(`<node><interface name="${NAME}">
        <property name="InhibitedActions" type="u" access="read"/>
        <method name="Inhibit"><arg type="s" direction="in"/><arg type="u" direction="in"/>
            <arg type="s" direction="in"/><arg type="u" direction="in"/><arg type="u" direction="out"/></method>
        <method name="Uninhibit"><arg type="u" direction="in"/></method>
        </interface></node>`, service);
    const changed = () => exported.emit_property_changed('InhibitedActions',
        new GLib.Variant('u', service.InhibitedActions));
    exported.export(Gio.DBus.session, PATH);
    let owner = 0;
    const ready = new Promise((resolve, reject) => {
        owner = Gio.bus_own_name_on_connection(Gio.DBus.session, NAME, Gio.BusNameOwnerFlags.DO_NOT_QUEUE,
            () => resolve(), () => reject(new Error('The probe needs an isolated SessionManager bus')));
    });
    return {ready, service, cookies, heldReplies, close() {
        for (const reply of heldReplies.splice(0))
            reply();
        Gio.bus_unown_name(owner);
        exported.unexport();
    }};
}

function clientWindow(dir) {
    const script = `${dir}/window.js`;
    GLib.file_set_contents(script, `
        import Gtk from 'gi://Gtk?version=4.0';
        import Gio from 'gi://Gio';
        import GLib from 'gi://GLib';
        import System from 'system';
        const app = new Gtk.Application({application_id: 'org.gnome.Andromeda.ScreenSaverProbe',
            flags: Gio.ApplicationFlags.NON_UNIQUE});
        app.connect('activate', () => {
            const window = new Gtk.ApplicationWindow({application: app, title: 'Screen saver probe',
                default_width: 640, default_height: 360});
            const entry = new Gtk.Entry({valign: Gtk.Align.CENTER});
            const click = new Gtk.GestureClick({propagation_phase: Gtk.PropagationPhase.CAPTURE});
            let clicks = 0;
            const report = () => GLib.file_set_contents(System.programArgs[0], JSON.stringify([entry.text, clicks]));
            click.connect('pressed', () => { clicks++; report(); });
            window.add_controller(click);
            entry.connect('changed', report);
            window.set_child(entry);
            window.present();
            entry.grab_focus();
            report();
        });
        app.run([]);
    `);
    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
    const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
    launcher.setenv('GDK_BACKEND', 'wayland', true);
    launcher.setenv('WAYLAND_DISPLAY', display, true);
    launcher.unsetenv('DISPLAY');
    return launcher.spawnv(['gjs', '-m', script, `${dir}/input`]);
}

async function checkGlanceOverlay(ext, check, until, {paintFrame, spec121Events}) {
    const {SaverOverlay} = await import(`file://${ext.path}/lib/screenSaver/overlay.js`);
    const {retainGlanceSource} = await import(`file://${ext.path}/lib/glanceShell.js`);
    const settings = ext.stateObj._settings;
    const notifications = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
    const saved = ['screen-saver-clock', 'screen-saver-weather', 'screen-saver-glance', 'screen-saver-song',
        'glance-hide-details'].map(key => [settings, key]);
    saved.push([notifications, 'show-in-lock-screen']);
    const values = saved.map(([obj, key]) => [obj, key, obj.get_user_value(key)]);
    const calendar = Main.panel.statusArea.dateMenu._eventSource;
    const lease = retainGlanceSource(settings);
    const {source} = lease;
    const weather = source._weather;
    const {x, y, width, height} = Main.layoutManager.primaryMonitor;
    const data = {weather: {temperature: '72°', icon: Gio.ThemedIcon.new('weather-clear-symbolic')}};
    const title = 'Spec 162 private appointment with a long title that needs an ellipsis beside the clock';
    let overlay, restoreEvents, events = [];
    const labels = actor => actor instanceof St.Label ? [actor.text] : actor.get_children().flatMap(labels);
    const allocation = actor => [...actor.get_transformed_position(), actor.allocation.get_width(), actor.allocation.get_height()];
    const ink = label => {
        const text = label.clutter_text;
        const layout = text.get_layout();
        const scale = text.get_resource_scale();
        const y = text.get_transformed_position()[1];
        return {top: y + layout.get_pixel_extents()[0].y / scale, baseline: y + layout.get_baseline() / Pango.SCALE / scale};
    };
    try {
        await until('unlocked calendar watch', () => !Main.sessionMode.isLocked && source._releaseEvents &&
            (!('_initialized' in calendar) || calendar._initialized));
        source._weather = null;
        restoreEvents = spec121Events(calendar, () => events);
        settings.set_boolean('screen-saver-clock', true);
        settings.set_boolean('screen-saver-weather', true);
        settings.set_boolean('screen-saver-glance', false);
        settings.set_boolean('screen-saver-song', false);
        settings.set_boolean('glance-hide-details', false);
        notifications.set_boolean('show-in-lock-screen', true);
        overlay = new SaverOverlay({width, height, settings, data});
        overlay.actor.set_position(x, y);
        Main.uiGroup.add_child(overlay.actor);
        overlay.setScene('galaxy', 12);
        overlay.syncWeather();
        const {actor, _clock: clock, _column: column, _weather: upper, _glance: lower} = overlay;
        await paintFrame();
        await until('weather allocation', () => upper.has_allocation());
        const before = allocation(upper);
        settings.set_boolean('screen-saver-glance', true);
        await paintFrame();
        await until('empty glance allocation', () => upper.has_allocation());
        check('empty At a Glance leaves the weather in place', !lower.visible && overlay._glanceLease?.source === source &&
            allocation(upper).join() === before.join());

        const start = Date.now();
        events = [{id: 'spec162', date: new Date(start + 600000), end: new Date(start + 3600000), summary: title}];
        calendar.emit('changed');
        await until('saver event', () => labels(actor).includes(title));
        await paintFrame();
        await until('two allocated rows', () => !overlay._alignIdle &&
            [clock.actor, column, upper, lower].every(row => row.has_allocation()));
        const top = allocation(upper), bottom = allocation(lower);
        const digits = ink(clock._tight), degrees = ink(overlay._temperature._tight), status = ink(overlay._glanceStatus._tight);
        check('weather and At a Glance stack beside the digits', upper.mapped && lower.mapped &&
            top[0] === bottom[0] && top[1] < bottom[1] &&
            column.allocation.get_height() <= clock.actor.allocation.get_height() + 2 &&
            Math.abs(degrees.top - digits.top) <= 2 && Math.abs(status.baseline - digits.baseline) <= 2,
        {top, bottom, digits, degrees, status, column: column.allocation.get_height(), clock: clock.actor.allocation.get_height()});
        check('only the title is ellipsized', overlay._glanceTitle._tight.clutter_text.get_layout().is_ellipsized() &&
            !overlay._glanceStatus._tight.clutter_text.get_layout().is_ellipsized());

        const redacted = () => !Main.sessionMode.isLocked && lower.visible &&
            labels(lower).some(text => text.startsWith('Event in ')) && !labels(actor).some(text => text.includes(title));
        settings.set_boolean('glance-hide-details', true);
        check('Hide event details clears every saver label while unlocked', redacted());
        settings.set_boolean('glance-hide-details', false);
        check('the saver restores the event title', labels(actor).includes(title));
        notifications.set_boolean('show-in-lock-screen', false);
        check('lock notification privacy clears every saver label while unlocked', redacted());
        notifications.set_boolean('show-in-lock-screen', true);
        settings.set_boolean('screen-saver-glance', false);
        check('turning At a Glance off releases the source', !overlay._glanceLease && !lower.visible);
        settings.set_boolean('screen-saver-glance', true);
        await until('saver event restored', () => labels(actor).includes(title));
        overlay.freeze();
        const frozen = labels(actor);
        events = [];
        calendar.emit('changed');
        await paintFrame();
        check('the frozen saver ignores a calendar change', !overlay._glanceLease && !source.current.lockLine.text &&
            !source.current.lockBelow.text && labels(actor).join() === frozen.join());
    } finally {
        overlay?.destroy();
        source._weather = weather;
        restoreEvents?.();
        lease.release();
        for (const [obj, key, value] of values) {
            if (value)
                obj.set_value(key, value);
            else
                obj.reset(key);
        }
    }
}

// On a large screen the betta starts at the screen's own size. Overload the GPU there, once with frames that queue up
// and once with frames that block the Shell: both must step down to the usual size.
async function checkSharpBetta(ext, check, dir, {poll, wait}) {
    const {SaverHost} = await import(`file://${ext.path}/lib/screenSaver/host.js`);
    const {ShaderScene} = await import(`file://${ext.path}/lib/screenSaver/shaderScene.js`);
    const {drawsSharp, renderSize} = await import(`file://${ext.path}/lib/screenSaver/pacer.js`);
    const newHost = () => new SaverHost({cover: Main.uiGroup, monitor: Main.layoutManager.primaryMonitor,
        settings: ext.stateObj._settings, extension: ext.stateObj, power: {onBattery: false}});
    const sizeOf = shader => [shader._width, shader._height].join('x');
    const draw = ShaderScene.prototype._draw;
    const pixels = await readback(ext, dir);
    let host = newHost(), painted = 0;
    const {pixelWidth, pixelHeight} = host._options;
    const sharp = renderSize(pixelWidth, pixelHeight, 2).join('x'), usual = renderSize(pixelWidth, pixelHeight).join('x');
    try {
        if (!drawsSharp('prism', pixelWidth, pixelHeight, false))
            return;
        const id = await host.load('prism');
        const {shader} = host._current;
        check('the betta starts at the screen size', id === 'prism' && sizeOf(shader) === sharp, {id, size: sizeOf(shader), sharp});
        const start = now();
        for (let i = 0; i < 20; i++)
            shader._draw(40, 12);
        shader._framebuffer.finish();
        const cost = (now() - start) / 20000;
        const repeat = Math.max(1, Math.ceil(90 / cost));
        host.start();
        await wait(7000);
        check('a GPU that keeps up stays at the screen size', cost > 15 || sizeOf(shader) === sharp, {cost, size: sizeOf(shader)});
        host.destroy();

        // Reading pixels waits for every queued frame, so the queued overload is timed in a run of its own.
        for (const [mode, blocking, reads] of [['queued', false, false], ['queued, read back', false, true], ['blocking', true, true]]) {
            ShaderScene.prototype._draw = function (...args) {
                const heavy = sizeOf(this) === sharp;
                for (let i = heavy ? repeat : 1; i > 0; i--)
                    draw.apply(this, args);
                if (heavy && blocking)
                    this._framebuffer.finish();
            };
            host = newHost();
            const loading = now();
            const loaded = await host.load('prism');
            const loadMs = (now() - loading) / 1000;
            check(`${mode} overload: the first frame comes in time`, loaded === 'prism' && loadMs < 4000, {loaded, loadMs});
            const {shader: slow} = host._current;
            const frames = [];
            painted = global.stage.connect('after-paint', (_stage, view) => {
                const frame = {at: now() / 1000, size: sizeOf(slow), content: !!slow.actor.content, black: false};
                frames.push(frame);
                if (reads && host._pacer.sizeStep !== 2) {
                    const box = view.layout;
                    frame.black = !pixels(view.get_framebuffer(), Math.round(box.width * view.scale / 2 - WIDTH / 2),
                        Math.round(box.height * view.scale / 2 - HEIGHT / 2)).some((value, index) => index % 4 !== 3 && value > 0);
                }
            });
            const running = now();
            host.start();
            const stepped = await poll(() => sizeOf(slow) === usual, 15000, 10);
            const stepMs = (now() - running) / 1000;
            await wait(3500);
            global.stage.disconnect(painted);
            painted = 0;
            const first = frames.findIndex(frame => frame.size === usual);
            const gaps = frames.map((frame, i) => i ? frame.at - frames[i - 1].at : 0);
            const details = {cost, repeat, stepMs, frames: frames.length, first, before: Math.max(0, ...gaps.slice(1, Math.max(1, first))),
                gap: gaps[first], worst: gaps.indexOf(Math.max(...gaps)), after: Math.max(0, ...gaps.slice(first + 1)), end: sizeOf(slow), step: host._pacer.sizeStep};
            check(`${mode} overload: steps down to the usual size and stays there`, stepped && sizeOf(slow) === usual &&
                host._pacer.sizeStep === 1 && host._pacer.rateFactor === 1 && host._current.id === 'prism', details);
            if (reads)
                check(`${mode} overload: no black or empty frame`, first > 0 && frames.every(({black, content}) => !black && content));
            // Up to two large frames are still on the GPU at the step, and the first small ones wait for them.
            if (blocking || !reads) {
                check(`${mode} overload: only the queued frames delay the step`, first > 0 &&
                    gaps.slice(first, first + 2).every(gap => gap <= details.before * 2 + 34) &&
                    Math.max(0, ...gaps.slice(first + 2)) < details.before, details);
            } else {
                check(`${mode} overload: at most the first read waits`, first > 0 &&
                    Math.max(0, ...gaps.slice(first + 2)) < details.before, details);
            }
            host.destroy();
        }
    } finally {
        ShaderScene.prototype._draw = draw;
        if (painted)
            global.stage.disconnect(painted);
        host.destroy();
    }
}

async function checkPhotoHold(ext, check, dir, wait) {
    const {SaverHost} = await import(`file://${ext.path}/lib/screenSaver/host.js`);
    const {photoZoom} = await import(`file://${ext.path}/lib/screenSaver/photoMotion.js`);
    const settings = ext.stateObj._settings;
    const image = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, false, 8, 160, 90);
    for (const [index, color] of [0xde4525ff, 0x286acaff].entries()) {
        image.fill(color);
        image.savev(`${dir}/photo${index}.png`, 'png', [], []);
    }
    settings.set_string('screen-saver-photo-folder', Gio.File.new_for_path(dir).get_uri());
    const host = new SaverHost({cover: Main.uiGroup, monitor: Main.layoutManager.primaryMonitor,
        settings, extension: ext.stateObj, power: {onBattery: false}});
    try {
        if (await host.load('photos', ['photos']) !== 'photos')
            throw new Error('Could not load the two saver photos');
        const {scene} = host._current;
        const first = scene._current;
        const file = first.files[0];
        const picture = first.panels[0].picture;
        const finalZoom = photoZoom(9);
        const tick = host._tick.bind(host);
        let still = 0, changed = 0, ticks = 0, minute = 0, boundaries = 0;
        const start = now();
        host._tick = () => {
            const result = tick();
            const elapsed = (now() - start) / 1e6;
            if (!still && host._seconds >= 9 && Math.abs(picture.scale_x - finalZoom) < 1e-6) {
                still = elapsed;
                minute = Math.floor(Date.now() / 60000);
            }
            // Count both the last zoom frame and the first frame of the crossfade.
            if (still && !changed)
                ticks++;
            if (!changed && scene._current !== first) {
                changed = elapsed;
                boundaries = Math.floor(Date.now() / 60000) - minute;
            }
            return result;
        };
        host.start();
        await wait(31500);
        check('Photos sleeps after the zoom until the minute or the next photo',
            Math.abs(still - 9) <= 0.5 && ticks <= 2 + boundaries, {still, ticks, boundaries});
        check('Photos changes picture at the 30 second deadline', Math.abs(changed - 30) <= 0.5 &&
            !file.equal(scene._current.files[0]) && scene._current.actor.opacity === 255, {changed});
    } finally {
        host.destroy();
    }
}

export async function screenSaverProbe(ext, verify, helpers) {
    if (!['keyfile', 'memory'].includes(GLib.getenv('GSETTINGS_BACKEND')))
        throw new Error('screenSaver requires isolated settings');
    const {featureReady, paintFrame, poll, wait, probeScale, pointer, keyboard, motionPreferenceSettled} = helpers;
    await motionPreferenceSettled(ext);
    const check = (label, ok, details) => verify(`screenSaver: ${label}`, ok, details);
    const until = async (label, predicate) => {
        if (!await poll(predicate, 6000, 10))
            throw new Error(`screenSaver timed out waiting for ${label}: ${JSON.stringify(feature && {
                phase: feature._policy.phase, cover: feature._cover?.opacity, locked: shield.locked, active: shield.active,
                grab: `${global.stage.get_grab_actor()}`, focus: `${global.stage.get_key_focus()}`})}`);
    };
    const shield = Main.screenShield;
    const settings = ext.stateObj._settings;
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const a11y = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
    const stockLock = shield._settings;
    const saved = [[settings, KEY], [settings, LOCK], [settings, CUSTOM_LOCK], [settings, PREVIEW], [settings, SCENE],
        [settings, 'screen-saver-photo-folder'], [stockLock, 'lock-enabled'],
        [desktop, 'enable-animations'], [desktop, 'text-scaling-factor'], [a11y, 'reduced-motion']]
        .map(([obj, key]) => [obj, key, obj.get_user_value(key)]);
    const dir = GLib.dir_make_tmp('andromeda-probe-saver-XXXXXX');
    const {ready, service, cookies, heldReplies, close} = fakeSession();
    let feature, client, frameId = 0, restoreMonitor = null, changedPower, hostMode = 'ok';
    const upower = {OnBattery: false};
    const power = {upower, ref(callback) {
        changedPower = callback;
        return () => { changedPower = null; };
    }};
    const changePower = onBattery => {
        upower.OnBattery = onBattery;
        changedPower();
    };
    const loads = [];
    const live = new Set();
    class Host {
        constructor({monitor}) {
            this.monitor = monitor;
            live.add(this);
        }
        load(scene) {
            loads.push([scene, this.monitor.width, this.monitor.height]);
            if (hostMode === 'throw')
                throw new Error('injected scene failure');
            if (hostMode === 'hang')
                return new Promise(() => {});
            return Promise.resolve();
        }
        introduce() {}
        cancelIntro() {}
        start() { this.started = true; }
        fadeOut() { this.stop(); }
        stop() {}
        destroy() { live.delete(this); }
    }
    class Download {
        start() {}
        destroy() {}
    }
    const configure = async (overrides = {}) => {
        settings.set_boolean(KEY, false);
        settings.set_boolean(KEY, true);
        feature = await featureReady(ext, 'screen-saver');
        feature.disable();
        feature._test = {power, host: Host, download: Download, delay: 30000, suspendDelay: 30000, lockDelay: 30000,
            lockGrace: 0, intro: 240, exit: 160, firstFrame: 80, blankTimeout: 450, pluggedInTime: 10000, batteryTime: 0,
            warmDelay: 30000, ...overrides};
        feature.enable();
    };
    const rebase = () => {
        const previous = feature;
        const extension = ext.stateObj;
        extension.disablingExtension = false;
        previous.disable();
        extension._features.delete('screen-saver');
        return () => {
            feature = new previous.constructor(extension, settings);
            feature._test = previous._test;
            extension._features.set('screen-saver', feature);
            feature.enable();
        };
    };
    const phase = state => feature._policy.phase === state;
    const getActive = () => busCall('org.gnome.Shell.ScreenShield', '/org/gnome/ScreenSaver',
        'org.gnome.ScreenSaver', 'GetActive', null, '(b)');
    const held = flags => until(`inhibitors ${flags}`, () => service.InhibitedActions === flags);
    const idle = () => until('cover removed', () => !feature._cover);
    const key = symbol => {
        keyboard.notify_keyval(now(), symbol, Clutter.KeyState.PRESSED);
        keyboard.notify_keyval(now(), symbol, Clutter.KeyState.RELEASED);
    };
    const click = () => {
        pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
    };
    const move = (x, y) => pointer.notify_absolute_motion(now(), Math.round(x), Math.round(y));
    const input = () => JSON.parse(new TextDecoder().decode(GLib.file_get_contents(`${dir}/input`)[1]));
    const unlock = async () => {
        if (shield._grab)
            shield.deactivate(false);
        await until('desktop restored', () => !shield.locked && !shield.active && !shield._grab &&
            Main.sessionMode.currentMode === 'user');
    };
    const start = async () => {
        feature._start('desktop-idle');
        await until('saver running', () => phase('running'));
    };
    const login = shield._loginManager;
    const sleep = preparing => {
        if (login._prepareForSleep)
            login._prepareForSleep(null, null, [preparing]);
        else
            login.emit('prepare-for-sleep', preparing);
    };
    try {
        await ready;
        Main.overview.hide();
        await until('overview closed', () => !Main.overview.visible && !Main.overview.animationInProgress);
        desktop.set_boolean('enable-animations', true);
        a11y.set_string('reduced-motion', 'no-preference');
        desktop.set_double('text-scaling-factor', Math.max(1.25, desktop.get_double('text-scaling-factor')));
        stockLock.set_boolean('lock-enabled', true);
        settings.set_boolean(LOCK, true);
        settings.set_string(SCENE, 'galaxy');
        await until('motion enabled', () => St.Settings.get().enable_animations &&
            St.Settings.get().reducedMotion !== St.ReducedMotion.REDUCE);
        await checkGlanceOverlay(ext, check, until, helpers);
        client = clientWindow(dir);
        const pid = Number(client.get_identifier());
        const find = () => global.get_window_actors().find(actor => actor.meta_window.get_pid() === pid && actor.mapped);
        await until('client mapped', find);
        const window = find().meta_window;
        window.activate(global.get_current_time());
        const {x, y, width, height} = window.get_frame_rect();
        move(x + width / 2, y + height / 2);
        await paintFrame();

        const foreign = await busCall(NAME, PATH, NAME, 'Inhibit',
            new GLib.Variant('(susu)', ['probe-video', 0, 'Playing video', 8]), '(u)');
        await configure({delay: 550, suspendDelay: 200});
        move(x + width / 2 + 10, y + height / 2);
        await wait(700);
        check('foreign idle inhibitor prevents start and suspend hold', !feature._cover && cookies.size === 1);
        changePower(true);
        await busCall(NAME, PATH, NAME, 'Uninhibit', new GLib.Variant('(u)', [foreign]), '()');
        await wait(700);
        check('unplugged before idle uses stock', !feature._cover && !cookies.size);
        move(x + width / 2, y + height / 2);
        await until('idle time restarts', () => shield.idleMonitor.get_idletime() < 150);
        changePower(false);
        await held(4);
        await until('intro from real idle watch', () => phase('intro'));
        key(Clutter.KEY_a);
        await idle();
        await held(0);
        check('first key during intro neither locks nor types', !shield.locked && input()[0] === '');

        // The real start, not the short one. Picture-in-Picture windows also stay off the taskbar.
        await configure({intro: undefined});
        window.hide_from_window_list();
        feature._start('desktop-idle');
        const plainFade = !feature._lockIntro;
        const layer = feature._attempt.layer;
        check('a scene loading during the start is hidden until it is ready', layer.opacity === 0);
        await until('cover opaque before the scene settles', () => feature._cover.opacity === 255);
        check('a window off the taskbar gets the plain fade', plainFade);
        check('the scene has faded in', layer.opacity === 255);
        check('an opaque cover does not lock while the scene settles', phase('intro') && !shield.locked);
        key(Clutter.KEY_a);
        await idle();
        await held(0);
        check('a key while the scene settles neither locks nor types', !shield.locked && !shield._grab && input()[0] === '');
        window.show_in_window_list();
        window.minimize();
        await until('client minimized', () => window.minimized && !find());
        feature._start('desktop-idle');
        check('our hidden drag windows leave the desktop empty', Boolean(feature._lockIntro));
        key(Clutter.KEY_a);
        await idle();
        await held(0);
        window.unminimize();
        window.activate(global.get_current_time());
        await until('client back', find);
        const settling = now();
        await start();
        check('the session locks once the scene has settled', shield.locked && now() - settling >= 3_300_000);
        await unlock();

        await configure({lockGrace: 900});
        await start();
        check('the session is unlocked when the grace period starts', !shield.locked);
        key(Clutter.KEY_a);
        await idle();
        await held(0);
        check('a key during the grace period returns to the desktop without typing',
            !shield.locked && !shield._grab && input()[0] === '');

        await start();
        const running = now();
        check('the second start is still unlocked', !shield.locked);
        await until('locked after the grace period', () => shield.locked);
        check('the second start gets a full grace period under the opaque cover',
            now() - running >= 850_000 && feature._cover.opacity === 255);
        await unlock();

        // An unlock from outside (loginctl, a phone) has no password prompt, so stock's slide ends it.
        // A blank that starts during the slide used to leave the unlocked desktop black for good.
        for (const [name, end] of [['the time limit', () => feature._event('limit')], ['a forced blank', () => feature._blank.force()],
            ['another fade', () => shield._activateFade(shield._shortLightbox, 0)]]) {
            await configure();
            await start();
            await until('locked behind the saver', () => shield.locked && shield._grab);
            shield.deactivate(false);
            await until('unlock slide', () => !shield._grab);
            const sliding = shield.locked;
            if (name === 'the time limit')
                feature._policy.startedAt = 0;
            end();
            await until(`unlocked after ${name}`, () => !shield.locked);
            await wait(700);
            const lights = [shield._longLightbox.visible, shield._shortLightbox.visible];
            check(`${name} during the unlock slide leaves no black screen`, sliding && !lights.includes(true) && !feature._cover &&
                !shield.active && !shield._dialog && Main.sessionMode.currentMode === 'user', {sliding, lights, cover: !!feature._cover,
                active: shield.active, dialog: !!shield._dialog, mode: Main.sessionMode.currentMode});
            shield._shortLightbox.lightOff();
        }

        await configure({delay: 0, suspendDelay: 100});
        await wait(200);
        check('Forever leaves the desktop idle to GNOME', !feature._policy.pending &&
            !feature._idle.size && !cookies.size && !feature._cover);
        shield._onStatusChanged(PresenceStatus.IDLE);
        await until('stock fade with Forever', () => shield._longLightbox.visible);
        check('Forever lets stock idle through', !feature._swallowedIdle && !feature._cover && !cookies.size);
        await unlock();

        await configure();
        settings.set_boolean(PREVIEW, true);
        await until('preview running', () => phase('running'));
        check('preview consumes its key and leaves GetActive false',
            !settings.get_boolean(PREVIEW) && !shield.locked && !await getActive());
        click();
        await idle();
        await held(0);
        check('first click does not reach the client', input()[1] === 0 && !shield._grab);

        const coverFocused = () => global.stage.key_focus === feature._cover &&
            !Main.uiGroup.has_style_pseudo_class('focus');
        const prompts = dialog => dialog._promptBox.get_children().filter(actor => actor instanceof AuthPrompt);
        await configure({warmDelay: 300});
        await start();
        const warmed = shield._dialog;
        await until('warm-up behind the locked saver', () => feature._warmPrompt);
        check('the cover keeps focus during warm-up', shield.locked && coverFocused());
        await until('warm-up finished', () => feature._warmed);
        check('warm-up leaves the clock and no password page', !prompts(warmed).length &&
            !warmed._authPrompt && !warmed._promptBox.visible && warmed._activePage === warmed._clock &&
            coverFocused());
        await unlock();
        await start();
        check('a second start skips warm-up under the same theme', feature._warmed &&
            !feature._timers.has('warm') && !feature._warmPrompt && coverFocused());
        const sleeping = shield._dialog;
        // Stay in the same turn so the page's idle and paint cannot finish first.
        feature._event('user-active');
        const settlingPage = Boolean(feature._settling);
        sleep(true);
        await idle();
        check('sleep during the page wait finishes the adjustment and removes the cover',
            settlingPage && sleeping._adjustment.value === 1 && !feature._settling && !feature._remainder);
        sleep(false);
        await unlock();

        const lockedExit = async (duringWarmUp = false) => {
            await configure({exit: undefined, ...(duringWarmUp && {warmDelay: 300})});
            await start();
            await until('locked before exit', () => shield.locked && shield._dialog);
            const dialog = shield._dialog;
            if (duringWarmUp)
                await until('warm-up in progress', () => feature._warmPrompt);
            key(Clutter.KEY_a);
            await until('locked exit begins', () => phase('exiting'));
            await idle();
            const picture = feature._remainder;
            check('the picture still fades at the input handoff', picture?.mapped && !picture.reactive &&
                picture.opacity > 0 && picture.opacity <= 255 && dialog._adjustment.value < 1);
            return {dialog, picture};
        };
        const {dialog, picture} = await lockedExit(true);
        check('a key during warm-up leaves one real password page', prompts(dialog).length === 1 &&
            prompts(dialog)[0] === dialog._authPrompt && !feature._warmPrompt && !feature._warmed);
        const password = dialog._authPrompt._entry;
        const typedInFade = feature._remainder === picture;
        key(Clutter.KEY_b);
        await until('typing during the fade', () => password.get_text() === 'b');
        // A slow frame can deliver the key after the picture ends, so only the press is timed.
        check('only the second key, pressed while the picture fades, reaches the password',
            typedInFade && password.get_text() === 'b', {typedInFade, fading: feature._remainder === picture});
        await held(0);
        await until('picture finished', () => !feature._remainder);
        check('the fade leaves the final password page and frees the scene', dialog._adjustment.value === 1 &&
            !Main.uiGroup.get_children().includes(picture) && !live.size);
        await unlock();

        // Stock's 300 ms return fits inside the remaining fade and uses the
        // stack's progress setter to lay out the clock.
        settings.set_boolean(CUSTOM_LOCK, false);
        await featureReady(ext);
        const {dialog: stock, picture: fadingClock} = await lockedExit();
        key(Clutter.KEY_b);
        await until('typing on the stock lock screen', () => stock._authPrompt._entry.get_text() === 'b');
        stock._showClock();
        check('return to the clock releases the stock layout during the fade',
            feature._remainder === fadingClock && !Object.hasOwn(stock._stack, 'progress'));
        await until('picture finished over the clock', () => !feature._remainder);
        const clockState = () => ({clock: stock._activePage === stock._clock, value: stock._adjustment.value,
            moving: !!stock._adjustment.get_transition('value'), prompt: !!stock._authPrompt,
            held: Object.hasOwn(stock._stack, 'progress')});
        const pictureGone = clockState();
        check('the end of the picture leaves the clock transition alone', pictureGone.clock && !pictureGone.held &&
            (pictureGone.moving || pictureGone.value === 0), pictureGone);
        await poll(() => !stock._adjustment.get_transition('value'), 2000, 10);
        const clockDone = clockState();
        check('the clock finishes its own transition and destroys the prompt', clockDone.clock &&
            clockDone.value === 0 && !clockDone.prompt && !clockDone.held, {pictureGone, clockDone});
        await unlock();
        settings.set_boolean(CUSTOM_LOCK, true);
        await featureReady(ext, 'lock-screen');

        for (const action of ['sleep', 'unlock', 'restart', 'disable', 'rebase']) {
            const {dialog: prompt, picture: fading} = await lockedExit();
            if (action === 'sleep')
                sleep(true);
            else if (action === 'unlock')
                await unlock();
            else if (action === 'restart')
                feature._start('lock-idle');
            else if (action === 'disable')
                settings.set_boolean(KEY, false);
            else
                rebase()();
            check(`${action} removes the fading picture and its host`, !feature._remainder &&
                !Main.uiGroup.get_children().includes(fading) && (action === 'restart' ? live.size === 1 : !live.size) &&
                (action === 'unlock' || prompt._adjustment.value === 1));
            if (action === 'sleep')
                sleep(false);
            await unlock();
            await held(0);
        }

        const pixels = await readback(ext, dir);
        const allBlack = view => {
            const box = view.layout;
            const px = Math.round(box.width * view.scale / 2 - WIDTH / 2);
            const py = Math.round(box.height * view.scale / 2 - HEIGHT / 2);
            return !pixels(view.get_framebuffer(), px, py).some((value, index) => index % 4 !== 3 && value > 0);
        };
        const allCovered = (cover = feature._cover) => {
            return cover.mapped && cover.opacity === 255 && cover.width === global.stage.width &&
                cover.height === global.stage.height && Main.uiGroup.get_last_child() === cover;
        };
        let blackFrames = 0, exposed = false;
        const seen = [];
        frameId = global.stage.connect('after-paint', (_stage, view) => {
            if (!shield.locked || !feature._cover || phase('exiting'))
                return;
            blackFrames++;
            const covered = allCovered(), black = allBlack(view);
            if (!covered || !black) {
                exposed = true;
                const {_cover: cover} = feature;
                seen.push({covered, black, phase: feature._policy.phase, opacity: cover.opacity,
                    above: Main.uiGroup.get_children().slice(Main.uiGroup.get_children().indexOf(cover) + 1)
                        .filter(actor => actor.visible).map(actor => `${actor}`.slice(0, 90))});
            }
        });
        await start();
        await paintFrame();
        global.stage.disconnect(frameId);
        frameId = 0;
        check('lock handoff paints black and keeps GetActive false', shield.locked &&
            blackFrames > 0 && !exposed && !await getActive(), {blackFrames, seen});
        check('Mutter permits the media bindings under the shield',
            Main.actionMode === Shell.ActionMode.UNLOCK_SCREEN || Main.actionMode === Shell.ActionMode.LOCK_SCREEN);
        key(Clutter.KEY_AudioRaiseVolume);
        key(Clutter.KEY_MonBrightnessUp);
        await paintFrame();
        check('volume and brightness do not end saver', phase('running'));
        key(Clutter.KEY_b);
        await idle();
        const entry = shield._dialog?._authPrompt?._entry;
        check('locked exit shows an empty password prompt', shield.locked &&
            shield._dialog._activePage === shield._dialog._promptBox && entry?.get_text() === '');
        await held(0);
        await unlock();

        await start();
        await held(8);
        const [cookie] = cookies.keys();
        const {_cover: cover, _policy: {startedAt}} = feature;
        const beforeRebase = loads.length;
        const restart = rebase();
        let gapFrames = 0, gapCovered = true;
        frameId = global.stage.connect('after-paint', (_stage, view) => {
            gapFrames++;
            gapCovered &&= allCovered(cover) && !shield.active && allBlack(view);
        });
        shield._onStatusChanged(PresenceStatus.IDLE);
        await paintFrame();
        await wait(300);
        global.stage.disconnect(frameId);
        frameId = 0;
        check('rebase gap keeps the black cover and the same idle inhibitor',
            gapFrames > 0 && gapCovered && allCovered(cover) && !cover.get_n_children() && !live.size &&
            cookies.get(cookie) === 8 && service.InhibitedActions === 8 && !shield._longLightbox.visible &&
            !await getActive());
        restart();
        await until('rebased scene loaded', () => phase('running') && loads.length > beforeRebase &&
            live.size === 1 && [...live][0].started);
        check('rebase resumes under the same cover with the original start and scene',
            feature._cover === cover && feature._policy.startedAt === startedAt &&
            loads.at(-1)[0] === loads[beforeRebase - 1][0] && cookies.get(cookie) === 8 && !await getActive());
        key(Clutter.KEY_c);
        await idle();
        await held(0);
        const emptyPrompt = () => shield.locked && shield._dialog._activePage === shield._dialog._promptBox &&
            shield._dialog._authPrompt?._entry.get_text() === '';
        check('one key after rebase reaches an empty password prompt', emptyPrompt());
        await unlock();

        await start();
        await held(8);
        const gapCover = feature._cover;
        const restartAfterKey = rebase();
        keyboard.notify_keyval(now(), Clutter.KEY_d, Clutter.KeyState.PRESSED);
        await until('gap key opens stock prompt', emptyPrompt);
        await held(0);
        restartAfterKey();
        keyboard.notify_keyval(now(), Clutter.KEY_d, Clutter.KeyState.RELEASED);
        await paintFrame();
        check('a key in the gap dismisses the cover and prevents resume', phase('waiting') && !feature._cover &&
            !Main.uiGroup.get_children().includes(gapCover) && emptyPrompt() && !live.size && !await getActive());
        await unlock();

        await start();
        await held(8);
        const gapInput = feature._input;
        const restartWhileHeld = rebase();
        keyboard.notify_keyval(now(), Clutter.KEY_d, Clutter.KeyState.PRESSED);
        await until('held gap key opens stock prompt', emptyPrompt);
        const keptForRelease = gapInput._filter !== 0;
        const {stopScreenSaverBridge} = await import(`file://${ext.path}/addons/screen-saver/screenSaver.js`);
        stopScreenSaverBridge();
        check('turning Andromeda off with the wake key held removes the input filter',
            keptForRelease && gapInput._filter === 0);
        keyboard.notify_keyval(now(), Clutter.KEY_d, Clutter.KeyState.RELEASED);
        await held(0);
        restartWhileHeld();
        await unlock();

        await configure({lockDelay: 160});
        shield.lock(false);
        await until('manual lock starts saver', () => phase('running'));
        check('manual lock is still inactive', shield.locked && !await getActive());
        click();
        await idle();
        await held(0);
        check('locked click lands at an empty prompt', shield._dialog._activePage === shield._dialog._promptBox &&
            shield._dialog._authPrompt?._entry.get_text() === '');
        await unlock();

        // Rev 8: the saver comes back on the lock screen after the screen was off.
        await configure({lockDelay: 400, pluggedInTime: 700});
        shield.lock(false);
        await until('the time limit turns the screen off', () => shield.active && !feature._cover);
        shield._wakeUpScreen();
        await wait(900);
        check('a notification lights the lock screen without starting the saver', shield.active && phase('waiting') &&
            !shield._shortLightbox.visible);
        click();
        await until('the saver returns after the screen was off', () => phase('running'));
        check('the returned saver runs on an inactive, locked shield', shield.locked && !await getActive());
        await until('the screen turns off again', () => shield.active && !feature._cover);
        click();
        await until('input lights the lock screen', () => !shield.active && !shield._shortLightbox.visible);
        sleep(true);
        await until('sleep turns the screen off', () => shield.active && !feature._cover);
        await wait(600);
        check('nothing starts while going to sleep', shield.active && phase('waiting'));
        sleep(false);
        await until('the saver returns after a resume', () => phase('running'));
        key(Clutter.KEY_a);
        await idle();
        await held(0);
        check('the returned saver opens an empty prompt', shield._dialog._activePage === shield._dialog._promptBox &&
            shield._dialog._authPrompt?._entry.get_text() === '');
        await unlock();

        for (const mode of ['throw', 'hang']) {
            hostMode = mode;
            await configure({pluggedInTime: 2500});
            const before = loads.length;
            await start();
            check(`${mode} first frame still locks`, shield.locked && !await getActive());
            await until(`${mode} falls back to black`, () => loads.length - before >= 3 && !live.size);
            await until(`${mode} still blanks`, () => shield.active && !feature._cover);
            await held(0);
            await unlock();
        }
        hostMode = 'ok';

        await configure({intro: 500, pluggedInTime: 3000});
        feature._start('desktop-idle');
        await until('intro before unplug', () => phase('intro'));
        changePower(true);
        await until('unplug before opacity hands off to stock blanking', () => shield.active && !feature._cover);
        await held(0);
        await unlock();
        changePower(false);
        await start();
        changePower(true);
        await until('unplug while locked hands off to the short lightbox', () => shield.active && !feature._cover);
        await held(0);
        await unlock();
        changePower(false);

        settings.set_boolean(LOCK, false);
        await configure({pluggedInTime: 2500});
        await start();
        await until('unlocked time limit starts the stock long fade', () => shield._longLightbox.visible);
        await until('unlocked time limit reaches stock blank', () => shield.active && !feature._cover);
        await held(0);
        await unlock();

        for (const locked of [false, true]) {
            settings.set_boolean(LOCK, locked);
            await configure({exit: 700});
            await start();
            if (locked) {
                key(Clutter.KEY_a);
                await until('sleep during exit fade', () => phase('exiting'));
            }
            sleep(true);
            await idle();
            await held(0);
            check(`sleep clears the saver with locked=${locked}`, !live.size &&
                shield.locked && (!locked || shield._shortLightbox.active));
            sleep(false);
            await unlock();
        }

        await configure();
        await start();
        const beforeResize = loads.length;
        const scale = global.display.get_monitor_scale(Main.layoutManager.primaryIndex);
        restoreMonitor = await probeScale(verify, scale < 1.9 ? 2 : 1, false, 1);
        if (restoreMonitor) {
            await until('monitor change rebuilds the scene', () => loads.length > beforeResize);
            await paintFrame();
            const allocation = feature._cover.allocation;
            check('the rebuilt cover fills the stage at the new scale', allocation.get_width() === global.stage.width &&
                allocation.get_height() === global.stage.height && !await getActive());
            await restoreMonitor();
            restoreMonitor = null;
        }
        settings.set_boolean(KEY, false);
        await idle();
        await held(0);
        check('disable while locked leaves the stock lock usable', shield.locked && !shield.active && !live.size);
        await unlock();

        settings.set_boolean(LOCK, false);
        service.delayIdle = true;
        await configure({intro: 1000});
        feature._start('desktop-idle');
        await until('intro before disable', () => phase('intro'));
        await until('idle inhibitor reply held', () => heldReplies.length === 1);
        settings.set_boolean(KEY, false);
        await idle();
        check('disable while unlocked drops the shield grab', !shield._grab && !shield.locked && !live.size);
        heldReplies.shift()();
        await held(0);
        check('a late cookie is released after disable', !cookies.size);
        await checkSharpBetta(ext, check, dir, helpers);
        await checkPhotoHold(ext, check, dir, wait);
    } finally {
        if (frameId)
            global.stage.disconnect(frameId);
        try {
            settings.set_boolean(KEY, false);
            if (login.preparingForSleep)
                sleep(false);
            for (const reply of heldReplies.splice(0))
                reply();
            await unlock();
            await restoreMonitor?.();
            if (client) {
                // Killing a client with a focused entry logs a stock CRITICAL in Mutter's text_input_destructor.
                const done = new Promise(resolve => client.wait_async(null, (proc, result) => {
                    proc.wait_finish(result);
                    resolve();
                }));
                const timeout = GLib.timeout_add_seconds_once(GLib.PRIORITY_DEFAULT, 3, () => client.force_exit());
                const pid = Number(client.get_identifier());
                global.get_window_actors().find(actor => actor.meta_window.get_pid() === pid)
                    ?.meta_window.delete(global.get_current_time());
                await done;
                if (GLib.MainContext.default().find_source_by_id(timeout))
                    GLib.source_remove(timeout);
            }
        } finally {
            close();
            for (const [obj, keyName, value] of saved) {
                if (value)
                    obj.set_value(keyName, value);
                else
                    obj.reset(keyName);
            }
            for (const file of ['window.js', 'input', 'WindowCornersReadback-1.0.typelib', 'photo0.png', 'photo1.png'])
                GLib.unlink(`${dir}/${file}`);
            GLib.rmdir(dir);
        }
    }
}
