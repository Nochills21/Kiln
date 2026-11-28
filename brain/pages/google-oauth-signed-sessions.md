---
id: google-oauth-signed-sessions
title: Google OAuth with signed stateless sessions
category: decision
status: active
tags: [auth, google-oauth, security, worker]
created: "2026-11-19T10:26:42"
updated: "2026-11-28T16:18:38"
---

<!-- compiled_truth -->
## What was decided

Kiln implements Google OAuth 2.0 directly in the Worker, using the authorization-code flow. Session authentication stays the same; direct loopback is the only no-session access path.

- `GET /api/auth/google/start` creates a random `state` and PKCE verifier, seals both into a 10-minute HttpOnly `kiln_oauth` cookie with HMAC-SHA256, and redirects to Google with `code_challenge_method=S256`, scope `openid email profile`, and `prompt=select_account`.
- `GET /api/auth/google/callback` verifies the state cookie and its expiry before any network call, exchanges the code at `https://oauth2.googleapis.com/token` with the verifier and exact `redirect_uri`, fetches `https://openidconnect.googleapis.com/userinfo`, and requires `email_verified === true`.
- A seven-day `kiln_session` cookie carries a signed payload `{ v, sub, email, name, picture, iat, exp }`. It is `HttpOnly`, `SameSite=Lax`, `Path=/`, and `Secure` on HTTPS. It is signed, not encrypted.
- `GET /api/auth/me` returns `{ configured, missing, user, owner }`; `POST /api/auth/logout` is same-origin only, clears the cookie and records the moment.
- Sign-out revokes server-side: `POST /api/auth/logout` writes the account's cutoff to the `session_cutoffs` table (D1), and session verification rejects a cookie whose `iat` is older than that cutoff, so a copy made before sign-out stops authenticating. A session issued in the same second as the sign-out survives, so signing straight back in is not refused. With D1 unbound or failing the cutoff is skipped and only the cookie is cleared; rotating `AUTH_SECRET` still invalidates everything. `KILN_REVOKED_SESSIONS` (`email` or `email:<epoch>`) remains the manual cutoff.
- A direct loopback request gets a synthetic local user (`sub: "local"`, `local: true`) and owner access in [[local-loopback-mode]]. It is not a Google session and never applies to a deployed, LAN, edge or forwarded request.
- If Google values are missing, a deployed app stays locked and the panel names the missing variables without leaking values. Local loopback still opens in local mode.

Configuration is Worker env only: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `AUTH_SECRET` (minimum 16 characters; 32 random bytes recommended), and optional `GOOGLE_REDIRECT_URI`. The redirect URI defaults to `<request origin>/api/auth/google/callback`. Local development uses `.dev.vars` (gitignored); production uses `wrangler secret put` or the dashboard.

The top bar has an account control. On a direct loopback it shows **Local** and a local-mode menu without sign-out. Signed out on a deployed host, it opens a "Continue with Google" panel; signed in, it shows the Google name, email, avatar and a sign-out action. `?auth_error=...` returns are mapped to human messages.

Chats, models and training examples remain in browser `localStorage`, namespaced by Google `sub` or the local bucket. Signing in establishes identity; it does not upload or sync them.

## Alternatives considered

- **Third-party auth service (Clerk, Auth0, Supabase Auth)** — rejected: the user asked for Google OAuth, the app has no user store, and the existing Worker can own the flow directly.
- **Sessions stored in KV or D1** — still rejected as the identity store: the session payload stays a signed cookie, so ordinary requests need no session table. Revised on 2026-11-28: sign-out now uses one small D1 table (`session_cutoffs`) because a cookie that outlives sign-out was a real leak; the payload is still never persisted.
- **Google Identity Services with client-side ID tokens** — rejected: the server-side code flow keeps the client secret in the Worker, verifies state explicitly, and avoids JWKS/signature verification code in the request path.
- **Password login** — not built: there is no user store, and adding password hashing and reset flows would be a larger security surface than the requested Google sign-in.
- **Clearing the cookie only (the original behaviour)** — rejected on 2026-11-28: a cookie copied before sign-out kept working for up to seven days, which `docs/auth.md` stated outright and `tests/session-lifecycle.test.mjs` now proves.

## Why

The user asked for user login and Google OAuth. The direct code flow keeps the integration small, auditable and dependency-free, works on Cloudflare Workers, and preserves the local-first answer path. The account UI makes the identity visible without gating local development.


## Timeline

- time: 2026-11-19T10:26:42
  kind: decision
  summary: "Created this page: Google OAuth with signed stateless sessions"
  source: "conversation: add user login and Google OAuth"
  affects: [google-oauth-signed-sessions]

- time: 2026-11-19T10:26:42
  kind: decision
  summary: "Kiln signs users in with Google's authorization-code flow and keeps identity in a signed HttpOnly session cookie, with no database or auth SDK."
  source: "worker/auth.js, docs/auth.md"
  affects: [google-oauth-signed-sessions]

- time: 2026-11-19T10:26:43
  kind: evidence
  summary: "Verification: typecheck green; auth 7/7; full suite 132/135 with three unrelated runtime-probe timeouts that passed 8/8 and 1/1 when rerun alone; live server /api/auth/me returns configured false with the three missing names, start returns 503, and the account UI and chat still load."
  source: "npm run typecheck, npm test, node --test tests/runtime-probe.test.mjs, node --test tests/agent-e2e.test.mjs, live smoke"
  affects: [google-oauth-signed-sessions]

- time: 2026-11-19T10:41:44
  kind: note
  summary: "Chat and model storage is now namespaced per Google account on the device; see per-account-device-local-history."
  source: public/account-storage.js
  affects: [google-oauth-signed-sessions, per-account-device-local-history]

- time: 2026-11-20T18:15:18
  kind: decision
  summary: "Per-account revocation via KILN_REVOKED_SESSIONS: a bare email kills all its sessions, email:epoch kills sessions issued at or before it. Sessions now carry iat; no database, so it applies on restart or variable update."
  affects: [owner-claim-bootstrap]

- time: 2026-11-20T18:18:20
  kind: decision
  summary: "Same-origin is enforced once in the router for every non-GET/HEAD/OPTIONS /api route, so a new state-changing handler is covered by default; curl/CLI callers send no Origin and still pass."
  affects: [owner-only-training]

- time: 2026-11-21T15:36:19
  kind: decision
  summary: "Signed sessions remain the deployed identity; direct loopback uses a local guest instead."
  source: local-only access implementation
  affects: [google-oauth-signed-sessions]

- time: 2026-11-28T13:49:05
  kind: evidence
  summary: "Production round trip completed on 2026-11-28 for zaidthaersaadeh@gmail.com (sub 115728234179523167453): /api/auth/google/start redirected to Google with the registered client, consent returned to /api/auth/google/callback, the session cookie landed HttpOnly (document.cookie stays empty), /api/auth/me reported user + owner:true, owner-only /api/knowledge and /api/memories answered 200, /home /settings /memories answered 200 signed in, and publishing a site while signed in returned 201 with a public /s/<id> served under the sandboxed CSP. Because claimConfigured is false and a remote request is never the loopback guest, owner:true proves the account is in KILN_OWNER_EMAILS. Sign-out was not exercised live: it would clear the only session and re-entry needs the password."
  source: "live deployment kiln.zaidthaersaadeh.workers.dev, worker/auth.js"
  affects: [google-oauth-signed-sessions, owner-only-training, published-sites]

- time: 2026-11-28T16:18:38
  kind: decision
  summary: "Sign-out now revokes server-side: a copied cookie stops authenticating (reversal of the earlier 'cannot revoke' conclusion)"
  source: brain update-truth
  affects: [google-oauth-signed-sessions]
