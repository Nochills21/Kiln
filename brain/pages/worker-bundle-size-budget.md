---
id: worker-bundle-size-budget
title: Worker bundle stays under 10 MiB gzip
category: decision
status: active
tags: [performance, build, deployment, worker]
created: "2026-11-24T11:37:22"
updated: "2026-11-24T11:38:37"
---

<!-- compiled_truth -->
# Worker bundle stays under 10 MiB gzip

## Decision

`model/weights.js` and `model/memory-vectors.js` are no longer imported by the
Worker script. `npm run model:assets` writes them to `public/model/`
(gitignored, derived), and the Worker loads them lazily from `env.ASSETS` on
its first model-backed request. `worker/engine-core.js` takes the weights as an
argument; `worker/engine.js` is the Node-only default wrapper used by scripts
and tests.

`npm run size:check` runs the Wrangler dry-run and then
`scripts/check-bundle-size.mjs`, which fails above 10 MiB gzip and also fails
when the weights or memory-vector object shapes reappear in the script; the
ceiling alone would still allow the 9,086-pair payloads back in. CI runs it on
every push and pull request. The limit can be overridden with
`KILN_WORKER_GZIP_LIMIT_MB`.

## Evidence

On 2026-11-24 the Wrangler dry-run reported **66.43 KiB gzip / 0.25 MiB raw**
for the Worker at 9,086 pairs, down from **8.78 MiB gzip** when the payloads
were bundled. The 20,120-pair snapshot would have exceeded the 10 MiB limit.
The assets are 3.7 MiB (weights) and 11.2 MiB (vectors); they count against
the static-asset limits, not the script gzip limit.

The real Wrangler runtime was smoke-tested: `/api/status` returned 200 with
`semantic: true` after loading the assets, and `/api/chat` recalled
`place-items` for "How do I center a div?".

The leak check was exercised with a synthetic bundle containing the weights
signature; it exited 1, while the real 0.06 MiB bundle passes.

## Consequences

- Deploying now requires `npm run model:assets` first; `build`, `dev` and
  `start` do it automatically. A direct `wrangler deploy` after a clean clone
  must run it manually.
- The first request pays roughly 1.9 s of model loading at 9,086 pairs; see
  [[worker-performance-budgets]]. The bundle-size blocker is gone, the
  cold-answer budget is not.
- `public/model/` is publicly readable as static assets. The payloads are
  derived from the shipped model, but do not put secrets there.


## Timeline

- time: 2026-11-24T11:37:22
  kind: decision
  summary: "Created this page: Worker bundle stays under 10 MiB gzip"
  source: "scripts/check-bundle-size.mjs, scripts/export-model-assets.mjs, .github/workflows/ci.yml"
  affects: [worker-bundle-size-budget]

- time: 2026-11-24T11:37:23
  kind: decision
  summary: "Move weights/vectors to lazy env.ASSETS payloads and gate the Worker script at 10 MiB gzip in CI; dry-run is 66 KiB gzip."
  source: "npm run build, node scripts/check-bundle-size.mjs"
  affects: [worker-bundle-size-budget]

- time: 2026-11-24T11:38:36
  kind: decision
  summary: "Bundle gate now also rejects model payload signatures, not just the 10 MiB ceiling."
  source: scripts/check-bundle-size.mjs
  affects: [worker-bundle-size-budget]

- time: 2026-11-24T11:38:37
  kind: evidence
  summary: "Added a payload-signature check to the bundle gate so the 9,086-pair weights cannot return under the 10 MiB ceiling; synthetic leak fails, real 0.06 MiB bundle passes."
  source: node scripts/check-bundle-size.mjs --dir .wrangler/fake-size
  affects: [worker-bundle-size-budget]
