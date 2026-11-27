---
id: web-access-is-not-distillation
title: "Web access is a capability, not a distillation outcome"
category: decision
status: active
tags: [web, research, distillation, architecture, autonomy]
created: "2026-11-18T10:29:12"
updated: "2026-11-19T11:53:51"
---

<!-- compiled_truth -->
## What was decided

Live web access is a separate product capability, not something more teacher distillation can produce. A Nemotron session can add validated Q&A pairs to `model/corpus.json` and retrain `model/weights.js`; it cannot give the Worker a browser, a search provider, or an autonomous tool loop.

Web access now has two entry points, both outside the Worker's trust boundary:

- **Explicit Web research toggle.** The client calls `/api/research/answer`; the private service searches, fetches at most three clean docs, and returns a cited answer. It may ask a configured private teacher to synthesize only the untrusted-wrapped evidence. A teacher outage falls back to an extractive answer.
- **Automatic local-miss fallback.** If no local memory clears the confidence gate, `/api/chat` calls the same private route with `allowTeacher: false`. The Worker receives only the cited JSON and streams it into the transcript. Known local answers never leave the Worker.

`worker/index.js` exposes only a same-origin proxy. The Worker has no search key, no teacher key, and no browser code. Fetched pages and snippets are sanitized and wrapped as `<untrusted_web_content>` before any teacher sees them. Citations come from the server source list, not model-supplied URLs.

The path is still **unconfigured** in this workspace: `/health` reports `search:false`, `researchAnswer:false`, and `teacher:false`. A live `/api/chat` miss attempted the fallback and correctly returned the honest local miss. That is expected, not a successful live-research claim. Set one search provider (`TAVILY_API_KEY`, `BRAVE_SEARCH_API_KEY`, or `KILN_SEARXNG_URL`) in the private service to enable web-backed answers.

## What real web access requires

1. An explicit tool decision or a genuine local miss; known local answers never auto-escalate.
2. A configured search provider inside the private service, never the Worker.
3. A server-side fetch/search boundary with citations, timeouts, source limits, and untrusted-content handling. This exists.
4. Tests for signed-out/private requests, prompt-injection text, private-network URLs, and the no-provider case.
5. An evaluation that shows when web-backed answers are better than an honest "not trained" reply.

## Why

More Q&A pairs improve the small model's phrasing and coverage. They do not create an independent planner, tool runtime, or web client. The research path is separate so known answers do not silently become a proxy for a hosted teacher, and so search/teacher credentials stay in one private process.

See [[grounded-synthesis-and-web-fallback]] and [[local-first-answer-path]].


## Timeline

- time: 2026-11-18T10:29:12
  kind: decision
  summary: "Created this page: Web access is a capability, not a distillation outcome"
  source: "User goal: let Nemotron teach Kiln toward independent thinking and web access"
  affects: [web-access-is-not-distillation]

- time: 2026-11-18T10:29:12
  kind: decision
  summary: Recorded the boundary between offline teaching and live web access
  source: "browser/src/server.ts, browser/src/internetResearch.ts, brain/local-first-answer-path"
  affects: [web-access-is-not-distillation]

- time: 2026-11-18T13:14:33
  kind: decision
  summary: "Built the private research answer path: explicit UI opt-in, private service synthesis with citations, extractive fallback, and a Worker proxy that never calls a teacher."
  source: "browser/src/researchAnswer.ts, browser/src/server.ts, worker/index.js, public/app.js, browser/tests/research-answer.test.mjs, tests/chat-route.test.mjs"
  affects: [web-access-is-not-distillation]

- time: 2026-11-18T13:31:24
  kind: evidence
  summary: "Connected private web evidence to offline distillation batches; evidence stays untrusted and never enters the Worker."
  source: scripts/distill.mjs
  affects: [web-access-is-not-distillation]

- time: 2026-11-19T11:53:49
  kind: decision
  summary: "Web access is separate from distillation; it is used by the explicit research mode and by chat only after a local miss, with the teacher disabled."
  source: brain update-truth
  affects: [web-access-is-not-distillation]

- time: 2026-11-19T11:53:51
  kind: decision
  summary: "Automatic chat fallback uses only the private research service, sends allowTeacher:false, and streams server-selected citations; known answers remain local."
  source: "worker/index.js, browser/src/researchAnswer.ts, browser/src/server.ts, tests/chat-route.test.mjs"
  affects: [local-first-answer-path, grounded-synthesis-and-web-fallback, browser-service-boundary]
