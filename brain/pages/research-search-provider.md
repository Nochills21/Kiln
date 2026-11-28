---
id: research-search-provider
title: "Research search provider: keyless DuckDuckGo fallback"
category: decision
status: active
tags: [research, search, provider, security]
created: "2026-11-19T23:26:36"
updated: "2026-11-28T18:33:52"
---

<!-- compiled_truth -->
## Two paths, one contract

The private browser service still does research with a real browser for local
use. A deployed Worker could never reach it, so `worker/research.js` is the path
a deployment actually runs, and both return the same
`{ query, answer, citations, references, mode }` shape.

## Providers

- **Brave Search** (`BRAVE_SEARCH_API_KEY`, alias `BRAVE_API_KEY`) for web
  questions: one HTTPS call, then the Worker reads up to three result pages with
  its own extractor. A search blurb is a pointer, never the answer.
- **CyReSearch** (`RESEARCH_MCP_URL`, set in `wrangler.jsonc`) for evidence
  questions: streamable-HTTP MCP, `search_research` fanned across twelve
  scholarly indexes, `get_article_access` followed when it reports a verified
  HTML copy. No key.
- Provider order: a literature-shaped question prefers the scholarly index; a
  general question needs a web index. With only the scholarly index, a general
  question answers **422 `research_no_web_index`** rather than citing papers
  about something else.
- The keyless DuckDuckGo scrape stays a local-only fallback: it answers `202`
  anti-bot from a datacenter, which is why the deployment never depended on it.

## Honesty of the availability copy

`/api/status` reports `research` (either provider), `researchWeb` and
`researchPapers`. The landing, settings and composer switch from "off on this
deployment" to a connected sentence from that status; settings names which
capability is connected, because "web research is on" would be false on a
literature-only deployment. Adding the Brave key needs no redeploy.

## Measurements and limits

- `search_research` measured 11.8s alone on 2026-11-28, so the total budget is
  22s; a 9s budget made every evidence question a timeout.
- Full-text lookup, composition and APA references must not run serially after
  that search. References are formatted locally from the record's own fields
  (`apaReference`) instead of a `format_citation` round trip.
- Answers are extractive: sentences that mention the question, English-only
  when the question is English (the federated index returns Indonesian and
  Russian records), one or two per source, cited with the numbers the UI knows.
- Only cited sources are returned, renumbered from 1; unused search results are
  not dressed up as sources.
- Page fetching is public-http(s) only, refuses loopback, private ranges,
  non-80/443 ports and credentials in the URL, caps a page at 4,000 characters
  and the whole request at 22s, and maps an abort to `research_timeout`.

## Evidence

2026-11-28 live through the Worker handler against
`https://cyresearch.ry0x7.tech/api/mcp`: status `research:true,
researchWeb:false, researchPapers:true`; an LCP question answered in 7.3s with
one cited Zenodo paper and its APA reference, the Indonesian result dropped.
Focused suite 10/10; full suite 513/513.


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

- time: 2026-11-28T18:33:52
  kind: decision
  summary: "A deployed Worker now answers research itself: Brave for the web, CyReSearch for literature, page text read in the Worker, and /api/status reports which capability is connected."
  source: "worker/research.js, worker/index.js, tests/research-worker.test.mjs, 2026-11-28"
  affects: [research-search-provider]
