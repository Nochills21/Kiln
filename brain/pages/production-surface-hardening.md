---
id: production-surface-hardening
title: "Production surface: headers, real 404s, error boundary"
category: decision
status: active
tags: [production, security, worker, deploy]
created: "2026-11-27T17:38:26"
updated: "2026-11-28T17:44:38"
---

<!-- compiled_truth -->
# Production surface: headers, real 404s, error boundary

Every Worker response passes through `harden` in `worker/http.js`, called once at
the entry point in `worker/index.js`. Routes return from many places, and asset
responses from `env.ASSETS` carry an immutable header guard, so the pass rebuilds
the header list instead of mutating it. `set-cookie` is re-appended from
`getSetCookie()`; joining two cookies with a comma breaks both.

## The policy names two third-party hosts, for measured reasons

`content-security-policy` is `default-src 'self'` with no plugins, no framing by
other origins, and no external scripts except:

- Hugging Face (`*.huggingface.co`, `*.hf.co`) for the q8 BGE weights the browser
  embedder downloads and caches. Prompts never leave the device; only the weight
  files are fetched.
- `cdn.jsdelivr.net` for the pinned `onnxruntime-web` build the vendored
  transformers bundle loads. Self-hosting it was attempted: the asyncify WASM is
  26,861,777 bytes, over Cloudflare's 25 MiB per-asset limit, and serving the
  14 MB non-asyncify build under the asyncify name fails with `F.hc is not a
  function`. Blocking either host silently reduces Kiln to word matching, which
  the rail label then reports honestly.

`script-src` also allows `blob:` because the runtime bootstraps itself from a
blob URL. `frame-ancestors 'self'`, not `'none'`: the studio preview is a srcdoc
child of the same origin and inherits the policy (see
[[srcdoc-preview-hash-navigation]]). HSTS is sent only on HTTPS requests, so
loopback development is never pinned.

## Misses are misses

`not_found_handling` is `none`; the single-page-application fallback is gone. It
had served the landing page with a 200 for every typo, and HTML where a script,
a favicon or a JSON asset was expected. Unknown documents get `public/404.html`
with a real 404 and `no-store`; missing asset paths get a plain-text 404;
unknown `/api/` paths stay JSON. `robots.txt` and `sitemap.xml` are built from
the request origin, so any deployment domain advertises the right absolute URL
without configuration.

## Failures get a product answer

A thrown handler returns a branded 500 for documents and `{"error":"internal"}`
for API routes. The stack goes to `console.error`; the reply never carries error
text, because exception messages can contain request or credential details.

## Deployment is checkable, not turnkey by accident

`npm run deploy:check` (`scripts/check-production.mjs`) reads `wrangler.jsonc`
and `.dev.vars` and names every remaining blocker without printing values: a
placeholder D1 id, missing OAuth credentials, a short `AUTH_SECRET`, a loopback
research sidecar. `docs/production.md` carries the sequence and the smoke-test
table. The envelope, header and 404 behaviour are pinned by
`tests/production.test.mjs`.


## Timeline

- time: 2026-11-27T17:38:26
  kind: decision
  summary: "Created this page: Production surface: headers, real 404s, error boundary"
  source: "worker/http.js, worker/index.js, docs/production.md"
  affects: [production-surface-hardening]

- time: 2026-11-27T17:38:28
  kind: decision
  summary: "One header pass, real 404s, a safe 500 and a deploy checker"
  source: worker/http.js
  affects: [production-surface-hardening]

- time: 2026-11-27T17:38:30
  kind: decision
  summary: "Production pass added CSP and security headers, real 404s, a branded 500 boundary, robots/sitemap and a pre-deploy check; SPA fallback removed."
  source: "worker/http.js, wrangler.jsonc"
  affects: [production-surface-hardening]

- time: 2026-11-27T18:54:17
  kind: decision
  summary: "Direct /404.html is served as an asset (html_handling none) instead of being caught by the gated page route and redirected to /app."
  source: "worker/index.js, wrangler.jsonc"
  affects: [production-surface-hardening]

- time: 2026-11-28T17:22:30
  kind: decision
  summary: "Public launch legal surface: /privacy and /terms are public page routes (added to the Worker page map with an explicit not-gated flag), linked from the landing footer and the studio rail. The privacy page follows the implementation rather than boilerplate: Google sign-in identity in the signed kiln_session cookie plus the session_cutoffs sign-out row, localStorage for chats/models/memories, learning_opt_in and learned_pairs for opt-in shared learning, sites for published pages, and page fetching described as absent on this deployment. tests/legal-pages.test.mjs asserts the routes stay public and that those storage claims stay true."
  source: "public/privacy.html, public/terms.html, worker/index.js, tests/legal-pages.test.mjs"
  affects: [production-surface-hardening]

- time: 2026-11-28T17:44:38
  kind: decision
  summary: "Daily request limits moved from an in-memory Map to the rate_limits table in D1, because a Map dies with its isolate and the 80/day cap reset with it. Same limits (80 chat, 20 research, 20 fallback, 40 shared pairs per account), keyed by cf-connecting-ip (or account id for shared pairs) and reset on the UTC day. Refused requests read but do not write, so an over-limit caller cannot generate one D1 write per retry; a missing or failing DB falls back to the old Map for that isolate. Retry-after is unchanged (seconds until UTC midnight), and tests/api-limits.test.mjs covers 80-then-refused across env objects, the day reset, bucket independence and the no-D1 fallback."
  source: "worker/index.js, worker/schema.sql, tests/api-limits.test.mjs"
  affects: [production-surface-hardening]
