---
id: landing-visual-direction
title: Landing visual direction
category: decision
status: active
tags: [design, landing, ui]
created: "2026-11-27T19:37:27"
updated: "2026-11-28T11:47:32"
---

<!-- compiled_truth -->
# Landing visual direction

The first landing page used the default generated-editorial kit: a warm cream
ground, a high-contrast serif display with one italic word, `01 / Product`
eyebrows on every section, a scrolling word ticker, identical rounded cards
with soft shadows, and `↗` appended to every link. Each of those is a
recognisable generated-page tell, and together they made the product look like
a template instead of a kiln.

## What replaced it

A specimen sheet for a fired object. The page is built on `public/landing.css`
(previously dead code; the landing used `public/site.css`), so the dashboard,
memories and settings pages were not restructured.

- Ground `#e7e7e1` ash, ink `#16181b`, one cobalt glaze `#1f3a8a`. No cream,
  no terracotta, no second accent.
- Archivo only, with system mono for file sizes and specimen labels. One h1,
  sentence-case labels, no eyebrow lines.
- The single bold element is an inline drawn kiln cross-section (arched
  chamber, three shelves, fire, chimney) beside the hero statement.
- Section structure is a ledger: rules, a capabilities list laid out as a
  table (job / what it does / where it runs), a file listing in the fired
  band, and a before/after research diff. No cards, tickers, numbers, arrows
  or scroll reveals.
- Numbers in the hero are real and live: 20,120 training pairs, 4,974
  vocabulary, 0 request-time teacher calls, painted from `/api/status` by
  `site.js` with the current values as the no-JS fallback.

## Constraints kept

Text pairs were measured, not eyeballed: lowest is 5.45:1 (muted on ground);
control borders use `--control` so the quiet button, nav toggle and plate
links clear 3:1. `prefers-reduced-motion` disables the two colour transitions.
The dashboard's `site.css` tokens were moved onto the same palette so the
signed-in surfaces do not stay cream against the new landing.


## Timeline

- time: 2026-11-27T19:37:27
  kind: decision
  summary: "Created this page: Landing visual direction"
  source: "public/landing.html, public/landing.css, public/site.css"
  affects: [landing-visual-direction]

- time: 2026-11-27T19:37:29
  kind: decision
  summary: "Landing is a specimen sheet: ash ground, iron type, cobalt glaze, a drawn kiln section, real file numbers."
  source: public/landing.html
  affects: [landing-visual-direction]

- time: 2026-11-27T19:37:31
  kind: decision
  summary: Replaced the cream editorial landing with an ash/iron/cobalt specimen sheet on a dedicated landing.css.
  source: "public/landing.html, public/landing.css"
  affects: [landing-visual-direction]

- time: 2026-11-28T11:26:18
  kind: decision
  summary: "In the ink theme the fired band inverts to an ash plate with iron type: its fixed #16181b background sat 2/255 from the dark ground and disappeared, so --band-bg/--band-fg now flip in :root[data-theme=ink] .band."
  source: public/landing.css
  affects: [landing-visual-direction]

- time: 2026-11-28T11:47:32
  kind: decision
  summary: "Kiln ships one installable app, not four native builds: a manifest, maskable/Apple icons rendered from the favicon mark in Node, and a network-first service worker with an /app offline shell, registered from pwa.js on secure origins. Native macOS/iOS builds would need Xcode and the store pipelines."
  source: "public/manifest.webmanifest, public/sw.js, public/pwa.js, scripts/make-app-icons.mjs"
  affects: [landing-visual-direction]
