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

## Rev 2: the card row slides and scrolls (user, 2026-12-26)

With more windows than fit, the panel stops 16 from the screen's sides and the row scrolls behind it (spec 24 A). Until now the row jumped, and only keys, hover
and the two buttons moved it.

- **Slide:** a new scroll position is reached in 200 ms (300 ms for a scroll button's page), `STANDARD_DECELERATE`, from where the row is drawn at that moment. At once
  with reduced motion or animations off, before the popup shows, when its cards are rebuilt, and while the panel changes width.
- **Keyboard:** a slide started by a key begins at most one card step (184) from its end, so a held Tab never leaves the selected card behind and wrapping from the last
  window to the first doesn't fly past every card.
- **Wheel:** one notch moves one card step; down and right go to later windows. A notch during a slide adds to its end point. High-resolution wheels move by their fraction of a notch:
  Mutter sends every wheel movement as a smooth event marked emulated, plus a discrete one per half to full notch, so the smooth one counts and the discrete one is dropped.
- **Touchpad** (and other continuous sources): the row follows the fingers, 10 px per scroll unit as in `lib/smoothScroll.js`, along the axis that moved more. No fling.
- Scrolling works wherever the pointer is while the popup shows, and does nothing when all cards fit.
- **Selection:** wheel and touchpad don't move it by themselves. A card that comes under a pointer resting on the row is selected, as with hover; a scroll that brings no other card there, such as one
  past the end, keeps the selection. Selection by a card moving under the pointer never scrolls the row; only real pointer motion brings a partly hidden card into view, and not during a slide.
- The row isn't mirrored in right-to-left languages, so directions aren't either.

## Rev 3: the row fades at an edge with more cards (user picked mockup A, 2026-12-26)

- **Fade:** where the row goes on past the viewport, the cards fade to nothing over the viewport's last 56 px.
  Its strength follows the drawn place: none at the end of the list, full from 56 px away. No fade when all cards fit. The scroll buttons stay beside the row.
- **How:** the panel is opaque without frosted glass, so a gradient strip in the panel's color over each edge gives the same picture as fading the cards, and its opacity is the strength.
  No offscreen: one over the row would soften every preview at fractional scale and turn off their corner copy (spec 145 Rev 9). With frosted glass there is no color to fade to, so an
  alpha shader (`lib/edgeFade.js`) runs on the viewport, whose cards already use offscreen clips there. The choice is made when the popup opens, like the clips'.
- **Selection:** a card selected by the keyboard, or selected when the popup opens, stops with its ring clear of the fade, except at the ends of the list, where there is none.
  Real pointer motion brings a card only fully into the viewport, so it can sit partly in the fade: moving it further would slide the next card under the pointer and the row would run away.
- **Scroll buttons:** a page is the number of whole cards that fit between the two fades, so no window is only ever seen faded. The first page from either
  end is 56 px shorter where a full one would leave a card in the fade on both pages.

## Rev 4: Alt+` opens Quick Switch with one app's windows (user, 2026-12-26)

Alt+` and Super+` (`switch-group`, `switch-group-backward`) opened GNOME's own switcher. They now open Quick Switch with only the windows of one app.

- **App:** the focused window's app. With no focused window on this desk, the app of the most recent window in the list. Apps are told apart by `Shell.WindowTracker.get_window_app()`, as the card icons are.
- **Everything else is Alt+Tab's:** the desk switch and its choice, desk names, order, first selection, 150 ms delay, quick tap, motion, keys. Changing the choice applies the app rule again to the new list.
- **Keys in the popup:** the `switch-group` keys move through the cards shown, like Tab, and Tab does the same here. Whichever key opened the popup decides its windows until it closes.
- **One window:** its card shows alone, as with Alt+Tab.
- With the taskbar off, on the lock screen and after disable, GNOME's own switcher handles the keys again.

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
- Probe `quickSwitch` at every lane: all desks, current desk, desk names, keyboard, outside change, empty desk, one desk;
  Rev 2 with 18 cards: key slide, wrap, wheel, touchpad, button page, hover during a scroll, reduced motion.
  Rev 3: fade strength at both ends and mid-row, the selected card clear of the fade, paging, no effect when all cards fit.
  Rev 4: Alt+` with two windows of one app beside another app, both directions, both desk choices, no focused window.

## Known limits
- While the panel grows from one or two cards to more than fit (150 ms), the selected card's ring can pass through the left fade.
- If frosted glass turns on while the popup is open (Alt still held), the row's edge is cut off instead of faded until it opens again.
- Dragging the row with a finger on a touchscreen doesn't scroll it; the scroll buttons do.
- With Andromeda's desks off and GNOME's dynamic workspaces on, GNOME's spare empty workspace counts as a desk, so the switch shows.
- If an administrator locks the GNOME key, the switch shows the choice but can't change it.
