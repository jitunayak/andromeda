import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Mtk from 'gi://Mtk';
import St from 'gi://St';
import {TransientSignalHolder} from 'resource:///org/gnome/shell/misc/signalTracker.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

import {deskCountFixture, featureReady, log, motionPreferenceSettled, paintFrame, poll, probeDesktop,
    probeScale, wait, windowMotionDone} from '../common.js';
import {spawnPerfWindows, watchFirstStyles, watchFrames} from '../interactionPerf.js';

const now = () => GLib.get_monotonic_time();
const report = (name, result) => log(`perf9: ${name} ${JSON.stringify(result)}`);

async function perf9Ready(label, predicate) {
    if (!await poll(predicate, 30000))
        throw new Error(`perfRound9 could not set up ${label}`);
}

// Start before the driver's startup wait, including posts that leave no banner.
export function watchPerf9Notifications() {
    const tray = Main.messageTray;
    const signals = new TransientSignalHolder(tray);
    let count = 0;
    const watch = source => {
        count += source.notifications.length;
        source.connectObject('notification-added', () => count++, signals);
    };
    tray.getSources().forEach(watch);
    tray.connectObject('source-added', (_tray, source) => watch(source), signals);
    return {get count() { return count; }, stop: () => signals.destroy()};
}

function perf9Wrap(restore, object, name, wrap) {
    const descriptor = Object.getOwnPropertyDescriptor(object, name);
    if (typeof object[name] !== 'function')
        throw new Error(`Missing perfRound9 method ${name}`);
    object[name] = wrap(object[name]);
    restore.push(() => {
        if (descriptor)
            Object.defineProperty(object, name, descriptor);
        else
            delete object[name];
    });
}

// Keep painting through the quiet part of the sample. Otherwise the idle time
// between the end of an animation and a later repaint looks like a dropped frame.
async function perf9Gap(run) {
    const view = global.stage.peek_stage_views()[Main.layoutManager.primaryIndex];
    const {x, y} = Main.layoutManager.primaryMonitor;
    const pixel = new Mtk.Rectangle({x, y, width: 1, height: 1});
    const frames = [];
    const owner = {};
    try {
        watchFrames(view, frames, owner, () => global.stage.queue_redraw_with_clip(pixel));
        await paintFrame();
        frames.length = 0;
        let previous = now(), longest = 0;
        await run(frames);
        const end = now();
        for (const {t_us: time} of frames) {
            longest = Math.max(longest, time - previous);
            previous = time;
        }
        return Math.max(longest, end - previous) / 1000;
    } finally {
        global.stage.disconnectObject(owner);
    }
}

async function perf9Banner(feature, shadows, posts, number, prepared) {
    const tray = Main.messageTray;
    const source = new MessageTray.Source({title: 'Banner probe', iconName: 'mail-unread-symbolic'});
    const notification = new MessageTray.Notification({source, title: 'Report ready',
        body: 'Your report is ready to read.', isTransient: true});
    const restore = [];
    const styles = watchFirstStyles([]);
    const signals = new TransientSignalHolder(tray);
    let allocationMs = null, bannerUs = 0, depth = 0, atlasUs = 0, atlasCalls = 0, misses = 0;
    let gapMs, styleChanges, shown;
    const methodsMs = {};
    try {
        // Shell assigns _banner immediately after new NotificationMessage,
        // before it styles or parents the actor. Preserve any later assignment.
        const descriptor = Object.getOwnPropertyDescriptor(tray, '_banner');
        let current = tray._banner;
        Object.defineProperty(tray, '_banner', {
            configurable: true,
            get: () => current,
            set(banner) {
                current = banner;
                if (banner?.notification !== notification)
                    return;
                const constructed = now();
                banner.connectObject('notify::allocation', () => {
                    allocationMs ??= (now() - constructed) / 1000;
                }, signals);
                styles.watch(banner, false);
            },
        });
        restore.push(() => Object.defineProperty(tray, '_banner', {...descriptor, value: current}));

        for (const name of ['_styleBanner', '_positionBanner', '_registerBannerGlass', '_queueBannerPosition']) {
            methodsMs[name] = 0;
            perf9Wrap(restore, feature, name, original => function (...args) {
                depth++;
                const start = now();
                try {
                    return original.apply(this, args);
                } finally {
                    const elapsed = now() - start;
                    methodsMs[name] += elapsed / 1000;
                    if (--depth === 0)
                        bannerUs += elapsed;
                }
            });
        }
        perf9Wrap(restore, tray, '_showNotificationCompleted', original => function (...args) {
            if (this._notification === notification)
                shown = now();
            return original.apply(this, args);
        });
        const {perf9, shadowStats} = shadows;
        perf9Wrap(restore, perf9, 'shadowAtlas', original => function (...args) {
            if (this.get_actor() !== tray._banner)
                return original(...args);
            atlasCalls++;
            const before = shadowStats.preparations;
            const start = now();
            const atlas = original(...args);
            if (shadowStats.preparations !== before) {
                atlasUs += now() - start;
                misses++;
            }
            return atlas;
        });
        tray.add(source);
        gapMs = await perf9Gap(async () => {
            if (posts.count !== number - 1 || tray._banner || tray.queueCount)
                throw new Error('Another notification preceded the banner fixture');
            source.addNotification(notification);
            await perf9Ready('visible notification', () => shown);
            await wait(Math.max(0, Math.ceil((shown + 1_000_000 - now()) / 1000)));
        });
        if (allocationMs === null || posts.count !== number)
            throw new Error('Missing first allocation or unrelated notification during the sample');
    } finally {
        for (const undo of restore.reverse())
            undo();
        signals.destroy();
        styleChanges = styles.stop().style_changed;
        if (tray.contains(source))
            source.destroy();
    }
    report('firstBanner', {number, prepared, gapMs, atlasCalls, misses, atlasMs: atlasUs / 1000,
        bannerMs: bannerUs / 1000, methodsMs, allocationMs, styleChanges});
    await perf9Ready('empty banner bin', () => !tray._banner && tray._notificationState === MessageTray.State.HIDDEN);
    await paintFrame();
}

async function perf9Banners(ext, posts) {
    const feature = await featureReady(ext, 'notifications');
    const shadows = await import(`file://${ext.path}/lib/softShadow.js`);
    const prepared = GLib.getenv('PERF9_ATLAS') === '1';
    const cancel = [];
    try {
        if (prepared) {
            const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            const resource = Math.ceil(global.stage.peek_stage_views()[Main.layoutManager.primaryIndex].get_scale());
            await Promise.all(shadows.BANNER_SHADOW.map(({blur}) => new Promise(resolve => {
                cancel.push(shadows.prepareShadowAtlas(blur * scale / 2, 28 * scale, resource, resolve));
            })));
        }
        for (const number of [1, 2])
            await perf9Banner(feature, shadows, posts, number, prepared);
    } finally {
        for (const release of cancel)
            release();
    }
}

async function perf9Switch(ext) {
    const feature = await featureReady(ext, 'quick-switch');
    const desks = deskCountFixture(2);
    const settings = feature._switcherSettings;
    const key = 'current-workspace-only';
    const saved = settings.get_user_value(key);
    const children = [], restore = [], toggles = [];
    let windows;
    try {
        await desks.apply();
        windows = await spawnPerfWindows(ext.path, children, {
            desks: 2, per: 3, spare: 0,
            waitForWindow: (d, i, ready) => perf9Ready(`window ${d}/${i}`, ready),
        });
        await perf9Ready('three windows per desk', () => windows.every((window, i) =>
            window.get_workspace()?.index() === Math.floor(i / 3) && (i >= 3 || windowMotionDone(window))) &&
            !Main.wm._workspaceAnimation._switchData);
        settings.set_boolean(key, false);
        // A zero modifier mask keeps the actual switcher open without held input.
        feature._startSwitcher(null, null, null, {
            is_reversed: () => false, get_name: () => 'switch-applications', get_mask: () => 0,
        });
        await perf9Ready('Quick Switch', () => feature.isOpen && feature._panel.mapped &&
            !feature._timeline && feature._cards.length === 6);
        let rebuildUs = 0;
        perf9Wrap(restore, feature, '_updateWindows', original => function (...args) {
            const start = now();
            try {
                return original.apply(this, args);
            } finally {
                rebuildUs += now() - start;
            }
        });
        for (let i = 0; i < 6; i++) {
            const current = i % 2 === 0;
            rebuildUs = 0;
            const gapMs = await perf9Gap(async frames => {
                feature._segments[Number(current)].emit('clicked', Clutter.BUTTON_PRIMARY);
                await perf9Ready('scope toggle', () => feature.isOpen && feature._currentOnly === current &&
                    feature._cards.length === (current ? 3 : 6) && !feature._widthTimeline);
                const count = frames.length;
                await perf9Ready('paint after toggle', () => frames.length > count);
            });
            toggles.push({scope: current ? 'Current desk' : 'All desks', gapMs, rebuildMs: rebuildUs / 1000});
        }
        report('quickSwitchScope', {toggles});
    } finally {
        for (const undo of restore.reverse())
            undo();
        feature.close(false);
        if (saved)
            settings.set_value(key, saved);
        else
            settings.reset(key);
        for (const child of children)
            child.force_exit();
        await desks.restore();
    }
    await perf9Ready('window cleanup', () => !global.display.list_all_windows().some(window => windows.includes(window)));
}

async function perf9Heartbeat(run) {
    let previous = now(), longest = 0;
    const beat = () => {
        const time = now();
        longest = Math.max(longest, time - previous);
        previous = time;
        return GLib.SOURCE_CONTINUE;
    };
    const source = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 5, beat);
    try {
        await run();
        beat(); // Include a blocking last upload even if the timer hasn't dispatched.
        return longest / 1000;
    } finally {
        GLib.source_remove(source);
    }
}

async function perf9Scene(ext, SaverHost, id, hold) {
    const host = new SaverHost({cover: Main.uiGroup, monitor: Main.layoutManager.primaryMonitor,
        settings: ext.stateObj._settings, extension: ext.stateObj, power: {onBattery: false}});
    const restore = [];
    try {
        // Use the host's real build path without turning its four-second
        // fallback deadline into a performance gate.
        perf9Wrap(restore, host, '_firstFrame', () => candidate => host._build(candidate));
        const loadGapMs = await perf9Heartbeat(async () => {
            if (await host.load(id, [id]) !== id)
                throw new Error(`Could not load ${id}`);
            host.start();
            await paintFrame();
            if (id === 'photos')
                await perf9Ready('initial photo prefetch', () => host._current.scene._next);
        });
        const advanceGapMs = await perf9Heartbeat(async () => {
            if (id === 'photos') {
                const {scene} = host._current;
                // Skip only the holds. Let the normal pacer run both fades
                // and refill the spare layer with photos three and four.
                for (let i = 0; i < 2; i++) {
                    const first = scene._current;
                    host._seconds = first.started + hold;
                    await perf9Ready('photo advance and refill', () =>
                        scene._current !== first && !scene._previous && scene._next);
                }
            } else {
                const start = host._seconds;
                await wait(1000);
                await perf9Ready('shader advance', () => host._seconds > start);
            }
            await paintFrame();
        });
        return {id, loadGapMs, advanceGapMs};
    } finally {
        for (const undo of restore.reverse())
            undo();
        host.destroy();
    }
}

async function perf9Pictures(ext) {
    const root = `file://${ext.path}/lib/screenSaver`;
    const {SaverHost} = await import(`${root}/host.js`);
    const {PHOTO_HOLD} = await import(`${root}/photoMotion.js`);
    const {sceneReady, verify} = await import(`${root}/sceneFiles.js`);
    const settings = ext.stateObj._settings;
    const key = 'screen-saver-photo-folder';
    const saved = settings.get_user_value(key);
    const dir = GLib.dir_make_tmp('andromeda-perf9-XXXXXX');
    const files = [];
    try {
        const image = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, false, 8, 4000, 4000);
        for (const color of [0xde4525ff, 0x286acaff, 0x159453ff, 0xebae32ff]) {
            const path = `${dir}/photo${files.length}.jpg`;
            files.push(path);
            image.fill(color);
            image.savev(path, 'jpeg', ['quality'], ['92']);
        }
        settings.set_string(key, Gio.File.new_for_path(dir).get_uri());
        await paintFrame();
        const photos = await perf9Scene(ext, SaverHost, 'photos', PHOTO_HOLD);
        await verify(new Gio.Cancellable());
        const id = ['earth', 'jupiter', 'galaxy', 'dunes', 'mountains', 'tea', 'sky', 'seashore'].find(sceneReady);
        const shader = id ? await perf9Scene(ext, SaverHost, id) : {skipped: 'No verified local pictures'};
        report('pictureScenes', {heartbeatMs: 5, photos, shader});
    } finally {
        if (saved)
            settings.set_value(key, saved);
        else
            settings.reset(key);
        for (const path of files)
            GLib.unlink(path);
        GLib.rmdir(dir);
    }
}

export async function perfRound9(ext, check, posts) {
    if (GLib.getenv('GSETTINGS_BACKEND') !== 'keyfile')
        throw new Error('perfRound9 needs an isolated keyfile');
    const scale = Number(GLib.getenv('PROBE_SCALE') || 1);
    const restore = scale === 1 ? null : await probeScale(check, scale, false, scale === 2 ? 2 : null);
    try {
        if (scale !== 1 && !restore)
            throw new Error(`Display scale ${scale} unavailable`);
        await featureReady(ext);
        await probeDesktop(ext, check, 'perfRound9');
        await ext.stateObj._features.get('dynamic-color')?.whenIdle();
        await motionPreferenceSettled(ext);
        await perf9Banners(ext, posts);
        await perf9Switch(ext);
        await perf9Pictures(ext);
        const {textureBytes} = await import(`file://${ext.path}/tools/perf/texture-bytes.js`);
        report('textureBytes', textureBytes(Cogl, global.stage.context.get_backend().get_cogl_context()));
    } finally {
        await restore?.();
    }
}
