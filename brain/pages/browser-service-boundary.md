---
id: browser-service-boundary
title: Keep browsers and teachers outside the Worker
category: decision
status: active
tags: [architecture, browser, security]
created: "2026-11-18T10:16:08"
updated: "2026-11-28T18:33:53"
---

<!-- compiled_truth -->
## What was decided

Browsers, SQLite, research, and teacher distillation run in a **private Node service**, not in the Cloudflare Worker. The Worker keeps the public chat surface and proxies preview-fix and research-answer requests to that service.

Boundaries that matter:

- The preview is an opaque sandboxed iframe: `allow-scripts allow-forms allow-modals allow-popups`, never `allow-same-origin`.
- QA uses its own Chromium process and fresh context, allows only the preview origin, and blocks other requests as `EXTERNAL_REQUEST_BLOCKED`.
- Research uses a separate Chromium process/context, allows only public HTTP(S), blocks loopback/private/metadata/credential URLs, re-checks redirects, sanitizes content, and wraps it as untrusted.
- `POST /api/research/answer` serves both the explicit Web research mode and the chat route's local-miss fallback. The fallback sends `allowTeacher:false`, so it returns an extractive cited answer; the explicit mode may ask a configured private teacher to summarize only the untrusted-wrapped evidence. The Worker receives only the final JSON.
- The Worker forwards a miss only when its local confidence gate refused. Known local answers make no research request.
- `kiln_memory` stores only proposals that passed the external validator. Unverified fixes never enter recall.
- The Worker reaches the service only through its configured private URL and optional bearer token; exact-origin CORS and a 1 MB JSON cap apply.
- `BROWSER_SERVICE_URL` is not in `wrangler.jsonc`; locally it is set in the gitignored `.dev.vars`. `sidecarBase()` in `worker/index.js` treats a loopback sidecar address as absent when the request origin is not loopback, so a deployed Worker never advertises or forwards to it: `/api/status` reports `research:false`, chat skips automatic research, and the proxies answer 503 `research_unavailable` / `browser_service_unavailable`.

## Why

A Worker cannot run Playwright, Chromium, SQLite files, or a background teacher. Keeping those out of the public bundle also limits the blast radius of generated code and keeps teacher/research credentials in one private place. The explicit research proxy and the local-miss fallback do not make known `/api/chat` answers dependent on a teacher or a search key. Ignoring a loopback sidecar in production keeps `/api/status` honest instead of promising research the deployment cannot perform.

## Consequences

Deployment needs a private host or container for the service, exact `KILN_APP_ORIGINS`/`KILN_PREVIEW_ORIGINS`, a search provider for research answers, and an egress policy for the research browser. Local development uses `127.0.0.1:8790` from `.dev.vars`; production should use a private address behind the app's authenticated proxy. Without a search provider, the service returns a clear unavailable response and chat falls back to the local miss.

See [[grounded-synthesis-and-web-fallback]] and [[web-access-is-not-distillation]].


## Timeline

- time: 2026-11-18T10:16:08
  kind: decision
  summary: "Created this page: Keep browsers and teachers outside the Worker"
  source: docs/three-layer-browser.md
  affects: [browser-service-boundary]

- time: 2026-11-18T10:16:35
  kind: decision
  summary: Captured the private service boundary and trust rules
  source: "docs/three-layer-browser.md, docs/three-layer-integration.md"
  affects: [browser-service-boundary]

- time: 2026-11-18T13:14:40
  kind: decision
  summary: "The private service gained /api/research/answer with cited synthesis/extractive fallback; the Worker proxies it without receiving search or teacher keys."
  source: "browser/src/researchAnswer.ts, browser/src/server.ts, worker/index.js, docs/three-layer-browser.md"
  affects: [browser-service-boundary]

- time: 2026-11-18T13:16:10
  kind: decision
  summary: "The private service now also owns the opt-in cited research answer path; the Worker proxies it but receives no search or teacher keys."
  source: "browser/src/researchAnswer.ts, browser/src/server.ts, worker/index.js, docs/three-layer-browser.md"
  affects: [browser-service-boundary]

- time: 2026-11-19T11:54:06
  kind: decision
  summary: "Browsers, research, and teacher work stay in the private service; the Worker may proxy a local-miss research request with the teacher disabled."
  source: brain update-truth
  affects: [browser-service-boundary]

- time: 2026-11-19T11:54:08
  kind: note
  summary: "The private research route now also serves a teacher-disabled local-miss fallback; known local answers still never reach it."
  source: "worker/index.js, browser/src/server.ts, browser/src/researchAnswer.ts"
  affects: [local-first-answer-path, web-access-is-not-distillation]

- time: 2026-11-28T11:12:32
  kind: decision
  summary: Rewrote compiled_truth to the new best understanding
  source: "worker/index.js, wrangler.jsonc, docs/production.md"
  affects: [browser-service-boundary]

- time: 2026-11-28T11:12:33
  kind: decision
  summary: "Removed BROWSER_SERVICE_URL from wrangler.jsonc and added sidecarBase(), which ignores a loopback sidecar from a non-loopback origin so /api/status reports research honestly and proxies answer 503 instead of forwarding."
  source: "worker/index.js, wrangler.jsonc, tests/research-status.test.mjs"
  affects: [browser-service-boundary]

- time: 2026-11-28T12:06:01
  kind: decision
  summary: "Public copy now follows the deployment: when /api/status reports research:false, the landing hero, research section, FAQ, settings and studio composer say research is unavailable, the seeker toggle is aria-disabled with its reason, and site.js swaps in the connected sentence only when a service exists. A deployed Worker with no sidecar must not sell research it answers 503 for."
  source: "public/landing.html, public/site.js, public/index.html, public/app.js, public/settings.html, tests/research-availability.test.mjs, tests/memory-page-browser.test.mjs"
  affects: [browser-service-boundary]

- time: 2026-11-28T17:00:41
  kind: reversal
  summary: "Availability copy was only honest on the landing page and the studio composer: /home and /settings still printed research \"ready\", the settings switch offered and stored a preference this deployment cannot honour, /app's research toggle shipped the connected title before status loaded, and the memory page promised research findings. All of them now carry the landing sentence (\"Web research is off on this deployment: no research service is connected\"), the settings switch ships inert with that reason in its title, and tests/research-availability.test.mjs asserts every surface instead of only landing and studio."
  source: "public/home.html, public/settings.html, public/site.js, public/index.html, public/memories.html, tests/research-availability.test.mjs"
  affects: [browser-service-boundary]

- time: 2026-11-28T17:15:26
  kind: decision
  summary: "Reading all five citations measured 17s warm and 20s cold through the private service, with one documentation origin taking 10s of it; a single fetch may wait 15s and official pages are retried, so the phase can outlast the 45s research deadline. The fetch phase now carries its own 20s budget (fetchBudgetMs, default 20s) that stops starting pages and retries once spent, answering from the pages already read. Concurrency measured worse per page (MDN 0.8s serial vs 7.9s at width 2) and a lower page cap would not touch the slow origin, so the bound is time, not page count."
  source: "browser/src/researchAnswer.ts, browser/tests/research-answer.test.mjs"
  affects: [browser-service-boundary]

- time: 2026-11-28T18:33:53
  kind: decision
  summary: "The deployed Worker no longer needs a hosted sidecar for research: worker/research.js answers from Brave and CyReSearch, and the sidecar is preferred only when reachable, so /api/status now reports the provider rather than the sidecar."
  source: "worker/research.js, worker/index.js, docs/production.md"
  affects: [browser-service-boundary, research-search-provider]
