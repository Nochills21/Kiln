---
id: repository-and-generated-assets
title: GitHub repository and generated assets
category: decision
status: active
tags: [repo, github, build, assets]
created: "2026-11-27T19:04:14"
updated: "2026-11-28T12:19:20"
---

<!-- compiled_truth -->
# GitHub repository and generated assets

Kiln is published at <https://github.com/Nochills21/Kiln> (public, default
branch `main`). The repository was created empty before this pass; the first
push carried the workspace as it stood, on top of the auto-init README commit.

## What is not in the repository

`.env`, `.dev.vars`, `.wrangler/`, `node_modules/` and all of `.kiln/` are
ignored. `.kiln` alone is 99 MB of backups, heap dumps and preview artifacts,
so it is ignored whole rather than path by path.

`public/model/` and `public/vendor/transformers.min.js` are generated assets:
`npm run model:assets` (run by `dev`, `start` and `build`) writes the model
JSON and copies the pinned transformers build out of the installed package.
Committing the vendor copy is both a 588 KB duplicate of a dependency and a
GitHub push-protection false positive ("Mistral AI API Key" inside minified
library code), so it is generated on install/build instead.

## Consequence for a fresh clone

`npm install` then `npm run dev` (or `npm run build`) is required before the
Worker can serve `/vendor/transformers.min.js` or `/model/*.json`; a clone
without that step still serves the site and chat, but the browser embedding
worker fails to load its runtime.


## Timeline

- time: 2026-11-27T19:04:14
  kind: decision
  summary: "Created this page: GitHub repository and generated assets"
  source: "wrangler.jsonc, scripts/export-model-assets.mjs, .gitignore"
  affects: [repository-and-generated-assets]

- time: 2026-11-27T19:04:16
  kind: decision
  summary: "Kiln lives at Nochills21/Kiln; model and vendor assets are generated, not committed"
  source: scripts/export-model-assets.mjs
  affects: [repository-and-generated-assets]

- time: 2026-11-27T19:04:18
  kind: decision
  summary: "First push to Nochills21/Kiln; vendor transformers copy moved to model:assets to clear a push-protection false positive."
  source: "scripts/export-model-assets.mjs, .gitignore"
  affects: [repository-and-generated-assets]

- time: 2026-11-28T12:19:20
  kind: decision
  summary: "Deploys run in .github/workflows/deploy.yml with an account-owned Cloudflare token scoped to Workers Scripts and D1 (secret CLOUDFLARE_API_TOKEN, variable CLOUDFLARE_ACCOUNT_ID). public/model/ is gitignored and generated, so the workflow runs model:assets before wrangler deploy and smoke-tests /api/status; the first Actions deploy shipped without those assets and the live Worker answered 503 model_unavailable while the upload reported success."
  source: ".github/workflows/deploy.yml, docs/production.md"
  affects: [repository-and-generated-assets]
