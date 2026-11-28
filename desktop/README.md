# DeepSeeker for macOS

A menu-bar app with one floating panel. Press **⌥Space** anywhere and the
composer appears over whatever you are doing; the answer stays on top while you
read it.

The interface is the same web app as the phone, opened in quick mode
(`?quick=1`): a compact panel with a new chat ready, the header kept for **Back**
and **Settings**, and the provider and New controls dropped because the composer
carries the model pill.

## Build

```sh
./build.sh
open build/DeepSeeker.app
```

`swiftc` compiles a single source file; the bundle is assembled by hand, so no
Xcode project is needed. The result is ad-hoc signed, which is enough for local
use.

## Setup (once)

The app's webview has its own storage, so it needs the sync token:

```sh
mkdir -p ~/.config/deepseeker
cp ~/Vibe/deepseeker-sync/.sync-token ~/.config/deepseeker/token
chmod 600 ~/.config/deepseeker/token
```

It is read at launch and injected into the page, so the panel opens on your
conversations instead of the setup screen.

## Signing identity (once)

macOS records microphone and location grants against the app's code signature.
An ad-hoc signature is pinned to the binary's cdhash, so every rebuild orphans
the grants and the prompts come back. `./setup-signing.sh` creates a
self-signed **DeepSeeker Dev** certificate in `~/.config/deepseeker-signing/`,
and `build.sh` signs with it; the designated requirement is then the bundle id
plus the certificate, which every rebuild satisfies. On a machine without that
identity `build.sh` falls back to ad-hoc signing and says so.

## Use

| Action | How |
| --- | --- |
| Open the panel | Click the **menu bar icon**, or press **⌃⌥S** |
| Conversation list | **←** in the panel header |
| Settings (model, provider, reasoning, tools) | **⚙** in the panel header, or **Settings…** in either menu |
| Back to the list | **Esc**, **←** in the header, or a three-finger swipe right |
| New conversation | **⌘N** |
| Search | **⌘K** — conversations on the list, or the current chat inside one |
| Move through the list | **↑** / **↓**, **Enter** to open |
| Close the panel | **⌘W** |
| Change the shortcut | Right-click the Dock or menu bar icon → **Shortcut** |
| Hide | **Esc**, the close button, or ⌥Space again |
| Move it | Drag the title bar at the top of the panel |
| Resize it | Drag any edge |

The panel floats above normal windows and follows you across Spaces, including
full-screen apps.

## Start at login

System Settings → General → **Login Items** → **+** → choose
`build/DeepSeeker.app`.

## Notes

- The app runs as a menu bar extra with **no Dock icon** (`LSUIElement`).
- It has a real **Edit menu**, so ⌘C / ⌘V / ⌘A work in the web view — without
  one, macOS routes no paste into text fields at all.
- Escape is handled by the page (back to the list), so it never hides the
  panel; ⌘W does that.
- It needs a network connection; there is no offline cache beyond what the web
  app's service worker provides.
- The shortcut is chosen from the menu bar icon's right-click menu and stored
  in `UserDefaults`. If the icon is hidden by a menu bar manager, set it
  directly:
  `defaults write me.rochak.deepseeker shortcutIndex 1` (0 = ⌃⌥S,
  1 = ⌃⌥D, 2 = ⌥⌘K, 3 = ⌃⌥⌘Space), then relaunch.
- Space-based shortcuts belong to macOS (⌥⌘Space opens Finder search), so the
  default avoids Space entirely.
