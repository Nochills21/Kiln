---
id: headless-runtime-verification
title: Verify built pages in a headless browser
category: decision
status: active
tags: [verification, runtime, browser]
created: "2026-11-18T11:00:58"
updated: "2026-11-18T11:01:01"
---

<!-- compiled_truth -->
## What was decided

Runtime verification is a real headless Chromium stage, not a minimal-DOM simulation and not a QA preview only.

- `agent/probe-runner.mjs` serves the built page from its own directory over loopback, launches Chromium with an isolated context, and blocks every non-loopback request. It reports `RUNTIME_THROWN`, `RUNTIME_UNHANDLED_REJECTION`, `RUNTIME_CONSOLE`, `RUNTIME_BLANK_ROOT`, and `RUNTIME_PROBE` (setup failure or timeout).
- The stage is the third verification stage after `typecheck` and `build`. `detectStages` adds it when a built page already exists; `runVerification` appends it after a successful `build` when the build creates `dist/index.html`, `build/index.html`, or `out/index.html`, so the first verification cannot stop at tsc/build merely because the page did not exist during stage detection.
- The runner has a 30-second watchdog and the spawn has a 35-second hard backstop. Chrome is preferred via `KILN_BROWSER_CHANNEL` (default `chrome`), with bundled Playwright Chromium as fallback.
- Diagnostics keep the debugger's `{ stage, file, line, column, code, message }` shape, so the existing bounded heal loop consumes runtime failures unchanged.

This runs in the Node agent, outside the Worker. It does not violate the browser boundary in [[browser-service-boundary]].

## Alternatives considered

- **Keep the minimal-DOM Node probe** — rejected because it cannot exercise real module loading, browser console behavior, or actual rendering.
- **Only use the private QA preview browser** — rejected because verification must work on a freshly built local page before it has a preview URL.
- **Stop at typecheck/build** — rejected because compiler success does not catch uncaught browser exceptions, rejected promises, console errors, or an empty render root.

## Why

Pillar 3 is runtime behavior. A build can compile while the page still throws on load, rejects a promise, logs an error, or mounts nothing. The runtime stage turns those into the same structured diagnostics the rest of the agent already knows how to heal.

## Blast radius

- `agent/probe-runner.mjs` — headless page execution and runtime diagnostics.
- `agent/runtime-probe.mjs` — stage construction, bounded timeout, probe parsing.
- `agent/verify.mjs` — third-stage detection and post-build append.
- `tests/runtime-probe.test.mjs`, `tests/agent-e2e.test.mjs` — stage behavior and real Vite/React verification.
- A machine without Chrome or Playwright Chromium reports `RUNTIME_PROBE` with setup guidance rather than silently skipping the check.


## Timeline

- time: 2026-11-18T11:00:58
  kind: decision
  summary: "Created this page: Verify built pages in a headless browser"
  source: "agent/verify.mjs, agent/runtime-probe.mjs, agent/probe-runner.mjs"
  affects: [headless-runtime-verification]

- time: 2026-11-18T11:01:01
  kind: decision
  summary: "Recorded the headless browser runtime stage, its diagnostic codes and placement"
  source: "agent/runtime-probe.mjs, agent/probe-runner.mjs, agent/verify.mjs, tests/runtime-probe.test.mjs, tests/agent-e2e.test.mjs"
  affects: [headless-runtime-verification]
