import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    bouncerKeyboardDevice,
    checkQuietFocus,
    desksSwitchSettled,
    disableFeatures,
    featureReady,
    log,
    mode,
    motionPreferenceSettled,
    paintFrame,
    poll,
    probeScale,
    shot,
    taskbarMove,
    wait,
    watchInputGate,
    windowMotionDone,
} from '../common.js';

async function checkQuickSwitch(ext, check) {
    const settings = ext.stateObj._settings;
    const manager = global.workspace_manager;
    const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
    const mutter = new Gio.Settings({schema_id: 'org.gnome.mutter'});
    const switcher = new Gio.Settings({schema_id: 'org.gnome.shell.app-switcher'});
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const scope = 'current-workspace-only';
    const saved = {active: manager.get_active_workspace_index(), count: manager.n_workspaces,
        settings: [[wm, 'num-workspaces'], [mutter, 'dynamic-workspaces'], [switcher, scope], [iface, 'color-scheme']]
            .map(([store, name]) => [store, name, store.get_user_value(name)])};
    const {deskName} = await import(`file://${ext.path}/lib/desksSettings.js`);
    const {isLightShell} = await import(`file://${ext.path}/lib/shellStyle.js`);
    let restoreFeatures;
    const savedAlwaysShow = settings.get_user_value('taskbar-always-show');
    const descriptor = Object.getOwnPropertyDescriptor(Main.wm, 'setCustomKeybindingHandler');
    const setHandler = Main.wm.setCustomKeybindingHandler;
    const installed = new Map();
    const bindings = ['switch-applications', 'switch-applications-backward',
        'switch-windows', 'switch-windows-backward', 'switch-group', 'switch-group-backward'];
    const children = [];
    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const keyboard = bouncerKeyboardDevice();
    let feature = null;
    const key = (symbol, down) => keyboard.notify_keyval(GLib.get_monotonic_time(), symbol,
        down ? Clutter.KeyState.PRESSED : Clutter.KeyState.RELEASED);
    const tap = symbol => { key(symbol, true); key(symbol, false); };
    const until = async (name, predicate) => {
        const passed = await poll(predicate, 6000, 10);
        check(`quick-switch: ${name}`, passed);
        if (!passed)
            throw new Error(`quick-switch: timed out: ${name}`);
    };
    const checkScrolling = async () => {
        await motionPreferenceSettled(ext);
        const motion = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
        const preferences = [[motion, 'reduced-motion'], [iface, 'enable-animations']]
            .map(([store, key]) => [store, key, store.get_user_value(key)]);
        const animation = St.Settings.get();
        const savedPointer = global.get_pointer().slice(0, 2);
        const pointer = global.stage.context.get_backend().get_default_seat()
            .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        const {_row: row, _cards: cards, _viewWidth: width, _selectedIndex: initial,
            _viewport: view, _fadeStrips: strips} = feature;
        const step = 184;
        const margin = 56;
        const max = feature._totalWidth - width;
        const edge = Math.floor((width - 168 - margin) / step) + 1;
        const page = Math.max(1, Math.floor((width - 2 * margin + 16) / step)) * step;
        const firstPage = page + 168 + margin > width ? page - margin : page;
        const fades = (left, right) => feature._fadeStrengths[0] === left && feature._fadeStrengths[1] === right &&
            (!strips || strips.every((strip, i) => strip.opacity === Math.round(255 * feature._fadeStrengths[i])));
        const clear = index => {
            const left = feature._drawnX() + index * step * scale;
            const [near, far] = feature._fadeStrengths;
            return left >= (near ? margin * scale : 0) &&
                left + cards[index].ring.width <= view.width - (far ? margin * scale : 0);
        };
        const monitor = Main.layoutManager.primaryMonitor;
        const park = () => taskbarMove(pointer, monitor.x + monitor.width / 2, monitor.y + monitor.height / 3);
        const sliding = () => !!row.get_transition('translation-x');
        const tab = () => tap(Clutter.KEY_Tab);
        const notch = direction => pointer.notify_discrete_scroll(GLib.get_monotonic_time(),
            direction, Clutter.ScrollSource.WHEEL);
        const {DOWN, UP} = Clutter.ScrollDirection;
        const settled = target => feature._scrollOffset === target && !sliding() && row.translation_x === 0;
        const samples = [];
        // Setting 0 again notifies too; a slide starts with the first other value.
        const sampleId = row.connect('notify::translation-x', () => {
            if (row.translation_x || samples.length)
                samples.push(row.translation_x);
        });
        try {
            await park();
            iface.set_boolean('enable-animations', true);
            motion.set_string('reduced-motion', 'no-preference');
            await until('row motion enabled', () => animation.enable_animations &&
                animation.reduced_motion !== St.ReducedMotion.REDUCE);
            await paintFrame();
            if (feature._glass.update) {
                check('quick-switch: glass uses the shader alone', !strips && feature._fade.enabled);
            } else {
                const panel = feature._panel.get_theme_node().get_background_color();
                check('quick-switch: solid panel has no viewport effects and fades flush to the panel color',
                    view.get_effects().length === 0 && strips.length === 2 && strips.every((strip, i) => {
                        const [direction, start, end] = strip.get_theme_node().get_background_gradient();
                        return !strip.reactive && strip.width === margin * scale && strip.height === view.height &&
                            strip.y === view.y && strip.x === view.x + (i ? view.width - strip.width : 0) &&
                            direction === St.GradientType.HORIZONTAL && (i ? end : start).equal(panel) &&
                            (i ? start : end).alpha === 0;
                    }));
            }
            check('quick-switch: only the right edge fades at the start', settled(0) && fades(0, 1));

            for (let i = initial; i < edge; i++)
                tab();
            await until('first card beyond the edge settles', () => feature._selectedIndex === edge &&
                settled(Math.min(max, edge * step + 168 + margin - width)));
            await paintFrame();
            check('quick-switch: edge slide reaches zero and clears both fades including the ring',
                samples[0] > 0 && samples.at(-1) === 0 && samples.every((x, i) => !i || x <= samples[i - 1]) &&
                clear(edge), samples);

            const distances = [];
            for (let i = edge + 1; i < cards.length; i++) {
                tab();
                if (!await poll(() => feature._selectedIndex === i))
                    throw new Error(`quick-switch: Tab missed card ${i}`);
                distances.push(Math.abs(row.translation_x));
            }
            check('quick-switch: repeated Tabs stay within one card step',
                distances.every(distance => distance <= step * scale), distances);
            samples.length = 0;
            tab();
            await until('wrap settles at the start', () => feature._selectedIndex === 0 && settled(0));
            check('quick-switch: wrap starts within one card step', samples[0] < 0 && samples[0] >= -step * scale);

            const wheel = async (direction, count, target) => {
                const selected = feature._selectedIndex;
                for (let i = 0; i < count; i++)
                    notch(direction);
                await until(`wheel ${direction === DOWN ? 'down' : 'up'} reaches ${target} with selection unchanged`,
                    () => settled(target) && feature._selectedIndex === selected);
            };
            // The virtual pointer takes 10 units per notch. Mutter emits a smooth event even below half a notch.
            const quarter = dy => pointer.notify_scroll_continuous(GLib.get_monotonic_time(),
                0, dy, Clutter.ScrollSource.WHEEL, Clutter.ScrollFinishFlags.NONE);
            quarter(2.5);
            await until('quarter notch moves the row 46 pixels', () => settled(46) && feature._drawnX() === -46 * scale);
            check('quick-switch: partial fade follows the row', fades(46 / margin, 1));
            quarter(-2.5);
            await until('quarter notch returns to the start', () => settled(0));
            await wheel(DOWN, 1, step);
            check('quick-switch: one notch moves exactly 184 pixels and both edges fade',
                feature._drawnX() === -step * scale && fades(1, 1));
            await wheel(UP, 1, 0);
            if (mode === 'shots') {
                const suffix = isLightShell() ? '-light' : '-dark';
                feature._scrollOffset = Math.round(max / 2);
                feature._select(Math.floor(cards.length / 2));
                await paintFrame();
                await shot(`quick-switch-fade${suffix}`, feature._panel, 120);
                feature._select(0);
            }
            await wheel(DOWN, 2, Math.min(2 * step, max));
            notch(DOWN);
            tab();
            await until('Tab after scrolling brings the second card back', () =>
                feature._selectedIndex === 1 && settled(Math.min(step - margin, max)));
            await wheel(UP, 1, 0);

            const natural = new Gio.Settings({schema_id: 'org.gnome.desktop.peripherals.touchpad'}).get_boolean('natural-scroll');
            const finger = (dy, flags) => pointer.notify_scroll_continuous(GLib.get_monotonic_time(),
                0, natural ? dy : -dy, Clutter.ScrollSource.FINGER, flags);
            samples.length = 0;
            finger(30, Clutter.ScrollFinishFlags.NONE);
            finger(0, Clutter.ScrollFinishFlags.VERTICAL);
            await until('finger scroll delivered', () => feature._scrollOffset !== 0);
            check('quick-switch: finger moves the row immediately by 10 pixels per unit',
                settled(30) && row.get_fixed_position()[1] === -30 * scale && samples.length === 0);

            const center = actor => {
                const [x, y] = actor.get_transformed_position();
                return [x + actor.width / 2, y + actor.height / 2];
            };
            await wheel(DOWN, 1, step + 30);
            await paintFrame();
            await taskbarMove(pointer, ...center(cards[1].button));
            await until('motion brings the edge card flush', () => cards[1].button.hover && settled(step));
            check('quick-switch: hover leaves the ring flush with the viewport',
                feature._drawnX() === -step * scale && fades(1, 1));
            await park();
            await wheel(UP, 1, 0);

            await taskbarMove(pointer, ...center(feature._forward));
            samples.length = 0;
            const seen = cards.map((_card, i) => clear(i));
            for (let target = firstPage; ; target += page) {
                pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
                pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
                await until('scroll button advances one page', () => settled(Math.min(max, target)));
                cards.forEach((_card, i) => { seen[i] ||= clear(i); });
                if (target >= max)
                    break;
            }
            check('quick-switch: scroll button slides the row', samples[0] > 0 && samples.at(-1) === 0);
            check('quick-switch: paging shows every ring clear of the fades', seen.every(Boolean), seen);
            check('quick-switch: only the left edge fades at the end', fades(1, 0));
            await park();
            feature._select(0);
            await paintFrame();

            await taskbarMove(pointer, ...center(cards[0].button));
            await until('pointer over the first card', () => cards[0].button.hover);
            tab();
            tab();
            await until('keyboard selection leaves the pointer over the first card', () =>
                feature._selectedIndex === 2 && cards[0].button.hover && !feature._mouseActive);
            notch(UP);
            await paintFrame();
            await paintFrame();
            check('quick-switch: a notch at the end of the row keeps the selection',
                feature._scrollOffset === 0 && feature._selectedIndex === 2);
            notch(DOWN);
            await until('wheel keeps its target and selects the card under the pointer', () =>
                settled(Math.min(step, max)) && feature._selectedIndex === 1 && cards[1].button.hover);
            motion.set_string('reduced-motion', 'reduce');
            await until('reduced motion enabled', () => animation.reduced_motion === St.ReducedMotion.REDUCE);
            samples.length = 0;
            notch(UP);
            await until('reduced motion returns to the first card', () => settled(0) && feature._selectedIndex === 0);
            check('quick-switch: reduced motion skips the slide', samples.length === 0);
        } finally {
            row.disconnect(sampleId);
            for (const [store, key, value] of preferences)
                value ? store.set_value(key, value) : store.reset(key);
            try {
                await taskbarMove(pointer, ...savedPointer);
            } finally {
                pointer.run_dispose();
                feature._mouseActive = false;
                feature._select(initial);
            }
        }
    };
    const setCount = async count => {
        wm.set_int('num-workspaces', count);
        await until(`${count} desks available`, () => manager.n_workspaces === count);
    };
    const activate = async index => {
        manager.get_workspace_by_index(index).activate(global.get_current_time());
        await until(`desk ${index} active`, () => manager.get_active_workspace_index() === index);
        check('quick-switch: desk motion settled', await desksSwitchSettled());
    };
    const release = async () => {
        key(Clutter.KEY_Alt_L, false);
        await until('popup closed and Alt released', () => !feature._root && Main.modalCount === 0 &&
            !(global.get_pointer()[2] & Clutter.ModifierType.MOD1_MASK));
    };
    const windowsFor = child => global.display.list_all_windows().filter(window =>
        window.get_pid() === Number(child.get_identifier()));
    const windowFor = child => windowsFor(child)[0];
    const spawn = (id, ...args) => {
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
        if (display)
            launcher.setenv('WAYLAND_DISPLAY', display, true);
        launcher.setenv('GDK_BACKEND', 'wayland', true);
        launcher.unsetenv('DISPLAY');
        const child = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/taskbar-window.js`,
            `org.gnome.AndromedaQuickSwitch${id}`, ...args]);
        children.push(child);
        return child;
    };
    const invoke = (name = 'switch-applications') => installed.get(name).handler(global.display,
        global.display.focus_window, null, {get_name: () => name,
            is_reversed: () => name.endsWith('-backward'), get_mask: () => Clutter.ModifierType.MOD1_MASK});
    const hold = async () => {
        key(Clutter.KEY_Alt_L, true);
        await until('Alt held', () => !!(global.get_pointer()[2] & Clutter.ModifierType.MOD1_MASK));
    };
    const closedDuringInvoke = 'quick-switch: popup closed during invoke';
    const open = async (name = 'switch-applications') => {
        await hold();
        let closedBy = null;
        const ownClose = Object.getOwnPropertyDescriptor(feature, 'close');
        const childClasses = actor => ['first-child', 'last-child']
            .filter(name => actor.has_style_pseudo_class(name)).join(' ');
        const owner = {};
        const watched = new Set();
        const changes = [];
        const watch = actor => {
            if (actor instanceof St.Widget) {
                let before = childClasses(actor);
                actor.connectObject('notify::pseudo-class', () => {
                    const after = childClasses(actor);
                    if (after !== before) {
                        changes.push({actor: actor.get_style_class_name() || actor.constructor.name, before, after});
                        before = after;
                    }
                }, 'destroy', () => watched.delete(actor), owner);
                watched.add(actor);
            }
            for (const child of actor.get_children())
                watch(child);
        };
        const stopWatching = () => {
            for (const actor of watched)
                actor.disconnectObject(owner);
            watched.clear();
        };
        let panel = null, styleIdle = 0, settledStyles = null;
        try {
            // Record who closes the popup early, for the failure log below.
            feature.close = function (...args) {
                if (this.isOpen)
                    closedBy ??= `${new Error().stack.split('\n').slice(1, 6).join(' <- ')} mods=${global.get_pointer()[2]}`;
                return Object.getPrototypeOf(this).close.apply(this, args);
            };
            invoke(name);
            check('quick-switch: waits 150ms before showing',
                feature.isOpen && feature._panel && !feature._panel.visible && !!feature._delayId);
            check('quick-switch: card row is absent during show delay', !feature._row && !feature._cards.length);
            if (!feature._panel)
                throw new Error(closedDuringInvoke);
            panel = feature._panel;
            const show = panel.show;
            panel.show = function () {
                // Sample the fully built subtree while it is still hidden.
                watch(this);
                show.call(this);
                styleIdle = GLib.idle_add(GLib.PRIORITY_LOW, () => {
                    styleIdle = 0;
                    if (feature._panel === this && this.mapped)
                        settledStyles = {watched: watched.size, panelClasses: childClasses(this), changes};
                    stopWatching();
                    return GLib.SOURCE_REMOVE;
                });
            };
            await until('popup shown and motion settled', () => panel === feature._panel && panel.visible &&
                !feature._timeline && !feature._delayId && !styleIdle);
        } catch (e) {
            log(`quick-switch: closed early by ${closedBy}`);
            log(`quick-switch: open state at failure ${JSON.stringify({open: feature.isOpen, root: !!feature._root,
                visible: feature._panel?.visible, timeline: !!feature._timeline, delay: feature._delayId,
                modal: Main.modalCount, mods: global.get_pointer()[2]})}`);
            throw e;
        } finally {
            if (styleIdle)
                GLib.source_remove(styleIdle);
            stopWatching();
            if (panel && feature._panel === panel)
                delete panel.show;
            if (ownClose)
                Object.defineProperty(feature, 'close', ownClose);
            else
                delete feature.close;
        }
        await paintFrame();
        checkQuietFocus(check, 'quick-switch: root', feature._root);
        await new Promise(resolve => GLib.idle_add(GLib.PRIORITY_LOW, () => {
            resolve();
            return GLib.SOURCE_REMOVE;
        }));
        const last = Main.layoutManager.uiGroup.get_last_child();
        const rootHasLastChild = feature._root?.has_style_pseudo_class('last-child');
        check('quickSwitch: uiGroup stop keeps :last-child off the switcher',
            last?.name === 'andromeda-ui-group-stop' && rootHasLastChild === false,
            {lastChildName: last?.name, lastChildType: last?.constructor.name, rootHasLastChild});
        check('quickSwitch: the open switcher holds :first-child/:last-child only where it held them hidden',
            settledStyles && !settledStyles.panelClasses && !settledStyles.changes.length,
            settledStyles ?? 'Panel was not mapped at the low-priority idle');
    };
    const checkSameApp = async () => {
        const savedScope = switcher.get_user_value(scope);
        const child = spawn('Group', '--windows=2');
        const shows = (...windows) => feature._cards.length === windows.length &&
            feature._cards.every((card, i) => card.window === windows[i]);
        const cancel = async () => {
            tap(Clutter.KEY_Escape);
            await until('popup canceled', () => !feature.isOpen);
            await release();
        };
        try {
            await until('both group windows mapped and settled', () => {
                const windows = windowsFor(child);
                return windows.length === 2 && windows.every(window =>
                    window.get_compositor_private()?.mapped && windowMotionDone(window));
            });
            const [first, second] = windowsFor(child);
            const tracker = Shell.WindowTracker.get_default();
            const app = tracker.get_window_app(first);
            check('quick-switch: group windows share an app', app && app === tracker.get_window_app(second));
            first.activate(global.get_current_time());
            await until('first group window focused', () => global.display.focus_window === first);
            switcher.set_boolean(scope, false);
            await open('switch-group');
            check('quick-switch: group starts with focus and selects the second window',
                shows(first, second) && feature._selectedIndex === 1);
            if (mode === 'quick-switch' || mode === 'shots')
                await shot('quick-switch-same-app', feature._panel, 120);
            tap(Clutter.KEY_grave);
            await until('Above_Tab wraps to the first window', () => feature._selectedIndex === 0);
            tap(Clutter.KEY_Tab);
            await until('Tab selects the second group window', () => feature._selectedIndex === 1);
            await release();
            await until('Alt release focuses the second group window', () => global.display.focus_window === second);

            await open('switch-group-backward');
            check('quick-switch: backward group selects the last window',
                shows(second, first) && feature._selectedIndex === 1);
            await cancel();
            const otherDesk = manager.get_workspace_by_index(1);
            first.change_workspace(otherDesk);
            await until('group split across desks', () => first.get_workspace() === otherDesk);
            switcher.set_boolean(scope, true);
            await open('switch-group');
            check('quick-switch: current desk shows one group window', shows(second) && feature._selectedIndex === 0);
            switcher.set_boolean(scope, false);
            await until('all desks shows both group windows with the other desk name', () =>
                shows(second, first) && feature._cards[1].badge?.get_last_child().text === deskName(wm, 1) &&
                !feature._widthTimeline);
            await cancel();

            global.display.unset_input_focus(global.get_current_time());
            await until('no focused window', () => !global.display.focus_window);
            await open('switch-group');
            check('quick-switch: without focus the most recent app leads', shows(second, first) &&
                feature._selectedIndex === 0);
            await cancel();
            await open();
            check('quick-switch: applications shows every window again', feature._cards.length === 4 &&
                [first, second, ...children.slice(0, 2).map(windowFor)].every(window =>
                    feature._cards.some(card => card.window === window)));
            await cancel();
        } finally {
            savedScope ? switcher.set_value(scope, savedScope) : switcher.reset(scope);
            child.force_exit();
            await until('group windows removed', () => !windowsFor(child).length);
            children.pop();
        }
    };
    const restore = (name, value) => value ? settings.set_value(name, value) : settings.reset(name);
    Main.wm.setCustomKeybindingHandler = function (name, modes, handler) {
        installed.set(name, {modes, handler});
        return setHandler.call(this, name, modes, handler);
    };
    try {
        check('quick-switch: isolated settings backend', GLib.getenv('GSETTINGS_BACKEND') === 'keyfile');
        Main.overview.hide();
        ext.stateObj._features.get('app-drawer')?.close(false);
        ext.stateObj._features.get('taskbar')?.closeMenus();
        Main.panel.statusArea.quickSettings.menu.close();
        restoreFeatures = disableFeatures(ext, ['taskbar']);
        settings.set_boolean('taskbar-always-show', true);
        await restoreFeatures();
        restoreFeatures = null;
        feature = await featureReady(ext, 'quick-switch');
        await until('desktop ready', () => !Main.overview.visible && !Main.overview.animationInProgress && Main.modalCount === 0);
        check('quick-switch: all six handlers installed in user mode', Main.sessionMode.currentMode === 'user' &&
            bindings.every(name => installed.get(name)?.handler === feature._handler &&
                installed.get(name).modes === Shell.ActionMode.NORMAL));
        switcher.set_boolean(scope, true);
        mutter.set_boolean('dynamic-workspaces', false);
        await setCount(2);
        await activate(0);
        for (let i = 0; i < 2; i++) {
            const child = spawn(i);
            await until(`fixture ${i} mapped`, () => !!windowFor(child)?.get_compositor_private()?.mapped);
            await until(`fixture ${i} motion complete`, () => windowMotionDone(windowFor(child)));
            windowFor(child).activate(global.get_current_time());
            await until(`fixture ${i} focused`, () => global.display.focus_window === windowFor(child));
        }
        const [first, second] = children.map(windowFor);
        first.change_workspace(manager.get_workspace_by_index(1));
        await until('one fixture per desk', () => first.get_workspace().index() === 1 &&
            second.get_workspace().index() === 0 && global.display.focus_window === second);
        switcher.set_boolean(scope, false);
        const shots = mode === 'quick-switch' || mode === 'shots';
        for (const light of shots ? [false, true] : [isLightShell()]) {
            if (shots) {
                iface.set_string('color-scheme', light ? 'prefer-light' : 'prefer-dark');
                await until('scheme applied', () => isLightShell() === light);
                await ext.stateObj._features.get('dynamic-color')?.whenIdle();
                await paintFrame();
            }
            await open();
            const {_panel: panel, _switch: track, _segments: segments, _cards: cards} = feature;
            check('quick-switch: equal segments and radio selection', segments[0].width === segments[1].width &&
                segments[0].height === segments[1].height && segments[0].width >= 116 * scale &&
                segments[0].height >= 34 * scale && !segments[1].checked);
            const [x, y] = track.get_transformed_position();
            const [px, py] = panel.get_transformed_position();
            const monitor = Main.layoutManager.primaryMonitor;
            const allWidth = panel.width;
            check('quick-switch: all desks and other desk name', cards.length === 2 &&
                cards[0].window === second && !cards[0].badge && cards[1].window === first &&
                cards[1].badge?.get_last_child().text === deskName(wm, 1) && segments[0].checked &&
                cards[1].button.accessible_name === `${first.get_title()}, ${deskName(wm, 1)}`);
            check('quick-switch: centered track, 16px gap and 24px above shelf',
                Math.abs(x + track.width / 2 - px - allWidth / 2) <= 1 &&
                cards[0].button.get_transformed_position()[1] - y - track.height === 16 * scale &&
                Math.abs(py + panel.height + 24 * scale - (monitor.y + monitor.height - 56 * scale)) <= 1);
            const suffix = light ? '-light' : '-dark';
            if (shots)
                await shot(`quick-switch-all-desks${suffix}`, panel, 120);
            tap(Clutter.KEY_Up);
            await until('Up focuses the track with the card ring intact', () => feature._switchFocused &&
                feature._switchRing.has_style_pseudo_class('focus') && cards[1].ring.has_style_pseudo_class('focus'));
            tap(Clutter.KEY_Right);
            await until('Right selects this desk and narrows the panel', () => switcher.get_boolean(scope) &&
                feature._cards.length === 1 && !feature._widthTimeline && panel.width < allWidth);
            await paintFrame();
            check('quick-switch: segment actors survive and current window is selected',
                feature._segments.every((segment, i) => segment === segments[i]) && segments[1].checked &&
                feature._cards[0].window === second && feature._selectedIndex === 0);
            if (shots)
                await shot(`quick-switch-current-desk${suffix}`, panel, 120);
            tap(Clutter.KEY_Right);
            tap(Clutter.KEY_Down);
            await until('Down returns to cards without wrapping', () => !feature._switchFocused && switcher.get_boolean(scope));
            tap(Clutter.KEY_Down);
            tap(Clutter.KEY_Up);
            await until('Up returns to the track', () => feature._switchFocused);
            await release();
            check('quick-switch: Alt release opens the current desk selection', global.display.focus_window === second);
            switcher.set_boolean(scope, false);
        }
        switcher.set_boolean(scope, true);
        await open();
        feature._segments[0].emit('clicked', 1);
        await until('segment click selects all desks', () => !switcher.get_boolean(scope) && feature._cards.length === 2);
        switcher.set_boolean(scope, true);
        await until('external change selects this desk', () => feature._cards.length === 1);
        await until('narrow panel settled', () => !feature._widthTimeline);
        switcher.set_boolean(scope, false);
        const watchGrowth = async name => {
            const frames = [];
            await poll(() => {
                const {_viewport: view, _panel: panel, _row: row, _back: back, _forward: forward} = feature;
                const left = row.x + feature._cards[feature._selectedIndex].button.get_parent().x;
                frames.push({x: view.x, width: view.width, total: panel.width, card: Math.min(view.width, left + 168 * scale) - left,
                    clear: !back.visible || (back.x + back.width <= view.x && forward.x >= view.x + view.width)});
                return !feature._widthTimeline;
            }, 2000, 5);
            check(`quick-switch: ${name}`, frames.length > 2 && frames.every(({x, width, total, card, clear}) =>
                x >= 0 && Math.abs(2 * x + width - total) <= 1 && card >= 40 * scale && clear), frames);
        };
        await watchGrowth('cards stay centered inside the panel while it grows');
        switcher.set_boolean(scope, true);
        await until('narrow panel settled again', () => feature._cards.length === 1 && !feature._widthTimeline);
        // More cards than fit: repeat the other desk's window in the list.
        const count = 3 * Math.ceil(Main.layoutManager.primaryMonitor.width / (184 * scale));
        const getTabList = global.display.get_tab_list;
        global.display.get_tab_list = (...args) => {
            const list = getTabList.apply(global.display, args);
            return [...list, ...Array(count - 2).fill(first)];
        };
        try {
            switcher.set_boolean(scope, false);
            check('quick-switch: many windows bring the scroll buttons', feature._cards.length === count && feature._forward.visible);
            await watchGrowth('scroll buttons stay clear of the cards while the panel grows');
            await checkScrolling();
        } finally {
            delete global.display.get_tab_list;
        }
        switcher.set_boolean(scope, true);
        await until('narrow panel settled once more', () => feature._cards.length === 1 && !feature._widthTimeline);
        switcher.set_boolean(scope, false);
        await until('external change rebuilds and selects the other desk', () => feature._cards.length === 2 &&
            feature._selectedIndex === 1 && !feature._widthTimeline);
        check('quick-switch: two cards fit without fading', feature._fadeStrengths.every(value => value === 0) &&
            (feature._fade ? !feature._fade.enabled : feature._fadeStrips.every(strip => strip.opacity === 0)));
        tap(Clutter.KEY_Up);
        tap(Clutter.KEY_Tab);
        await until('Tab returns to cards and advances', () => !feature._switchFocused && feature._selectedIndex === 0);
        tap(Clutter.KEY_Up);
        key(Clutter.KEY_Shift_L, true);
        tap(Clutter.KEY_Tab);
        key(Clutter.KEY_Shift_L, false);
        await until('Shift+Tab returns to cards and reverses', () => !feature._switchFocused && feature._selectedIndex === 1);
        await release();
        await until('other desk window activated', () => manager.get_active_workspace_index() === 1 &&
            global.display.focus_window === first);
        check('quick-switch: popup gone after desk switch', await desksSwitchSettled() && !feature._root);
        first.change_workspace(manager.get_workspace_by_index(0));
        await until('empty desk', () => !global.display.get_tab_list(Meta.TabList.NORMAL_ALL_MRU, null)
            .some(window => window.located_on_workspace(manager.get_active_workspace()) && !window.is_skip_taskbar()));
        switcher.set_boolean(scope, true);
        await open();
        check('quick-switch: empty desk keeps the track and empty message', feature._switch &&
            !feature._cards.length && feature._selectedIndex === -1 &&
            feature._row.get_child_at_index(1).get_last_child().text === 'No recent items');
        switcher.set_boolean(scope, false);
        await until('empty desk selects the first global window', () => feature._cards.length === 2 &&
            feature._selectedIndex === 0 && !feature._widthTimeline);
        check('quick-switch: both windows on the other desk have names', feature._cards.every(card =>
            card.badge?.get_last_child().text === deskName(wm, 0)));
        tap(Clutter.KEY_Escape);
        await until('empty desk popup canceled', () => !feature._root);
        await release();
        await activate(0);
        await checkSameApp();
        await setCount(1);
        switcher.set_boolean(scope, true);
        second.activate(global.get_current_time());
        await until('second fixture focused again', () => global.display.focus_window === second);
        const expected = global.display.get_tab_list(Meta.TabList.NORMAL, global.workspace_manager.get_active_workspace());
        check('quick-switch: fixture windows lead MRU list', expected[0] === windowFor(children[1]) &&
            expected[1] === windowFor(children[0]));
        for (const always of [true, false]) {
            settings.set_boolean('taskbar-always-show', always);
            await until(`shelf rebuilt (always show ${always})`, () => !ext.stateObj._features.get('taskbar')._rebuildLater);
            await paintFrame();
            await open();
            check('quick-switch: one desk keeps the original height and has no track',
                !feature._switch && feature._panel.height === (276 + 34) * scale);
            if (mode === 'quick-switch' || mode === 'shots')
                await shot(`quick-switch-${always ? 'shown' : 'autohide'}`, feature._panel, 120);
            const monitor = Main.layoutManager.primaryMonitor;
            const [x, y] = feature._panel.get_transformed_position();
            const barTop = monitor.y + monitor.height - 56 * scale;
            check(`quick-switch: card count and MRU order (always show ${always})`,
                feature._cards.length === expected.length && feature._cards.every((card, i) => card.window === expected[i]));
            check('quick-switch: cards are 168x276 with live rounded clones', feature._cards.every(card =>
                card.button.width === 168 * scale && card.button.height === 276 * scale &&
                card.preview.get_child_at_index(0) instanceof Clutter.Clone &&
                !!card.preview.get_effect('andromeda-quick-switch-clip')));
            check(`quick-switch: centered 24px above shown shelf (always show ${always})`,
                Math.abs(x + feature._panel.width / 2 - monitor.x - monitor.width / 2) <= 1 &&
                Math.abs(y + feature._panel.height + 24 * scale - barTop) <= 1 &&
                x >= monitor.x + 16 * scale && x + feature._panel.width <= monitor.x + monitor.width - 16 * scale);
            check('quick-switch: initial keyboard focus uses 3px ring 5px outside card', feature._selectedIndex === 1 &&
                feature._cards[1].ring.has_style_pseudo_class('focus') &&
                feature._cards[1].ring.width === (168 + 16) * scale &&
                feature._cards[1].ring.get_theme_node().get_border_width(St.Side.TOP) === 3 * scale);
            tap(Clutter.KEY_Escape);
            await until('Escape cancels and releases grab', () => !feature._root && Main.modalCount === 0);
            key(Clutter.KEY_Alt_L, false);
            await until('Alt released after cancel', () => !(global.get_pointer()[2] & Clutter.ModifierType.MOD1_MASK));
            check('quick-switch: cancel preserves focus', global.display.focus_window === expected[0]);
        }
        await open('switch-windows');
        tap(Clutter.KEY_Left);
        await until('Left selects first window', () => feature._selectedIndex === 0);
        tap(Clutter.KEY_Tab);
        await until('Tab selects next window', () => feature._selectedIndex === 1);
        key(Clutter.KEY_Shift_L, true);
        tap(Clutter.KEY_Tab);
        key(Clutter.KEY_Shift_L, false);
        await until('Shift+Tab selects previous window', () => feature._selectedIndex === 0);
        tap(Clutter.KEY_Right);
        await until('Right selects next window', () => feature._selectedIndex === 1);
        const rootGate = watchInputGate(feature._root);
        const panelGate = watchInputGate(feature._panel);
        key(Clutter.KEY_Alt_L, false);
        await until('modifier release activates selected window', () => global.display.focus_window === expected[1] &&
            !feature._root && Main.modalCount === 0);
        check('quick-switch: closing gates input without changing :insensitive', rootGate.finish() && panelGate.finish(),
            {root: rootGate.state, panel: panelGate.state});

        await hold();
        invoke();
        const tapCards = feature._cards;
        let flashed = false;
        feature._panel.connect('notify::visible', panel => { flashed ||= panel.visible; });
        const previous = feature._windows[1];
        await wait(25);
        key(Clutter.KEY_Alt_L, false);
        await until('quick tap switches and removes delayed popup', () => !feature._root && global.display.focus_window === previous);
        await wait(200);
        check('quick-switch: quick tap never flashes popup', !flashed && !feature._delayId && !feature._modifierLater);
        check('quick-switch: quick tap never builds cards', !tapCards.length);
        const raceTarget = global.display.get_tab_list(Meta.TabList.NORMAL,
            global.workspace_manager.get_active_workspace())[1];
        const raceCards = feature._cards;
        invoke(); // Alt was released before the grab, as in a very fast tap.
        await until('modifier released before grab switches without popup', () => !feature._root &&
            global.display.focus_window === raceTarget);
        check('quick-switch: release before grab never builds cards', !raceCards.length);

        await open('switch-applications-backward');
        check('quick-switch: backward binding selects oldest window', feature._selectedIndex === feature._cards.length - 1);
        const retained = feature._handler;
        let destroyed = false;
        feature._root.connect('destroy', () => { destroyed = true; });
        restoreFeatures = disableFeatures(ext, ['taskbar']);
        check('quick-switch: setting off immediately destroys popup and releases all state',
            !ext.stateObj._features.has('quick-switch') && destroyed && !feature._root && !feature._grab &&
            !feature._timeline && !feature._delayId && !feature._modifierLater && Main.modalCount === 0);
        check('quick-switch: setting off restores all six stock handlers', bindings.every(name =>
            installed.get(name).handler === feature._stockHandler && installed.get(name).modes === Shell.ActionMode.NORMAL));
        const stock = feature._stockHandler;
        let fallback = false;
        try {
            feature._stockHandler = () => { fallback = true; };
            retained(global.display, null, null, {});
            check('quick-switch: retained disabled callback falls back to stock', fallback);
        } finally {
            feature._stockHandler = stock;
        }
        key(Clutter.KEY_Alt_L, false);
        await restoreFeatures();
        restoreFeatures = null;
        feature = await featureReady(ext, 'quick-switch');
        Main.sessionMode.pushMode('unlock-dialog');
        try {
            check('quick-switch: absent on lock screen with stock handlers restored',
                !ext.stateObj._features.has('quick-switch') && bindings.every(name =>
                    installed.get(name).handler === feature._stockHandler));
        } finally {
            Main.sessionMode.popMode('unlock-dialog');
            feature = await featureReady(ext, 'quick-switch');
        }
        check('quick-switch: unlock reinstalls custom handlers', bindings.every(name =>
            installed.get(name).handler === feature._handler));
    } catch (error) {
        // Skip dependent popup checks after an early close or timeout.
        if (GLib.getenv('PROBE_CONTINUE') !== '1' ||
            ![closedDuringInvoke, 'quick-switch: timed out: popup shown and motion settled'].includes(error.message))
            throw error;
    } finally {
        await restoreFeatures?.().catch(error => check('features come back after the step', false, [String(error)]));
        key(Clutter.KEY_Shift_L, false);
        key(Clutter.KEY_Alt_L, false);
        try {
            ext.stateObj._features.get('quick-switch')?.close(false);
        } catch (e) {
            logError(e, 'quick-switch: close after failure');
        }
        try {
            for (const child of children)
                child.force_exit();
            await until('fixture windows removed', () => children.every(child => !windowFor(child)));
        } finally {
            try {
                restore('taskbar-always-show', savedAlwaysShow);
                await setCount(saved.count);
                await activate(saved.active);
                await featureReady(ext);
            } finally {
                for (const [store, name, value] of saved.settings)
                    value ? store.set_value(name, value) : store.reset(name);
                if (descriptor)
                    Object.defineProperty(Main.wm, 'setCustomKeybindingHandler', descriptor);
                else
                    delete Main.wm.setCustomKeybindingHandler;
            }
        }
    }
}

async function quickSwitch(ext, check) {
    const scale = Number(GLib.getenv('PROBE_SCALE') || 1);
    const restoreScale = scale === 1 ? null : await probeScale(check, scale, false, Number.isInteger(scale) ? 2 : null);
    check(`quick-switch: display scale ${scale} applied`, scale === 1 || !!restoreScale);
    try {
        await checkQuickSwitch(ext, check);
    } finally {
        await restoreScale?.();
    }
}

export {quickSwitch};
