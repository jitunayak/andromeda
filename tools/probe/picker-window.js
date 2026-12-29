// Sample windows for the windowPicker probe step: a maximized page of text and smaller ones, one with a long title and one with none.
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk?version=4.0';

const app = new Gtk.Application({application_id: 'kent.andromeda.PickerProbe', flags: Gio.ApplicationFlags.NON_UNIQUE});
app.connect('activate', () => {
    const css = new Gtk.CssProvider();
    css.load_from_string('.page { background: #fff; color: #111; font-size: 22px; } .term { background: #17181d; color: #e6e6ea; }' +
        '.blue { background: #3a78c8; color: #fff; } .green { background: #cfe6c4; color: #111; }');
    Gtk.StyleContext.add_provider_for_display(app.get_active_window()?.get_display() ?? new Gtk.Window().get_display(), css, 800);
    for (const [title, name, width, height] of [['Trail guide', 'page', 1100, 700], ['Files', 'blue', 620, 400],
        ['Terminal with a long title that has to end in an ellipsis', 'term', 520, 340], ['Calculator', 'green', 300, 420], ['', 'blue', 320, 240]]) {
        const label = new Gtk.Label({label: `${title}: words that must not show through. `.repeat(name === 'page' ? 40 : 4),
            wrap: true, xalign: 0, yalign: 0, margin_start: 24, margin_end: 24, margin_top: 24});
        const window = new Gtk.ApplicationWindow({application: app, title, default_width: width, default_height: height, child: label});
        window.add_css_class(name);
        if (name === 'page')
            window.maximize();
        window.present();
    }
});
app.run([]);
