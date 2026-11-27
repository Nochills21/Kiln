---
id: local-loopback-mode
title: Direct loopback opens Kiln in local mode
category: decision
status: active
tags: [auth, local, security]
created: "2026-11-21T12:33:53"
updated: "2026-11-21T15:35:45"
---

<!-- compiled_truth -->
# Direct loopback opens Kiln without sign-in

Local development should not need a Google OAuth client. A direct request to `localhost`, `127.0.0.1` or `::1` now gets a synthetic local user and owner role, while every deployed request keeps the strict sign-in gate.

## Rules

- `accessUser()` returns a real session first, then a local guest for a direct loopback request.
- The local identity is `{ sub: "local", email: "local@localhost", name: "Local", local: true }`. Its chats and models use the `kiln.v2:acct:local` browser bucket.
- Local mode opens `/api/chat`, `/api/fix`, `/api/research/answer`, the app pages and owner resources without a Google session.
- The loopback decision uses the request URL, not the `Host` header. `https://kiln.test` with `Host: localhost` stays remote.
- A request carrying `cf-ray`, `cf-visitor`, `forwarded`, `x-forwarded-for` or `x-forwarded-host` is never local. Tunnels and reverse proxies cannot borrow local mode.
- A deployed host, LAN address, or forwarded request still gets `401 sign_in_required` from private APIs and is redirected from app pages.
- `KILN_LOCAL_OWNER` remains a separate elevation for a *signed-in* loopback account. Local mode does not depend on it.
- `/api/auth/me` reports the local user with `user.local: true` and `owner: true`; the client shows a **Local** account menu without a sign-out action.

## Limits

- Local mode is not authentication. It is a development convenience for the machine running the Worker.
- The local bucket is not encrypted and does not sync between browsers or devices.
- A reverse proxy that strips all forwarding headers and rewrites the URL to loopback could still appear local; do not expose a loopback dev server to an untrusted network.


## Timeline

- time: 2026-11-21T12:33:53
  kind: decision
  summary: "Direct loopback requests open a local owner without Google sign-in; forwarded and deployed requests still require a real session."
  source: "worker/auth.js, worker/index.js, public/app.js, tests/auth.test.mjs"
  affects: [signed-in-access-and-chat-learning, local-owner-opt-in, owner-only-training]

- time: 2026-11-21T15:35:45
  kind: decision
  summary: Normalized local loopback access through the Brain CLI.
  source: local-only access implementation
  affects: [local-loopback-mode]
