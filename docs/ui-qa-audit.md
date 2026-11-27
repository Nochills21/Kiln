# UI, Preview & QA Audit

Date: 2026-11-22. This audit is limited to what the repository actually implements today.

## 1. Current frontend generation pipeline

Kiln has two distinct UI paths.

### Worker path (public chat, Cloudflare Worker)

- `worker/templates.js` owns `understandBrief` and page composition. It recognises a page type, extracts a name/kind/sections, then fills a taught template.
- `worker/apps.js` owns self-contained app shapes: six named tools plus generic collection apps.
- `worker/index.js` selects the page/app reply and streams it through the existing `/api/chat` SSE contract. `builtReply` puts complete HTML in the `page` field.
- The page/app HTML is authored by deterministic worker code, not by a request-time model. This path has no design-brief stage, no token contract, and no visual verification before it is returned.

### Node agent path (repository coding)

- `agent/adapters/models.mjs` holds `NEMOTRON_PLANNER_PROMPT`, `DEEPSEEK_BUILDER_PROMPT`, `NEMOTRON_BUILDER_PROMPT`, and the debugger prompts. They describe code shape and verification, not visual direction.
- `agent/blueprint.mjs` validates a plan of files, contracts and dependencies. It has no UI-design contract.
- `agent/orchestrator.mjs` runs plan -> execute -> verify -> heal -> synthesize and already passes existing project files and repo maps to the builder.
- `agent/brain/workspace.mjs` grounds file paths and imports, so it can ground design-token files too, but does not know what a design token is.

**Why the output is generic or fragile.** The model is asked to satisfy a compiler, not a visual intent. Nothing decides an aesthetic archetype, surface hierarchy, type scale, spacing rhythm, responsive grammar, component states, or media policy before code is written. A static page can pass every existing stage while using placeholder copy, unwired buttons, hardcoded colours, a missing viewport tag, or an incoherent layout.

## 2. Current preview and runtime layer

- `studio/src/mount.tsx` exposes `window.KilnPreview` and listens for `kiln:preview`.
- `studio/src/KilnPreviewPane.tsx` renders a built page in `srcDoc` or a URL in an iframe with `allow-scripts allow-forms allow-modals allow-popups`; it deliberately omits `allow-same-origin`. It has desktop/tablet/mobile width presets, a route bar, an issue drawer, and a same-origin `/api/fix` request.
- `public/__kiln_preview_bridge.js` is injected by `studio/vite-plugin-kiln-preview.ts` or inlined into the iframe. It posts `RUNTIME_EXCEPTION`, `CONSOLE_ERROR`, `CONSOLE_WARN`, `NETWORK_ERROR` (fetch/XHR >= 400), `ROUTE_CHANGE`, and `DOM_READY`.
- The pane keeps at most 25 issues in local React state and de-duplicates by `type + message`. There is no rate limit, repeat count, asset-error capture, layout heartbeat, CLS signal, or element selection.
- The Worker's `fixProxy` in `worker/index.js` only forwards a structured failure to the private browser service; the Worker does not run Chromium.
- `agent/probe-runner.mjs` independently serves a built page over loopback and reports thrown errors, unhandled rejections, console errors, blank roots, and probe failures. It is the third `agent/verify.mjs` stage when a built page exists.
- `agent/runtime-probe.mjs` constructs that stage and parses its JSON.

**Telemetry gap.** Runtime problems reach the agent only through the separate headless probe or a one-shot QA report. The live bridge's richer user context never reaches `agent/brain/context.mjs` or an agent run, and a user's element selection cannot resolve "fix this card".

## 3. Current browser and Playwright setup

- `playwright` `^1.65.1` is a root devDependency. Chrome is preferred via `KILN_BROWSER_CHANNEL` (default `chrome`), with bundled Chromium fallback.
- `browser/src/qaRunner.ts` owns an isolated context, blocks requests outside the preview origin, captures page errors/console errors/network failures, detects blank screens, serialises a compact accessibility tree, and supports stateful `QASession` open/click/fill/assert.
- `browser/src/server.ts` exposes `/health`, `/api/qa/verify`, `/api/qa/tool`, `/api/fix`, research, fallback and memory routes on loopback. It has exact-origin CORS, optional bearer auth, and a 1 MB JSON cap.
- `agent/qa-client.mjs` exposes `verifyPreview`, `runQaTool`, `recallMemory`, `queueFix`, research and docs. `createQAGate` and `createFailureQueue` are already wired by `agent/cli.mjs` when `--preview` is supplied.
- `browser/tests/qa.test.mjs` proves a healthy page, an external-request block, runtime crash/blank detection, and ref-based interactions.
- `tests/runtime-probe.test.mjs` and `tests/agent-e2e.test.mjs` prove the separate local runtime stage, including a real Vite/React build.

**QA gaps.** There is no multi-viewport UI sweep, no geometry/clipping/overlap audit, no computed contrast audit, no asset `<img>` check, no interaction smoke prober, no unified `UIDefect` schema, no visual critique path, and no tier-aware UI policy. `runQAVerification` reports a boolean and a11y snapshot, which is too coarse to drive targeted repair.

## 4. Brain integration points

| Concern | Existing seam | Required addition |
|---|---|---|
| Perception | `agent/brain/perception.mjs` `perceive`, `perceptionBrief` | Accept live selection/layout telemetry; classify UI intent and greenfield/polish/visual-bug work. |
| Routing | `agent/brain/router.mjs` `route`, `escalate` | Add UI verification policy: none/light/full, viewport set, repair threshold. Keep model-tier routing untouched. |
| Working memory | `agent/brain/context.mjs` `createPacker`, `compactDiagnostics` | Add a bounded live-preview digest and design brief sections. |
| Workspace | `agent/brain/workspace.mjs` | Keep the source of truth for paths; design lint reads the same records/files. |
| Verification | `agent/orchestrator.mjs` verify block; `agent/brain/acceptance.mjs` | Add a static design stage and a Playwright UI QA gate after local checks. |
| Repair | `agent/brain/loop-guard.mjs` | Hash `(category, selector, viewport)` and inject a visual strategy shift. |
| Synthesis | `agent/brain/synthesis.mjs` | Report design direction, viewports, defects, scores, artifact ids and what did not run. |
| Trace | `agent/brain/trace.mjs` | Record design summary, telemetry counts, UI QA duration, defect counts and screenshots. |
| Preview | `public/__kiln_preview_bridge.js`, `studio/src/KilnPreviewPane.tsx` | Add dedupe/rate limits, assets, layout heartbeat, CLS, hydration signal and element inspection. |
| Browser service | `browser/src/qaRunner.ts`, `browser/src/server.ts` | Add reusable browser manager, multi-viewport layout audit, interaction probe, visual critic, unified report. |
| Agent client | `agent/qa-client.mjs` | Add a UI QA client and gate. |

The Worker `/api/chat` SSE contract and its page payload are unchanged. The browser service remains Node-only and loopback-only. Generated code is still untrusted and never gets `allow-same-origin`.

## 5. Architecture blueprint

```text
brief + optional selected element / live telemetry
            │
            ▼
  PerceptionEngine (agent/brain/perception.mjs)
    intent · scope · risk · ui{greenfield,polish,visualBug}
            │
            ▼
  CognitiveRouter (agent/brain/router.mjs)
    model tier + ui policy {design, playwright, viewports, threshold}
            │
            ├── DesignArchitect (agent/brain/design.mjs)
            │      DesignBrief → ProjectKnowledgeStore
            │      DesignLinter → UIDefect[]
            │
            ▼
  ExecutivePlanner → Builder
    design brief + live preview digest + prior UI defects in packed context
            │
            ▼
  VerifierEngine
    typecheck · build · runtime · acceptance
            │
            ▼
  PlaywrightQARunner (browser service /api/qa/ui)
    BrowserManager → context per run
      Stage A  desktop + mobile load, telemetry, ARIA snapshot
      Stage B  LayoutAuditor (blank, overflow, clipping, overlap, contrast,
               broken media, tiny controls, CSS sanity)
      Stage C  InteractionProber (bounded, safe controls)
      Stage D  VisualCritic (vision model only when configured)
      Stage E  VisualQAReport + artifacts
            │
            ▼
  UIDefect[] → gate (BLOCKER / MAJOR / score) → heal
    loop guard hashes (category, selector, viewport)
    repeated defect → VISUAL_STRATEGY_SHIFT
            │
            ▼
  Synthesis + CognitiveTrace (honest pass / partial / unavailable)
```

## 6. Tier-aware budget

| Tier | Work | Design | Playwright | Added latency target |
|---|---|---|---|---|
| 0 | Q&A / explain | none | none | 0 ms |
| 1 | Small scoped edit | linter + compact digest | desktop runtime/geometry | ~2–5 s after local gate |
| 2 | New UI, multi-file feature, UI polish, visual bug | full brief + linter | desktop 1440×900 + mobile 390×844, layout audit, bounded interaction probe, optional vision | ~5–15 s after local gate |

If Chromium is unavailable, UI QA returns `UNAVAILABLE`, never `PASSED`; the run reports the gap and does not claim visual verification. Visual critique is skipped with an explicit reason when no vision-capable model is configured.

## 7. Implemented file map

| Layer | Files |
|---|---|
| Design contract | `agent/brain/design.mjs` (`createDesignBrief`, `validateDesignBrief`, `createProjectKnowledgeStore`, `lintDesign`) |
| Defect vocabulary | `agent/brain/ui-defects.mjs` (`createUIDefect`, `defectKey`, `gateUIDefects`, diagnostics/prompt adapters) |
| Live telemetry | `public/__kiln_preview_bridge.js`, `agent/brain/preview-telemetry.mjs`, `studio/src/KilnPreviewPane.tsx` |
| Perception/routing | `agent/brain/perception.mjs`, `agent/brain/router.mjs`, `agent/brain/loop-guard.mjs` |
| Runtime wiring | `agent/orchestrator.mjs`, `agent/brain/synthesis.mjs`, `agent/adapters/models.mjs`, `agent/cli.mjs`, `agent/qa-client.mjs` |
| Browser QA | `browser/src/uiTypes.ts`, `browser/src/layoutAuditor.ts`, `browser/src/interactionProber.ts`, `browser/src/visualCritic.ts`, `browser/src/uiRunner.ts`, `browser/src/server.ts` |
| Evidence | `tests/ui-qa.test.mjs`, `browser/tests/uiQa.test.mjs`, `GATES.ui-qa.md` |

The browser service exposes `GET /health/ui` and `POST /api/qa/ui`; the agent's `createUIVerificationGate` applies the same completion rule locally so a stale service cannot weaken the gate.

## 8. Runbook and configuration

```text
npm run ui-qa:eval        # 7 real Playwright fixtures + telemetry/design/loop/orchestrator units
npm run browser:test      # all browser-service tests
npm run browser:build     # compile the Node browser service
npm run typecheck         # Worker + agent + studio + browser
npm run build             # production studio bundle + Worker dry-run
npm test                  # repository suite
```

CLI flags on `npm run agent -- run --adapter live --preview <url> ...`:

- `--no-ui-qa` disables the design/Playwright UI policy for this run.
- `--viewports desktop,mobile` selects the tested viewport set (`desktop`, `tablet`, `mobile`).
- `--visual-threshold 7.5` changes the multimodal average gate (1–10).
- `--interaction-limit 6` bounds safe interaction probes (0 disables probing).
- `--headed` runs the QA browser visibly for debugging; normal runs are headless.
- `--selection <json>` supplies one selected-element context; `--telemetry <json|jsonl>` supplies captured bridge events. The bridge's `ELEMENT_SELECTED` event carries the same context.

Browser-service environment:

- `KILN_BROWSER_CHANNEL` (default `chrome`) and the bundled Chromium fallback.
- `KILN_UI_ARTIFACT_DIR` (default `.kiln/ui-artifacts`), `KILN_UI_IDLE_MS` (default 60000), `KILN_UI_TIMEOUT_MS` (default 15000).
- `KILN_QA_HEADED=1` for a visible QA browser; the per-request `--headed` flag overrides it.
- `KILN_VISION_MODEL`, `KILN_VISION_API_KEY`, optional `KILN_VISION_BASE_URL` / `KILN_VISION_TIMEOUT_MS`. Without the model and key the critique is `SKIPPED`, never invented.
- `KILN_PREVIEW_ORIGINS` remains the allowlist for preview URLs; QA never reaches another origin.

UI QA statuses are distinct: `PASSED` means the browser gate ran and passed, `FAILED` means a blocker/major/threshold failure, and `UNAVAILABLE` means Chromium could not run. `UNAVAILABLE` is reported as a verification gap and is never a pass.
