---
id: build-skills-on-every-build
title: Three build skills run on every build
category: decision
status: active
tags: [build, design, gates, quality]
created: "2026-11-25T16:19:40"
updated: "2026-11-25T17:16:08"
---

<!-- compiled_truth -->
# Three build skills run on every build

`gateBuild` in `worker/build-skills.js` is the last thing before a build is
handed over, and `builtReply` in `worker/index.js` calls it. `builtReply` is the
only function both build paths return through (`pageReply` → template,
`appReply` → app), so a build cannot skip the pass by taking a different branch.

## The ledger decides, it does not just report

`gateBuild({ html, brief })` runs the design pass, then the eight gates. If any
gate fails it takes up to two mechanical repair rounds over the failing gates
only, and then re-measures:

- `no-placeholder-copy` — unfilled `{{slot}}` expressions and meta sentences are
  **removed**, never filled with invented words;
- `anchors-resolve` — a link with no target keeps its label and loses the link;
- `controls-labelled` — a control with no label gets an `aria-label` from its
  placeholder, name or id;
- `document-shell` — missing doctype or title are added from the `h1`.

`no-template-filler` and `balanced-structure` are declared unrepairable: filler
copy cannot be rewritten honestly and a broken tree must not be guessed at.

When a gate still fails, `gateBuild` returns `html: null` — there is nothing to
ship — and `builtReply` returns a clarify reply (`mode: 'clarify'`, no `page`,
`buildFailure: [...]`, `meta.buildFailure`). The sentence names the failing
checks from `buildFailedLine` and says nothing is in the preview.

## frontend-design — repairs the generated-page tells

Conservative, mechanical repairs only; the page is never restructured.

- removes `text-transform: uppercase` label treatments;
- removes `→` / `➔` / `➜` suffixes from link and button text;
- rewrites middle-dot meta strings (`A · B · C`) as commas;
- retargets an in-page link whose `#target` is missing to the section whose
  heading carries the same words, and removes links with nowhere to go;
- injects the accessibility floor when absent: `:focus-visible`, a
  `prefers-reduced-motion` block, `<meta name="viewport">`, `<html lang>`.

## unlazy — the eight gates

`no-placeholder-copy`, `no-template-filler`, `document-shell`,
`balanced-structure`, `anchors-resolve`, `controls-labelled`,
`accessibility-floor`, `no-generated-tells`.

The placeholder gate matches the `{{slot}}` form rather than bare braces, because
legitimate CSS (`@media(...){.a{...}}`) contains `}}`.

`controls-labelled` requires each control to carry `for`/`id`, an
`aria-label(ledby)` or to sit inside its own `<label>`. An earlier version tested
the document for "a label somewhere before an input", which passed every page
that had one labelled field and hid the unlabelled ones beside it.

`tests/build-skills.test.mjs` runs the ledger over every brief the repository
ships (86 builds) and drives the hand-off itself: a passing page is returned, a
page with `Your site` filler comes back as a clarify reply with no HTML, a page
with a dead link plus an unnamed control is repaired and shipped, and an
unclosed `<section>` is refused.

## find-skills — names the specialist skills the brief needs

A local catalogue maps brief words to skills the user could install
(`react-best-practices`, `accessibility-audit`, `seo`, `web-design`,
`data-tables`, `checkout`, `testing`, `deploy`), capped at three. The Worker has
no request-time network, so these are surfaced in the reply meta as
recommendations — never installed and never pretended to have run.

See [[page-builder-understand-plan-build]] and [[srcdoc-preview-hash-navigation]].


## Timeline

- time: 2026-11-25T16:19:40
  kind: decision
  summary: "Created this page: Three build skills run on every build"
  source: "worker/build-skills.js, 2026-11-25"
  affects: [build-skills-on-every-build]

- time: 2026-11-25T16:19:53
  kind: decision
  summary: "frontend-design, unlazy and find-skills run inside builtReply, the single choke point for page and app builds"
  source: "worker/build-skills.js, tests/build-skills.test.mjs, 2026-11-25"
  affects: [build-skills-on-every-build]

- time: 2026-11-25T17:15:31
  kind: decision
  summary: "The unlazy ledger now blocks the hand-off, it no longer just reports. gateBuild() runs the design pass, then up to two mechanical repair rounds (strip unfilled slots, drop dead links keeping their labels, name unlabelled controls, complete the document shell), and returns html:null if any gate still fails. builtReply then returns a clarify reply naming the failed checks, with no page and meta.buildFailure. Fixing the repair exposed a weak gate: controls-labelled accepted any input that had *some* label earlier in the document; it now requires the control to sit inside its own <label>"
  source: "worker/build-skills.js, worker/index.js, worker/personality.js, tests/build-skills.test.mjs, 2026-11-25"
  affects: [build-skills-on-every-build]

- time: 2026-11-25T17:16:08
  kind: decision
  summary: "Three skills run inside builtReply, and the unlazy ledger now decides the hand-off: a page that still fails after the repair rounds is replaced by a clarify reply that names the failed checks, with no HTML and meta.buildFailure set"
  source: "worker/build-skills.js, worker/index.js, 2026-11-25"
  affects: [build-skills-on-every-build]
