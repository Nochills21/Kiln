---
id: signed-in-access-and-chat-learning
title: Signed-in access and chat learning
category: decision
status: active
tags: [auth, training, gate]
created: "2026-11-20T17:46:16"
updated: "2026-11-21T15:35:47"
---

<!-- compiled_truth -->
# Signed-in access and chat learning

The Kiln app at `/app` opens for a real signed-in account on a deployed host, or as a local guest on direct loopback. `/` remains the public marketing site, so a first visit never lands on a sign-in card.

## Access

- The shell starts locked (`body.locked` plus `#authGate`); `/api/auth/me` decides whether it opens. `/app` is the only public app shell.
- A direct loopback request gets a synthetic local user and owner role, so `npm run dev` needs no OAuth client. `accessUser()` returns the real session first, then the local guest.
- A deployed host still requires a Google session. If Google credentials are absent, the app stays locked and explains what is missing.
- `/api/chat`, `/api/fix`, and `/api/research/answer` return `401 sign_in_required` away from direct loopback, whether or not OAuth is configured.
- `/home`, `/dashboard`, `/settings`, `/memories`, and their direct `.html` paths redirect to `/app` for remote signed-out visitors; direct loopback opens them.
- Owner resources (`/api/knowledge`, `/api/memories`, learning moderation) require an owner. A local loopback guest is an owner locally; elsewhere it needs a signed-in owner. `KILN_LOCAL_OWNER` can elevate a signed-in loopback account, never replace sign-in.
- Signing out of a Google account re-locks a deployed app and returns a loopback app to local mode. State-changing APIs refuse a foreign `Origin` (403).
- `/api/auth/me` reports the account and owner role. A local loopback response carries `user.local: true`; a forwarded request does not.

## Learning rules

- A completed exchange is learned when the reply mode is not `unknown` or `behavior`, both sides are non-empty, and the prompt is self-contained: at least 3 words, no leading back-reference ("it", "that", "and", "now"…), and no pointer word in a prompt under 8 words.
- Secrets are redacted before storing (`sk-`, `ghp_`, `github_pat_`, `AIza`, `xox`, `AKIA`, JWTs, `Bearer`, PEM private keys).
- Learned pairs carry `learned: true`; dedupe by prompt, newest wins, cap 200. "Clear learned" removes only those and keeps hand-written examples.

## Limits

- Chats train the per-account, per-device model in localStorage, not the shared `model/` corpus. Growing the shared corpus is still `npm run teach:loop`.
- There is no server-side store, so learning does not cross devices or accounts.


## Timeline

- time: 2026-11-20T17:46:16
  kind: decision
  summary: "Created this page: Signed-in access and chat learning"
  source: created via brain create-page
  affects: [signed-in-access-and-chat-learning]

- time: 2026-11-20T17:46:18
  kind: decision
  summary: "Kiln opens behind a sign-in gate; chats train the per-account model, while the shared corpus is still grown by teach:loop."
  source: 2026-11-20 sign-in gate
  affects: [signed-in-access-and-chat-learning]

- time: 2026-11-20T18:04:59
  kind: decision
  summary: "Kiln opens behind a sign-in gate; useful, self-contained chats train the per-account model with secrets redacted, and learned pairs are visible and removable."
  source: 2026-11-20 autonomous pass
  affects: [signed-in-access-and-chat-learning]

- time: 2026-11-20T18:26:33
  kind: decision
  summary: "Learned pairs are redacted at learn time and again at the persona boundary, re-scrubbed on load, and can be forgotten one at a time; the Training panel now refreshes live while open."
  affects: [signed-in-access-and-chat-learning]

- time: 2026-11-20T18:52:42
  kind: decision
  summary: "Researched answers are learned without their [n] citation markers, and replies that answer an idea request render each list item as a one-click 'Tell me more about' follow-up; inline citation markers now link to their source."
  affects: [daylight-studio-ui]

- time: 2026-11-21T13:00:21
  kind: decision
  summary: "Updated access context: the marketing site owns / and the sign-in gate now lives only at /app; auth returns to /app."
  source: "worker/index.js, worker/auth.js, public/landing.html"
  affects: [signed-in-access-and-chat-learning]

- time: 2026-11-21T14:59:40
  kind: decision
  summary: "Strict sign-in gates the studio and its private APIs; guest and local-owner access are gone."
  source: "strict sign-in implementation, 2026-11-21"
  affects: [signed-in-access-and-chat-learning]

- time: 2026-11-21T14:59:40
  kind: reversal
  summary: "Replaced guest/local-owner access with a strict sign-in gate: /app only opens for a session, private APIs reject anonymous callers even without OAuth configured, and dashboard/settings/memory pages redirect to /app."
  source: "worker/index.js, worker/auth.js, public/app.js, tests/chat-route.test.mjs"
  affects: [signed-in-access-and-chat-learning, local-owner-opt-in, shared-learning, owner-only-training]

- time: 2026-11-21T15:30:00
  kind: decision
  summary: "Direct loopback now opens a local owner and app pages without sign-in; deployed, LAN and forwarded requests keep the strict gate."
  source: "local-only access implementation"
  affects: [signed-in-access-and-chat-learning, local-loopback-mode]

- time: 2026-11-21T15:35:47
  kind: decision
  summary: Local loopback access is the documented exception to the deployed sign-in gate.
  source: local-only access implementation
  affects: [signed-in-access-and-chat-learning]
