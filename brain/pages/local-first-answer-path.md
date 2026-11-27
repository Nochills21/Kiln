---
id: local-first-answer-path
title: Keep the answer path local
category: decision
status: active
tags: [architecture, worker, models]
created: "2026-11-18T10:16:08"
updated: "2026-11-19T11:53:33"
---

<!-- compiled_truth -->
## What was decided

The public answer path stays local-first, but it is no longer retrieval-only. `POST /api/chat` uses Kiln's own weights and behavior rules, then `worker/synthesis.js` composes a reply from the memories that fit the question. It does not call DeepSeek, Nemotron, or another hosted model while the user waits.

- Known questions make no outbound request. Page and app briefs still build locally.
- If no memory clears the confidence gate, the route may proxy the question to the private `/api/research/answer` service with `allowTeacher: false`. The Worker holds no search or teacher key and never calls a teacher.
- The explicit **Web research** toggle is still a separate path. It may use a configured private teacher to summarize untrusted web evidence; that does not change the local chat path.
- Tests assert that a known chat answer makes no outbound request, that page/app briefs build locally, and that automatic miss research sends `allowTeacher:false`. A separate test covers an unavailable research service falling back to the honest miss.

Teacher models remain offline training and distillation inputs for the local model. Any browser, research, QA, or teacher work belongs to the private Node service and agent runtimes, reached through explicit private interfaces. See [[browser-service-boundary]] and [[grounded-synthesis-and-web-fallback]].

## Alternatives considered

- Proxy every reply to a hosted teacher — rejected; it would erase the owned-model premise and put a teacher in the public request path.
- Use a hosted model only for composition — rejected; local composition keeps known answers offline and inspectable.
- Return the single best stored answer — rejected; it cannot combine related knowledge or explain a different angle.
- Use a hosted model only for page briefs — rejected; page generation can be deterministic and cheaper to verify.
- Put teacher calls behind a Worker feature flag — rejected for the public product; it would still make the Worker a proxy.

## Consequences

- New capabilities must be implementable with local weights, deterministic code, or a separate Node service.
- Composition can differ from the retrieval source when a related memory leads. `reply.source` stays the retrieval provenance; `reply.synthesis` names the lead and all contributing memories.
- A web-backed miss needs a configured search provider in the private service. Without one, the user gets the honest local miss.
- Page quality improves through tests and taught shapes, not by adding a runtime model dependency.
- The Worker bundle must stay free of browser code, SQLite, research keys, and teacher keys.


## Timeline

- time: 2026-11-18T10:16:08
  kind: decision
  summary: "Created this page: Keep the answer path local"
  source: repository contract and docs
  affects: [local-first-answer-path]

- time: 2026-11-18T10:16:35
  kind: decision
  summary: Documented the no-request-time-outbound-model contract
  source: "worker/index.js, tests/model.test.mjs, tests/chat-route.test.mjs"
  affects: [local-first-answer-path]

- time: 2026-11-18T13:02:20
  kind: decision
  summary: "Exact user-authored persona examples take precedence over the built-in greeting and thanks replies in /api/chat; the route test covers hello and thanks."
  source: "worker/index.js, worker/engine.js, tests/chat-route.test.mjs"
  affects: [local-first-answer-path]

- time: 2026-11-18T13:14:36
  kind: decision
  summary: "Added an explicit opt-in Web research exception: /api/chat stays local, while /api/research/answer proxies only to the private service and never calls a teacher in the Worker."
  source: "worker/index.js, browser/src/server.ts, public/app.js, tests/chat-route.test.mjs"
  affects: [local-first-answer-path]

- time: 2026-11-18T13:16:11
  kind: note
  summary: "Clarified that research synthesis lives in the private service and is opt-in; the local /api/chat path still uses only weights, behaviour rules, and the page builder."
  source: "brain/pages/browser-service-boundary.md, worker/index.js"
  affects: [local-first-answer-path]

- time: 2026-11-18T13:31:23
  kind: evidence
  summary: "Implemented deterministic multi-part planning and multi-memory composition; combined answers only when every part clears the local gate."
  source: worker/thinking.js
  affects: [local-first-answer-path]

- time: 2026-11-19T11:53:30
  kind: decision
  summary: "Known answers stay local and are composed from grounded memories; only a local miss may proxy to private research, with the teacher disabled."
  source: brain update-truth
  affects: [local-first-answer-path]

- time: 2026-11-19T11:53:33
  kind: evidence
  summary: "Live /api/chat returned a composed two-memory answer; a live miss attempted the private research service and fell back because search is unconfigured."
  source: "curl against http://127.0.0.1:8788/api/chat, /api/status, private /health"
  affects: [grounded-synthesis-and-web-fallback]
