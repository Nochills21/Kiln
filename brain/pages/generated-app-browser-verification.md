---
id: generated-app-browser-verification
title: Generated apps are exercised in a real browser
category: decision
status: active
tags: [apps, testing, playwright, browser]
created: "2026-11-19T11:29:48"
updated: "2026-11-19T11:29:55"
---

<!-- compiled_truth -->
## What was decided

Every generated app shape is exercised in a real Chromium DOM, not only checked as an HTML string.

- The harness builds each app from its normal brief and loads it into an iframe with the exact preview sandbox: `allow-scripts allow-forms allow-modals allow-popups`, using `srcdoc`.
- It clicks, types, ticks and waits on the actual controls: task add/complete/filter/delete; notes add/read/delete; calculator keypad and keyboard arithmetic; timer start/tick/pause/reset; expense add/total/delete; habit add/toggle/count/delete.
- It asserts the resulting DOM and fails on page errors or `console.error` from the app.
- `tests/apps-browser.test.mjs` launches with `KILN_BROWSER_CHANNEL`, then Chrome, then Edge, then bundled Chromium. If none is available the test fails with an actionable message rather than silently skipping.
- String-only assertions remain in `tests/apps.test.mjs` for shape, self-containment and matching. They are not a substitute for control behavior.

## Regression found and fixed

The notes app built a note title as the first 60 characters, but appended the full body only when the note contained a newline. A long single-line note was therefore truncated and could not be read. `worker/apps.js` now appends the body whenever `note.text !== title.textContent`, covering long single-line notes and multiline notes. The browser test adds a long single-line note and asserts the full text is present.

## Alternatives considered

- **Keep string assertions only** — rejected: they passed while the notes control produced unreadable output.
- **Use jsdom for the controls** — rejected: the preview is a real Chromium sandbox with forms and timers; jsdom does not reproduce that.
- **Run the checks through the private browser service** — not needed: the Node test runner can own an isolated Playwright browser, like the existing runtime probe.

## Why

Generated apps are interactive artifacts. A markup assertion cannot prove a checkbox, submit handler, arithmetic path, interval or total works. A real-browser regression test catches broken controls before handoff and runs in the existing `npm test` suite.

## Blast radius

- `worker/apps.js` — notes body rendering condition.
- `tests/apps-browser.test.mjs` — six-app sandboxed browser harness and the notes regression.
- `tests/apps.test.mjs` — unchanged string-shape coverage.
- The browser test needs Chrome, Edge or bundled Playwright Chromium; absence is reported, not skipped.


## Timeline

- time: 2026-11-19T11:29:48
  kind: decision
  summary: "Created this page: Generated apps are exercised in a real browser"
  source: "conversation: run each generated app in a real browser and add a regression test"
  affects: [generated-app-browser-verification]

- time: 2026-11-19T11:29:51
  kind: decision
  summary: "Every generated app shape is clicked through in Chromium inside the sandboxed preview, and a browser regression test guards the controls."
  source: brain update-truth
  affects: [generated-app-browser-verification]

- time: 2026-11-19T11:29:55
  kind: evidence
  summary: "Full suite 148/148 with the browser suite included; focused app tests 12/12; typecheck green. All six app subtests and the notes long-text regression pass."
  source: "node --test --test-concurrency=1 tests, node --test tests/apps.test.mjs tests/apps-browser.test.mjs, npm run typecheck"
  affects: [generated-app-browser-verification]
