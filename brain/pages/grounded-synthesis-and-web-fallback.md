---
id: grounded-synthesis-and-web-fallback
title: Kiln composes answers and only misses use the web
category: decision
status: active
tags: [synthesis, web, architecture, local-first]
created: "2026-11-19T11:53:08"
updated: "2026-11-22T13:30:17"
---

<!-- compiled_truth -->
## What was decided

`POST /api/chat` no longer returns the one stored answer whose prompt matched best. Retrieval now produces evidence; `worker/synthesis.js` composes the reply from the memories that actually fit the question.

- Related memories must cover the question and may miss at most one content word. This rejects lookalikes such as SQL-injection advice for a prompt-injection question, or GitHub Pages for an S3 question.
- The lead is chosen by intent. A general mechanism memory can lead over a narrow caveat ("how does a heat pump work?"); a method the user named stays the lead ("center a div with flexbox").
- Added material is labelled as another approach, a caveat, a comparison, or a related detail. Every sentence still comes from a trained memory.
- A single how-to/list memory with several points is rendered as grounded bullets instead of replaying the stored paragraph.
- Exact user-authored persona examples remain exact and skip composition.
- `reply.source` stays the retrieval provenance for evaluation; `reply.synthesis` records the lead and every contributing prompt. `composed` is true when the answer was composed or restructured.

When no local memory clears the confidence gate, `/api/chat` may call the private `/api/research/answer` with `allowTeacher: false`. The answer must be citation-bearing and the citations travel to the transcript. Known local answers still make no outbound request. The explicit Web research toggle remains available and may use a configured private teacher.

If the private service has no search provider, automatic research returns no usable answer and the local honest miss is streamed instead. In this workspace `/health` reports `search:false` and `teacher:false`, so the live fallback is wired but cannot return web evidence until a provider is configured.

See [[local-first-answer-path]], [[web-access-is-not-distillation]], and [[browser-service-boundary]].

## Alternatives considered

- **Proxy every reply to a hosted teacher** — rejected; it would erase the owned local model and put a teacher in the public request path.
- **Keep returning the best stored answer** — rejected by the request; it cannot combine related knowledge or explain a different angle.
- **Append every lexical neighbour** — rejected; it added SQL-injection and alternative-hosting advice to questions about a different constraint.
- **Use a hosted model only for composition** — rejected for the same request-time teacher boundary; local composition keeps the answer path inspectable and offline for known questions.

## Consequences

- Known questions stay local and composed; only a genuine miss can leave the Worker, and that call cannot use a teacher.
- The answer text and the retrieval provenance can differ when a related memory leads. The inspector's `synthesis` metadata names the lead and all contributing memories.
- `tests/model.test.mjs` covers multi-memory composition, named-method leading, constraint rejection, and single-source structuring.
- `tests/chat-route.test.mjs` covers automatic cited research with `allowTeacher:false` and the honest fallback when research fails.
- Web fallback still requires a configured search provider in the private service. No key belongs in the Worker.


## Timeline

- time: 2026-11-19T11:53:08
  kind: decision
  summary: "Created this page: Kiln composes answers and only misses use the web"
  source: "conversation: stop replaying saved answers; think from Kiln's knowledge and web access"
  affects: [grounded-synthesis-and-web-fallback]

- time: 2026-11-19T11:53:11
  kind: decision
  summary: "A local composer turns retrieved memories into a new answer; only a local miss may call the private web research service, with the teacher disabled."
  source: brain update-truth
  affects: [grounded-synthesis-and-web-fallback]

- time: 2026-11-19T11:53:14
  kind: decision
  summary: Replaced exact saved-answer replay with grounded multi-memory composition and added a local-miss web fallback that disables the teacher.
  source: "worker/synthesis.js, worker/engine.js, worker/index.js, public/app.js, tests"
  affects: [local-first-answer-path, web-access-is-not-distillation, browser-service-boundary]

- time: 2026-11-21T13:11:47
  kind: evidence
  summary: "The no-teacher research fallback now answers from fetched pages instead of page chrome: it ranks substantive sentences across CleanDocs, strips breadcrumbs/bylines/promos, dedupes, and composes a first-person citation-bearing paragraph naming how many pages it read. Live Node 24 query through /api/chat read 2 pages and returned 4 substantive sentences; 39/39 browser tests and 10/10 research tests pass."
  source: "browser/src/researchAnswer.ts, browser/tests/research-answer.test.mjs, live /api/chat probe"
  affects: [grounded-synthesis-and-web-fallback]

- time: 2026-11-21T14:41:34
  kind: evidence
  summary: "Live chat fallback audit (Python 3.14 docs, COP31 news, Bun vs Node, Cloudflare cron how-to): all four resolved through cited research, but extraction still selected article ledes/live-blog chrome, lost the official Python docs page, flattened a comparison table, and dropped the Wrangler config/code example. All queries were local misses before research."
  source: "live POST /api/chat at http://127.0.0.1:8788 on 2026-11-21; private /health reported search:true and researchAnswer:true"
  affects: [composed-recall-voice, local-first-answer-path]

- time: 2026-11-21T14:47:44
  kind: decision
  summary: "Research answers now become local model lessons only when they pass a quality gate: strip the private answerer opener and article ledes, remove citation markers, require a public source and substantive prose, and reject live-blog chrome, flattened tables and how-tos without code or numbered steps. The original user prompt is the learned example prompt."
  source: "public/research-learning.js, public/app.js, tests/research-learning.test.mjs"
  affects: [grounded-synthesis-and-web-fallback, local-first-answer-path]

- time: 2026-11-21T16:49:29
  kind: decision
  summary: "Research extraction now ranks structured evidence, not flattened prose: fenced code and Markdown or ASCII tables are preserved, live-blog chrome/article ledes/captions/reference furniture are filtered, official docs receive a score boost and one query-specific official sentence is reserved, and docs are fetched serially in authority order with fallback when a page is blocked. The automatic research timeout rose to 20s so the serial official-doc path can finish."
  source: "browser/src/researchAnswer.ts, worker/index.js"
  affects: [grounded-synthesis-and-web-fallback, research-search-provider]

- time: 2026-11-21T16:49:36
  kind: evidence
  summary: "Reran the four audit queries through POST /api/chat on the rebuilt service: Python 3.14 now leads with the official docs PEP 779 free-threaded release note; COP31 returns the 9-20 November Antalya date/location without live-blog key-event/sign-off text; Wrangler returns a fenced wrangler.jsonc triggers block plus official prose; Bun preserves fenced benchmark/TypeScript output, and a comparison-table fixture plus a prior live run preserve the 106k/44k ASCII table. The final Bun live result did not contain the table because that run's fetched pages omitted it, so table support is covered by tests rather than every live result. Focused extractor tests 15/15, typecheck exit 0, full suite 262/264 with the two known lesson-data failures."
  source: "live POST /api/chat at http://127.0.0.1:8788 on 2026-11-21; browser/tests/research-answer.test.mjs; npm run typecheck; npm test"
  affects: [grounded-synthesis-and-web-fallback]

- time: 2026-11-22T10:46:52
  kind: decision
  summary: "Automatic research now requires an information-seeking turn; greetings and meta messages such as \"yo\" and \"I need to teach you something\" stay in deterministic local behavior."
  source: "worker/index.js, worker/behavior.js, tests/chat-route.test.mjs, 2026-11-22"
  affects: [grounded-synthesis-and-web-fallback, local-first-answer-path]

- time: 2026-11-22T12:00:51
  kind: decision
  summary: "Automatic research now accepts bare relation noun phrases such as \"capital of Iceland\" while greetings, acknowledgements and product/meta messages stay local; focused gate and chat-route regression tests cover both sides."
  source: "worker/index.js, tests/research-gate.test.mjs, tests/chat-route.test.mjs, 2026-11-22"
  affects: [local-first-answer-path]

- time: 2026-11-22T13:30:17
  kind: reversal
  summary: "Automatic-research guards now match whole conversational messages or complete narrow phrases instead of message prefixes. A polite research question such as \"Can you help me find the capital of Iceland?\" reaches research; only complete greetings, acknowledgements and meta turns stay local."
  source: "worker/index.js, tests/research-gate.test.mjs, tests/chat-route.test.mjs, 2026-11-22"
  affects: [local-first-answer-path]
