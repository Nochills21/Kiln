---
id: local-owner-opt-in
title: Local owner door is opt-in and edge-header aware
category: decision
status: active
tags: [auth, security, owner]
created: "2026-11-20T17:58:12"
updated: "2026-11-21T15:35:49"
---

<!-- compiled_truth -->
# Local owner elevation is signed-in only

The "machine running the Worker" rule now has two distinct paths: a local-only guest, and an optional elevation for a signed-in account.

## Rules

- A direct loopback request gets the local guest identity and owner role without sign-in. This is local mode; it is not a Google session.
- `KILN_LOCAL_OWNER` may elevate a *signed-in* request made on the machine running the Worker to the owner role. Unset means a signed-in loopback account is not owner.
- The request URL host must be loopback (`localhost`, `127.0.0.1`, `::1`). A spoofed `Host` header cannot change `request.url`.
- A request carrying `cf-ray`, `cf-visitor`, `forwarded`, or an `x-forwarded-*` header is never local, even when the URL is loopback. A tunnel or proxy forwarding `Host: localhost` keeps those headers.
- `cf-connecting-ip` is deliberately not a discriminator: Miniflare injects it (and `request.cf`) on local requests, which would close the local door in `wrangler dev`.
- Allowlisted emails (`KILN_OWNER_EMAILS`) work from anywhere and are checked first.

## Why

Local mode is a development convenience for the machine running the Worker. The forwarded-header guard keeps it from becoming a remote owner door; a deployed host still needs a real session. `KILN_LOCAL_OWNER` remains a separate role grant, not authentication.

## Operational note

`wrangler dev` reads `.dev.vars` at startup. Creating that file while the server runs does nothing; restart it.


## Timeline

- time: 2026-11-20T17:58:12
  kind: decision
  summary: "Created this page: Local owner door is opt-in and edge-header aware"
  source: created via brain create-page
  affects: [local-owner-opt-in]

- time: 2026-11-20T17:58:15
  kind: decision
  summary: "Loopback is owner only with KILN_LOCAL_OWNER=1, and a request carrying cf-ray or cf-visitor is never local, so a tunnel forwarding Host: localhost stays a visitor."
  source: 2026-11-20 tunnel hardening
  affects: [local-owner-opt-in]

- time: 2026-11-21T14:59:40
  kind: decision
  summary: Local owner elevation now only applies after sign-in and never grants app access.
  source: "strict sign-in implementation, 2026-11-21"
  affects: [local-owner-opt-in]

- time: 2026-11-21T14:59:40
  kind: reversal
  summary: "Local owner is now only an elevation for a signed-in loopback account; it is not a sign-in bypass or an app-access path."
  source: "worker/auth.js, worker/index.js, tests/auth.test.mjs"
  affects: [signed-in-access-and-chat-learning, local-owner-opt-in]

- time: 2026-11-21T15:30:00
  kind: decision
  summary: "Direct loopback is now local mode with a guest owner; KILN_LOCAL_OWNER still only elevates a signed-in loopback account."
  source: "local-only access implementation"
  affects: [local-owner-opt-in, local-loopback-mode]

- time: 2026-11-21T15:35:49
  kind: decision
  summary: "Local mode is a guest owner; KILN_LOCAL_OWNER remains signed-in-only elevation."
  source: local-only access implementation
  affects: [local-owner-opt-in]
