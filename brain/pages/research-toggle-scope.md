---
id: research-toggle-scope
title: The research toggle names what this deployment can search
category: decision
status: active
created: "2026-11-29T13:30:27"
updated: "2026-11-29T13:30:27"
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
- Thinking steps and the transcript chip: `scholarly-index` route and
  "papers · cited" instead of "web research · cited".
- Settings: `data-papers` variants for the research paragraph and the default
  switch; the runtime row reads "papers only" rather than "ready"; the switch's
  title and toasts say "scholarly search".
- The chat status event now carries `researchWeb`/`researchPapers` too, for a
  client painting from that instead of `/api/status`.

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
