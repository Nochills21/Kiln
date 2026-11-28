---
id: offline-shell
title: Offline opens the cached studio for the last account
category: decision
status: active
tags: [offline, pwa, service-worker, auth]
created: "2026-11-28T15:30:47"
updated: "2026-11-28T15:30:48"
---

<!-- compiled_truth -->
<current best understanding — replace this with the real content>

## Timeline

- time: 2026-11-28T15:30:47
  kind: decision
  summary: "Created this page: Offline opens the cached studio for the last account"
  source: "public/sw.js, public/app.js, tests/app-install.test.mjs, scripts/offline-check.mjs"
  affects: [offline-shell]

- time: 2026-11-28T15:30:48
  kind: decision
  summary: "Verified by loading the studio in Chromium and cutting the network (scripts/offline-check.mjs), not by reading sw.js. The first real run disproved the claim: every route showed the sign-in gate, because loadAuth failed closed on the unreachable /api/auth/me, and three files the studio loads (/preview/kiln-preview.js, /vendor/transformers.min.js, /site.css + /site.js for the smaller pages) were never precached. Rules now: an unreachable Worker is not a signed-out account, so the shell opens the studio for the profile this device last signed in with (localStorage kiln.v2:auth-memory) and marks itself offline, while a 401, a server error or an unknown account still fails closed and a dead Google button is hidden offline. Gated pages (home, memories, settings) are never precached, only stored as visited, because the cache is shared across accounts on one device; an unvisited route falls back to the studio document. The embedding worker imports its model from huggingface.co, so offline semantic search degrades to word matching instead of breaking the page. tests/app-install.test.mjs now derives the required shell files from the pages and their imports, so a new script cannot ship uncached."
  source: "public/sw.js, public/app.js, scripts/offline-check.mjs, tests/app-install.test.mjs"
  affects: [offline-shell]
