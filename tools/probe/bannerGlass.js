import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as WorkspaceSwitcherPopup from 'resource:///org/gnome/shell/ui/workspaceSwitcherPopup.js';

import {HEIGHT, WIDTH, readback} from './windowCornersFixture.js';

// A screenshot paints with new pipelines, so only the view's own framebuffer shows what a surface that faded in
// looks like on the screen. It has to match the same glass with its kept pipelines thrown away.
export async function glassScreenReader(ext, {glassFor, poll}) {
    const dir = GLib.dir_make_tmp('andromeda-probe-glass-XXXXXX');
    const read = await readback(ext, dir);
    const live = async (host, actor, x, y) => {
        let pixels = null;
        const id = global.stage.connect('after-paint', (_stage, view) => {
            const {layout} = view;
            const [left, top] = actor.get_transformed_position();
            if (left < layout.x || left >= layout.x + layout.width || top < layout.y || top >= layout.y + layout.height)
                return;
            const scale = view.get_scale();
            pixels = read(view.get_framebuffer(), Math.round((left + x - layout.x) * scale), Math.round((top + y - layout.y) * scale));
        });
        try {
            glassFor(host).redraw();
            await poll(() => pixels, 1000, 5);
        } finally {
            global.stage.disconnect(id);
        }
        return pixels;
    };
    return {
        async compare(host, actor, x, y) {
            const effect = glassFor(host);
            const kept = await live(host, actor, x, y);
            for (const view of effect._views.values())
                view.masks.clear();
            const fresh = await live(host, actor, x, y);
            let most = 0;
            for (let i = 0; i < WIDTH * HEIGHT * 4; i++)
                most = Math.max(most, Math.abs(kept[i] - fresh[i]));
            return {most, kept: [...kept.slice(0, 8)], fresh: [...fresh.slice(0, 8)], opacity: host.opacity};
        },
        destroy() {
            Gio.Subprocess.new(['rm', '-r', dir], Gio.SubprocessFlags.NONE);
        },
    };
}

async function fadedGlassProbe(ext, check, {featureReady, glassFor, poll, wait}) {
    const screen = await glassScreenReader(ext, {glassFor, poll});
    const compare = async (name, host, actor, x, y) => {
        const result = await screen.compare(host, actor, x, y);
        check(`banner glass: ${name} shows its glass on the screen after fading in`, result.most <= 3, result);
    };
    let source = new MessageTray.Source({title: 'Phone', iconName: 'phone-symbolic'});
    let popup = null;
    try {
        Main.messageTray.add(source);
        source.addNotification(new MessageTray.Notification({source, title: 'Hi', body: 'Hi', urgency: MessageTray.Urgency.CRITICAL}));
        await poll(() => Main.messageTray._notificationState === MessageTray.State.SHOWN && Main.messageTray._banner, 5000, 10);
        await wait(400);
        await compare('a banner', Main.messageTray._bannerBin, Main.messageTray._banner, 200, 40);
        source.destroy();
        source = null;
        await poll(() => !Main.messageTray._banner, 3000, 10);

        await featureReady(ext, 'desk-switcher');
        popup = new WorkspaceSwitcherPopup.WorkspaceSwitcherPopup();
        popup.display(global.workspace_manager.get_active_workspace_index());
        GLib.source_remove(popup._timeoutId);
        popup._timeoutId = 0;
        await wait(500);
        const host = popup.get_children().find(item => item._andromedaDeskSwitcher);
        await compare('the desk switcher', host, host._list, 40, 4);
    } finally {
        popup?.destroy();
        source?.destroy();
        screen.destroy();
    }
}

// A banner that grows and shrinks keeps its frosted glass on every frame (spec 136 Rev 5).
export async function bannerGlassProbe(ext, check, {featureReady, poll, probeDesktop, probeScale, shot, shots, wait}) {
    const {GLASS_CLASS, glassFor} = await import(`file://${ext.path}/lib/glassRegistration.js`);
    const {stable, destroyFromStockParent} = await import(`file://${ext.path}/lib/a11y.js`);
    const {_settings: settings, _features: features} = ext.stateObj;
    const key = 'frosted-glass-enabled';
    const saved = settings.get_user_value(key);
    const motion = St.Settings.get();
    const factor = motion.slow_down_factor;
    const until = async (name, predicate, detail = () => undefined) => {
        const ok = await poll(predicate, 5000, 10);
        check(`banner glass: ${name}`, ok, ok ? undefined : detail());
        if (!ok)
            throw new Error(`Banner glass did not reach ${name}`);
    };
    const bin = Main.messageTray._bannerBin;
    const state = () => {
        const effect = glassFor(bin);
        return {effect: !!effect, failed: effect?._failed, banner: Main.messageTray._banner?.allocation.get_size(),
            views: [...effect?._views.values() ?? []].map(view => [view.valid, view.areaKey, view.requests]),
            filled: effect?._sources.map(source => source.filled)};
    };
    const glassy = banner => {
        const effect = glassFor(bin);
        return banner.mapped && effect?._last?.valid && effect._sources[0].filled && banner.has_style_class_name(GLASS_CLASS);
    };
    let restoreScale, backdrop = null, source = null;
    try {
        await probeDesktop(ext, check, 'banner glass');
        restoreScale = await probeScale(check);
        await featureReady(ext, 'notifications');
        const monitor = Main.layoutManager.primaryMonitor;
        backdrop = stable(new St.Widget({x: monitor.x, y: monitor.y, width: monitor.width, height: monitor.height,
            style: 'background-gradient-direction: horizontal; background-gradient-start: #d2512f; background-gradient-end: #2a6fd6;'}));
        Main.layoutManager.uiGroup.insert_child_above(backdrop, global.window_group);
        settings.set_boolean(key, true);
        await until('switch on', () => !!features.get('frosted-glass')?._renderer);
        for (const liquid of [false, true]) {
            settings.set_boolean('liquid-glass-enabled', liquid);
            await fadedGlassProbe(ext, (name, ...rest) => check(`${name} (${liquid ? 'liquid' : 'frosted'})`, ...rest), {featureReady, glassFor, poll, wait});
        }
        settings.reset('liquid-glass-enabled');

        source = new MessageTray.Source({title: 'Phone', iconName: 'phone-symbolic'});
        Main.messageTray.add(source);
        const notification = new MessageTray.Notification({source, title: 'Morgan', gicon: new Gio.ThemedIcon({name: 'phone-symbolic'}),
            body: 'The trail is open again, so we could start at nine and be back for lunch. '.repeat(6),
            resident: true, urgency: MessageTray.Urgency.CRITICAL});
        notification.addAction('Reply', () => {});
        notification.addAction('Mark as read', () => {});
        source.addNotification(notification);
        await until('banner shown', () => Main.messageTray._banner?.notification === notification &&
            Main.messageTray._notificationState === MessageTray.State.SHOWN);
        const banner = Main.messageTray._banner;
        banner.unexpand(false);
        await until('collapsed banner is glass', () => !banner.expanded && glassy(banner), state);
        await wait(300);

        motion.slow_down_factor = factor * 5; // Enough frames for the check on a busy machine too.
        const moving = () => banner._bodyBin.get_transition('@layout.expansion') || banner._actionBin.get_transition('scale-y');
        for (const [name, run] of [['expanding', () => banner.expand(true)], ['collapsing', () => banner.unexpand(true)],
            ['expanding again', () => banner.expand(true)]]) {
            const effect = glassFor(bin);
            const draw = effect._draw;
            const paint = effect._paintGlass;
            const heights = new Set();
            let frames = 0, solidFrames = 0;
            effect._draw = function (context, item, geometry, view, direct) {
                if (direct) {
                    frames++;
                    heights.add(Math.round(geometry.local.height));
                    if (!view)
                        solidFrames++;
                }
                return draw.call(this, context, item, geometry, view, direct);
            };
            // The banner's own fill is back, so nothing is drawn behind it.
            effect._paintGlass = function (...args) {
                paint.apply(this, args);
                if (!this._sources[0].filled)
                    solidFrames++;
            };
            const {chain} = effect._last;
            run();
            const started = !!moving();
            await poll(() => !moving(), 8000, 10);
            await wait(200);
            delete effect._draw;
            delete effect._paintGlass;
            check(`banner glass: ${name} keeps the glass on every frame`,
                started && frames >= 5 && heights.size >= 5 && solidFrames === 0 && glassFor(bin) === effect && glassy(banner),
                {started, frames, heights: heights.size, solidFrames, ...state()});
            check(`banner glass: ${name} keeps its textures`, effect._last?.chain === chain, state());
            if (shots)
                await shot(`banner-glass-${name.replaceAll(' ', '-')}`, banner, 56);
        }
    } finally {
        motion.slow_down_factor = factor;
        source?.destroy();
        await poll(() => !Main.messageTray._banner, 3000, 10);
        if (backdrop)
            destroyFromStockParent(backdrop);
        if (saved)
            settings.set_value(key, saved);
        else
            settings.reset(key);
        await restoreScale?.();
    }
}
