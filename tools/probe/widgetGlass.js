import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// Cards from the style sheet, cards that widgets draw themselves, and widgets without a card.
const CARDS = ['volume-mixer', 'quick-toggles', 'clipboard', 'note'];
const DRAWN = ['system-monitor', 'disk-space', 'network-monitor', 'battery', 'calendar-schedule'];
const PLAIN = ['clock-digital', 'clock-analog', 'eyes'];

// Glass widgets (spec 136 Rev 22). PROBE_LIQUID_WALLPAPER=<file> uses a wallpaper of your own.
export async function widgetGlassProbe(ext, check, {featureReady, log, poll, probeDesktop, probeScale, shot, wait}) {
    const {glassStats} = await import(`file://${ext.path}/lib/glass.js`);
    const {glassFor} = await import(`file://${ext.path}/lib/glassRegistration.js`);
    const {allWidgets} = await import(`file://${ext.path}/lib/desktopWidgets.js`);
    const {_settings: settings} = ext.stateObj;
    const keys = ['desktop-icons-enabled', 'desktop-widgets-enabled', 'frosted-glass-enabled', 'liquid-glass-enabled', 'liquid-glass-strength',
        'widget-glass-enabled', 'dynamic-color-enabled'];
    const saved = keys.map(key => [settings, key, settings.get_user_value(key)]);
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const background = new Gio.Settings({schema_id: 'org.gnome.desktop.background'});
    saved.push([iface, 'color-scheme', iface.get_user_value('color-scheme')],
        ...['picture-uri', 'picture-uri-dark'].map(key => [background, key, background.get_user_value(key)]));
    let restoreScale, desktop, savedItems;
    try {
        await probeDesktop(ext, check, 'widget glass');
        restoreScale = await probeScale(check);
        settings.set_boolean('desktop-icons-enabled', true);
        settings.set_boolean('desktop-widgets-enabled', true);
        settings.set_boolean('frosted-glass-enabled', true);
        settings.set_boolean('liquid-glass-enabled', false);
        settings.set_int('liquid-glass-strength', 50);
        settings.set_boolean('widget-glass-enabled', false);
        const file = GLib.getenv('PROBE_LIQUID_WALLPAPER');
        if (file) {
            for (const key of ['picture-uri', 'picture-uri-dark'])
                background.set_string(key, Gio.File.new_for_path(file).get_uri());
        }
        desktop = await featureReady(ext, 'desktop');
        await poll(() => desktop._ready && desktop._geometry(), 10000, 50);
        await wait(1500);
        savedItems = desktop._store.items;
        desktop._store.items = [];
        desktop._render();
        for (const kind of [...CARDS, ...DRAWN, ...PLAIN]) {
            const definition = allWidgets().find(widget => widget.kind === kind);
            if (!definition || !desktop.addWidget(definition))
                log(`widget glass: SKIP ${kind}, ${definition ? 'no room' : 'not available'}`);
        }
        const widgets = kinds => [...desktop._actors.values()].filter(actor => kinds.includes(actor.item.kind));
        const cards = () => widgets([...CARDS, ...DRAWN]);
        const plates = () => desktop._widgetGlass._plates;
        await wait(1500);
        const bare = actor => !actor.has_style_class_name('andromeda-widget-on-glass');
        check('widget glass: off by default, with nothing extra', cards().length >= 5 && cards().every(bare) && !plates().size &&
            !desktop._widgetGlass._wallpaper.get_children().length, {cards: cards().length, plates: plates().size});
        const names = list => list.map(actor => actor.item.kind).join();
        settings.set_boolean('widget-glass-enabled', true);
        check('widget glass: the switch adds the glass at once', plates().size === cards().length, {plates: plates().size});
        const ready = await poll(() => glassFor(desktop._widgetGlass._wallpaper)?.picture && cards().every(actor =>
            glassFor(plates().get(actor))?._sources[0].filled), 5000, 50);
        check('widget glass: every card is glass once it is on', ready, {cards: names(cards()), glass: names([...plates().keys()])});
        check('widget glass: widgets without a card stay as they are', widgets(PLAIN).length > 0 && widgets(PLAIN).every(bare),
            {plain: names(widgets(PLAIN))});
        const clear = actor => actor._content.get_theme_node().get_background_color().alpha === 0;
        const ink = actor => actor._content.get_theme_node().lookup_color('-widget-surfaceContainer', true)[1].alpha;
        // Which cards draw glass from the picture in a redraw, at the size of the card.
        const painted = async () => {
            const seen = new Set();
            const effects = cards().map(actor => [actor, glassFor(plates().get(actor))]);
            for (const [actor, effect] of effects) {
                const draw = effect._draw;
                effect._draw = (context, source, geometry, state, direct) => {
                    if (state && Math.abs(geometry.local.width - actor._content.width) < 1 && Math.abs(geometry.local.height - actor._content.height) < 1)
                        seen.add(actor);
                    draw.call(effect, context, source, geometry, state, direct);
                };
            }
            Main.uiGroup.queue_redraw();
            await wait(200);
            for (const [, effect] of effects)
                delete effect._draw;
            return cards().filter(actor => !seen.has(actor));
        };
        for (const dynamic of [true, false]) {
            settings.set_boolean('dynamic-color-enabled', dynamic);
            for (const liquid of [false, true]) {
                settings.set_boolean('liquid-glass-enabled', liquid);
                for (const dark of [true, false]) {
                    iface.set_string('color-scheme', dark ? 'prefer-dark' : 'default');
                    await wait(3000);
                    const name = `${liquid ? 'liquid' : 'frosted'} ${dark ? 'dark' : 'light'}${dynamic ? '' : ' static'}`;
                    check(`widget glass: ${name} cards are clear over their glass`, cards().every(clear) && cards().every(actor => ink(actor) === 0) &&
                        cards().every(actor => glassFor(plates().get(actor))?._sources[0].filled),
                    {solid: names(cards().filter(actor => !clear(actor) || ink(actor)))});
                    const missing = await painted();
                    check(`widget glass: ${name} glass is drawn behind every card`, !missing.length, {missing: names(missing)});
                    await shot(`widget-glass-${name.replaceAll(' ', '-')}`, desktop._layer, 0);
                }
            }
        }
        settings.set_boolean('dynamic-color-enabled', true);
        iface.set_string('color-scheme', 'prefer-dark');
        await wait(2500);

        // A colored note keeps its color, and a pinned one its solid card.
        const note = cards().find(actor => actor.item.kind === 'note');
        const noteCard = () => desktop._actors.get(note.item);
        const cardColor = () => noteCard()._content.get_theme_node().get_background_color();
        const setNote = async patch => {
            if (note.item.config?.noteId && 'color' in patch)
                desktop._store.updateNote(note.item.config.noteId, patch);
            note.item.config = {...note.item.config, ...patch};
            desktop._changed();
            desktop._render();
            await wait(600);
        };
        const {NOTE_COLORS} = await import(`file://${ext.path}/lib/noteColors.js`);
        const tint = NOTE_COLORS.find(entry => entry.dark);
        await setNote({color: tint.id});
        const hexColor = ({red, green, blue}) => `#${[red, green, blue].map(value => value.toString(16).padStart(2, '0')).join('')}`;
        check('widget glass: a colored note keeps its color', cardColor().alpha === 255 && hexColor(cardColor()) === tint.dark.toLowerCase(),
            {card: hexColor(cardColor()), alpha: cardColor().alpha, wanted: tint.dark});
        await shot('widget-glass-colored-note', desktop._layer, 0);
        await setNote({color: 'default'});
        check('widget glass: a note without a color is glass again', cardColor().alpha === 0 && plates().has(noteCard()));
        await setNote({pinned: true});
        check('widget glass: a note pinned above windows is solid', noteCard()._pinnedChrome && !plates().has(noteCard()) &&
            bare(noteCard()) && cardColor().alpha === 255, {alpha: cardColor().alpha});
        await setNote({pinned: false});
        check('widget glass: an unpinned note is glass again', plates().has(noteCard()) && cardColor().alpha === 0 &&
            !(await painted()).length);

        // A dragged widget is a copy without the glass, and the dropped one is glass at its new place.
        const dragged = cards().find(actor => actor.item.kind === 'disk-space');
        const pointer = global.stage.context.get_backend().get_default_seat().create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        const [previousX, previousY] = global.get_pointer();
        const move = async (x, y) => {
            pointer.notify_absolute_motion(GLib.get_monotonic_time(), Math.round(x), Math.round(y));
            await wait(30);
        };
        const button = state => pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, state);
        const place = ({col, row}) => `${col},${row}`;
        const before = place(dragged._displayCell);
        const [left, top] = dragged.get_transformed_position();
        const start = [left + dragged.width / 2, top + dragged.height / 2];
        const {width: areaWidth, height: areaHeight} = Main.layoutManager.primaryMonitor;
        const end = [areaWidth * 0.88, areaHeight * 0.76]; // Free at every scale.
        try {
            await move(...start);
            button(Clutter.ButtonState.PRESSED);
            await wait(100);
            for (let i = 1; i <= 12; i++)
                await move(start[0] + (end[0] - start[0]) * i / 12, start[1] + (end[1] - start[1]) * i / 12);
            const visual = dragged._draggable._dragActor;
            const lifted = visual?.get_first_child();
            check('widget glass: a dragged widget is solid', desktop._drag?.actor === dragged && !!lifted && !glassFor(lifted) &&
                lifted.get_theme_node().lookup_color('-widget-surfaceContainer', true)[1].alpha === 255 && dragged.opacity === 0,
            {dragging: !!desktop._drag, lifted: !!lifted, opacity: dragged.opacity});
            if (visual)
                await shot('widget-glass-dragged', desktop._layer, 0);
        } finally {
            button(Clutter.ButtonState.RELEASED);
        }
        await poll(() => !desktop._drag && !dragged._draggable._animationInProgress, 4000, 20);
        await wait(800);
        const dropped = desktop._actors.get(dragged.item);
        check('widget glass: the dropped widget is glass at its new place', place(dropped._displayCell) !== before && dropped.opacity === 255 &&
            plates().has(dropped) && !(await painted()).length, {before, after: place(dropped._displayCell), plate: plates().has(dropped)});
        await shot('widget-glass-dropped', desktop._layer, 0);
        await move(previousX, previousY);

        const captured = glassStats.wallpapers;
        for (let i = 0; i < 10; i++) {
            Main.uiGroup.queue_redraw();
            await wait(60);
        }
        check('widget glass: redraws reuse the picture', glassStats.wallpapers === captured);

        const drawn = glassStats.draws;
        Main.overview.show();
        const cloned = await poll(() => desktop._overviewClone && !desktop._layer.visible && glassStats.draws >= drawn + cards().length, 2000, 5);
        await shot('widget-glass-overview', desktop._layer, 0);
        await poll(() => !Main.overview.animationInProgress, 5000, 50);
        Main.overview.hide();
        await poll(() => !Main.overview.visible, 5000, 50);
        check('widget glass: cards keep their glass in the copy that fades with the overview', cloned);

        const renderer = glassFor(desktop._widgetGlass._wallpaper)._renderer;
        renderer.colorsAllowed = () => false;
        glassFor(desktop._widgetGlass._wallpaper).redraw();
        const solid = await poll(() => cards().every(actor => !glassFor(plates().get(actor))._sources[0].filled), 2000, 50);
        delete renderer.colorsAllowed;
        glassFor(desktop._widgetGlass._wallpaper).redraw();
        const back = await poll(() => cards().every(actor => glassFor(plates().get(actor))._sources[0].filled), 2000, 50);
        check('widget glass: solid cards on a screen glass cannot blend in', solid && back, {solid, back});

        settings.set_boolean('widget-glass-enabled', false);
        await wait(500);
        check('widget glass: the switch takes it all away', !plates().size && cards().every(bare) && cards().every(actor => ink(actor) > 0) &&
            !desktop._widgetGlass._wallpaper.get_children().length);
        await shot('widget-glass-off', desktop._layer, 0);
        settings.set_boolean('widget-glass-enabled', true);
        await poll(() => plates().size === cards().length, 3000, 50);
        settings.set_boolean('frosted-glass-enabled', false);
        await wait(800);
        check('widget glass: solid with Frosted glass off', !plates().size && cards().every(bare), {plates: plates().size});
    } finally {
        if (Main.overview.visible)
            Main.overview.hide();
        if (savedItems) {
            desktop._store.items = savedItems;
            desktop._render();
        }
        for (const [source, key, value] of saved) {
            if (value)
                source.set_value(key, value);
            else
                source.reset(key);
        }
        await restoreScale?.();
    }
}
