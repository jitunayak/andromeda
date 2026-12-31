# 167. Back up and restore settings

User (2026-12-30): "Lets implement a backup and restore feature like what the person requested (i think it's a good idea)", about
public issue 13 (export and import all settings to a file). This lifts the feature freeze for it. No key.

Rev 2 (2026-12-30): the user said yes to having the home screen and widgets in backups too. Then, about what
was left out: Dark theme, Animations and window buttons "should be saved, also Time to Leave. but the rest shouldn't be backed up".

About > Backup, between Details and Developer: **Back up settings** (Back up…) and **Restore settings** (Restore…). Settings search
finds both by export and import too.

## The file

`andromeda-settings-YYYY-MM-DD.json`, saved where the user picks, readable only by them:
`{format: "andromeda-settings", version: 1, andromeda: <version>, settings: {<schema>: {<key>: <GVariant text>}},
desktop: {items, notes}}`. `desktop` is missing when the running desktop couldn't hand it over; restoring then keeps the current one.

- Only values the user changed, so everything else keeps following Andromeda's defaults.
- The keys Reset all settings covers (`RESET_KEYS`, so a new settings row is included by itself), plus `ARRANGED_KEYS`: app drawer
  order and folders, Quick Settings tiles, the desk button's menu, Focus and Keep display on choices, and how Files is set up.
- GNOME's own shortcuts that the Keyboard shortcuts page edits.
- **Left out on purpose** (`NOT_BACKED_UP`): Developer mode (it needs an administrator's password), agent access and grants, the model
  server and model name. A file from someone else can't turn these on. Restoring leaves them as they are.
- Time to leave with its starting address is in it, so the Back up row says the file can include that address.
- GNOME's Dark theme, Animations and window buttons. While a Dark theme schedule runs, light or dark is only the time of day: it isn't
  saved, and restoring such a file leaves it to the schedule. What Power Saver changed for now isn't saved either; the user's choice is.
- **Home screen** (`lib/desktopBackup.js`): widgets with their size, place and options, app icons, folders, pinned places, and where
  desktop files sit (not the files). Text typed into widgets is in it, and so are the notes that note widgets show, without pictures.
  Notes that aren't on the home screen stay out. Folders inside the home folder are saved as `~`, so they fit another user name.
  A running timer or stopwatch and a snooze stay out; the timer's length and the alarm stay in.
- Also not in it: Stash pins, other notes, clipboard history, desk names, pinned folders, custom shortcuts (they run
  commands), the update channel, this computer's name, system changes (Boot animation, the login screen rows), and add-ons such as Agents.

## Restoring

- The whole file is read and checked before anything is written. Not a backup, damaged or over 8 MiB, or from a newer format: a dialog
  says which, and nothing changes.
- Then a dialog says what will be replaced and what stays. Cancel is the default.
- The result is the backed up state: a covered setting that isn't in the file goes back to its default.
- A value this version doesn't know or that is out of range is skipped, its current value stays, and the toast counts them.
- Stock shortcuts are written before Andromeda's, so Super+V is free when the clipboard takes it (as in Reset all shortcuts). Dark theme
  comes after its schedule, so it doesn't count as an override of the old one.
- The home screen comes after the settings. The Shell owns `desktop.json` and keeps it in memory, so Settings never touches the file: it
  calls `ExportLayout` and `RestoreLayout` on the Desktop D-Bus object, and the Shell swaps the layout the way Clear home screen does.
  App launchers in the desktop folder follow: ones no longer on the home screen go to Trash, new ones are written.
- Files on the desktop are never removed. One the backup doesn't place gets a free cell; one that is gone is left out.
- No note is lost or overwritten. A note that still exists keeps its current text; a missing one comes back from the file.
- Only what the home screen can hold is taken: places must be local files, and anything else is counted as skipped.

## Known limits

- Widgets from other apps, and apps, show up once they are installed. A smaller screen rearranges what doesn't fit.
- After an update, the home screen is only included from the next sign-in; the toast says when it wasn't.

- The app order only keeps apps that are installed when it is restored; install apps first on a new computer.
- Dictation and other features that need a download still need it on the new computer.

Check: `gjs -m tools/settings-backup-test.js`, `PROBE_STEPS=desktopBackup`.
