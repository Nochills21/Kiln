---
id: visual-design-and-ui-qa
title: "Visual design contract, live preview telemetry and UI QA gate"
category: decision
status: active
tags: [design, verification, playwright, telemetry]
created: "2026-11-22T17:45:22"
updated: "2026-11-23T15:44:28"
---

<!-- compiled_truth -->
## What was decided

UI work in Kiln is governed by four code-owned systems, not by extra prompt adjectives:

- **DesignArchitect** (`agent/brain/design.mjs`) creates a deterministic, domain-matched `DesignBrief` before UI code. It owns semantic colour tokens with WCAG AA-checked pairs, type roles/scale, spacing rhythm, responsive grammar, component states, media discipline and anti-slop guardrails. The brief is persisted at `.kiln/brain/project-knowledge.json` and injected into planner, builder and debugger context.
- **DesignLinter** runs before the browser. It flags placeholder copy/TODO, dead `href=\"#\"` links, unwired buttons, non-semantic clickable divs, missing alt text, unverified remote media, full-document structural gaps, CSS brace/token sprawl, missing stylesheet imports, and mixed Tailwind v3/v4 syntax. Page-level rules apply only to real full documents; a partial `.html` mount fixture is not required to contain `<main>` or a viewport tag.
- **PreviewTelemetryBridge** (`public/__kiln_preview_bridge.js` + `agent/brain/preview-telemetry.mjs`) forwards runtime/console/network/asset/hydration/layout/CLS events and selected-element context. The v2 bridge adds a development-only DOM-to-source marker, a shadow-DOM click-to-edit inspector, a per-session nonce handshake, and batched `KILN_TELEMETRY_BATCH` delivery. It preserves native console output, deduplicates storms with repeat counts, rate-limits posts, and caps its local ring. The receiver caps and deduplicates again; its digest is bounded for prompt context and now carries source paths and parent layout context.
- **Playwright UI QA** (`browser/src/uiRunner.ts`) uses an isolated context per run, desktop/mobile viewports, deterministic readiness, `ariaSnapshot()`, geometry/contrast auditing, a bounded interaction prober and optional multimodal critique. A missing Chromium returns `UNAVAILABLE`, never `PASSED`.
- **Deterministic geometry before vision** (`browser/src/visionQA.ts` + `browser/src/layoutAuditor.ts`) runs an injected in-page audit at desktop 1440x900 and mobile 390x844. It names the offending element for horizontal overflow, broken images (`complete && naturalWidth === 0`), empty or 0x0 SVGs, interactive-control AABB intersections larger than 15% of the smaller control (nested wrappers excluded), and clipped text (`scrollHeight/clientHeight` or `scrollWidth/clientWidth` over 4px) without ellipsis.
- **Stabilized screenshots** wait for `networkidle` (max 5s) and `document.fonts.ready`, inject a temporary `* { transition: none !important; animation: none !important; }` stylesheet, then capture above-fold and full-page WebP at quality 82. Full-page shots are capped at 4000px using `fullPage: true` plus a clip, so the image is never silently reduced to the viewport.
- **Vision contract** (`VisionDefect` / `VisionQAReport`) is strict JSON: severity `critical|major|minor`, viewport `desktop|mobile`, area, issue and actionable fix, with a 0-100 `visualScore`. The prompt includes the screenshots, deterministic geometry findings and the active DesignArchitect specification. `src/core/qa/vision-qa.ts` exposes the implementation at the core path while the browser service owns the Playwright runtime.
- Every detector emits the same `UIDefect` identity `(category, selector, viewport)`; repeated visual defects trigger `VISUAL_STRATEGY_SHIFT` in `agent/brain/loop-guard.mjs`. UI repair cycles are capped independently (full policy: 2 repairs) so a visual failure cannot consume the ordinary model-attempt budget indefinitely.

### Click-to-Edit source mapping

`src/core/preview/jsx-source-plugin.ts` exposes `kilnSourceTagPlugin()` and the reusable `transformJsxSource()` core. The Vite plugin is `enforce: 'pre'`, `apply: 'serve'`, and also refuses to run when `NODE_ENV === 'production'` or the resolved command is not `serve`. It parses `.tsx`/`.jsx` with `@babel/parser` using the `jsx` and `typescript` plugins and inserts `data-kiln-source=\"<posix-relative-file>:<line>:<column>\"` into lowercase intrinsic JSX opening elements with MagicString.

Uppercase components, member expressions such as `<motion.div>`, fragments, and elements that already declare `data-kiln-source` are never tagged. The transform is in memory only, preserves original locations, and emits a high-resolution source map with the original source content.

### Inspector protocol

`studio/src/KilnPreviewPane.tsx` creates a 24-byte cryptographic `bridgeNonce` per mounted pane, embeds it in srcdoc before the bridge, and sends `KILN_BRIDGE_INIT` on iframe load. Protocol messages must carry the exact nonce; the bridge rejects a later init that tries to replace a pinned nonce. `KILN_INSPECTOR_TOGGLE` requires the matching nonce. Legacy navigation/telemetry stays usable only until a nonce is pinned.

`src/core/preview/inspector-client.ts` exposes the exact `ElementSelectionPayload`, source resolution, payload construction and a shadow-DOM inspector installer. The injected bridge mirrors that behavior:

- The overlay host uses `pointer-events: none`, `z-index: 2147483647`, and an open shadow root so host CSS cannot distort the highlight or tag pill.
- Mouse movement is throttled with `requestAnimationFrame`; the pill shows `<tag>` and `file:line`, walking up at most five parent elements when the hovered SVG child has no marker.
- Click capture calls `preventDefault`, `stopPropagation`, and `stopImmediatePropagation`, then sends the payload with source, id, class, 120-character text, bounding box, all 15 computed style fields, parent flex/grid summary, and sanitized 500-character outer HTML. Selection is one-shot.
- The pane displays the source location and an **Attach to prompt** action. It dispatches `kiln:prompt-attachment` with `{ kind: 'element', selection, source, text }` and also emits the existing `kiln:element-selected` event.

### Network and hydration telemetry

The bridge wraps `fetch` and XHR without changing application behavior. Failed fetches, rejected fetches, non-2xx responses, XHR status 0 and 4xx/5xx XHR responses emit `NETWORK_ERROR` with method, URL, status, duration, resource type and a bounded response snippet. Hydration messages on `console.error` emit `HYDRATION_MISMATCH` with the message and React component stack instead of a generic console error.

Events keep their legacy individual shape and also leave in a bounded `KILN_TELEMETRY_BATCH` envelope every 250ms or 20 events. Both carry the nonce and an event id; the pane deduplicates by id and accepts batches or individual events.

## Constraints

- The Worker `/api/chat` SSE contract is unchanged. UI QA is Node-only and reaches Chromium only through the private browser service.
- Generated previews keep the opaque iframe sandbox; never add `allow-same-origin`.
- The source transform never writes a source file and never runs in a production build or `vite build`; it is a dev-serve transform only.
- The inspector overlay must stay in a shadow root and must not alter the host DOM or capture clicks outside inspect mode.
- Protocol messages need the per-pane nonce. Legacy standalone telemetry without a nonce may be read but cannot toggle the inspector.
- UI QA and the visual critic make no model call unless a vision model is explicitly configured (`KILN_VISION_MODEL` + `KILN_VISION_API_KEY`); otherwise critique is `SKIPPED` and deterministic checks remain the evidence.
- Playwright waits use readiness conditions and bounded timeouts, not fixed sleeps. Browser contexts close per viewport; the reusable browser has an idle shutdown and process-signal cleanup.
- Full-document design lint rules are intentionally conservative; fragments are linted only for source-level anti-slop rules.
- A vision report cannot pass on an unconfigured model: without a config the module returns only deterministic findings, and `uiRunner` keeps the critique `SKIPPED


## Timeline

- time: 2026-11-22T17:45:22
  kind: decision
  summary: "Created this page: Visual design contract, live preview telemetry and UI QA gate"
  source: "agent/brain/design.mjs, browser/src/uiRunner.ts, public/__kiln_preview_bridge.js"
  affects: [visual-design-and-ui-qa]

- time: 2026-11-22T17:45:34
  kind: decision
  summary: Recorded the three-pillar UI system and its honest PASSED/FAILED/UNAVAILABLE gate
  source: "docs/ui-qa-audit.md, agent/orchestrator.mjs, browser/src/server.ts"
  affects: [visual-design-and-ui-qa]

- time: 2026-11-22T17:50:43
  kind: evidence
  summary: "Focused UI QA suite 17/17 and browser-service suite 57/57 pass; typecheck and production build pass; full suite 328/330 with only the two known corpus/weights failures."
  source: "npm run ui-qa:eval, npm run browser:test, npm run typecheck, npm run build, npm test"
  affects: [visual-design-and-ui-qa, generated-app-browser-verification, headless-runtime-verification]

- time: 2026-11-23T10:29:13
  kind: evidence
  summary: "Live /api/qa/ui against a loopback scratch page passed desktop+mobile with zero defects, six interacted controls, two screenshots, and visual critique SKIPPED for no configured vision model; the agent gate consumed the same report. Added graceful, idempotent service shutdown that waits up to 10s for in-flight verification, then closes HTTP and Chromium; regression test passes."
  source: "live POST /api/qa/ui on port 8790; browser/tests/shutdown.test.mjs; npm run browser:test"
  affects: [visual-design-and-ui-qa, generated-app-browser-verification, headless-runtime-verification]

- time: 2026-11-23T10:38:37
  kind: evidence
  summary: "Added a real-preview-surface E2E test. Loading public/index.html and the built kiln-preview.js exposed an injection bug: the bridge contains __reactFiber$ and the pane's String.replace replacement interpreted $' as the post-match suffix, corrupting the script. injectBridge now uses a function replacement; the browser test passes 59/59 and proves the bridge executes in the sandboxed iframe and its events reach the pane and createPreviewTelemetry."
  source: "browser/tests/previewSurface.test.mjs, studio/src/KilnPreviewPane.tsx, npm run browser:test, npm run build"
  affects: [visual-design-and-ui-qa, generated-app-browser-verification, headless-runtime-verification]

- time: 2026-11-23T13:08:50
  kind: decision
  summary: "Recorded vision QA geometry, stabilized WebP capture and strict report contract"
  source: "browser/src/visionQA.ts, browser/src/layoutAuditor.ts, browser/src/uiRunner.ts, src/core/qa/vision-qa.ts"
  affects: [visual-design-and-ui-qa]

- time: 2026-11-23T13:08:52
  kind: evidence
  summary: "Focused vision QA tests 5/5, circuit breaker tests 6/6, and real-browser UI QA 17/17 pass; added a tall-page fixture proving WebP full-page captures are capped at 4000px and a real overlay fixture proving the 15% control-overlap rule."
  source: "browser/tests/visionQA.test.mjs, tests/circuit-breaker.test.mjs, browser/tests/uiQa.test.mjs, npm run ui-qa:eval"
  affects: [visual-design-and-ui-qa, generated-app-browser-verification]

- time: 2026-11-23T13:16:10
  kind: evidence
  summary: "Final focused checks: vision QA 6/6, circuit breaker 7/7, real-browser UI QA 20/20, full browser suite 69/69. The tall-page fixture proves WebP full-page output is exactly 4000px, and the geometry fixture proves 0x0 empty SVG and clipped text detection."
  source: "npm run ui-qa:eval, npm run browser:test, node --test browser/tests/visionQA.test.mjs tests/circuit-breaker.test.mjs"
  affects: [visual-design-and-ui-qa, generated-app-browser-verification]

- time: 2026-11-23T13:18:43
  kind: evidence
  summary: "Full test suite is 341/343; the only failures are the two known pre-existing tests/model.test.mjs corpus-weight assertions (9086 !== 20120). Typecheck, browser typecheck and core typecheck all pass."
  source: "npm test, npm run typecheck"
  affects: [visual-design-and-ui-qa, agent-cognitive-runtime]

- time: 2026-11-23T13:22:18
  kind: evidence
  summary: "Final full-suite rerun after the breaker aliases: 344 tests, 342 pass. The only two failures remain the known pre-existing tests/model.test.mjs corpus-weight assertions (9086 !== 20120)."
  source: npm test
  affects: [visual-design-and-ui-qa, agent-cognitive-runtime]

- time: 2026-11-23T14:37:32
  kind: decision
  summary: "Design contract, click-to-edit preview inspector, live telemetry and UI QA gate."
  source: "src/core/preview/jsx-source-plugin.ts, src/core/preview/inspector-client.ts, public/__kiln_preview_bridge.js, studio/src/KilnPreviewPane.tsx"
  affects: [visual-design-and-ui-qa]

- time: 2026-11-23T14:37:40
  kind: decision
  summary: "Added the dev-only JSX source transform, nonce-gated shadow-DOM click-to-edit inspector, prompt attachment, batched telemetry, and network/hydration interceptors."
  source: "src/core/preview/jsx-source-plugin.mjs, src/core/preview/inspector-client.mjs, public/__kiln_preview_bridge.js, studio/src/KilnPreviewPane.tsx"
  affects: [visual-design-and-ui-qa]

- time: 2026-11-23T14:39:43
  kind: evidence
  summary: "Focused preview-inspector tests 5/5, existing UI QA 15/15, browser suite 69/69, studio build and real sandboxed preview-surface test pass. Full suite is 365 tests with 363 passing; only the two known tests/model.test.mjs corpus-weight assertions fail."
  source: "tests/preview-inspector.test.mjs, tests/ui-qa.test.mjs, npm run browser:test, npm run studio:build, npm test, npm run typecheck"
  affects: [visual-design-and-ui-qa]

- time: 2026-11-23T15:44:28
  kind: decision
  summary: "Vision QA now runs per route and carries each defect's route into UIDefect; the per-route screenshot cap prevents later routes being hidden."
  source: "browser/src/visionQA.ts, browser/src/uiRunner.ts, browser/tests/visionQA.test.mjs, browser/tests/uiQa.test.mjs"
  affects: [vision-qa-route-attribution, visual-design-and-ui-qa]
