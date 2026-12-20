---
id: light-research
title: Research stays on but light
category: decision
status: active
tags: [research, privacy, runtime]
created: "2026-12-17T14:28:58"
updated: "2026-12-17T14:28:58"
---

<!-- compiled_truth -->
Research remains enabled by default, but only as light research.

- The Worker's `/api/research/answer` proxy forwards only `{ query, allowTeacher: false }`; client-supplied `allowTeacher`, `maxResults` and `maxDocs` are ignored. Automatic chat research already sent `allowTeacher: false`.
- The private service makes teacher-written answers opt-in (`allowTeacher === true`), so an outside model writes an answer only when a developer tool asks explicitly.
- One pass: at most five sources, the existing fetch and timeout budgets, extractive composition with citations.
- The deep interactive research browser (`/api/research/browse`) stays private to the sidecar and is never proxied by the Worker; a test pins this.


## Timeline

- time: 2026-12-17T14:28:58
  kind: decision
  summary: "Created this page: Research stays on but light"
  source: owner decision 2026-12-17
  affects: [light-research]

- time: 2026-12-17T14:28:58
  kind: decision
  summary: "One search pass composed from fetched pages; no outside model writes research answers through the Worker"
  source: owner decision 2026-12-17
  affects: [light-research]
