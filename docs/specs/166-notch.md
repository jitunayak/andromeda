# 166. MacBook notch

User (2026-12-29): some people run Andromeda on a MacBook with a notch. "First determine if they're using a macbook. If so,
then we make the top bar adapt to the notch." The user lifted the feature freeze for this one. No setting and no key.

## When it applies

Asahi hides the notch by default: its display driver (`dcp.c`) subtracts the strip beside it from the mode, so the screen
reported to GNOME starts below the notch and nothing changes. With `show_notch=1` the full panel is reported and the notch
covers the middle of the top bar. GNOME gets no notch information.

`lib/notch.js` finds a notch when all of these hold, for each monitor:

- `/proc/device-tree/compatible` lists `apple,arm-platform`;
- the monitor is the built-in one;
- it isn't turned upside down, which only Mutter's `GetCurrentState` tells, so a turn by 180 degrees applies a moment later;
- its physical size is a full panel: 3024x1964 (Pro 14), 3456x2234 (Pro 16), 2560x1664 (Air 13), 2880x1864 (Air 15),
  or with the hole punch of the 2026 PROLED XDR models 3024x1986 (Pro 14) and 3472x2266 (Pro 16).

Any other machine stops at the first test, before anything about a monitor is looked up.

The strip is what the panel has beyond 16:10, as in Asahi's bootloader: 74 physical px on the Pros and 64 on the Airs. The width
isn't reported anywhere. Published macOS measurements are 11 to 12.8 % of the panel, so 13 % is kept clear.

**Hole punch (user, 2026-12-29: "Make sure this works with the hole punch as well").** The 2026 models get the same layout. Their
panels have 96 physical px beyond 16:10 in both sizes, from the sizes on Apple's spec pages. **That this strip holds the hole is an
assumption:** no source gives the menu bar's height on these models. The bar covers the whole strip. Asahi can't be installed on
them yet, so this changes nothing for anyone today. 8 % of the width is kept clear: the hole is reported to be smaller than an iPhone's Dynamic Island (21 mm, 7 %).

## Behavior

- The bar is at least as tall as the strip. Its row keeps its normal or compact height, centered; the margins above and below a
  button still belong to it, so a press at the screen edge works, also on a button inside an item (Stop in the desktop control
  pill, spec 147) and on one without a panel container (the login screen's accessibility button).
- The clock side ends 16 dp before the notch. Status items end 16 dp after it, and the rest go to the three dots (spec 55).
- Items other extensions add to the center go right after the notch, on the status side, and overflow leaves room for them. The bar
  is laid out once, right box last: Clutter skips a second allocation with the same box.
- The second top bar (spec 84) does the same when the laptop's screen isn't the primary one: a long event gives up its place, then
  its title (spec 121). RTL mirrors everything.
- Lock and login screens too.

## Limits

- **Not tried on a MacBook.** The width needs a photo from each model; a screenshot doesn't show the notch.
- Fullscreen windows use the whole panel, so the notch covers their top middle.
- **The hole punch is an estimate.** Nobody has published its size or position, Asahi can't be installed on that Mac yet, and nothing
  says its driver will treat the strip as it does on the other models. Replace the numbers once there is a photo or a measurement.
- A mode other than the panel's own size, or a screen on its side, isn't recognized.
- Physical layout mode with different scales on two displays (1 on the primary, 2 on the laptop) isn't recognized.
- The floating desktop control warning over a fullscreen window (spec 147) sits at the top middle, partly behind the notch.

## Tests

`gjs -m tools/notch-test.js`; probe steps `notch` and `notchGdm`, which fake the Mac (`ANDROMEDA_FAKE_NOTCH`) and skip unless the
screen has a panel's size: `MONITOR=3024x1964 PROBE_SCALE=1|1.6666667|2 PROBE_STEPS=notch`, also with `MONITOR2=2560x1664`,
`CLUTTER_TEXT_DIRECTION=rtl` and `SESSION_MODE=gdm PROBE_STEPS=notchGdm`.
