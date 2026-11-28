# Desktop app

Kiln ships as a desktop application: the deployed Kiln in its own window, with
the installer handling shortcuts, uninstall, and updates of nothing but the
shell — the app itself is always the running site.

- Shell: Electron 31, project in [`desktop/`](../desktop)
- Window: `https://kiln.zaidthaersaadeh.workers.dev/app`
- Windows installer: `desktop/dist/Kiln-1.0.0-setup.exe` (NSIS, per-user)
- macOS: `dmg` + `zip`, `arm64` and `x64`, built on a macOS runner

## Why Electron and not Tauri

Tauri would produce a smaller binary, but it needs a Rust toolchain plus the MSVC
build tools before it can compile at all, and neither is installed on the
machines this project is developed on — an installer could not be produced here
today. Electron builds with Node alone, which is already required. The trade is
size (a ~75 MB installer against Tauri's ~10 MB) for a build anyone on the
project can run.

## What the shell does

- One window, one instance; launching again focuses the existing window.
- The user agent drops Electron's own token. Google refuses OAuth from a client
  it identifies as an embedded browser, and Google is Kiln's only sign-in.
- Links that leave Kiln's origin open in the system browser. The OAuth round trip
  through `accounts.google.com` stays in the window, because it has to come back.
- No preload API: the page cannot reach the filesystem, and `contextIsolation`,
  `sandbox` and `nodeIntegration: false` stay on.
- Sessions persist in the app's profile, so signing in once is enough and the
  service worker caches the shell between launches.

## Building

```bash
cd desktop
npm install          # downloads Electron itself
npm run start        # run from source
npm run smoke        # load the deployed app in a hidden window and print the result
npm run dist:win     # → dist/Kiln-<version>-setup.exe
npm run dist:mac     # → dist/Kiln-<version>-<arch>.dmg and .zip
```

On Windows without Developer Mode, `npm run dist:win` fails while electron-builder
unpacks its signing tools: the archive contains macOS symlinks and Windows will
not create them without elevation. `npm run dist:win:local` does the same build in
three steps that need no such tools — package unpacked, stamp icon and version
with `rcedit`, then wrap that directory in the NSIS installer. CI uses the plain
command, where the restriction does not apply.

The macOS build cannot run anywhere but macOS. `.github/workflows/desktop.yml`
builds it on a `macos-latest` runner and uploads the dmg and zip as artifacts.

## Signing

Neither build is code signed. Windows shows a SmartScreen "unknown publisher"
prompt and macOS refuses the app until it is allowed past Gatekeeper
(`xattr -dr com.apple.quarantine /Applications/Kiln.app`, or right-click → Open).
Eliminating those prompts needs an Authenticode certificate and an Apple
Developer ID; both are credentials, not code.

## Verified

- The installer builds here and on CI, and its product name, version and company
  are stamped into the packaged executable.
- The packaged app starts and loads the live site: `npm run smoke` and
  `dist/win-unpacked/Kiln.exe --smoke-test` both report the app URL, the page
  title, and a Chrome user agent with no `Electron/…` token.

## Not verified

- The installer has not been run to completion, so the Start-menu shortcut,
  uninstall entry and first launch after install are unproven.
- Google sign-in inside the desktop window has not been exercised. The user-agent
  work is aimed at it, but only a real sign-in proves it.
- No macOS build has been produced yet; the configuration is written but unbuilt.
