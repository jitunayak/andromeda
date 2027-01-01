# 169 Clipboard sync with the phone (user request 2026-12-31)

User: "for this beta going out, we should implement clipboard syncing too". This lifts the feature freeze for this
feature only. Spec 60 had dropped the clipboard on 2026-11-14 without a recorded reason.

**Settings > Devices > Phone Link > Sync clipboard** (`phone-clipboard-sync`), off by default because it sends what you
copy to another device.

## What it does
- **Computer to phone:** copied text goes to every paired phone or tablet that is connected at that moment. Nothing is
  queued for a phone that's away.
- **Phone to computer:** the phone's text goes on the clipboard. Android 10 and later stop KDE Connect from watching the
  clipboard, so the user taps **Send clipboard** in the app. (KDE Connect has a workaround that needs the `READ_LOGS`
  permission through `adb`. We don't document it.)
- Text only, 1 byte to 64 KiB of UTF-8. Blank text, files and pictures are left out. Copied spreadsheet cells also offer a
  picture; their text is sent.

## What stays on the computer
- Copies marked `x-kde-passwordManagerHint`, and any copy `isClipboardSecret` knows.
- Sign-in codes copied by the Copy chip or automatically (`isOwnCopy`), pasted text and restored clipboards
  (`isUnsharedClipboardOwner`). These rules also work while clipboard history is off.
- Everything while the session is locked, in both directions.
- Not covered: a password from an app that doesn't mark it, and a sign-in code the user selects and copies by hand.

## Text from the phone
The text goes in clipboard history like any other copy (Rev 3). `copyPhoneText` marks its owner, so it isn't sent back.

`kdeconnect.clipboard.connect`, the phone's clipboard from before it linked, is ignored, so connecting never replaces what
is on the computer's clipboard.

### Rev 2: a message when it arrives (user approved, 2026-12-31)
Issue #18: nothing on the computer showed that text had arrived, and people looked for it in clipboard history. The computer now
shows **Text from your phone copied** with the copy icon, the same on-screen message as **Code copied** (`showCopied`).
- It never contains or logs the text.
- It shows only when the text really went on the clipboard: not while sync is off or the session is locked, or for a phone that isn't
  connected.
- It doesn't show on a monitor in fullscreen.
- A new arrival replaces the message on screen, so they don't stack.

### Rev 3: in clipboard history (user approved, 2026-12-31)
History left the text out because KDE Connect's packet doesn't say whether it is sensitive. The user sends each item on purpose
and people looked for it there (issue #18), so it is now recorded like a copy made on the computer. The message stays.
- Refused text (sync off, locked, phone not connected) is never recorded.
- Known limit: a password sent from the phone shows as plain text in history until newer copies push it out or the user removes it.
- Choosing the item in history is a new copy on the computer, so it does go to connected phones.
- Known limit: choosing text in history within 2 s of Quick Insert restoring that same text doesn't send it (`isOwnCopy`).

## Phone service (connectd)
- `ClipboardSync` (`b`, read and write) on `org.gnome.Andromeda.Connect1`. It's stored as `clipboardSync` in `state.json`
  only while on: `State` refuses unknown fields, so an older service could not read the file otherwise.
- `kdeconnect.clipboard` is in the identity only while it's on, because the phone sends its clipboard as soon as it links to
  a computer that lists it. A change makes new links, which also cancels a file being sent over the phone link.
- `Device.SendClipboard(s)` and the `Device.ClipboardReceived(s)` signal. Only GNOME Shell can call or receive them.
- Clipboard text is never logged.
- With an older service the property is missing, and the switch does nothing.

## Checks
- `gjs -m tools/phone-clipboard-test.js`, `tools/phone-devices-test.js`, `cargo test` in `connect/`.
- `PROBE_STEPS=phoneClipboard,clipboardPasswords`: real clipboard in a nested shell with a stand-in phone, including a
  marked password from a GTK app and a locked session.
- `PROBE_STEPS=phoneCopiedMessage`: the message, light and dark, both text directions. `PROBE_MODE=shots` saves pictures.
- `tools/connect-test.sh`: the real service with the fake phone, both directions, on and off.
- OWED: a real phone, both directions.
