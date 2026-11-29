---
id: research-toggle-scope
title: The research toggle names what this deployment can search
category: decision
status: active
created: "2026-11-29T13:30:27"
updated: "2026-11-29T13:47:45"
---

<!-- compiled_truth -->
## The problem

`/api/status` on the live deployment reports `research: true, researchWeb: false,
researchPapers: true`. The toggle was enabled by `status.research` alone and said
"Web research", so turning it on sent an ordinary question to
`/api/research/answer`, which correctly answered 422 `research_no_web_index`.

## Scope, in one place

`public/research-scope.js` maps the status flags to `web | papers | off |
unknown` (`researchWeb` wins, then `researchPapers`, then `research`; a status
without the finer flags is read as `papers`, the conservative choice). It holds
`EVIDENCE_QUERY`, a copy of `isLiteratureQuery` from `worker/research.js`, and
`tests/research-scope.test.mjs` asserts the two agree on a query set, because a
client that guesses differently either sends a question the route rejects or
keeps one it could have answered.

`researchAppliesTo(text, status)` is the gate: `off` never sends, `papers` sends
only evidence questions, `web` and `unknown` send anything. The studio calls it
before `researchReply`, so a general question on a literature-only deployment is
answered locally and never reaches the route. The route's 422 stays as it was:
it is the honest answer for a direct API caller.

## Copy follows the scope

- Toggle: `Web research` / `Scholarly search` / `Research off`, with a title per
  scope (`data-label-*`, `data-title-papers`). The papers title says general web
  search needs a search key.
- Composer note: a `data-papers` sentence says the deployment has a scholarly
  index and no web search, that evidence questions use it, and that every other
  question stays local. The placeholder becomes "Ask about a study, a paper, or
  the evidence…".
- Thinking steps: the `scholarly-index` route, with steps that name the index
  rather than the web.
- Settings: `data-papers` variants for the research paragraph and the default
  switch; the runtime row reads "papers only" rather than "ready"; the switch's
  title and toasts say "scholarly search".
- The chat status event now carries `researchWeb`/`researchPapers` too, for a
  client painting from that instead of `/api/status`.

## A transcript chip is a fact about the answer, not the deployment

`researchReply` records `reply.researchScope` (`papers` or `web`, taken from the
status at the moment the question was sent), and `researchLabel(message, status)`
in `research-scope.js` prints the chip from that field. Reading the current
status instead meant a deployment that added a web key relabelled old
papers-only answers as "web research · cited", and one that lost its key
relabelled old web answers — the chip described the deployment, not the message.
`researchScope` was only ever about what the *next* send would do.

Messages stored before the field existed fall back to `researchScope(status)`,
which is what the chip showed when they were rendered. `researchLabel` is a pure
function in `research-scope.js` so the rule has a direct test: a message
labelled `papers` keeps that label under a web status and vice versa.

## Evidence

Local run with `wrangler dev --var 'BROWSER_SERVICE_URL:'` produced exactly the
production shape (`research: true, researchWeb: false, researchPapers: true`). In
the browser at `/app`: the toggle read "Scholarly search", `aria-disabled` false,
the papers note and title rendered, the placeholder changed on toggle. With the
toggle on, "how does a heat pump move heat" produced a local reply ("recalled ·
composed") with only `POST /api/chat` in the network log, and "Is there evidence
that lazy loading improves Largest Contentful Paint?" produced
`POST /api/research/answer` (502 here because the public index is not reachable
from this machine). Layout: the 95px "Scholarly search" label does not overlap
Send or overflow the composer bar at 390px. Full suite 548/548, page tests 25/25.

2026-11-29, transcript-chip fix: `tests/research-scope.test.mjs` passes 6/6 with
the new label test (`papers` under a web status, `web` under a papers status, and
the legacy fallback), and `npm run typecheck` is clean. The chip was not viewed
in a browser for this change.


## Timeline

- time: 2026-11-29T13:30:27
  kind: decision
  summary: "Created this page: The research toggle names what this deployment can search"
  source: created via brain create-page
  affects: [research-toggle-scope]

- time: 2026-11-29T13:30:27
  kind: decision
  summary: "Scope mapping, client-side gate for general questions, copy per scope, live evidence"
  source: "public/research-scope.js, public/app.js, public/index.html, public/site.js, public/settings.html, worker/index.js, 2026-11-29"
  affects: [research-toggle-scope]

- time: 2026-11-29T13:47:45
  kind: decision
  summary: "Transcript chips now read the scope stored on each answer, not the current status"
  source: "public/research-scope.js, public/app.js, tests/research-scope.test.mjs, 2026-11-29"
  affects: [research-toggle-scope]

- time: 2026-11-29T13:47:45
  kind: reversal
  summary: "Chip label now comes from reply.researchScope stored with the answer; the earlier status-driven chip would relabel old answers when a deployment's indexes change"
  source: "public/research-scope.js, public/app.js, tests/research-scope.test.mjs, 2026-11-29"
  affects: [research-toggle-scope]
