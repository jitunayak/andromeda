import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {acquireMediaController, releaseMediaController} from '../../features/media.js';
import {stable} from '../a11y.js';
import {retainGlanceSource, syncGlanceIcon} from '../glanceShell.js';
import {timeFormat, watchClock} from '../widgets/clock.js';
import {glanceLine} from './glanceLine.js';
import {overlayInk} from './photoMotion.js';

// Adwaita Sans, as a part of the font size. The ink of single digits differs: 9 is taller than 7.
const DESCENT = .2412;
const DIGIT = .7275;

class OverlayLabel {
    constructor(styleClass, yAlign, {attributes, opacity = 255} = {}) {
        this.actor = new Clutter.Actor({y_align: yAlign, opacity, layout_manager: new Clutter.BinLayout()});
        this._wide = new St.Label({style_class: styleClass, accessible_role: Atk.Role.REDUNDANT_OBJECT});
        this._tight = new St.Label({style_class: styleClass});
        for (const label of [this._wide, this._tight]) {
            label.clutter_text.single_line_mode = true;
            label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            if (attributes)
                label.clutter_text.set_attributes(attributes);
            this.actor.add_child(label);
        }
    }

    set text(text) {
        if (this._tight.text !== text) {
            this._tight.text = text;
            this._wide.text = text;
        }
    }

    metrics() {
        const label = this._tight;
        label.ensure_style();
        const text = label.clutter_text;
        return {baseline: text.get_layout().get_baseline() / Pango.SCALE / text.get_resource_scale(),
            height: label.get_preferred_height(-1)[1]};
    }

    setStyle(style, tight, wide) {
        this._tight.set_style(`${style} text-shadow: ${tight};`);
        this._wide.set_style(`${style} text-shadow: ${wide};`);
        const showWide = wide !== 'none';
        if (this._wide.visible !== showWide)
            this._wide.visible = showWide;
    }
}

export class SaverOverlay {
    constructor({width, height, settings, data}) {
        this._settings = settings;
        this._data = data;
        this._media = null;
        this._glanceLease = null;
        this._glanceIconName = '';
        this._twoRows = false;
        this._alignIdle = 0;
        this._scene = null;
        this._ink = 'normal';
        this._minute = null;
        this._offset = 15;
        this._width = width;
        this.actor = new Clutter.Actor({width, height, layout_manager: new Clutter.BinLayout()});

        const start = Clutter.ActorAlign.START, end = Clutter.ActorAlign.END, center = Clutter.ActorAlign.CENTER;
        this._info = stable(new St.BoxLayout({style_class: 'andromeda-screen-saver-info',
            x_expand: true, y_expand: true, x_align: start, y_align: end, text_direction: Clutter.TextDirection.LTR}));
        const attributes = new Pango.AttrList();
        attributes.insert(Pango.attr_font_features_new('tnum'));
        this._clock = new OverlayLabel('andromeda-screen-saver-clock', end, {attributes});
        this._column = stable(new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, y_align: end,
            text_direction: Clutter.TextDirection.LTR}));
        this._weather = stable(new St.BoxLayout({style_class: 'andromeda-screen-saver-weather', x_align: start, y_align: end,
            text_direction: Clutter.TextDirection.LTR}));
        this._weatherIcon = new St.Icon({y_align: center});
        this._temperature = new OverlayLabel('andromeda-screen-saver-temperature', center);
        this._weather.add_child(this._weatherIcon);
        this._weather.add_child(this._temperature.actor);

        this._glance = stable(new St.BoxLayout({x_align: start, text_direction: Clutter.TextDirection.LTR}));
        this._glanceIcon = new St.Icon({x_align: center, y_align: center});
        this._iconSlot = stable(new St.Bin({child: this._glanceIcon, y_align: center}));
        this._glanceTitle = new OverlayLabel('andromeda-screen-saver-glance-title', center);
        this._glanceStatus = new OverlayLabel('andromeda-screen-saver-glance-status', center,
            {opacity: Math.round(.82 * 255)});
        this._glance.add_child(this._iconSlot);
        this._glance.add_child(this._glanceTitle.actor);
        this._glance.add_child(this._glanceStatus.actor);
        this._column.add_child(this._weather);
        this._column.add_child(this._glance);
        this._info.add_child(this._clock.actor);
        this._info.add_child(this._column);

        this._song = stable(new St.BoxLayout({style_class: 'andromeda-screen-saver-song',
            x_expand: true, y_expand: true, x_align: end, y_align: start, text_direction: Clutter.TextDirection.LTR}));
        this._songIcon = new St.Icon({icon_name: 'audio-x-generic-symbolic', y_align: center});
        this._songText = new OverlayLabel('andromeda-screen-saver-song-text', center);
        this._song.add_child(this._songIcon);
        this._song.add_child(this._songText.actor);
        this.actor.add_child(this._info);
        this.actor.add_child(this._song);

        this._column.connectObject('notify::mapped', () => this._queueAlign(), this);
        for (const label of [this._clock, this._glanceTitle, this._glanceStatus]) {
            label._tight.clutter_text.connectObject('resource-scale-changed', () => this._queueAlign(),
                GObject.ConnectFlags.AFTER, this);
        }
        this._theme = St.ThemeContext.get_for_stage(global.stage);
        this._theme.connectObject('notify::scale-factor', () => this._layout(), this);
        this._interface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._interface.connectObject('changed::text-scaling-factor', () => this._layout(), this);
        settings.connectObject('changed::screen-saver-clock', () => this._syncInfo(),
            'changed::screen-saver-weather', () => this._syncInfo(),
            'changed::screen-saver-glance', () => this._syncInfo(),
            'changed::screen-saver-song', () => this._watchSong(), this);
        this._releaseClock = watchClock(this, () => this._syncClock());
        this._layout();
        this._syncClock();
        this._syncInfo();
        this._watchSong();
    }

    _layout() {
        const scale = this._theme.scale_factor;
        const cqw = this._width / scale / 100;
        const px = n => `${Math.round(n * cqw)}px`;
        // The clock's line keeps room for descenders, which digits don't have.
        const descent = 4.1 * DESCENT * this._interface.get_double('text-scaling-factor');
        this._info.set_style(`margin-left: ${px(3.4)}; margin-bottom: ${px(Math.max(0, 3.3 - descent))}; spacing: ${px(1.1)};`);
        this._weather.set_style(`spacing: ${px(.45)};`);
        this._glance.set_style(`spacing: ${px(.45)};`);
        this._singleRowY = Math.round((.3 - Math.min(3.3, descent)) * cqw * scale);
        this._song.set_style(`margin-right: ${px(3.2)}; margin-top: ${px(3)}; spacing: ${px(.6)};`);
        this._styleInk();
        this._positionRows();
        this._move();
    }

    _styleInk() {
        const cqw = this._width / this._theme.scale_factor / 100;
        const px = n => `${Math.round(n * cqw)}px`;
        const label = (size, color) => `font-size: ${(size * cqw * .75).toFixed(2)}pt; color: ${color};`;
        const drift = this._ink === 'drift';
        const infoColor = this._ink === 'clothesline-day' ? '#2a2530' : 'white';
        const songColor = this._ink === 'overlap-day' ? '#332a52' : infoColor;
        const rgb = drift ? '22, 10, 58' : '16, 22, 40';
        const shadow = (y, blur, alpha) => `0 ${px(y)} ${px(blur)} rgba(${rgb}, ${alpha})`;
        // Each label can paint one shadow. Use a tight halo for the glyphs and a wider one behind it.
        const clockTight = drift ? shadow(.12, .7, .85) : shadow(.08, .55, .75);
        const clockWide = drift ? shadow(0, 2.8, .65) : shadow(0, 1.8, .6);
        const smallTight = drift ? shadow(.08, .45, .95) : shadow(.08, .4, .75);
        const smallWide = drift ? shadow(0, 1.55, .8) : shadow(0, 1.6, .6);
        const ink = (color, halo) => color === 'white' ? halo : 'none';
        this._clock.setStyle(label(4.1, infoColor), ink(infoColor, clockTight), ink(infoColor, clockWide));
        const rowStyle = label(this._twoRows ? 1.4 : 1.5, infoColor);
        const tight = ink(infoColor, smallTight), wide = ink(infoColor, smallWide);
        this._temperature.setStyle(rowStyle, tight, wide);
        this._glanceTitle.setStyle(`${rowStyle} max-width: ${px(40)};`, tight, wide);
        this._glanceStatus.setStyle(`${rowStyle} max-width: ${px(34)};`, tight, wide);
        this._songText.setStyle(`${label(1.45, songColor)} max-width: ${px(88)};`,
            ink(songColor, smallTight), ink(songColor, smallWide));
        const iconInk = `color: ${infoColor}; icon-shadow: ${tight};`;
        const weatherSize = px(this._twoRows ? 1.7 : 1.95);
        this._weatherIcon.set_style(`icon-size: ${weatherSize}; ${iconInk}`);
        this._iconSlot.set_style(`width: ${weatherSize};`);
        this._glanceIcon.set_style(`icon-size: ${px(this._twoRows ? 1.45 : 1.55)}; ${iconInk}`);
        this._songIcon.set_style(`icon-size: ${px(1.7)}; color: ${songColor}; icon-shadow: ${ink(songColor, smallTight)};`);
    }

    setScene(id, hour) {
        this._scene = id;
        this.setHour(hour);
        this._syncInfo();
        this._watchSong();
    }

    setHour(hour) {
        const ink = overlayInk(this._scene, hour);
        if (ink !== this._ink) {
            this._ink = ink;
            this._styleInk();
        }
    }

    syncWeather() {
        const weather = this._data.weather;
        if (weather) {
            if (!this._weatherIcon.gicon?.equal(weather.icon))
                this._weatherIcon.gicon = weather.icon;
            this._temperature.text = weather.temperature;
        }
        this._syncInfo();
    }

    _releaseGlance() {
        if (this._glanceLease) {
            this._glanceLease.source.disconnectObject(this);
            this._glanceLease.release();
            this._glanceLease = null;
        }
    }

    _syncInfo() {
        const showInfo = !!this._scene && this._scene !== 'overlap';
        const showClock = showInfo && this._settings.get_boolean('screen-saver-clock');
        const showWeather = showInfo && !!this._data.weather && this._settings.get_boolean('screen-saver-weather');
        if (showInfo && this._settings.get_boolean('screen-saver-glance')) {
            if (!this._glanceLease) {
                this._glanceLease = retainGlanceSource(this._settings);
                this._glanceLease?.source.connectObject('changed', () => this._syncInfo(), this);
            }
        } else {
            this._releaseGlance();
        }

        const line = this._glanceLease && glanceLine(this._glanceLease.source.current);
        const title = line?.title || '', status = line?.status || '', icon = line?.icon || '';
        this._glanceTitle.text = title;
        this._glanceStatus.text = status;
        if (icon !== this._glanceIconName) {
            this._glanceIconName = icon;
            syncGlanceIcon(this._glanceIcon, icon);
        }
        const opacity = showClock ? 255 : 0;
        if (this._clock.actor.opacity !== opacity)
            this._clock.actor.opacity = opacity;
        for (const [actor, visible] of [[this._weather, showWeather], [this._glanceTitle.actor, !!title],
            [this._glanceStatus.actor, !!status], [this._glance, !!line], [this._column, showWeather || !!line],
            [this._info, showClock || showWeather || !!line]]) {
            if (actor.visible !== visible)
                actor.visible = visible;
        }
        const twoRows = showWeather && !!line;
        if (twoRows !== this._twoRows) {
            this._twoRows = twoRows;
            this._styleInk();
            this._positionRows();
        } else if (twoRows) {
            this._queueAlign();
        }
    }

    _positionRows() {
        // A single row keeps the original weather offset, including its optical correction.
        this._column.translation_y = 0;
        this._weather.translation_y = this._twoRows ? 0 : this._singleRowY;
        this._glance.translation_y = this._twoRows ? 0 : this._singleRowY;
        this._queueAlign();
    }

    _queueAlign() {
        if (!this._twoRows || !this._column.mapped || this._alignIdle)
            return;
        this._alignIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._alignIdle = 0;
            if (this._twoRows && this._column.mapped) {
                // The rows keep their natural heights. The lower text stands on the clock's
                // baseline and the upper text ends at the top of its digits; icons may reach past.
                const clock = this._clock.metrics();
                const upper = this._temperature.metrics();
                const weatherHeight = this._weather.get_preferred_height(-1)[1];
                const lower = (this._glanceStatus.actor.visible ? this._glanceStatus : this._glanceTitle).metrics();
                const rowHeight = this._glance.get_preferred_height(-1)[1];
                const baseline = (rowHeight - lower.height) / 2 + lower.baseline;
                this._column.translation_y = Math.round(rowHeight - baseline - (clock.height - clock.baseline));
                const upperBaseline = (weatherHeight - upper.height) / 2 + upper.baseline;
                const digits = DIGIT * (4.1 - 1.4) * this._width / 100 * this._interface.get_double('text-scaling-factor');
                this._weather.translation_y = Math.round(baseline + weatherHeight - upperBaseline - digits);
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _syncClock() {
        const now = GLib.DateTime.new_now_local();
        const time = now.format(timeFormat());
        this._clock.text = time;
        this._data.dateText = now.format('%A, %B %-d');
        const minute = Math.floor(now.to_unix() / 60);
        if (minute !== this._minute) {
            this._minute = minute;
            this._offset = (this._offset + 1) % 16;
            this._move();
        }
    }

    _move() {
        // Each minute moves one side of the overlay around an 8 px square.
        const step = this._offset * 2;
        const x = step < 8 ? step : step < 16 ? 8 : step < 24 ? 24 - step : 0;
        const y = step < 8 ? 0 : step < 16 ? step - 8 : step < 24 ? 8 : 32 - step;
        const scale = this._theme.scale_factor;
        this._info.translation_x = x * scale;
        this._info.translation_y = -y * scale;
        this._song.translation_x = -x * scale;
        this._song.translation_y = y * scale;
    }

    _watchSong() {
        const show = !!this._scene && this._settings.get_boolean('screen-saver-song');
        if (show && !this._media) {
            this._media = acquireMediaController();
            this._media.connectObject('changed', () => this._syncSong(), this);
        } else if (!show && this._media) {
            this._media.disconnectObject(this);
            this._media = null;
            releaseMediaController();
        }
        this._syncSong();
    }

    _syncSong() {
        const source = this._media;
        const player = source?.playing ? source.player : source?.players.find(item => item.status === 'Playing');
        const title = player?.trackTitle?.trim();
        if (this._song.visible !== !!title)
            this._song.visible = !!title;
        if (title) {
            const artist = player.trackArtists.join(', ');
            this._songText.text = artist ? `${title}, ${artist}` : title;
        }
    }

    freeze() {
        this._column.disconnectObject(this);
        for (const label of [this._clock, this._glanceTitle, this._glanceStatus])
            label._tight.clutter_text.disconnectObject(this);
        if (this._alignIdle) {
            GLib.source_remove(this._alignIdle);
            this._alignIdle = 0;
        }
        this._releaseGlance();
        this._theme.disconnectObject(this);
        this._interface.disconnectObject(this);
        this._settings.disconnectObject(this);
        this._releaseClock?.();
        this._releaseClock = null;
        if (this._media) {
            this._media.disconnectObject(this);
            releaseMediaController();
            this._media = null;
        }
    }

    destroy() {
        this.freeze();
        this.actor.destroy();
    }
}
