---
id: research-search-provider
title: "Research search provider: keyless DuckDuckGo fallback"
category: decision
status: active
tags: [research, search, provider, security]
created: "2026-11-19T23:26:36"
updated: "2026-11-28T14:06:14"
---

<!-- compiled_truth -->
## Why `search` was false

`browser/src/health.ts` computes `search` from `TAVILY_API_KEY || BRAVE_SEARCH_API_KEY || KILN_SEARXNG_URL`. None existed in `.env`, so `/health` reported `search:false` and `researchAnswer:false`.

A second cause: `npm run browser:start` ran with no `--env-file`, so the service never loaded `.env`.

## What was decided

- Keyless `duckduckgo` provider behind `KILN_DDG_SEARCH=1`.
- CyReSearch MCP behind `KILN_RESEARCH_MCP_URL`: twelve scholarly indexes federated behind one streamable-HTTP endpoint. `browser/src/mcpResearch.ts` initializes once per process, keeps `mcp-session-id` when issued, accepts JSON or SSE, and exposes four tools.
- Provider order is `tavily` > `brave` > `searxng` > `duckduckgo` > `research-mcp`. Literature answers evidence questions, not documentation questions.
- Evidence answers: `answerResearch` takes `searchPapers`, wired only when the MCP URL is set. A query matching study/research/paper/evidence/literature/meta-analysis/systematic review/peer-reviewed/academic/clinical trial/scholarly searches both sources; web keeps three citation slots, two papers follow.
- **Full text and references (2026-11-21):** the server also passes `resolveAccess` and `formatCitation`. For up to two paper records, `answerResearch` calls `get_article_access`, replaces the citation URL with a verified readable copy (HTML preferred, then an open landing page, then PDF), and fetches that HTML into the evidence block. `format_citation` with style `apa` produces a `references` array on the answer, rendered under the sources.
- Every MCP call on this path is best-effort: a failed access lookup keeps the DOI landing page, and a failed format simply yields no reference. A dead MCP never fails a normal answer.
- `POST /api/research/papers` and `/api/research/answer` remain; the answer response gained `references`.
- UI: the research reply stores `references` and `citationsHtml` renders a "References · APA" block.
- `.env.example` documents the variable; `.env` carries the live URL.

## Key boundary

No search or teacher key is referenced in `worker/` or `public/`. The Worker knows only `BROWSER_SERVICE_URL` and receives final JSON, per [[browser-service-boundary]].

## Caveats

DuckDuckGo is a scrape. CyReSearch returns academic records, some non-English, and abstracts are evidence rather than current API truth. `fetch_clean_docs` cannot parse PDFs, so only HTML full text is fetched; a PDF is still used as the citation. Formatting failures are silent by design.

## Evidence

2026-11-21: stubbed tests cover evidence-vs-plain intent, MCP failure tolerance, full-text citation replacement, reference emission, and citation failure. Live on 8788, "Is there evidence that lazy loading images improves Largest Contentful Paint?" returned five citations where the fifth was the journal's PDF download URL, plus two APA references (Jain 2022 Zenodo; Cahyono et al. 2024 JATI). A closed-access React query kept DOI landing pages and produced no references, as designed. Browser suite 38/38, typecheck exit 0. The 8790 service was restarted onto this build (pid 16492).


## Timeline

- time: 2026-11-19T23:26:36
  kind: decision
  summary: "Created this page: Research search provider: keyless DuckDuckGo fallback"
  source: created via brain create-page
  affects: [research-search-provider]

- time: 2026-11-19T23:26:38
  kind: decision
  summary: Rewrote compiled_truth to the new best understanding
  source: "Research provider fix, 2026-11-19"
  affects: [research-search-provider]

- time: 2026-11-19T23:26:39
  kind: decision
  summary: "Added an opt-in keyless DuckDuckGo provider behind KILN_DDG_SEARCH, made browser:start load .env, and verified live cited research end to end."
  source: "Research provider fix, 2026-11-19"
  affects: [research-search-provider, browser-service-boundary]

- time: 2026-11-21T12:08:07
  kind: decision
  summary: Rewrote compiled_truth to the new best understanding
  source: brain update-truth
  affects: [research-search-provider]

- time: 2026-11-21T12:08:07
  kind: decision
  summary: "Added the CyReSearch MCP as a research source: browser/src/mcpResearch.ts, POST /api/research/papers, and a last-resort web_search provider behind KILN_RESEARCH_MCP_URL. Verified against the live endpoint; it is scholarly literature rather than general web search."
  source: "browser/src/mcpResearch.ts, browser/src/server.ts, browser/src/internetResearch.ts, browser/src/health.ts"
  affects: [research-search-provider]

- time: 2026-11-21T12:22:23
  kind: decision
  summary: "Made the CyReSearch MCP reachable from the app: evidence-intent questions now merge scholarly records into the research answer, with web results first and up to two papers after them."
  source: brain update-truth
  affects: [research-search-provider]

- time: 2026-11-21T12:22:23
  kind: decision
  summary: "CyReSearch is now reachable from the app: evidence-intent questions merge up to two paper records into /api/research/answer, verified through the Worker on 8788 with Zenodo and DOI citations."
  source: "browser/src/researchAnswer.ts, browser/src/server.ts, public/index.html"
  affects: [research-search-provider]

- time: 2026-11-21T12:31:33
  kind: decision
  summary: "Research answers now resolve legal full text through get_article_access and emit APA references through format_citation, both best-effort."
  source: brain update-truth
  affects: [research-search-provider]

- time: 2026-11-21T12:31:33
  kind: decision
  summary: "Wired get_article_access and format_citation into evidence answers: citations point at verified legal full text and an APA references block is returned, both best-effort. Verified live with a resolved PDF and two references."
  source: "browser/src/mcpResearch.ts, browser/src/researchAnswer.ts, browser/src/server.ts, public/app.js"
  affects: [research-search-provider]

- time: 2026-11-28T13:54:59
  kind: decision
  summary: "Research is not hosted for this deployment, and the copy now says so where it is read first: the landing research section carries a 'Not available on this deployment' line above its heading, the capability card leads with 'Off on this deployment', and the hero note and studio toggle were already honest. Hosting the sidecar was rejected: it is a loopback Node service needing an always-on host plus search-provider keys that worker/ deliberately never reads."
  source: "public/landing.html, worker/index.ts boundary, docs/production.md"
  affects: [research-search-provider]

- time: 2026-11-28T13:55:00
  kind: decision
  summary: "A research answer must come from text inside the pages, not from links: MAX_DOCS now equals MAX_SOURCES so all five citations are fetched, evidenceFrom ignores snippets entirely (only fetched markdown is evidence), the teacher is given page text and only unread citations (a closed-access paper) keep their blurb, and the snippet-only answer path is gone — when no cited page can be opened the sidecar fails with 'could not read any result page' instead of presenting search blurbs as research. Covered by three new tests: all five pages fetched, unreadable results fail honestly, teacher prompt carries the page not the blurb."
  source: "browser/src/researchAnswer.ts, browser/tests/research-answer.test.mjs"
  affects: [research-search-provider]

- time: 2026-11-28T14:06:14
  kind: reversal
  summary: "The keyless DuckDuckGo path no longer delivers research from this machine. html.duckduckgo.com answers Node's undici fetch with HTTP 202 and a ~15 KB challenge page (curl with the same user agent gets 200 and ten results; changing endpoint, Accept-Language and Sec-Fetch headers made no difference, so the block is on the client fingerprint, not the request). htmlFetch treated 202 as success, so the scrape parsed to zero results and every research call failed as 'no public search results' — a misleading message. htmlFetch now names a 202 challenge, searchDuckDuckGo fails on an unparseable page, and /api/research/search reports it as 503 research_unavailable instead of 500. Practical consequence: reliable research requires TAVILY_API_KEY, BRAVE_SEARCH_API_KEY or KILN_SEARXNG_URL; the scraper is best-effort only."
  source: "browser/src/internetResearch.ts, browser/src/server.ts, live /api/research/search on 8798"
  affects: [research-search-provider]
