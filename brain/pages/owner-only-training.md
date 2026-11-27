---
id: owner-only-training
title: Owner-only training and corpus
category: decision
status: active
tags: [auth, training, security]
created: "2026-11-20T17:37:56"
updated: "2026-11-21T15:36:00"
---

<!-- compiled_truth -->
# Owner-only training and corpus

Kiln's trained corpus and its training controls belong to the operator, not to remote visitors.

## Rules

- Owner = a signed-in Google email listed in `KILN_OWNER_EMAILS`, a signed-in account that claimed the deployment, a signed-in loopback request when `KILN_LOCAL_OWNER` is enabled, or a direct loopback guest in [[local-loopback-mode]].
- `/api/knowledge` and `/api/memories` answer `403 {error:"forbidden"}` to non-owners; anonymous remote callers cannot reach them.
- `/api/chat` and `/api/fix` require sign-in away from direct loopback. Any signed-in account may send its own local persona; remote anonymous requests are refused with `401 sign_in_required`.
- `/api/auth/me` reports `owner: true|false`; direct loopback reports a local user with `user.local: true` and `owner: true`. Forwarded or edge requests do not.
- The client adds `body.is-guest` when `owner` is false. CSS hides `#trainBtn`, `#memoriesBtn`, `#addModelBtn`, `.model-list` and `.rail-top`; `openTraining`, `openInspector` and `openTeach` refuse with a toast.

## Consequences

- Training is client-local (models, instructions and examples live in localStorage), so hiding the controls is the enforcement for training itself; the server rules cover the corpus and the persona.
- Production needs Google OAuth and `KILN_OWNER_EMAILS` for an owner. Local development opens directly on loopback without OAuth; there is no remote guest bypass.
- Coverage: `tests/chat-route.test.mjs` (401s, 403s, signed owner, local mode) and `tests/auth.test.mjs` (allowlist, local guest, forwarding headers, signed-in local elevation).


## Timeline

- time: 2026-11-20T17:37:56
  kind: decision
  summary: "Created this page: Owner-only training and corpus"
  source: created via brain create-page
  affects: [owner-only-training]

- time: 2026-11-20T17:37:58
  kind: decision
  summary: "Training, memory inspection and the trained corpus are owner-only; a visitor's persona field is ignored."
  source: 2026-11-20 access hardening
  affects: [owner-only-training]

- time: 2026-11-20T17:46:20
  kind: reversal
  summary: "Personas are session-scoped, not owner-only: any signed-in account (or the local owner) may send a trained persona, and its chats feed that model. Anonymous callers still cannot."
  affects: [signed-in-access-and-chat-learning]

- time: 2026-11-20T17:49:17
  kind: decision
  summary: "/api/status keeps model metadata public but returns the personality payload only to the owner; no client reads it, so no fallback is needed."
  affects: [signed-in-access-and-chat-learning]

- time: 2026-11-20T18:29:18
  kind: decision
  summary: "Corpus provenance (teacher names and their pair split) is owner-only: /api/status strips model.teachers for visitors and chat metadata no longer carries it. Aggregate pairs/vocab and the offline-teacher credit stay public; full provenance lives in owner-only /api/knowledge."
  affects: [signed-in-access-and-chat-learning]

- time: 2026-11-21T15:00:07
  kind: decision
  summary: "Owner resources require sign-in; anonymous loopback is never owner or a persona path."
  source: "strict sign-in implementation, 2026-11-21"
  affects: [owner-only-training]

- time: 2026-11-21T15:00:07
  kind: reversal
  summary: "Owner-only surfaces now require a signed-in owner; anonymous loopback and guest requests are refused, and anonymous chat cannot send a persona."
  source: "worker/auth.js, worker/index.js, tests/chat-route.test.mjs"
  affects: [signed-in-access-and-chat-learning, owner-only-training]

- time: 2026-11-21T15:36:00
  kind: decision
  summary: "A direct loopback guest is an owner locally; anonymous remote requests are still refused."
  source: local-only access implementation
  affects: [owner-only-training]
