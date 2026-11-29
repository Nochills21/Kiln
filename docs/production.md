# Production deployment

The Worker is deploy-ready in code. What is left is account-specific: a D1
database id, OAuth credentials and a session secret. None of those belong in the
repository.

Run the check first. It reads `wrangler.jsonc` and `.dev.vars` and names what is
still missing, without printing any value:

```bash
npm run deploy:check
```

## 1. Database

```bash
npx wrangler login
npx wrangler d1 create kiln-shared-learning
```

Copy the returned `database_id` into the `DB` binding in `wrangler.jsonc`,
replacing the placeholder. Then create the schema on the remote database:

```bash
npx wrangler d1 execute kiln-shared-learning --remote --file=worker/schema.sql
```

Local development uses `npm run db:local`, which applies the same file to the
Wrangler state directory.

## 2. Secrets

```bash
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_CLIENT_SECRET
npx wrangler secret put AUTH_SECRET          # 32+ random bytes
```

Set `KILN_OWNER_EMAILS` (comma-separated) as a plain variable if the owner-only
training and memory APIs should be reachable after sign-in. Without it those
routes answer 403.

### Owner access, and the learning loop

There are two ways in. The allowlist above is the simplest for one operator. The
other is self-claim, which keeps the address out of the repository and survives
a change of email:

```bash
npx wrangler secret put KILN_OWNER_CLAIM   # any 16+ character random string
```

Deploy, sign in, then paste the same value into **Settings → Owner access** and
press Claim. The Worker checks it against the secret and sets a sealed cookie
signed to that Google account; the account panel then reads `owner`.

This is what turns on improving the deployment from its own use. Signed-in users
who opt in contribute pairs; an owner reviews them at `/api/learning/pending`
and approves or rejects them at `/api/learning/moderate`; the studio's account
panel is the UI for it and reads `owner` once the claim lands. Approved pairs are
what a retrain draws on: run `npm run teach:loop` locally, whose eval gate keeps
the new weights only if neither eval set regresses. With no owner configured,
both routes answer 403, so the site keeps answering from its current weights and
contributed pairs sit unapproved.

In the Google OAuth client, register the exact callback for the deployed origin:

```
https://<your-domain>/api/auth/google/callback
```

A custom domain or proxy changes the callback; set `GOOGLE_REDIRECT_URI` to the
registered value if the request origin is not the one Google sees.

## 3. Sidecar

`BROWSER_SERVICE_URL` is not in `wrangler.jsonc`: the sidecar is private and
loopback-only, so it is set per environment instead. Locally, put
`BROWSER_SERVICE_URL=http://127.0.0.1:8790` in `.dev.vars` (gitignored).

A deployed Worker rejects a loopback value by design: `sidecarBase()` in
`worker/index.js` returns null when the sidecar host is loopback and the request
origin is not, so research is answered by the Worker itself (`worker/research.js`)
instead of forwarding to an unreachable address.

## 3b. Research on the deployment

`worker/research.js` is the research path a deployed Worker can actually use.
The private service holds a browser; the Worker holds two providers:

- **Brave Search** for web questions. `wrangler secret put BRAVE_SEARCH_API_KEY`
  adds it (or the `BRAVE_API_KEY` alias). The Worker reads the top pages itself
  and cites what it read.
- **CyReSearch** for evidence questions, over the MCP endpoint in
  `RESEARCH_MCP_URL` (`wrangler.jsonc`). No key: the Worker calls
  `search_research`, follows a verified open-access HTML copy when there is one,
  and asks for APA references.

`/api/status` reports what is connected: `research` for either provider,
`researchWeb` for a web index and `researchPapers` for the literature index.
With neither, `research:false` and every surface says research is off. With
only the literature index, the site says so and a general web question answers
422 `research_no_web_index` rather than pretending. Adding the Brave key needs
no redeploy: the next `/api/status` reports web search and the copy switches.

If both a sidecar and a provider are configured, the sidecar answers first.

## 4. Build and deploy

Deploys run in GitHub Actions (`.github/workflows/deploy.yml`): every push to
`main`, or manually from the Actions tab. The workflow needs two repository
settings, both set once:

| Kind | Name | Value |
|---|---|---|
| secret | `CLOUDFLARE_API_TOKEN` | an account-owned token scoped to `Workers Scripts: Edit`, `Workers Scripts: Read`, `D1: Edit`, `D1: Read` and `Account Settings: Read`, on this account only |
| variable | `CLOUDFLARE_ACCOUNT_ID` | the 32-character account id |

No deploy token is stored in the checkout. `.cf-token` is gone and stays
gitignored if anyone creates one again.

To rotate, create a replacement token with the same permissions, update the
secret, confirm one deploy is green, and only then delete the old token in the
Cloudflare dashboard (My Profile → API Tokens). Deleting first breaks the next
run.

Every deploy also applies `worker/schema.sql` to the remote D1 database with
`wrangler d1 execute … --remote`. The file is idempotent, and this is why the
token needs `D1: Edit`: a database without the `sites` table makes publishing
answer 503 `sites_unavailable`.

A local deploy still works with the same token in the environment:

```bash
npm run size:check     # model assets, studio build, dry-run, 10 MiB gzip gate
npm run deploy:check   # no blockers
CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=… npx wrangler deploy
```

## 5. Smoke test the deployment

Use the real origin, signed out and signed in:

| Request | Expected |
|---|---|
| `GET /` | landing page, 200, `content-security-policy` header |
| `GET /app` | sign-in gate for a signed-out visitor |
| `GET /home` signed out | 302 to `/app` |
| `GET /health` | 200 with `"ok": true` (503 means a real problem) |
| `GET /robots.txt` | disallows `/app`, `/home`, `/memories`, `/settings`, `/health`, `/api/` |
| `GET /sitemap.xml` | one absolute `<loc>` for the origin |
| `GET /does-not-exist` | 404 document, not the landing page |
| `GET /model/missing.json` | plain-text 404, not HTML |
| `GET /api/sites` signed out | 401 `sign_in_required` |
| `GET /s/abcdefghij` | 404: a published site is public, a miss is not the app shell |

Published sites are served at `/s/<id>` with `content-security-policy: sandbox
…` (no `allow-same-origin`), so generated pages run in an opaque origin and can
never read Kiln's cookies or call its API.
| `GET /api/nope` | `{"error":"not_found"}` with 404 |
| `POST /api/chat` from another origin | 403 |
| sign-in round trip | callback returns to `/app` with a session cookie |

Check the browser console on `/` and `/app` for CSP violations. The policy
allows the inline bootstrap scripts and styles the pages ship with, and the WASM
the browser embedding worker loads; anything else is a real finding.

## 5b. Monitoring

### `GET /health`

Answers without a session, because a check that needed one could not tell "signed
out" from "database gone". It runs one `SELECT 1` against D1 and one status read
of `/model/weights.json`, parses nothing, and caches nothing:

```json
{
  "ok": true,
  "status": "ok",
  "checkedAt": "2026-11-29T10:20:00.000Z",
  "checks": { "db": { "ok": true }, "model": { "ok": true } }
}
```

A failing check makes the answer `503` with `status: "degraded"` and a code, never
the exception text (health is public, and SQL errors can carry query fragments):

| Code | Meaning |
|---|---|
| `db_unbound` | the `DB` binding is missing from the deployment |
| `db_no_answer` | the query returned no row |
| `db_unreachable` | the query threw or took over 2.5s |
| `assets_unbound` | the `ASSETS` binding is missing |
| `model_asset_404` (etc.) | the model asset answered a non-200 status |
| `model_asset_unreachable` | reading the asset threw or took over 2.5s |

`HEAD` returns the same status with no body. Point an uptime monitor at
`https://<domain>/health`; `503` is the failure signal.

`.github/workflows/uptime.yml` is that monitor: hourly it checks `/health` for
`200` and `"ok":true`, `/` for a 200 with a content-security-policy, and that
`/api/sites`, `/api/learning/me` and account deletion still answer 401 signed
out. A failing run notifies the repository owner, so an outage does not have to
be discovered by a visitor. Run it by hand from **Actions → Uptime → Run
workflow** after a deploy.

### Error capture

Every request that ends in a 5xx — thrown or handled by the route itself, such as
`shared_learning_not_initialized` — writes one structured line to `console.error`
for Workers Logs (`observability` is already on):

```json
{ "event": "worker_error", "status": 500, "method": "GET", "path": "/api/chat",
  "name": "TypeError", "message": "…", "stack": "…", "ray": "8f…" }
```

The path is logged without its query string. Headers, cookies and bodies are
never included.

To be told rather than to look, set a Slack or Discord webhook (either payload
shape is sent):

```bash
npx wrangler secret put ERROR_WEBHOOK_URL
```

Alerts are capped at five a minute per isolate and one per identical signature
per five minutes, so a repeating bug does not flood the channel. Logs are never
capped. Without the variable, capture is log-only and the Worker behaves the same.

## 6. Backups and restore

Three layers, cheapest first. Time Travel answers "undo the last hour"; the
nightly export answers "the database is gone"; both are needed.

### Time Travel (no setup)

Cloudflare keeps every D1 database restorable to any minute within the last 30
days on Workers Paid, or 7 on Workers Free. It is always on, needs no
configuration, and a restore costs nothing extra.

```bash
# the bookmark for "now": keep it, it is how a mistaken restore is undone
npx wrangler d1 time-travel info kiln-shared-learning
npx wrangler d1 time-travel info kiln-shared-learning --timestamp 2026-11-28T14:00:00Z
npx wrangler d1 time-travel restore kiln-shared-learning --timestamp 2026-11-28T14:00:00Z
```

The restore overwrites the live database in place and returns a bookmark for the
state just before it, so write that down. A database allows ten restores per ten
minutes. It is the right tool for a bad migration or a mistaken `DELETE` inside
the window; outside the window, use a dump. `wrangler d1 info kiln-shared-learning`
shows `version: production`, which a restorable database must be on.

### Nightly export to R2

`.github/workflows/d1-backup.yml` runs daily at 03:17 UTC (or from **Actions →
D1 backup → Run workflow**). It exports `kiln-shared-learning` with
`wrangler d1 export --remote`, refuses to continue if the dump is empty or is
missing any table declared in `worker/schema.sql` (the list is read from that
file, so a new table is covered without editing the workflow), records its
SHA-256, and stores it twice:

| Where | Key | Kept for |
|---|---|---|
| R2 bucket `kiln-d1-backups` | `kiln-shared-learning/<YYYY-MM-DDTHH-MMZ>.sql` | lifecycle rule (below) |
| R2 bucket, stable alias | `kiln-shared-learning/latest.sql` | overwritten nightly |
| Workflow artifact `d1-backup-<stamp>` | the dump and its checksum | 90 days |

The artifact is uploaded before R2 on purpose: a broken token still leaves a
restorable copy for the run while the token is fixed.

Scheduled workflows only run from the default branch, so the job starts on the
first day after this file is on `main`. Its remote path has not run yet: R2 is
not enabled on the account, so the first green run is the real proof. The dump,
verification and restore commands it uses were rehearsed locally (below).

Setup, once:

1. Enable R2 on the account (Cloudflare dashboard → R2 → *Enable R2*). The API
   answers `Please enable R2 through the Cloudflare Dashboard` until this is done.
2. Create the bucket:
   ```bash
   npx wrangler r2 bucket create kiln-d1-backups
   ```
3. Add the `Workers R2 Storage: Edit` scope to the `CLOUDFLARE_API_TOKEN` used by
   the deploy and backup jobs. Without it the backup run fails at the upload step
   with an explicit message rather than writing nothing.
4. Optional but recommended, expire stored dumps after a year (`latest.sql` is
   rewritten every night, so the rule keeps that key alive):
   ```bash
   npx wrangler r2 bucket lifecycle add kiln-d1-backups expire-dated \
     kiln-shared-learning/ --expire-days 365
   ```

A dump contains account email addresses and published page bodies. The bucket
is private by default; do not add a public `r2.dev` domain to it, and treat an
downloaded dump like the database itself.

### Restore from a dump

`wrangler d1 export` writes plain `CREATE TABLE` statements plus `INSERT`s with
quoted table names, so it imports into an **empty** database. Restoring into a
database that still has the tables fails on `table already exists`, which is why
the steps below create a new one and swap the binding.

```bash
# 1. fetch the newest dump
npx wrangler r2 object get kiln-d1-backups/kiln-shared-learning/latest.sql \
  --remote --file backup.sql

# 2. restore into a fresh database
npx wrangler d1 create kiln-restore
npx wrangler d1 execute kiln-restore --remote --file=backup.sql

# 3. check it before trusting it
npx wrangler d1 execute kiln-restore --remote --command \
  "SELECT (SELECT COUNT(*) FROM sites) AS sites,
          (SELECT COUNT(*) FROM learned_pairs) AS pairs,
          (SELECT COUNT(*) FROM learning_opt_in) AS opt_in"

# 4. point production at it
#    replace database_id in wrangler.jsonc with the id step 2 printed, then push
#    (or run the deploy job); the schema step is a no-op on a restored database
```

Step 4 is a deploy, so the Worker and the data move together. To move rows back
into the existing database instead, delete the tables first (`DROP TABLE sites`,
… for each table in `worker/schema.sql`), then `d1 execute --remote --file=backup.sql`
against `kiln-shared-learning`; the schema file is reasserted by the next deploy.

### Rehearsing a restore locally

This is the checkpoint that proves the dump is complete; it was last run on
2026-11-29 against wrangler 4.163.0 with the result below. It uses a throwaway
config so the repository's own `.wrangler/state` is not touched:

```bash
ROOT=$(pwd)
WORK=$(mktemp -d)/kiln-restore-check && mkdir -p "$WORK" && cd "$WORK"
cat > wrangler.jsonc <<'JSON'
{ "name": "kiln-backup-check",
  "d1_databases": [{ "binding": "DB", "database_name": "kiln-shared-learning",
                     "database_id": "00000000-0000-0000-0000-000000000000" }] }
JSON
W="node $ROOT/node_modules/wrangler/bin/wrangler.js"

$W d1 execute kiln-shared-learning --local --file="$ROOT/worker/schema.sql"
# …insert a row into each table, or copy a real dump in place of the export…
$W d1 export kiln-shared-learning --local --output backup.sql
rm -rf .wrangler/state                       # the database is gone
$W d1 execute kiln-shared-learning --local --file=backup.sql
$W d1 execute kiln-shared-learning --local --command \
  "SELECT (SELECT COUNT(*) FROM sites) AS sites, (SELECT COUNT(*) FROM learned_pairs) AS pairs"
```

If those counts match the counts before the `rm`, the dump is complete. The
same commands with `--remote` (and a token) are the production restore.

The 2026-11-29 run seeded two `learned_pairs`, one `learning_opt_in`, one `site`,
one `session_cutoffs` and one `rate_limits` row. The export was 2,334 bytes with
seven `INSERT`s and all five tables plus their indexes; after deleting the state
directory and importing the dump, the counts were `2 / 1 / 1 / 1 / 1` and the
site row kept its id, title, size and owner. Uploading that file to a local R2
bucket and downloading it back gave a byte-identical copy (`shasum` equal).

## Headers the Worker sets

Every response passes through `worker/http.js`:

- `content-security-policy` with `default-src 'self'`, no plugins, no external
  scripts, `frame-ancestors 'self'` (the studio preview is a srcdoc child of the
  same origin). Two third-party hosts are named, both for the browser sentence
  model:
  - Hugging Face (`*.huggingface.co`, `*.hf.co`) serves the q8 BGE weights on
    first use; the browser caches them and prompts are embedded on the device.
  - `cdn.jsdelivr.net` serves the pinned `onnxruntime-web` build the vendored
    transformers bundle loads. Self-hosting it was tried: the asyncify WASM it
    requires is 26,861,777 bytes, over Cloudflare's 25 MiB per-asset limit, and
    the smaller build is ABI-incompatible.

  Blocking either host silently reduces Kiln to word matching, so both are
  deliberate. Everything else, including all other external scripts and
  connections, is refused.
- `x-content-type-options: nosniff`
- `x-frame-options: DENY`
- `referrer-policy: strict-origin-when-cross-origin`
- `permissions-policy` denying camera, microphone, geolocation, payment, USB
- `cross-origin-opener-policy: same-origin`
- `strict-transport-security` on HTTPS requests only

A thrown handler returns a branded 500 for documents and `{"error":"internal"}`
for API routes. The error text goes to `console.error`, never to the reply.
