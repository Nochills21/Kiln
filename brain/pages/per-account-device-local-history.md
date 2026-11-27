---
id: per-account-device-local-history
title: Chat history is per account and device-local
category: decision
status: active
tags: [storage, localstorage, accounts, privacy]
created: "2026-11-19T10:41:42"
updated: "2026-11-21T16:14:27"
---

<!-- compiled_truth -->
## What was decided

Kiln keeps chat history and model training data on the user's device. It never writes them to a Kiln database.

- Storage is namespaced by Google's stable `sub`: `kiln.v2:acct:<sub>`.
- Signed-out history is a separate `kiln.v2:guest` bucket.
- The pre-account `kiln.v1` key is read only as the guest fallback, then copied forward to `kiln.v2:guest` on first load. The old key remains untouched as a backup.
- **Clearing the guest bucket dismisses that legacy fallback.** Settings writes `kiln.v2:legacy-cleared`, removes `kiln.v2:guest`, and leaves `kiln.v1` on disk. A later guest load reads no bucket, does not fall back to `kiln.v1`, and does not migrate it; the studio starts from fresh seeded models. Clearing a signed-in account bucket does not set this marker.
- Buckets contain models, each model's active conversation, archived chats, and the active model id.
- **New chat archives the current conversation instead of deleting it.** The rail's Chat history section lists saved chats with title, model, message count and date. Clicking one makes it the active conversation and archives whatever was active, so moving between chats does not lose work.
- Deleting a model removes its active conversation and its saved chats.
- The signed-in account menu has **Clear local history**, with an inline confirmation before deleting. It removes only the current `kiln.v2:acct:<sub>` bucket and resets that account to fresh seeded models; other accounts, the guest bucket and the `kiln.v1` backup are untouched. It is not shown when signed out and is blocked while a reply is streaming.
- Settings' **Export** downloads the active account bucket plus that account's device memory; it does not include other accounts, the guest bucket or the legacy backup. Settings' **Clear** removes the active bucket through the same account-aware clear path.
- Signing in on a page load selects the account bucket; signing out flushes the account bucket, clears the debounce, and loads the guest bucket. Sign-out is blocked while a reply is streaming so a response cannot be written into the wrong bucket.
- Account identity in the key is `sub`, never email, so an email change does not split or merge history.
- Nothing syncs across devices or browsers. Clearing site data deletes all local history. There is no server-side recovery. The namespacing separates histories inside Kiln; it is not encryption.

`public/account-storage.js` owns key derivation, legacy fallback, the guest-clear marker and safe read/write/remove/clear. `public/app.js` selects the bucket during bootstrap after `/api/auth/me` resolves, falls back to guest if the auth check fails or times out, maintains `state.history`, renders the saved-chat list, and owns the account menu's clear-history confirmation. `public/site.js` owns Settings export and clear. `public/index.html` and `public/styles.css` provide the rail section; it becomes a horizontal, empty-hidden strip on narrow screens.

## Alternatives considered

- **Store history in D1 or KV** — rejected: the request explicitly says device-only, and no database binding exists. It would also change the privacy contract.
- **One shared localStorage bucket for all accounts** — rejected: two Google accounts on the same browser would see each other's chats.
- **Auto-migrate guest history into the first account that signs in** — rejected: it could leak signed-out history into a shared or temporary account. Guest history stays visible when signed out.
- **Delete the `kiln.v1` backup when the guest bucket is cleared** — rejected: the backup stays on disk as a recovery artifact. A separate dismissal marker prevents resurrection without destroying it.
- **IndexedDB** — not needed: the existing localStorage payload is small enough, and the app already had a proven persistence path.
- **Keep New chat as a destructive clear** — rejected: there would be nothing to render as history. Archiving preserves the previous chat and makes it restorable.
- **Clear every local bucket from the account menu** — rejected: the control must delete only the current account's data and leave other accounts, guest history and the legacy backup intact.

## Why

Per-account, device-local history keeps the privacy promise explicit and prevents account mixing without adding a server-side data store. Archiving on New chat makes that history visible and recoverable instead of silently replacing it. A confirmed per-account clear gives someone a way to remove one identity's local data without wiping another account or signed-out history. The guest-clear marker closes the one destructive-action loophole: a cleared guest must not regain old data by falling back to the legacy key.

## Blast radius

- `public/account-storage.js` — account key, guest fallback, legacy-clear marker, safe read/write/remove/clear.
- `public/site.js` — Settings export and clear actions.
- `public/app.js` — bootstrap account selection, legacy migration, sign-out bucket switch, saved-chat archive/restore, storage metadata, clear-history confirmation.
- `public/index.html` — rail history section and "on this device" label.
- `public/styles.css` — desktop and narrow-screen history layouts; account confirmation styles.
- `tests/account-storage.test.mjs` — isolation, legacy fallback and dismissal, corrupt/blocked storage, single-bucket removal.
- `tests/memory-page-browser.test.mjs` — real-page export, account clear and cleared-guest reload checks.
- `docs/auth.md` — storage behavior and limitations.


## Timeline

- time: 2026-11-19T10:41:42
  kind: decision
  summary: "Created this page: Chat history is per account and device-local"
  source: "conversation: add chat history per account stored on the user device"
  affects: [per-account-device-local-history]

- time: 2026-11-19T10:41:43
  kind: decision
  summary: "Chats and models are stored only in the browser, namespaced by Google account, with a separate guest bucket and a legacy fallback."
  source: "public/account-storage.js, public/app.js, docs/auth.md"
  affects: [per-account-device-local-history]

- time: 2026-11-19T10:41:43
  kind: evidence
  summary: "Verification: typecheck green; account-storage 5/5, auth 7/7, chat 19/19 focused; live app loaded the legacy guest history, showed four chips and an authenticated account button. The preview tab became unresponsive at the browser level after a reload, so account-bucket switching was not exercised live; key isolation is covered by tests."
  source: "npm run typecheck, node --test tests/account-storage.test.mjs tests/auth.test.mjs tests/chat-route.test.mjs, live probe"
  affects: [per-account-device-local-history]

- time: 2026-11-19T10:46:35
  kind: evidence
  summary: "Added a direct copy-forward test: account-storage is 6/6 and the full typecheck passes. Replaces the earlier 5/5 count."
  source: "node --test tests/account-storage.test.mjs, npm run typecheck"
  affects: [per-account-device-local-history]

- time: 2026-11-19T10:59:52
  kind: decision
  summary: "Chats and models stay on the device, namespaced by Google account, with a guest bucket, archived chats, and a legacy fallback."
  source: brain update-truth
  affects: [per-account-device-local-history]

- time: 2026-11-19T10:59:56
  kind: decision
  summary: "New chat now archives the active conversation into a saved-chats list in the rail; selecting a saved chat restores it and archives whatever was active."
  source: "public/app.js, public/index.html, public/styles.css"
  affects: [per-account-device-local-history]

- time: 2026-11-19T11:00:01
  kind: evidence
  summary: "Edge headless check: New chat produced one saved-chat item, the item survived a reload, and selecting it restored the transcript with zero page errors. Typecheck and focused tests are green."
  source: "Playwright channel=msedge against http://127.0.0.1:8788, npm run typecheck, node --test tests/account-storage.test.mjs tests/surface.test.mjs"
  affects: [per-account-device-local-history]

- time: 2026-11-19T11:04:07
  kind: note
  summary: "The rail's Chat history list also shows the active chat with an is-current marker; restoring a saved chat moves it from saved to current."
  source: "public/app.js, public/styles.css"
  affects: [per-account-device-local-history]

- time: 2026-11-19T12:43:02
  kind: decision
  summary: "Added a per-account Clear local history control with confirmation; it deletes only the signed-in account bucket and leaves guest and other accounts untouched."
  source: "public/app.js, public/account-storage.js, tests/account-storage.test.mjs"
  affects: [per-account-device-local-history]

- time: 2026-11-19T12:44:06
  kind: evidence
  summary: "Verified Clear local history in a real browser with a faked signed-in account: confirmation withheld deletion, cancel preserved the bucket, confirm reset only the current account, and the other account, guest and legacy keys stayed unchanged. Typecheck and the 157-test suite pass."
  source: "Playwright browser check against localhost:8788, npm run typecheck, npm test"
  affects: [per-account-device-local-history]

- time: 2026-11-21T16:14:21
  kind: decision
  summary: Clearing the guest bucket records a dismissal marker so legacy kiln.v1 data cannot be restored by a later load.
  source: "public/account-storage.js, public/site.js, tests/account-storage.test.mjs, tests/memory-page-browser.test.mjs"
  affects: [per-account-device-local-history]

- time: 2026-11-21T16:14:27
  kind: evidence
  summary: "Browser checks pass: Settings exports only the active account bucket, clears it, and a cleared guest reload does not restore legacy kiln.v1 (marker remains, backup stays). Account-storage 8/8, page browser 5/5; full suite 262/264 with only the two known lesson-length failures."
  source: "node --test tests/account-storage.test.mjs; node --test tests/memory-page-browser.test.mjs; node --test tests; npm run typecheck"
  affects: [per-account-device-local-history]
