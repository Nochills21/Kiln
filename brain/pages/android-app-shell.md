---
id: android-app-shell
title: Android app is a Trusted Web Activity
category: concept
status: active
tags: [android, twa, pwa, build, signing]
created: "2026-11-28T14:52:40"
updated: "2026-11-28T14:52:42"
---

<!-- compiled_truth -->
<current best understanding — replace this with the real content>

## Timeline

- time: 2026-11-28T14:52:40
  kind: decision
  summary: "Created this page: Android app is a Trusted Web Activity"
  source: "android/, .github/workflows/android.yml, worker/applinks.js, docs/android.md"
  affects: [android-app-shell]

- time: 2026-11-28T14:52:42
  kind: decision
  summary: "The Android app wraps the deployed PWA as a Trusted Web Activity (androidbrowserhelper) rather than a WebView, because Google refuses OAuth inside a WebView (disallowed_useragent) and Kiln's only sign-in is Google. A TWA opens the site in the real browser engine, so sessions, the service worker and sign-in behave as on the web. The project is committed under android/; the build runs on GitHub runners because no development machine here has a JDK, Android SDK or Gradle, and the APK is published as the kiln-android-apk artifact. The AGP debug keystore is cached across runs so successive APKs share one certificate and install over each other; its SHA-256 is pinned in wrangler.jsonc as KILN_ANDROID_SHA256 and served at /.well-known/assetlinks.json, which 404s until a fingerprint is configured. Nothing has been installed on a phone yet: on-device verification and sign-in inside the TWA are unverified."
  source: "android/app/build.gradle, android/app/src/main/AndroidManifest.xml, worker/applinks.js, .github/workflows/android.yml"
  affects: [android-app-shell]
