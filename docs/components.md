# Components

One codebase makes two editions. `tools/components.json` sorts every feature into the core, an addon, AI or
Andromeda's own services.

- **Andromeda ships every component.** Installed doesn't mean turned on: each feature keeps its own default setting.
- **The core edition ships only the core**, plus addons people choose. It never includes AI, not even as an addon.

| Folder | What's in it |
|---|---|
| `features/` | The core, and Andromeda's own services (updates, tips, settings) |
| `addons/<component>/` | One folder per addon or AI component |
| `lib/` | Shared helpers. Ones that only addons use are left out along with them |
| `lib/slots.js` | Where addons plug in. The only core file that names them |
| `lib/standIns.js` | What the core uses in place of a missing addon |

## How the core uses an addon

- **A feature that may be on or off:** `addonSlot(features, 'tiling')` returns it, or null.
- **Code the core uses directly:** `await addonModule('drawer-extras', NO_DRAWER_EXTRAS)` at the top of a file. If the
  addon is missing or broken, the core gets the stand-in. The addon must never import that file back, or startup hangs.
- **UI in the core's space:** the addon builds it when asked. See `createTaskbarButton` and
  `createNotificationSections` in `addons/phone-link/phone.js`.
- **Sign-out:** an addon's `releaseActions` closes its own popups and grabs.

## How an addon uses other code

It can use the core and `lib/`. To use another addon, list it under `needs`, or make it optional with `addonModule`.
A regular addon can't need AI.

## Tools

- `tools/check-components.py` (part of `tools/lint.sh`) enforces all of this.
- `tools/build-edition.py core <folder> [--with <component>]` builds an edition.

## Not split yet

Settings pages, first-run setup, `stylesheet.css` and the settings schema still cover every addon in both editions.
