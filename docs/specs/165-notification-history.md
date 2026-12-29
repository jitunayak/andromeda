# 165. Notification history

User (2026-12-29): "is it feasible to have notification history", then "add a button at the bottom, potentially replacing
the settings. If you're replacing the settings, swap its position with mute notification". The user lifted the feature
freeze for this one. It replaces the rule in spec 39 P.6 that phone notification text is never stored, only while this is on.

Always loaded (`user`, `unlock-dialog`), because the footer button is always there. Key `notification-history-enabled`
(default false) controls recording. Row: Top Bar > Notifications > Notification history.

## Tray footer

History (`document-open-recent-symbolic`), Clear all, Do Not Disturb. Notification settings moves into the History panel's
footer. In an edition without this add-on the footer stays Do Not Disturb, Clear all, settings (spec 03).

## What is kept

- Notifications in the message tray from this computer and the phone: time, app, title (200 characters), body (500), which
  app to open, and for the phone its device id and Android's notification key. A phone entry has a web link only when the full
  text has exactly one and the kept text shows all of it. An entry saved without a link never gets one on a reload.
- **Only what arrives while recording gets in.** What is already in the tray when recording starts (turned on, signed in,
  Andromeda started) is matched to its saved entry, so updates still reach it, and is otherwise ignored until its text changes.
  It could have been cleared, left out, or posted while its app was turned off.
- **Locked:** nothing is recorded, whatever the lock screen shows. After unlocking, what is still there is recorded with the
  time it arrived or changed. What is gone by then is never recorded.
- Never: a notification with one or more sign-in codes (`hasCode`, spec 92, on the text with and without its markup), content
  the phone hid, pairing requests, window attention notices, apps whose notifications are off (also not what arrived
  meanwhile, once they are on again), and apps in `notification-history-excluded` (`a{ss}`, app key to name). One that becomes
  transient, or turns into a code, is removed.
- 7 days and at most 1000 entries. Expired entries are removed by a timer, after sleep, on opening, on loading, and before
  anything is added.
- New text gives an entry a new time. What the phone sends again after reconnecting isn't added twice. Notifications that arrive live are never merged, even when they look the same.

## Clear and Off

- `notification-history-since` (ms) is the time history was turned on or last cleared, 0 while off. The file carries the same
  number. **A file with another number is never read**, so Clear and Off hold when the file couldn't be written or deleted, when
  Andromeda stopped at that moment, and when history was turned off and on in Settings while Andromeda was off.
- Nothing is recorded or shown until the file has been read.
- Clear also drops updates that are still queued.

## File

- `andromeda/notification-history.json` in the user data folder, mode 0600, written 1 s after a change, with at most one save
  waiting. No entries, Clear, turning it off, resetting settings and Uninstall delete it; when it is off, so does every start.
  A failed write or delete is tried again after 1 minute, then less often, up to once an hour. Titles and bodies are never logged.
- A file that is damaged, too large, a link, or from another version is left alone. The panel says so, entries last until
  sign-out, and Clear history gives the file up. Links and apps in the file are checked again when it is read.
- Nothing is read, written or deleted through an `andromeda` folder that is a link.

## Panel

Takes the tray's place and width, up to 640 high, in Drop-in's sheet style with glass. Search field, days, apps within a
day, entries newest first, 100 at a time. A row opens its link or app as spec 39 T does, and one with a link says
"Opens <site>"; a row with nothing to open doesn't
react. The eye button beside an app leaves it out and removes its entries; Clear history empties the list. Both ask
once in place. Escape clears the search, then closes. While off, the panel explains it and offers **Turn on**.

## Known limits

- It starts when it is turned on and has only what reached this computer. Reply and other actions aren't in it.
- Code detection is a guess: an unusual code can be kept.
- Entries changed in the last second before a crash or sign-out can be lost.
- When the clock is set back by more than a day, entries from "the future" are removed.
- A phone that reconnects sends its notifications as new ones, so what was cleared, or arrived while its app was left out, is
  added then if it is still on the phone.
- What arrives in the moment the file is being read at the start, or is still waiting for the unlock at a restart, isn't recorded.
- History turned off and on with another tool than Settings while Andromeda is off keeps its entries.
- The phone's own placeholder for hidden content is recognized only in English. In other languages the sender and the
  placeholder are kept, never the hidden text.
- A phone app without a name and without a usual Android key is filed under Phone Link, and clicking its card dismisses it.
- A changed file could pair an app's name with another installed app. That needs access to your account's files.
- Checking the folder and using it are separate steps.
- A damaged file stays until Clear history, turning the feature off, or Uninstall.

## Checks

`gjs -m tools/notification-history-test.js`; probe step `notificationHistory` at scale 1, 1.667 and 2.
