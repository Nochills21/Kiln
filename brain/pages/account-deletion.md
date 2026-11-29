---
id: account-deletion
title: Account deletion is self-serve and atomic
category: decision
status: active
created: "2026-11-28T19:18:17"
updated: "2026-11-29T12:59:55"
---

<!-- compiled_truth -->
## Route

`POST /api/account/delete` (`deleteAccount` in `worker/auth.js`), reached before
the `/api/` 404. It refuses a non-POST (405), a cross-origin `Origin` (403) and a
request without a real session (401 `sign_in_required`). The body must carry
`confirmEmail` equal to the session's email after trimming and lower-casing;
anything else is 400 `confirmation_mismatch` with every row untouched.

## What it removes

One D1 batch, which D1 runs as a transaction (a fallback runs the statements in
order when `batch` is absent): `DELETE` from `learned_pairs`, `learning_opt_in`
and `sites` for the session's `user_sub`, plus the `rate_limits` row
`share:<sub>`. Counts come back as `deleted.pairs/optIn/sites/shareLimits`.
After the batch succeeds it writes a `session_cutoffs` row for the email at
`Date.now() + 1` and clears `kiln_session`. The +1 is load-bearing: `sessionUser`
treats a cutoff as strictly newer than a session's issue time, so a session
minted in the same millisecond as the deletion still dies. A failed batch is 500
`delete_failed` and keeps the cookie, so the account can retry.

## What survives, and why

The cutoff row holds the email address and a timestamp. A stateless signed
cookie cannot be revoked by deleting a row, so this is the revocation mechanism;
`/privacy` names it and offers email removal. Network-keyed `rate_limits`
counters (chat, research) hold no account identifier and expire at UTC midnight.

## Browser side

`public/settings.html` has a "Delete account" row in the danger zone
(`data-delete-account`). `site.js` asks the reader to type the address in a
prompt, posts it, and only after a 200 clears the account's `localStorage`
bucket (`clearStoredState`) and device memories (`clearDeviceMemories`), then
navigates to `/`. Without a DB binding the route still ends the session and
reports `storage: false`.

## Evidence

`tests/account-deletion.test.mjs` (7): signed-out 401, cross-origin 403,
missing/wrong confirmation 400 with rows intact, a real OAuth-mocked session
deleting two pairs, one opt-in, one site and its share counter while another
account's rows stay, cutoff written, cookie cleared with `Max-Age=0`, the old
cookie no longer resolving a user, no-DB still ending the session, failing batch
leaving rows and session alone. Full suite 526/526, browser 25/25, design audit
0 findings at 1280 and 390 with the new row. Deletion itself was not exercised
against production D1: only the fakes drive the statements, and production needs
a Google sign-in.


## Timeline

- time: 2026-11-28T19:18:17
  kind: decision
  summary: "Created this page: Account deletion is self-serve and atomic"
  source: created via brain create-page
  affects: [account-deletion]

- time: 2026-11-29T12:59:55
  kind: decision
  summary: "Deletion route, atomic purge, cutoff semantics and browser clearing"
  source: "worker/auth.js, worker/index.js, public/settings.html, public/site.js, tests/account-deletion.test.mjs, 2026-11-28"
  affects: [account-deletion]
