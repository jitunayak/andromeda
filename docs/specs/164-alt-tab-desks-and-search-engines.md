# 164: Alt+Tab across desks, and more web search engines

User decision 2026-12-26: the feature freeze is lifted for these two (public issues #3 and #2). Approved mockup: version A (switch plus
desk names).

## A. Quick Switch shows all desks or the current desk

ChromeOS (`ash/wm/window_cycle`) puts an "All desks / Current desk" switch above the Alt+Tab windows. Andromeda does the same and keeps the choice
in GNOME's own key, `org.gnome.shell.app-switcher` `current-workspace-only` (GNOME Settings, Multitasking, App Switching). No Andromeda key or row.
GNOME's default is all desks, so Alt+Tab shows every desk unless the user chose otherwise. `org.gnome.shell.window-switcher` is ignored:
GNOME Settings doesn't show it, and one Alt+Tab can't follow two choices.

- **When:** the switch shows with more than one desk (`n_workspaces > 1`). With one desk nothing changes from before, arrow keys included.
- **Windows:** all desks = every window of `NORMAL_ALL_MRU` that isn't skip-taskbar; current desk = those located on the active workspace.
  The focused window (or its root ancestor) goes first if it is in the list: Mutter orders the global list by user time, which a desk switch doesn't update.
  It counts as focused only while it is on the active desk: Mutter leaves the focus on a window that was just moved away.
- **First selection:** forward selects the second window when the first one is the focused window, and the first window otherwise (empty desk,
  everything minimized), as ChromeOS does. Backward selects the last.
- **Changing the choice:** a click on the switch, or Left/Right while it has the keyboard, writes the key. The key's `changed` signal is the only path that rebuilds the
  list, so a change made elsewhere while the popup is open applies too. The new list starts from the forward selection rule. The switch's own
  actors stay; only the cards are rebuilt. The panel eases to its new width in 150 ms (`motionTime`, standard curve), at once with reduced motion or animations off.
- **Keyboard:** Up moves to the switch, Down back to the cards, Left/Right on the switch choose (no wrap). Tab, Shift+Tab and the binding return to the cards and
  move there. Enter, Space and letting go of Alt open the selected window from either place. With the switch showing, Down on the cards does nothing.
- **Desk names:** a card whose window is on another desk, and not on all desks, carries that desk's name (`deskName()`), at the top center.
- **No windows on this desk:** the switch stays above "No recent items".
- **Opening a window on another desk** goes to that desk (`Main.activateWindow`). The popup's fade finishes over the desk switch: `active-workspace-changed`
  closes at once only while the popup is open.

Look (logical px): switch centered at the top of the panel, 16 above the cards. Track: 3 padding, fully round, popup `tile`. Two equal segments, at least 116 wide and 34 high,
16 side padding, 14 px medium text from the labels' preferred size (Large Text grows them), fully round. Selected: `secondary` with `onSecondary`; hover on the other: ink at 8 %.
Keyboard focus: 3 px `secondary` ring, 2 px outside the track. Both labels keep their place when the choice changes. The panel is never narrower than the switch plus its insets.
Desk name: 12 from the card's top, at most 152 wide, ellipsized, 14 px medium, radius 12, padding 2/10/2/7, desk icon 14 before the text, solid `panel` fill with popup ink.
Static fallbacks as in spec 24 Rev 23's neutral palette.

Accessibility: the track is a group named "Windows to show"; segments are radio buttons with their checked state. Cards on another desk are named
`${title}, ${desk}`.

## B. Search engines

`drawer-search-engine` gains Bing, Brave Search, Ecosia and Startpage; the lists show Bing, Brave Search, DuckDuckGo, Ecosia, Google, Startpage. DuckDuckGo stays the default.

| key | search | suggestions |
|---|---|---|
| `bing` | `https://www.bing.com/search?q=` | `https://www.bing.com/osjson.aspx?query=` |
| `brave` | `https://search.brave.com/search?q=` | `https://search.brave.com/api/suggest?q=` |
| `ecosia` | `https://www.ecosia.org/search?q=` | `https://ac.ecosia.org/autocomplete?type=list&q=` |
| `startpage` | `https://www.startpage.com/do/search?q=` | `https://www.startpage.com/osuggestions?q=` |

All four answer in the OpenSearch format already read (checked live through libsoup, 2026-12-26). Bing answers 204 to a bare `Mozilla/5.0`, so it gets
`Mozilla/5.0 Firefox/140.0`; the others keep `Mozilla/5.0`. libsoup's session `user_agent` replaces a message's own header, so the session has none and every message
sets its own. No cookies, no cache, as before. Left out: Kagi (needs an account), Yahoo (Bing's results), Qwant.

## Checks
- `tools/web-suggestions-test.js`, `tools/settings-index-test.js`, `tools/dynamic-color-test.js`, `tools/quick-switch-windows-test.js`.
- Probe `quickSwitch` at every lane: all desks, current desk, desk names, keyboard, outside change, empty desk, one desk.

## Known limits
- With Andromeda's desks off and GNOME's dynamic workspaces on, GNOME's spare empty workspace counts as a desk, so the switch shows.
- If an administrator locks the GNOME key, the switch shows the choice but can't change it.
