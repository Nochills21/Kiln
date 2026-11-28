# Android build

Kiln's Android app is a **Trusted Web Activity** (TWA): a small native shell that
opens the deployed Kiln in the real browser engine on the phone. It is the
installed web app, not a second copy of it — sessions, the service worker,
builds and published sites all behave as they do on the web.

A WebView wrapper was rejected: Google refuses OAuth in an embedded WebView
(`disallowed_useragent`), and Kiln's only sign-in is Google.

- Origin the app wraps: `https://kiln.zaidthaersaadeh.workers.dev/app`
- Package: `dev.zaidthaersaadeh.kiln`
- Project: [`android/`](../android)

## Getting the APK

The APK is built by `.github/workflows/android.yml` on GitHub's runners, because
this project's development machines have no JDK or Android SDK.

1. Open **Actions → Android APK → the latest run**.
2. Download the **`kiln-android-apk`** artifact (a zip containing
   `app-debug.apk`).
3. On the phone, open the extracted `app-debug.apk` and allow installing from
   that source when Android asks.

The workflow caches `~/.android/debug.keystore`, so every build is signed by the
same key and a new APK installs over the old one. Its SHA-256 is pinned in
`wrangler.jsonc` as `KILN_ANDROID_SHA256` and served at
`/.well-known/assetlinks.json`.

## Building it locally

Nothing on the current machines can build this yet: `java`, `gradle`, `adb` and
`ANDROID_HOME` are all absent. What is needed:

| Tool | Version | Why |
|---|---|---|
| JDK | 17 (Temurin) | AGP 8.5 requires JDK 17 |
| Android SDK command-line tools | latest | provides `sdkmanager`, platform-tools |
| SDK platform | `platforms;android-34` | `compileSdk 34` |
| SDK build tools | `build-tools;34.0.0` | packaging and signing |
| Gradle | 8.7+ | the project has no wrapper committed |

Windows, with the `winget` already on this machine:

```bash
winget install --id EclipseAdoptium.Temurin.17.JDK -e
winget install --id Google.AndroidStudio -e    # or cmdline-tools only, below
```

Command-line tools without Android Studio:

```bash
winget install --id Google.PlatformTools -e
# then download "Command line tools only" from developer.android.com/studio and
# unzip to %LOCALAPPDATA%\Android\Sdk\cmdline-tools\latest, so that
# sdkmanager lives at cmdline-tools\latest\bin\sdkmanager
sdkmanager --licenses
sdkmanager "platform-tools" "platforms;android-34" "build-tools;34.0.0"
```

macOS (`brew install --cask temurin@17` + the same `sdkmanager` steps) and
Linux (`apt install openjdk-17-jdk` + `sdkmanager`) are equivalent.

Then:

```bash
export ANDROID_HOME="$LOCALAPPDATA/Android/Sdk"     # macOS: ~/Library/Android/sdk
cd android
gradle assembleDebug            # → app/build/outputs/apk/debug/app-debug.apk
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

Bubblewrap (`npm i -g @bubblewrap/cli`) is the upstream generator for this
project. It is not needed to build: the project is committed. Its wizard
(`bubblewrap init`) is interactive and would download its own JDK and SDK.

## Signing for a build you keep

The debug key is fine for sideloading. For a build signed with your own key
(and for Play), create one and pass it through the environment:

```bash
keytool -genkeypair -v -keystore kiln-release.jks -alias kiln \
  -keyalg RSA -keysize 2048 -validity 10000
keytool -list -v -keystore kiln-release.jks -alias kiln | grep SHA256
```

```bash
export KILN_ANDROID_KEYSTORE="$PWD/kiln-release.jks"
export KILN_ANDROID_STORE_PASSWORD=…
export KILN_ANDROID_KEY_ALIAS=kiln
export KILN_ANDROID_KEY_PASSWORD=…
cd android && gradle assembleRelease
```

`*.jks` and `*.keystore` are gitignored. Put the new SHA-256 in the Worker's
`KILN_ANDROID_SHA256` (comma-separate several) and redeploy; the asset link is
then served from the Worker at `/.well-known/assetlinks.json`.

## What is verified and what is not

Verified: the APK builds on CI, is signed, and is published as an artifact; the
Worker serves the asset link and 404s when no fingerprint is configured; a test
locks the manifest to the deployed host and package.

Not verified: the APK has never been installed on a phone or run. Installation,
the asset-link verification on-device, and Google sign-in inside the TWA are
untested here.
