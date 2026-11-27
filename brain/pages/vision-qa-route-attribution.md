---
id: vision-qa-route-attribution
title: Vision QA per route and defect route attribution
category: decision
status: active
tags: [design, verification, vision, ui-qa]
created: "2026-11-23T15:44:25"
updated: "2026-11-23T15:44:27"
---

<!-- compiled_truth -->
## What was decided

Vision QA runs once per route instead of once for the whole preview:

- `browser/src/uiRunner.ts` groups captured screenshots by their route and sends each route group to `runVisionQAForRoutes()`.
- Each route group is capped at `MAX_VISION_SCREENSHOTS` (8), so one long multi-route preview cannot exhaust the budget before later routes are reviewed.
- Route groups with no captured screenshots are skipped; deterministic navigation defects already cover those routes.
- Geometry findings and geometry defects are filtered to the route under review before the vision call.
- `VisionDefect` carries an optional `route`, stamped from the route group. `visionDefectsToUIDefects()` prefers `defect.route` and only falls back to the caller-provided route.
- UI artifact lookup uses `route|viewport`, not viewport alone, so a defect references the screenshot from its own route.
- The aggregate report passes only when every route passes, and its `visualScore` is the minimum route score so a strong route cannot hide a weak one.

## Constraints

- Route attribution comes from the code-owned route grouping, never from model-authored route text.
- The model response contract stays viewport-based; the route is supplied by the caller and added after parsing.
- The per-route screenshot cap is independent of the number of routes; `routes` remains bounded separately by the UI runner.
- A route with no screenshot is not sent to the vision model and does not create a synthetic "no screenshots" vision defect.
- The core facade `src/core/qa/vision-qa.ts` exports `runVisionQAForRoutes` and the route-aware defect types as well as the single-route API.

## Why

A single global vision call with the first eight screenshots both hid later routes and attributed every defect to `routes[0]`. Per-route review gives every route its own evidence window, keeps defect routes truthful through the shared UI defect contract, and lets the UI gate fail the exact route that has the problem. The minimum aggregate score preserves the strict-auditor behavior instead of averaging a failure away.

Covered by `browser/tests/visionQA.test.mjs` (five routes, ten screenshots, one `/pricing` defect) and `browser/tests/uiQa.test.mjs` fixture 10 (real browser, two routes, mocked vision model).

See [[visual-design-and-ui-qa]].


## Timeline

- time: 2026-11-23T15:44:25
  kind: decision
  summary: "Created this page: Vision QA per route and defect route attribution"
  source: "browser/src/visionQA.ts, browser/src/uiRunner.ts, browser/src/uiTypes.ts, src/core/qa/vision-qa.ts"
  affects: [vision-qa-route-attribution]

- time: 2026-11-23T15:44:27
  kind: decision
  summary: Rewrote compiled_truth to the new best understanding
  source: "browser/src/visionQA.ts, browser/src/uiRunner.ts, browser/tests/visionQA.test.mjs, browser/tests/uiQa.test.mjs"
  affects: [vision-qa-route-attribution]
