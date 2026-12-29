# 134 — Magic Lamp minimize

**Rev 3 (user, 2026-12-28): a window close to the taskbar no longer turns into a flat, wide strip.** User: "when a window is close to the
app and you're minimizing it, the app really stretches out which is not ideal. macOS handles this differently".
- Cause: the far edge moved toward the line while the near edge already waited there, so the whole window was squashed into what was left,
  at almost its full width.
- Every window now keeps at least its own height and slides past the line, where it is cut off. It still stretches first when it has to
  reach the line. The slide ends 64 px past the line, so the shadow goes in too.
- A window whose `span` is under half its width also narrows as a whole during the pinch (`narrow`), more the less room it has.
- Unchanged: the 400 ms, the curves, the neck, Shrink and GNOME.

**Rev 2 (user, 2026-12-16): GNOME's own animation is a third choice.** User: "for the minimize and maximize animation, allow changing it to
stock GNOME as well".
- `minimize-effect` gets the value `gnome`, shown last in the list as "GNOME". The default stays `magic-lamp`.
- Minimize calls `Main.wm._minimizeWindow()` after the icon geometry refresh, so GNOME's effect flies to the right taskbar icon. Restore is stock, as with Shrink.
  Length, curve and fade are GNOME's; Andromeda installs no transition of its own. The icon's dip keeps Shrink's timing.
- Hidden player windows still complete at once. With no icon geometry the window goes to the monitor's corner, and a fullscreen
  window fades in place, as in stock GNOME.
- Maximize and unmaximize need no setting: Andromeda never replaced them, so they are GNOME's with every choice.
- What's New for the next version: title "GNOME's minimize animation is back as a choice", subtitle "Choose GNOME in Settings > Home screen >
  Minimize effect to minimize and restore windows the way GNOME does", icon `andromeda-minimize-symbolic`.

**Rev 1 (user, 2026-12-16): Magic Lamp is the default.** Only the default of `minimize-effect` changes; Shrink stays as the other
choice, and both effects are as before. Anyone who never picked an effect gets Magic Lamp with the update; a saved choice is kept.
The `taskbar` probe step measures Shrink, so it sets `shrink` itself. What's New for the next version: title "Magic Lamp is the default",
subtitle "Windows now pour into their taskbar icon when you minimize them. To go back, choose Shrink in Settings > Home screen > Minimize
effect", icon `andromeda-minimize-symbolic`.

User (2026-12-15): asked to imagine a Magic Lamp minimize, then chose "plain lamp", "400ms is good", "googlebook default, option in
settings", and "Shrink and behind the bar".

Mockup: https://claude.ai/artifact/KFgeos2bho7BxrLq7CPzKF (Style: Magic Lamp, Lands: Behind the bar). Its numbers are the ones below,
with one change: the narrow end stops at the screen edge, not at the icon's center, so a hidden taskbar needs no special case.

Today's effect (spec 10 Rev 8 and 9) is named **Shrink** (the default until Rev 1). It must not change in any way: with Shrink selected,
no new signal handler, effect or block on a stock handler exists. Don't write "Googlebook" in the UI.

## The setting
- Key `minimize-effect`, type `s`, choices `shrink`, `magic-lamp` (default since Rev 1) and `gnome` (Rev 2). Summary "Minimize effect".
- Row in **Home screen > Windows**, after Window buttons, with `_choice()`: title "Minimize effect", subtitle "How windows move to
  the taskbar", choices "Shrink", "Magic Lamp", "GNOME".
- `lib/settingsIndex.js`: id `minimize-effect`, `kind: 'choice'`, same texts; keywords `animation`, `genie`, `lamp`, `window`, `motion`, `gnome`, `restore`.
- A change applies to the next minimize or restore. An animation that is running finishes with the effect it started with.

## Which effect runs
The Compiz Magic Lamp extension is blocked and the hand-off to it removed (spec 77 Rev 5d, branch 45-session, v45), so it has no row here. Build this on top
of that change, not before it.

Checked in this order, when the signal arrives. The first match wins.

| Case | Minimize | Restore |
|---|---|---|
| Hidden player window | As today | As today |
| Animations off, or reduced motion | Stock | Stock |
| `_shouldAnimateActor()` says no (overview open, desk swipe) | Completes at once | Completes at once |
| `shrink` | As today | **Stock.** The restore effect scrapped on 2026-12-09 (spec 132) stays scrapped |
| `gnome` (Rev 2) | Stock, to the refreshed icon | Stock |
| `magic-lamp`, no icon geometry | The 200 ms fade from spec 10 Rev 8 | Stock |
| `magic-lamp`, window too close to the edge (span < 1, below) | Shrink | Stock |
| `magic-lamp` | Magic Lamp | Magic Lamp in reverse |

Floating, maximized and fullscreen windows, dialogs and modal dialogs are treated alike. A dialog that Mutter hides because its parent minimized gets no
signal, so it disappears at once, as with Shrink and in stock GNOME.

## Geometry (`lib/lampSheet.js`, pure, no GI imports)
Everything is in stage coordinates. The math uses one axis toward the bar ("along") and one across it.

| Taskbar | along | `far` | `near` | `line` | across |
|---|---|---|---|---|---|
| Bottom | y | frame top | frame bottom | monitor bottom | x |
| Left | x | frame right | frame left | monitor left | y |
| Right | x | frame left | frame right | monitor right | y |

- The monitor and edge are those of the bar `_refreshIconGeometry()` picked; let it return that bar.
- `lo`, `hi`: the frame's two sides on the across axis. `center`: the icon geometry's center on that axis.
- `neck` = 0.75 × the icon geometry's size on that axis (36 for a 48 px icon). A fraction, so it needs no `scale_factor`.
- `d` = sign of `near − far`. `span` = `(line − far) · d`.

At progress `t` (0 = window at rest, 1 = in the icon), for a point at `u` (0 at `lo`, 1 at `hi`) and `v` (0 at `far`, 1 at `near`):

```
a = PINCH(clamp(t / 0.55))              PINCH = cubic-bezier(0.35, 0, 0.25, 1)
b = SLIDE(clamp((t − 0.18) / 0.82))     SLIDE = cubic-bezier(0.5, 0, 0.85, 0.55)
F = far + d · (span + 64) · b
N = F + d · mix(height, max(height, span), a)       height = (near − far) · d
along  = v < 0 ? F + v · (N − F) : mix(F, N, v)      never past limit
p = clamp((along − far) / (line − far))
narrow = a · max(0, 1 − span / (0.5 · (hi − lo)))
q = mix(narrow, 1, a · p² / (p² + (1 − p)²))
across = mix(mix(lo, center − neck/2, q), mix(hi, center + neck/2, q), u)
```

- `limit` is `line`. For a point that starts past `line` (a window dragged partly off the screen) it is `mix(its resting position, line, a)`,
  so the window is untouched at `t = 0` and is pulled back in during the pinch.
- `u` and `v` go a little outside 0..1 for the client-side shadow, so the shadow bends with the window. Convert through the
  frame and buffer rects like Shrink does; the path is for the visible frame.
- Full opacity throughout. At `t = 0` the result is the untouched window; at `t = 1` it has no height.
- No rounding during the motion.

**Test vectors** (± 0.05), as (across, along) at (u, v) = (0,0) (1,0) (0,1) (1,1) (0.5,0.5):

Bottom: frame 100,120 800×600; monitor bottom 960; `center` 768, `neck` 36.

| t | | | | | |
|---|---|---|---|---|---|
| 0 | 100.00, 120.00 | 900.00, 120.00 | 100.00, 720.00 | 900.00, 720.00 | 500.00, 420.00 |
| 0.25 | 100.02, 124.89 | 900.00, 124.89 | 549.24, 892.05 | 821.21, 892.05 | 579.39, 508.47 |
| 0.5 | 113.72, 227.81 | 897.59, 227.81 | 746.59, 960.00 | 786.60, 960.00 | 697.17, 647.18 |
| 0.75 | 349.47, 490.52 | 856.25, 490.52 | 750.00, 960.00 | 786.00, 960.00 | 766.95, 910.52 |
| 1 | 750.00, 960.00 | 786.00, 960.00 | 750.00, 960.00 | 786.00, 960.00 | 768.00, 960.00 |

Left: frame 100,120 800×600; monitor left 0; `center` 400, `neck` 36 (here across is y and along is x).

| t | | | | | |
|---|---|---|---|---|---|
| 0.25 | 120.01, 894.79 | 719.99, 894.79 | 302.33, 25.14 | 509.83, 25.14 | 413.34, 459.96 |
| 0.5 | 125.47, 785.03 | 713.69, 785.03 | 380.63, 0.00 | 419.58, 0.00 | 405.29, 335.29 |
| 0.75 | 219.51, 504.89 | 605.29, 504.89 | 382.00, 0.00 | 418.00, 0.00 | 400.08, 54.89 |

## Drawing (`lib/lampEffect.js`)
- A `Clutter.ShaderEffect` on the window actor. For each pixel the shader looks up where in the window it came from, the inverse of `lampSheet`'s
  `row()`, and averages four samples, which smooths the edges. At `t = 0` it copies the window. The actor itself is never moved, scaled or faded.
- Clutter sizes the offscreen from the effects before it. A second effect, added first, sets the paint volume to everything the window crosses on its
  way, plus 64 px for the shadow. The offscreen then starts 2 px before that box and is 3 px larger. Call `actor.invalidate_paint_volume()` after adding
  and after removing them.
- Only uniforms change during the motion, so the window's own picture is redrawn only when the window changes. Set every uniform each time: a uniform
  that was never set keeps the value of another instance.
- **Not `Clutter.DeformEffect`:** it was the first choice and works on the monitor, but it always tests depth, and a screenshot's buffer never has its depth
  cleared. The window is missing there, or full of holes when the shader forces the depth.
- **Stacking:** nothing to do. Windows are below the taskbar, so the opaque bar covers the narrow end. Don't reparent or
  restack the window.
- Keep one idle effect object for reuse, so GPU textures aren't left to the garbage collector; a second window moving at the same time
  gets its own, dropped afterwards. Release the idle one on `disable()` and when the setting leaves `magic-lamp`.

## Running it (`features/taskbar.js`)
- **Time:** 400 ms for the full way, through the same `adjustAnimationTime(motionTime(…))` as Shrink. `t` is linear in time; the curves are in the
  geometry. Restore runs `t` from 1 to 0 in the same time.
- One actor-owned transition, started after one painted frame, with `disable_unredirect()` and `begin_work()` held only while it runs, as
  Shrink does. Share that code instead of copying it.
- **Minimize** keeps `Main.wm._minimizing` and ends through `Main.wm._minimizeWindowDone()`.
- **Restore:** while the setting is `magic-lamp`, find the first `unminimize` handler on `global.window_manager`, block it and connect ours. It calls
  `Main.wm._unminimizeWindow()` for every case it doesn't animate. Ours adds the actor to `Main.wm._unminimizing`, applies the effect at
  the start progress, then `actor.show()`, and ends through `Main.wm._unminimizeWindowDone()`. Unblock on `disable()` and when the setting changes back.
  If no stock handler is found, warn once and leave restore stock.
- **`lib/windowResize.js`** also listens to `unminimize` and calls `_unminimizeWindowDone()` at once when a minimized window is tiled from the
  overview. Our restore has to end cleanly then, whichever handler runs first: before installing the transition, check that the
  actor is still in `Main.wm._unminimizing`.
- **Turning back halfway:** Mutter kills the running effect, then emits the opposite signal synchronously. In the `kill-window-effects`
  handler store the actor's progress, and clear it in a `BEFORE_REDRAW` later. If the opposite signal arrives first, start from that progress;
  the time is 400 ms × the way that is left. Nothing is painted in between, so the window must not flash or jump. This applies only between lamp
  animations.
- Exactly one `finish()` for every way out: done, killed, actor destroyed, `disable()`, an exception. It removes the effect, releases the holds and completes the
  Shell effect once.

## The icon
- Minimize: the icon's dip and the change of its running line wait until the window has landed. In `TaskbarAppButton.sync()` a window whose lamp is still
  running toward the icon doesn't count as minimized yet; `finish()` queues the app sync. Shrink keeps today's timing.
- Restore: the icon's hop starts with the window, as today.
- A minimize turned back halfway: the state never changed, so the icon doesn't move. A restore turned back halfway: the icon hopped when the restore
  started, so it dips when the window lands.
- A hidden taskbar may slide in while the window pours, because the window no longer overlaps it. It stays above the window. No change.

## Checked on GNOME 51.1 (2026-12-15)
The `magicLamp` probe runs headless at 2560×1600, scales 1.667 and 2, with the taskbar at the bottom, left and right. It reads the monitor's framebuffer.
Both sides of the sheet are where `lampSheet` puts them, on the monitor and in a Shell screenshot, and the window is pixel-identical before and after.

`kill-window-effects` is also emitted before an ordinary minimize or restore, so stored progress must come from a lamp that was really running.

## Tests
- `tools/lamp-sheet-test.js`: the vectors above, right bar as the mirror of left, identity at `t = 0` including shadow points, no point past `limit`,
  a frame that starts partly past the screen edge, and `span < 1`.
- `tools/taskbar-minimize-test.js`: every row of "Which effect runs"; turning back in both directions; kill, destroy and `disable()` midway; the
  setting changed midway; `_unminimizeWindowDone()` called by someone else first. Holds and completions stay balanced. With `shrink`, the
  stock `unminimize` handler is never blocked.
- `tools/settings-index-test.js` and the strict schema dry run pass with the new key.
- Probe step `magicLamp` (`tools/probe/magicLamp.js`, added to `coverage.json` with the two new lib files) at 1, 1.667 and 2, taskbar bottom, left and right:
  - minimize and restore a floating and a maximized window: 400 ms ± one frame, the narrow end over the icon, frames match `lampSheet`;
  - the window after a restore is pixel-identical to before, once the effect is off;
  - turned back at about 50% in both directions, with no jump larger than one frame's motion;
  - two windows at once; taskbar hidden; compact size; window titles on;
  - the icon dips after landing, not before;
  - captures come from the monitor's framebuffer, and one Shell screenshot per case shows the same sheet;
  - no CRITICAL, `effect_completed`, `enable_unredirect` or `end_work` message in the log.
- The existing minimize probe keeps passing with `shrink`, which it sets itself since Rev 1.

## Owed after the merge (user, after a logout)
Look at the lamp on the laptop at 1.667 and on the desktop monitor: smoothness with a maximized browser playing video, and whether 400 ms still
feels right on a real window. Make one screen recording of it.

## Not in this spec
- The ripple, a landing on top of the icon, and settings for the length or bend.
- Any change to Shrink, or a restore effect for it.
- GNOME 50: Andromeda is GNOME 51 and later only (spec 124, v45).
