---
id: shared-learning
title: "Shared learned pairs are opt-in, moderated, and D1-backed"
category: decision
status: active
tags: [learning, d1, moderation, privacy]
created: "2026-11-21T10:02:25"
updated: "2026-11-21T15:01:34"
---

<!-- compiled_truth -->
# Shared learned pairs

A signed-in account may opt in to sharing the pairs its chats already learn. Shared pairs are a separate, moderated store, not a replacement for the device-local learned examples. Semantic vectors and corpus promotion are deliberately out of scope for this MVP.

## Data

D1 binding `DB` (`wrangler.jsonc`, database `kiln-shared-learning`) holds two tables from `worker/schema.sql`:

- `learning_opt_in` — one row per `user_sub`, `enabled` defaults to 0.
- `learned_pairs` — `prompt`, `answer`, `prompt_hash` UNIQUE, `status` in `pending`/`approved`/`rejected`, author email and timestamps.

`prompt_hash` dedupes the same question across accounts. `npm run dev` and `npm start` run `db:local` first via `predev`/`prestart`, so a fresh local checkout applies `worker/schema.sql` before Wrangler starts. `npm run db:local` remains the manual repair command; the local database lives under `.wrangler/state/v3/d1`.

## Write, list, withdraw

`POST /api/learn` requires a signed-in session, an explicit opt-in (`409 not_opted_in`), same origin, and a per-account cap of 40 shares/day. The server re-runs `redactSecrets` and `isSelfContained` from `public/learning.js`; the browser's copy is not trusted. Pairs land as `pending`. The response is `{ ok, status, id }`: a new pair returns its inserted id; a duplicate returns `status: "exists"` with the author's id, or `id: null` if the row belongs to another account.

`GET /api/learn` returns the caller's own pairs, newest first, as `id`, `prompt`, `answer`, `status`, and `created_at`. It is scoped to the session's `user_sub`, so another account's pairs never appear. Signed out is `401`; no D1 binding is `503`.

`DELETE /api/learn?id=<id>` lets the author withdraw their own pair, pending or approved, and lets the owner delete any pair. Another account gets `404`, so it cannot probe the queue. Both operations invalidate the isolate's retrieval cache.

Opt-in is toggled per account in the account menu (`GET /api/learning/me`, `POST /api/learning/opt-in`). A signed-in owner can read availability for the moderation UI; anonymous requests are refused.

## Retrieval

Approved pairs are read once per isolate-minute (max 500, newest first) and passed to `createReply({ shared })`. The engine scores them like corpus memories, without the persona boost, labels them `teacher: 'shared learning'`, and adds their prompt tokens to the matching vocabulary so a pair can answer wording the corpus never used. Their prompts are replaced with `[shared example]` in `why`, because `why` travels to every client.

## Moderation

`GET /api/learning/pending` and `POST /api/learning/moderate` are owner-only and require a signed-in owner. The Training panel renders the pending queue with Approve/Reject. Only an approved pair is retrievable.

## Constraints

- No D1 binding means the feature is unavailable (`503`), never a silent local fallback.
- If `DB` exists but the tables do not, learning routes return `503 shared_learning_not_initialized` with the `npm run db:local` instruction instead of throwing a 500.
- Before deploying, create the remote D1 database, apply `worker/schema.sql`, and replace the placeholder `database_id`.
- Rejected pairs are final for that prompt hash; new wording needs a new prompt.


## Timeline

- time: 2026-11-21T10:02:25
  kind: decision
  summary: "Created this page: Shared learned pairs are opt-in, moderated, and D1-backed"
  source: session 2026-11-21
  affects: [shared-learning]

- time: 2026-11-21T10:02:26
  kind: decision
  summary: D1 shared learning with per-account opt-in and owner moderation
  source: session 2026-11-21
  affects: [shared-learning]

- time: 2026-11-21T10:02:27
  kind: decision
  summary: "Built D1 storage, signed-in opt-in write path with server redaction, owner moderation API and Training queue, and approved-pair chat retrieval with hidden prompts"
  source: session 2026-11-21
  affects: [shared-learning]

- time: 2026-11-21T10:10:17
  kind: decision
  summary: "D1 shared learning MVP: /api/learn POST and DELETE, owner approval, shared-learning retrieval"
  source: session 2026-11-21
  affects: [shared-learning]

- time: 2026-11-21T10:10:19
  kind: decision
  summary: "MVP surface is POST/DELETE /api/learn, owner approval, and approved pairs retrieved as teacher shared learning; vectors and promotion deferred"
  source: session 2026-11-21
  affects: [shared-learning]

- time: 2026-11-21T10:23:57
  kind: decision
  summary: "POST /api/learn returns the inserted pair id (author id on a duplicate); GET /api/learn lists the caller's own pairs newest-first; share-then-delete round trip tested"
  source: session 2026-11-21
  affects: [shared-learning]

- time: 2026-11-21T11:08:15
  kind: decision
  summary: Rewrote compiled_truth to the new best understanding
  source: brain update-truth
  affects: [shared-learning]

- time: 2026-11-21T11:12:05
  kind: decision
  summary: Rewrote compiled_truth to the new best understanding
  source: brain update-truth
  affects: [shared-learning]

- time: 2026-11-21T15:00:07
  kind: reversal
  summary: "The moderation queue is reachable only by a signed-in owner; an unauthenticated local request can no longer read availability or moderate pairs."
  source: worker/index.js ownerRequest strict sign-in
  affects: [signed-in-access-and-chat-learning, shared-learning]

- time: 2026-11-21T15:01:34
  kind: decision
  summary: "Shared learning remains opt-in and moderated; moderation now requires a signed-in owner."
  source: "strict sign-in implementation, 2026-11-21"
  affects: [shared-learning]
