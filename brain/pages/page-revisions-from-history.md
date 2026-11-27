---
id: page-revisions-from-history
title: "Page revisions are rebuilt from the conversation, not from client HTML"
category: decision
status: active
tags: [build, revisions, pages, quality]
created: "2026-11-27T17:53:07"
updated: "2026-11-27T17:53:12"
---

<!-- compiled_truth -->
# Page revisions are rebuilt from the conversation, not from client HTML

After a build, "make the header teal" or "drop the About section" is an
instruction about the page already handed over. `pages.revise(messages)` in
`worker/templates.js` rebuilds it; `worker/index.js` consults it **before**
`pages.match`, because "add a FAQ section" otherwise reads as a brief for a
business called FAQ and builds a one-section page (this was the bug the first
implementation shipped with).

## How the edit is understood

`editIntent(text)` accepts a short, non-question message with an edit verb and
either:

- a colour the accent map already knows, when the message also names chrome
  this builder owns (header, hero, nav, accent, theme, headings, buttons, form)
  or is six words or fewer ("make it teal");
- a section label in `EDIT_SECTIONS` (About, Contact, Features, Menu, Opening
  Hours, Prices, Services, Team, FAQ, Reviews, Location, Reservations, Gallery,
  Newsletter, Blog, Delivery, Returns) with an add or remove verb.

Section matching is word containment, so "drop the hours section" removes
"Opening Hours". Anything else — questions, fragments, "make the contact form
wider" — falls through to chat.

## Rebuilding

The base is the nearest earlier user turn that `match` itself resolves to a
page. Every user turn between that base and now must also be an edit, or the
conversation moved on and the revision is refused. Edits are applied in order,
so "make the header teal" then "add a FAQ section" keeps both; the page is then
composed again from the base brief with the revised sections and accent.

A taught page with no composed sections (contact, pricing, product, blog) keeps
its taught body: only its accent can be revised. Removing every section is
refused rather than shipping an empty page.

## The ledger and the copy rules still apply

`revise` returns the same page object shape as `match`, so `pageReply` →
`builtReply` → `gateBuild` is unchanged: design pass, up to two repair rounds,
and no HTML at all if a gate still fails. Added sections use the existing
`sectionCopy` library, so no new claims and no invented brief facts enter the
copy. `pageDone` says "Rebuilt the …" rather than "Built a …" when the page
carries `revised: true`.

## Limits

App builds are not revised by this path. Copy, tagline, typography and layout
edits are not parsed yet. Section nav is still `href="#brief-section-N"` (see
[[srcdoc-preview-hash-navigation]]).

Tests: `tests/revisions.test.mjs` covers intent parsing, add/remove/colour,
accumulation, refusal after an intervening turn, gate passage and the route
wiring.


## Timeline

- time: 2026-11-27T17:53:07
  kind: decision
  summary: "Created this page: Page revisions are rebuilt from the conversation, not from client HTML"
  source: "worker/templates.js, worker/index.js, tests/revisions.test.mjs"
  affects: [page-revisions-from-history]

- time: 2026-11-27T17:53:09
  kind: decision
  summary: Follow-up edits rebuild the last page through the same ledger
  source: worker/templates.js
  affects: [page-revisions-from-history]

- time: 2026-11-27T17:53:12
  kind: decision
  summary: "Revision turns rebuild the last page from the base brief plus ordered edits, before page matching, through the existing ledger."
  source: worker/index.js
  affects: [page-revisions-from-history]
