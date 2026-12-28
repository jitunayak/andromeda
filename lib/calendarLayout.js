import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';

const HEIGHT = 328;
// Three more event rows.
const MAX_HEIGHT = HEIGHT + 3 * 52;

// The sheet grows only for the event list. The other views and an open alert keep
// the height the Day view had, so the sheet doesn't jump under the pointer.
export const CalendarDetailsLayout = GObject.registerClass(
class CalendarDetailsLayout extends Clutter.BinLayout {
    setDay(day, events) {
        this._day = day;
        this._events = events;
        this._height = HEIGHT;
        this.layout_changed();
    }

    vfunc_get_preferred_height(_container, forWidth) {
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        if (this._events?.visible) {
            const natural = Math.ceil(this._day.get_preferred_height(forWidth)[1] / scale);
            this._height = Math.max(HEIGHT, Math.min(natural, MAX_HEIGHT));
        }
        return [HEIGHT * scale, (this._height ?? HEIGHT) * scale];
    }
});
