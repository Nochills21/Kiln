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
origin is not, so `/api/status` reports `research: false`, chat skips automatic
research, and the proxy routes answer 503 `research_unavailable` instead of
forwarding to an unreachable address. To enable research in production, set the
variable to a hosted sidecar address plus a `BROWSER_SERVICE_TOKEN` matching the
sidecar's `KILN_SERVICE_TOKEN`. Leave both unset to ship without research; the
app handles its absence.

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
| `GET /robots.txt` | disallows `/app`, `/home`, `/memories`, `/settings`, `/api/` |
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
