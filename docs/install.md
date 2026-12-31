# Installing and removing Andromeda

The short version is in the [README](../README.md#install). This page has the details.

**Contents:** [Requirements](#requirements) · [Install](#install) · [From a checkout](#from-a-checkout) ·
[Phone Link and Swoop Share](#phone-link-and-swoop-share) · [Uninstall](#uninstall)

## Requirements

| | |
|---|---|
| **GNOME Shell** | 51 or later. This release lists GNOME 51 in its extension metadata. |
| **Login manager** | GDM. Andromeda turns itself off under another login manager. |
| **Distribution** | Fedora 45 is fully supported and the most tested. Ubuntu 26.10, CachyOS, Arch and Fedora Silverblue also work. Setup tells you what isn't available. |
| **Language** | Tested in English (US). Andromeda's own text is English only. Right-to-left languages such as Arabic, Hebrew and Persian are supported and mirror the layout. See the [FAQ](../FAQ.md#does-it-work-in-my-language). |
| **Runtime packages** | `gjs`, `gtk4`, `libadwaita`, `python3`, `polkit`, `dconf`, and `webkitgtk6.0` for Glint's fallback window |
| **To build** | `meson` 1.3 or later, `glib2-devel`, `python3`, `gjs`, `cargo`, `rust`, `gcc`, `python3-cairo`, `python3-gobject`, `librsvg2`, `python3-numpy`, `python3-pillow` |

Glint works best with a Chromium-based browser installed as a system package or Flatpak, such as
Chromium, Google Chrome, Brave, Microsoft Edge or Vivaldi. Snap versions can't be used,
and neither can Firefox. On Ubuntu, setup can install Chromium from Flathub for Glint. Where
WebKit is available as a fallback, Glint uses a basic window that may have trouble with some sites.

## Install

Fedora 45 is fully supported and the most tested. Andromeda also works on Ubuntu 26.10, which ships
GNOME 51, and on CachyOS, Arch and Fedora Silverblue, but Fedora gets the most support. Ubuntu 26.04 LTS
ships GNOME 50 and is unsupported.

```sh
curl -fsSL https://raw.githubusercontent.com/kentallenduke/andromeda/stable/install.sh | bash
```

For source installs, the installer uses `dnf`, `pacman` or `apt-get` to install the build packages. On Fedora it also
tries to install OpenVINO for on-device vision, and on Ubuntu it tries to install Flatpak so setup can get Chromium for
Glint. It checks out the `stable` branch in
`~/.local/share/andromeda-source`, builds Andromeda and installs it to `/usr` with `sudo`.
The installer ends by asking you to log out and back in. After a first install, Andromeda's
setup walks you through the rest and offers a restart at the end.
Run the same command again to update. To undo it, see [Uninstall](#uninstall).

The optional boot animation is available on Fedora, Ubuntu 26.10 or later, and CachyOS with Plymouth installed.

On atomic Fedora systems such as Silverblue and Bazzite, the same command layers a matching release RPM and asks you to restart.
Atomic Fedora works too, but the boot animation is unavailable there.

### From a checkout

```sh
bash install.sh --check-version &&
sudo dnf install meson glib2-devel python3 gjs cargo rust gcc \
    python3-cairo python3-gobject librsvg2 python3-numpy python3-pillow &&
tools/vendor-connect.sh &&
meson setup build --prefix=/usr &&
sudo meson install -C build
```

After the version check passes, you can also install `python3-openvino` for on-device vision in Magic Pointer and Glint.

Log out and back in, because GNOME on Wayland can't load a new extension in place. Then enable
**Andromeda** in the Extensions app, or run:

```sh
gnome-extensions enable andromeda@kent
```

A first-run setup walks you through the main choices. Everything can be changed later in
Andromeda's preferences, opened from the Extensions app.

Andromeda sets a system default of minimize, maximize and close on window title bars.
Each account's own button layout takes precedence.

Andromeda Outline is the default wallpaper and appears in the wallpaper picker.

An RPM spec is in `packaging/andromeda.spec`.

## Phone Link and Swoop Share

With your permission, setup can open ufw for Phone Link (TCP `1716–1764`, UDP `1716`) and Swoop Share
(TCP `24860–24867` and `53317–53320`, UDP `53317`).

### Clipboard sync with your phone

Turn on **Sync clipboard** in Andromeda's settings, under **Devices** > **Phone Link**. In KDE Connect on your phone, open
this computer's plugin settings and check that **Clipboard sync** is on.

- **Computer to phone:** copy text here, then paste it on your phone.
- **Phone to computer:** copy text on your phone, then tap **Send clipboard** in KDE Connect. Android 10 and later don't
  let KDE Connect read what you copy in other apps, so this can't happen by itself.

Text only, up to 64 KB. Copies marked as passwords and sign-in codes copied with Andromeda aren't sent.

### Sign-in codes from your phone

On Android 15 or later, your phone hides sign-in codes from KDE Connect, so they show here as "Code hidden by your
phone". You can let KDE Connect, and so this computer, read them. You need a USB cable and `adb`, which is in the
`android-tools` package on Fedora and Arch and `adb` on Debian and Ubuntu.

1. On your phone, open **Settings** > **About phone** and tap **Build number** seven times to turn on Developer options.
   On some phones it's under **About phone** > **Version**.
2. In **Developer options**, turn on **USB debugging**. On OnePlus, Oppo and Realme phones, you may also need to turn on
   **Disable system optimisation** (**Disable permission monitoring** on older versions), near the end of the list.
3. Connect the phone to your computer and accept the prompt on the phone.
4. Run:

   ```sh
   adb shell appops set org.kde.kdeconnect_tp RECEIVE_SENSITIVE_NOTIFICATIONS allow
   ```

   If it fails with a `SecurityException` about `MANAGE_APP_OPS_MODES`, check the extra setting in step 2.
5. To check it, run the line below. It should print `RECEIVE_SENSITIVE_NOTIFICATIONS: allow`.

   ```sh
   adb shell appops get org.kde.kdeconnect_tp RECEIVE_SENSITIVE_NOTIFICATIONS
   ```
6. Turn off **USB debugging** and anything else you turned on in step 2. The permission should stay. If codes are hidden
   again later, for example after reinstalling KDE Connect, repeat these steps.

To hide the codes again, run the command in step 4 with `ignore` in place of `allow`.

To have new codes copied as they arrive, turn on **Copy codes automatically** in Andromeda Settings > Top Bar.

## Uninstall

```sh
curl -fsSL https://raw.githubusercontent.com/kentallenduke/andromeda/stable/install.sh | bash -s -- --uninstall
```

Run it in a terminal in your GNOME session. It does the same as **Uninstall** in Andromeda Settings > About: it
restores your GNOME settings, the login screen and the boot animation, deletes your Andromeda data and removes the
installed files. It asks for your password once. From a checkout, run `./install.sh --uninstall`.

If other accounts use Andromeda, choose **Keep for Them** to clean up just your account, or
**Remove for Everyone** to restore the login screen and boot animation and remove a direct install.
Use **Uninstall** in each account that wants its data and settings restored before removing the
system files. On a direct install with a manifest, **Uninstall** also removes the system files,
including the Andromeda OS sound theme. Setup packages stay installed, and the finish dialog
lists any packages setup recorded.

On atomic Fedora, follow **Uninstall** with `sudo rpm-ostree uninstall andromeda` and restart.
For the RPM package on regular Fedora, run `sudo dnf remove andromeda` after using **Uninstall**. For other packages,
use the package manager that installed them. If a Meson install has no manifest or automatic
cleanup fails, run `sudo ninja -C build uninstall` in the folder you installed from. The one-line install uses
`~/.local/share/andromeda-source/build` as its Meson build folder. After Ninja removes the
window button and wallpaper defaults, rebuild the system schema cache with
`sudo glib-compile-schemas /usr/share/glib-2.0/schemas`. Then remove
`/etc/firefox/policies/policies.json` if it only holds Andromeda Stash's entry. Also remove
`/usr/share/backgrounds/andromeda/andromeda-outline.xml` and the rest of
`/usr/share/gnome-shell/extensions/andromeda@kent` and `/usr/share/icons/Andromeda`.
The install scripts create these files.
If `/usr/lib/systemd/user/org.gnome.Shell@.service.d/50-andromeda-malloc.conf` starts with
`# Andromeda managed`, remove it too.

If you delete the installed files without using **Uninstall**, each account keeps its Andromeda
settings and files. RPM removal through DNF also restores the login screen and boot animation. Reinstalling
Andromeda brings back the **Uninstall** button.
