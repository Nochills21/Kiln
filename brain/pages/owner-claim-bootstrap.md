---
id: owner-claim-bootstrap
title: Owner bootstrap uses a token-gated claim
category: decision
status: active
tags: [auth, owner, setup]
created: "2026-11-20T18:12:06"
updated: "2026-11-29T13:42:28"
---

<!-- compiled_truth -->
# Owner bootstrap uses a token-gated claim

With Google configured and `KILN_OWNER_EMAILS` empty, a signed-in account was a member: Training and Memories vanished with no explanation.

## What shipped

- `/api/auth/me` reports `ownerConfigured` and `claimConfigured`, so the account menu can explain the state.
- The menu shows a plain banner: owner, member, or "no owner configured".
- `POST /api/auth/claim` accepts `{ token }` from a signed-in, same-origin caller. If `KILN_OWNER_CLAIM` is set (16+ chars) and the token matches in constant time, the Worker seals a 30-day `kiln_owner` cookie bound to that account's `sub`.
- Owner checks are allowlist, local door, then claim cookie. Anonymous callers never qualify.
- Precedence: auth not configured → 503; no session → 401; claim not configured → 503; wrong token → 403.

## Why not first-sign-in-wins

A public deployment would let whoever signs in first take ownership. The token makes the claim deliberate, and the sealed cookie keeps it off the URL and out of logs.

## Limits

- The claim lasts 30 days and is per-browser; the allowlist is the durable path.
- No database: the claim cannot survive `AUTH_SECRET` rotation.


## Timeline

- time: 2026-11-20T18:12:06
  kind: decision
  summary: "Created this page: Owner bootstrap uses a token-gated claim"
  source: created via brain create-page
  affects: [owner-claim-bootstrap]

- time: 2026-11-20T18:12:08
  kind: decision
  summary: "A signed-in operator with KILN_OWNER_CLAIM becomes owner through /api/auth/claim, which seals a 30-day account-bound cookie; first-sign-in-wins was rejected as unsafe."
  source: 2026-11-20 owner bootstrap
  affects: [owner-claim-bootstrap]

- time: 2026-11-29T13:42:28
  kind: decision
  summary: "docs/production.md §2 now documents the claim secret, the Settings → Owner access form and the share→approve→retrain loop it unblocks"
  source: "docs/production.md, 2026-11-29"
  affects: [owner-claim-bootstrap]
