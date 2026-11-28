---
id: studio-quality-gates
title: "Design and API quality are measured, not asserted"
category: decision
status: active
tags: [ui, api, audit, accessibility, http]
created: "2026-11-28T15:53:10"
updated: "2026-11-28T16:05:33"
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

- time: 2026-11-28T16:05:33
  kind: evidence
  summary: "Full gate sweep on 8528c38: npm test 489/489, browser tests 75/75, typecheck clean, deploy:check no blockers (two environment warnings: research sidecar and KILN_OWNER_EMAILS are unset locally), perf budget PASS (cold start 633ms of 1000, query p95 1265ms of 1500, compute p95 167ms of 400), bundle 0.08 MiB gzip of 10 MiB, design audit 0 findings locally and on production. Two gaps the gates could not see were fixed: the client ignored retry-after (now prints 'Try again in 3h 12m' via retryHint) and the transcript was aria-live=polite while streaming, so a screen reader voiced every token; the transcript is no longer a live region and a single sr-only role=status line announces 'Kiln is replying' and the finished reply, verified in a browser by sending a real message. The Worker's 500 page now uses the Daylight palette instead of the retired ember colours."
  source: "public/app.js, public/index.html, worker/http.js, npm run perf:check, npm run size:check, npm run deploy:check"
  affects: [studio-quality-gates]
