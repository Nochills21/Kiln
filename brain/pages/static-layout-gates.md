---
id: static-layout-gates
title: "Layout gates read the CSS, not a rendered box"
category: decision
status: active
tags: [build, layout, gates, css]
created: "2026-11-27T18:10:32"
updated: "2026-11-27T18:10:36"
---

<!-- compiled_truth -->
# Layout gates read the CSS, not a rendered box

The ledger could catch a placeholder sentence, a dead anchor or an invented
claim, but not a control that overhangs its container. The composed contact
field was the live case: `width:100%; padding:.65rem .8rem; border:1px solid`
with no `box-sizing`, so every input was wider than the form. Half the taught
templates had the same rule.

## Two static gates

`layoutDefects(html)` in `worker/build-skills.js` parses the document's
`<style>` blocks (flat selector/declaration pairs) and the inline `style` of
form controls. It reports a box that declares `width: 100%` and horizontal
padding or border, when the effective box model does not put those inside the
width.

- `form-fields-fit`: `<input>`, `<textarea>` and `<select>` cases, including
  inline-styled fields.
- `box-model-fit`: the same defect on any other element (a padded full-width
  card), kept separate so the field failure a visitor notices first is named
  first.

Both are static: no DOM, no layout engine, so they run on every build in the
Worker. `box-sizing: border-box` on the rule, on the field tags, or a universal
`*` rule clears the defect. Insets are read in px, rem and em; a rule may come
from anywhere in the stylesheet and media-query contents are treated as
unconditional, which errs toward reporting.

## The repair

The frontend-design pass adds one universal rule,
`*, *::before, *::after { box-sizing: border-box; }`, when any defect exists,
and records it as a repair. A universal reset is the only mechanical fix that
changes no content, and it fixes every instance at once. A page that explicitly
sets `box-sizing: content-box` is not patched: the defect survives the reset, the
gate stays closed, and `gateBuild` refuses the hand-off rather than shipping a
page that still overhangs.

## Known limits

Only a literal `width: 100%` is checked, not `calc()` or inherited widths, and
only inline `style` for form controls. Flex/grid overflow, fixed widths wider
than a phone, and overlapping absolutely positioned boxes are not covered yet;
the gate family is where those checks belong.

Evidence: 11/11 gates pass on a composed page and on a built app after the
repair, and 5 of 10 taught template phrasings needed the reset. Tests:
`tests/layout-gates.test.mjs`.


## Timeline

- time: 2026-11-27T18:10:32
  kind: decision
  summary: "Created this page: Layout gates read the CSS, not a rendered box"
  source: "worker/build-skills.js, tests/layout-gates.test.mjs"
  affects: [static-layout-gates]

- time: 2026-11-27T18:10:34
  kind: decision
  summary: Static box-model gates catch full-width padded boxes before hand-off
  source: worker/build-skills.js
  affects: [static-layout-gates]

- time: 2026-11-27T18:10:36
  kind: decision
  summary: "Added form-fields-fit and box-model-fit, with a universal border-box repair and refusal on explicit content-box."
  source: worker/build-skills.js
  affects: [static-layout-gates]
