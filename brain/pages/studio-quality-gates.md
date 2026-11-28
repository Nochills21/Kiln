---
id: studio-quality-gates
title: "Design and API quality are measured, not asserted"
category: decision
status: active
tags: [ui, api, audit, accessibility, http]
created: "2026-11-28T15:53:10"
updated: "2026-11-28T15:53:11"
---

<!-- compiled_truth -->
<current best understanding — replace this with the real content>

## Timeline

- time: 2026-11-28T15:53:10
  kind: decision
  summary: "Created this page: Design and API quality are measured, not asserted"
  source: "scripts/design-audit.mjs, scripts/contrast-check.mjs, tests/api-limits.test.mjs, worker/index.js"
  affects: [studio-quality-gates]

- time: 2026-11-28T15:53:11
  kind: decision
  summary: "Frontend quality is measured in a real browser (node scripts/design-audit.mjs, npm run audit:design) across /app, /home, /memories and /settings at 1280 and 390: horizontal overflow, computed text contrast against the background actually painted behind it, and pointer targets below 24x24. npm run audit:contrast checks the token pairs, including the selected model row where --ink-3 measured 4.38:1, which is why .model-item.is-active steps the meta line up to --ink-2. Both audits are clean on production and locally. Audit heuristics matter: a control is named by a wrapping or for= label, headings and controls inside hidden or display:none subtrees do not count, and a link inside a sentence (parent carries more text than the link) is exempt from target size, so the gate overlay and inline prose do not produce false findings. Backend: POST bodies are read with a 512 KB ceiling and refused with 413 payload_too_large while streaming (content-length short-circuits), and every daily limit answers 429 through one rateLimited helper that sets retry-after to the seconds until UTC midnight plus cache-control no-store; tests/api-limits.test.mjs holds both, including that no route builds its own 429."
  source: "scripts/design-audit.mjs, scripts/contrast-check.mjs, tests/api-limits.test.mjs, worker/index.js, public/styles.css, public/site.css"
  affects: [studio-quality-gates]
