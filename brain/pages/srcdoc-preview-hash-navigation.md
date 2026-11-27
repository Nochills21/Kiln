---
id: srcdoc-preview-hash-navigation
title: In-page hash links blank the sandboxed preview
category: concept
status: active
tags: [preview, html, sandbox]
created: "2026-11-25T16:50:30"
updated: "2026-11-25T16:50:32"
---

<!-- compiled_truth -->
# In-page hash links blank the sandboxed preview

`public/app.js` shows a built page in

```html
<iframe title="What Kiln built" sandbox="allow-scripts allow-forms allow-modals allow-popups" srcdoc="…">
```

A sandboxed `srcdoc` frame has no origin and no real URL. Clicking
`<a href="#something">` inside it is not a same-document scroll: the frame
navigates to `about:blank#something`, the `srcdoc` document is replaced by a
blank one, and the preview goes empty. Nothing throws, so it looks like the page
vanished.

## Consequence for generated pages

- Do not emit `href="#section"` navigation in a built page. A nav that lists
  sections, a "skip to content" link and a hero button that points at a section
  all blank the preview on click.
- Scroll with a small inline handler instead: a `<button data-target="id">`
  that calls `scrollIntoView` on the target, plus `focus({preventScroll:true})`
  on the field it is for. That is what the composed landing page's call to
  action does.
- The empty `action` on a `<form>` has the same shape of problem: a native
  submit posts to the page URL and lands on the Worker's 405. The composed
  contact form therefore intercepts `submit` with `preventDefault`, shows an
  `aria-live` status and disables the button.

## Evidence

`tests/pages-browser.test.mjs` renders a composed page in the same sandboxed
frame the app uses and clicks the call to action. Before the fix the frame
reported 0 elements and an empty body after the click; the test now asserts the
page is still there and the caret lands in the first field.

The section nav on pages whose brief names sections still uses `#href` links and
still blanks the preview; that is a known, unfixed instance of the same defect.


## Timeline

- time: 2026-11-25T16:50:30
  kind: decision
  summary: "Created this page: In-page hash links blank the sandboxed preview"
  source: "public/app.js, tests/pages-browser.test.mjs, 2026-11-25"
  affects: [srcdoc-preview-hash-navigation]

- time: 2026-11-25T16:50:32
  kind: decision
  summary: "Generated pages render in an iframe with sandbox=allow-scripts and srcdoc; clicking an in-page #hash link navigates that frame to about:blank#id and empties it, so built pages must not rely on anchor links"
  source: "tests/pages-browser.test.mjs, public/app.js, 2026-11-25"
  affects: [srcdoc-preview-hash-navigation]
