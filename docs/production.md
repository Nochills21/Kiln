# Production deployment

Kiln v0.0.1 is local-first. The Worker is deploy-ready in code for the web
surface (landing, legal, auth, shared learning, published sites, research), but
**inference stays on the user's computer**: a Cloudflare Worker cannot reach a
loopback `llama-server`, so `/api/chat` on a hosted deployment answers
`503 model_unavailable` / `runtime_unreachable` and there is no hosted fallback.
The full product experience is `wrangler dev` + `npm run runtime:serve` on
loopback (see `README.md` and `docs/local-model-runtime.md`).

Current deployment: https://kiln.zaidthaersaadeh.workers.dev (Worker `kiln`,
version `1d2158e6-1edb-4169-9c6f-5489aca5d3e0`, deployed 2026-12-20).

What is left for a hosted reachable domain is account-specific: a D1 database
id, OAuth credentials, a session secret and deploy token. None of those belong
in the repository.

Run the check first. It reads `wrangler.jsonc` and `.dev.vars` and names what is
still missing without printing any value:

```bash
npm run deploy:check
```

## 1. Database

```bash
npx wrangler login
npx wrangler d1 create kiln-shared-learning
```

Copy the returned `database_id` into the `DB` binding in `wrangler.jsonc`. Then
apply the schema to the remote database:

```bash
npx wrangler d1 execute kiln-shared-learning --remote --file=worker/schema.sql
```

Local development uses `npm run db:local`, which applies the same idempotent
file to `.wrangler/state`.

## 2. Secrets and accounts

Accounts: Cloudflare (Worker + D1 + optional R2), a Google OAuth client for
sign-in, and optionally a Brave Search key. No model provider account is needed.

```bash
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_CLIENT_SECRET
npx wrangler secret put AUTH_SECRET          # 32+ random bytes
```

In the Google OAuth client, register the exact callback for the deployed origin:

```
https://<your-domain>/api/auth/google/callback
```

A custom domain or proxy changes the callback; set `GOOGLE_REDIRECT_URI` to the
registered value if the request origin is not the one Google sees.

Optional owner access for shared-learning moderation:

- `KILN_OWNER_EMAILS` (plain variable, comma-separated) — simplest allowlist;
  owner-only routes answer 403 without it.
- or `KILN_OWNER_CLAIM` (16+ random characters, secret) — deploy, sign in, paste
  the same value into **Settings → Owner access**, and claim; this sets a sealed
  owner cookie for that Google account.

Owner routes are `/api/learning/pending` and `/api/learning/moderate`. Approved
pairs are dataset candidates only: they still pass the licence, provenance,
dedup, PII and contamination gates in `training/adapt/gates.py` and human review
before any future training run. The legacy `teach:loop` automation is retired.

## 3. Research providers

`BROWSER_SERVICE_URL` is not in `wrangler.jsonc`: the sidecar is private and
loopback-only, so a deployed Worker rejects a loopback value and uses
`worker/research.js` directly instead.

On a deployment:

- **Brave Search** (`wrangler secret put BRAVE_SEARCH_API_KEY`, alias
  `BRAVE_API_KEY`) enables web search and page reading with citations.
- **CyReSearch** scholarly index uses `RESEARCH_MCP_URL` in `wrangler.jsonc`
  and needs no key.
- `BROWSER_SERVICE_TOKEN` is optional for a remote research proxy.

`/api/status` reports `research`, `researchWeb` and `researchPapers`. With no
provider, research is off and the UI says so; with only the literature index,
general web questions answer `422 research_no_web_index` rather than pretending.

## 4. Build, deploy and rollback

`npm run build` builds the studio preview and runs a `wrangler deploy --dry-run`.
`npm run size:check` adds the model-asset and 10 MiB gzip gate.

Deploys run in GitHub Actions (`.github/workflows/deploy.yml`) on every push to
`main` or manually. Repository settings, set once:

| Kind | Name | Value |
|---|---|---|
| secret | `CLOUDFLARE_API_TOKEN` | account-owned token scoped to Workers Scripts Edit/Read, D1 Edit/Read, Account Settings Read (add R2 Edit for backups) |
| variable | `CLOUDFLARE_ACCOUNT_ID` | the 32-character account id |

The workflow applies `worker/schema.sql` to remote D1, deploys, checks
`/api/status` names Qwen3-14B / Apache-2.0, checks the landing page and headers,
and checks signed-out `/api/sites` (401) and missing `/s/abcdefghij` (404).

Local deploy with the same token:

```bash
npm run size:check
npm run deploy:check
CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=… npx wrangler deploy
```

Rollback:

```bash
npx wrangler deployments list
npx wrangler rollback [deployment-id]
```

Roll back the Worker code, then check `/api/status` and `/health` (see below).
Database changes are additive/idempotent; use D1 Time Travel or a dump if a
schema change caused the incident.

## 5. Smoke test the deployed site

The deployed Worker is signed-out for visitors; use the real origin:

| Request | Expected |
|---|---|
| `GET /` | landing page, 200, CSP and security headers |
| `GET /app` | sign-in gate for a signed-out visitor |
| `GET /home` signed out | 302 to `/app` |
| `GET /api/status` | 200 naming Kiln / Qwen3-14B / Apache-2.0; `runtime.ok=false` on Cloudflare (loopback unreachable, expected) |
| `GET /api/sites` signed out | 401 `sign_in_required` |
| `GET /api/learning/me` signed out | 401 |
| `POST /api/chat` from another origin | 403 |
| `GET /does-not-exist` | 404 document, not the landing page |
| `GET /s/abcdefghij` | 404; a miss is not the app shell |
| `GET /robots.txt` | disallows `/app`, `/home`, `/memories`, `/settings`, `/health`, `/api/` |
| `GET /sitemap.xml` | one absolute `<loc>` for the origin |
| `GET /health` on Cloudflare | 503 `status:"degraded"`, `checks.model.error:"runtime_unreachable"` (expected: local model is not on the internet) |
| sign-in round trip | callback returns to `/app` with an `HttpOnly; SameSite=Lax` session cookie |

Published sites are served at `/s/<id>` with `content-security-policy: sandbox …`
(no `allow-same-origin`), so generated pages run in an opaque origin and cannot
read Kiln cookies or call its API. Check the browser console on `/`, `/app` and
`/settings` for CSP violations: no external script or connect host is allowed.

## 6. Monitoring, limits and logs

### `GET /health`

Answers without a session. It runs `SELECT 1` against D1 and `GET /models`
against the loopback Kiln runtime, with 2.5 s timeouts, and caches nothing.
`200` means database and runtime are both healthy; any failure is `503` with
`status:"degraded"` and error codes (`db_unbound`, `db_no_answer`,
`db_unreachable`, `runtime_unreachable`, `model_missing`, `upstream_error`),
never exception text. `HEAD` returns the same status without a body.

Because hosted Workers cannot reach the loopback runtime, hosted `/health`
returns 503 by design. Uptime (`uptime.yml`) therefore probes `/api/status`
(200 + Qwen3-14B / Apache-2.0), `/` (200 + CSP) and signed-out 401 routes
hourly; run it by hand after a deploy. `/health` is the readiness check for a
local or self-hosted runtime reachable on loopback.

### Error capture

Every request that ends in a 5xx writes one structured line to `console.error`
for Workers Logs (`observability` is enabled): event, status, method, path
(without query), name, message, stack, ray. Headers, cookies and bodies are
never logged.

Set a Slack or Discord webhook with `npx wrangler secret put ERROR_WEBHOOK_URL`
for alerts. Alerts are capped at five a minute per isolate and one per identical
signature per five minutes.

### Usage limits and cost

Inference runs locally, so there is no per-token model bill. Worker usage has no
inference cost; D1 and Workers have Cloudflare plan limits. Application limits
in `worker/index.js`: 80 requests/day per client for chat, 20/day for research,
40/day for sharing, with `429 rate_limited` and `retry-after` until UTC midnight.
Research requests also have a timeout mapped to `503 research_timeout`.

Prompts and outputs are not logged by the Worker. Shared learning is opt-in per
account and owner-moderated; device memory is local-only and consent-gated.
Locally, `.env` and `.dev.vars` are gitignored; rotate or remove legacy provider
keys (see `docs/SECURITY_REVIEW.md` F1).

## 7. Backups and restore (D1)

Two layers:

- **Time Travel** (always on): restore to any minute in the last 30 days on
  Workers Paid / 7 days on Free. `npx wrangler d1 time-travel info kiln-shared-learning`
  to get a bookmark, `… time-travel restore kiln-shared-learning --timestamp …`
  to restore; save the returned undo bookmark. Ten restores per ten minutes.
- **Nightly export** (`.github/workflows/d1-backup.yml`, 03:17 UTC): exports
  `kiln-shared-learning`, verifies tables from `worker/schema.sql`, records
  SHA-256, stores in R2 bucket `kiln-d1-backups` with a stable `latest.sql`
  alias, and uploads a 90-day workflow artifact. Requires R2 enabled on the
  account, the bucket created, and `Workers R2 Storage: Edit` on the token.

Restore into a fresh database and swap the binding:

```bash
npx wrangler r2 object get kiln-d1-backups/kiln-shared-learning/latest.sql \
  --remote --file backup.sql
npx wrangler d1 create kiln-restore
npx wrangler d1 execute kiln-restore --remote --file=backup.sql
# check counts, then update database_id in wrangler.jsonc and redeploy
```

A dump contains account email addresses and published page bodies; the bucket is
private — do not add a public R2 domain.

## 8. Headers the Worker sets

`worker/http.js` hardens every response: CSP `default-src 'self'`,
`base-uri 'self'`, `object-src 'none'`, `frame-ancestors 'self'`,
`form-action 'self'`, `img-src 'self' data: blob:`, `font-src 'self' data:`,
`style-src 'self' 'unsafe-inline'`, `script-src 'self' 'unsafe-inline'`,
`worker-src 'self'`, `connect-src 'self'`, `frame-src 'self' blob: data:`,
`media-src 'self' data: blob:`, `manifest-src 'self'`; plus
`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
`Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`
denying camera/microphone/geolocation/payment/USB,
`Cross-Origin-Opener-Policy: same-origin`, and HSTS on HTTPS only. No external
script or connect host is allowed after v0.0.1. A thrown handler returns a
branded 500 document or `{"error":"internal"}`; error text goes to
`console.error`, never to the reply.
