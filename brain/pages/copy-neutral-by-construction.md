---
id: copy-neutral-by-construction
title: Section copy names the subject and claims nothing the brief did not
category: decision
status: active
tags: [copy, build, quality, claims]
created: "2026-11-27T18:03:16"
updated: "2026-11-27T18:42:58"
---

<!-- compiled_truth -->
# Section copy quotes the brief, and claims nothing it did not

The section copy library once wrote operational claims the brief never made
("Everything on the menu … is made to order", "Messages are read in the order
they arrive"). The eight-gate ledger passed them because it judged structure,
filler and accessibility, not truth.

## Two sources, nothing else

A composed paragraph is now assembled from exactly two places: the brief's own
phrases, and a neutral label built from the section name and the business name.

`briefFacts(text, details)` in `worker/templates.js` extracts:

- **hours** — a day or weekday run followed by a time ("Monday to Saturday 8am
  to 6pm"), or a time range ("9am to 5pm", "from 9am until 5pm");
- **prices** — every currency amount, with up to two words of label before it
  and a "from" marker when the brief said "prices from £12";
- **dishes** — the items `briefDetails` already read after offering, serving,
  selling, including and similar triggers.

Each section uses only its own facts: the menu lists dishes with the price
stripped, the prices section carries the amounts, the hours section carries the
time phrase. Every phrase is cut from the brief, never generated. A brief that
supplies none of them falls back to the neutral label ("Prices at the florist, so
they can be compared."), because a short honest sentence is the ceiling of what
an empty brief supports.

## Parsing rules learned the hard way

- A decimal point is not a sentence end, so the clause cut ignores `.` before a
  digit. Without this, "espresso for £2.50" became "espresso for £2".
- The last detail trigger often introduces the section list ("with sections for
  Menu, About"). `briefDetails` walks triggers backwards and uses the last one
  that yields real items, so "serving espresso … with sections for Menu" keeps
  the espresso.
- "prices from £12" inside the section clause is a fact, not a section called
  "Prices From £12"; price phrases are stripped before sections are split.
- Item length allows six words, so "flat white for £3.20" survives.

## The check

`buildGates(html, brief)` keeps `no-invented-claims`. It extracts the visible
text of composed sections (`id="brief-section-*"`) and fails when a word from
`CLAIM_WORDS` appears there without appearing in the brief. Because every
supplied fact is quoted from the brief, facts pass by construction; the gate is
the proof that a future branch cannot reintroduce a claim. A page that fails is
refused rather than repaired. Details in [[static-layout-gates]].

## Coverage

`tests/section-details.test.mjs` covers hour phrasing, dish and price extraction,
menu/prices separation, the neutral fallback, the no-invented-claims rule on
fact-bearing pages, and a revision that adds a section while keeping the original
brief's prices. `tests/copy-claims.test.mjs` keeps the library-level guarantee.


## Timeline

- time: 2026-11-27T18:03:16
  kind: decision
  summary: "Created this page: Section copy names the subject and claims nothing the brief did not"
  source: "worker/templates.js, worker/build-skills.js, tests/copy-claims.test.mjs"
  affects: [copy-neutral-by-construction]

- time: 2026-11-27T18:03:18
  kind: decision
  summary: "Composed section copy is neutral by construction, and the ledger rejects unsupplied claims"
  source: worker/build-skills.js
  affects: [copy-neutral-by-construction]

- time: 2026-11-27T18:03:20
  kind: decision
  summary: "Replaced claim-bearing section copy with subject labels, and added no-invented-claims to the build ledger."
  source: worker/templates.js
  affects: [copy-neutral-by-construction]

- time: 2026-11-27T18:42:56
  kind: decision
  summary: "Composed copy quotes the brief's hours, prices and dishes, and stays neutral where it supplied none"
  source: worker/templates.js
  affects: [copy-neutral-by-construction]

- time: 2026-11-27T18:42:58
  kind: decision
  summary: "Composed sections now quote brief-supplied hours, prices and dishes, neutral otherwise; fixed decimal, trigger and section-label parsing."
  source: worker/templates.js
  affects: [copy-neutral-by-construction]
