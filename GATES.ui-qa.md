# Gates: Kiln visual design, live preview telemetry and Playwright UI QA

OWNS: docs/ui-qa-audit.md, src/core/preview/**, agent/brain/design.mjs, agent/brain/ui-defects.mjs, agent/brain/preview-telemetry.mjs, agent/brain/synthesis.mjs, agent/brain/perception.mjs, agent/brain/router.mjs, agent/brain/loop-guard.mjs, agent/orchestrator.mjs, agent/adapters/models.mjs, agent/qa-client.mjs, agent/cli.mjs, browser/src/**, browser/tests/**, public/__kiln_preview_bridge.js, studio/src/KilnPreviewPane.tsx, studio/src/KilnPreviewPane.css, studio/vite-plugin-kiln-preview.ts, tests/ui-qa.test.mjs, tests/preview-inspector.test.mjs, tests/brain-cli.test.mjs, package.json, .gitignore, GATES.ui-qa.md

Scope: add an intentional DesignArchitect/DesignLinter, bounded live preview telemetry with element selection, and a headless multi-viewport Playwright UI QA runner with layout, interaction, optional visual critique, unified UIDefect feedback and bounded visual repair, without changing the Worker chat/SSE contract.

Note on tooling: the vendored repository does not include unlazy's gate scripts. Each check was inspected and executed directly in the project shell. Evidence is recorded only after a real run.

- [x] G1: the Phase 0 audit cites only real repository paths and names the current seams
  CHECK: node -e 'const fs=require("fs");const t=fs.readFileSync("docs/ui-qa-audit.md","utf8");const p=[...new Set([...t.matchAll(/`((?:agent|worker|browser|studio|public|tests|docs)\/[A-Za-z0-9_./-]+)`/g)].map(m=>m[1]))];const missing=p.filter(x=>!fs.existsSync(x));if(p.length<20||missing.length)throw new Error("citations "+p.length+" missing "+missing.join(","));console.log("ui audit citations OK "+p.length)'
  EXPECT: ui audit citations OK
  EVIDENCE: `ui audit citations OK 38` (2026-11-22)

- [x] G2: design briefs are deterministic, domain-specific, persisted, and the static linter catches anti-slop
  CHECK: node --test --test-reporter=tap --test-name-pattern="DesignArchitect|DesignLinter|UI gate" tests/ui-qa.test.mjs
  EXPECT: # fail 0
  EVIDENCE: `# pass 4`, `# fail 0`; the browser-service gate test proves the design contract reaches `/api/qa/ui`, and the orchestrator test proves persistence/injection.

- [x] G3: preview telemetry is deduplicated, bounded, and produces a selection-aware digest
  CHECK: node --test --test-reporter=tap --test-name-pattern="PreviewTelemetryBridge|selected-element|preview bridge" tests/ui-qa.test.mjs
  EXPECT: # fail 0
  EVIDENCE: `# pass 3`, `# fail 0`; includes the actual injected bridge under jsdom (dedupe, rate limit, ring cap, LAYOUT_HEALTH, ELEMENT_SELECTED).

- [x] G4: unified UI defects gate correctly and repeated visual defects force a strategy shift
  CHECK: node --test --test-reporter=tap --test-name-pattern="UI gate|visual defect" tests/ui-qa.test.mjs tests/brain.test.mjs
  EXPECT: # fail 0
  EVIDENCE: `# pass 3`, `# fail 0`; gate fails blockers and two majors; repeated `(category, selector, viewport)` emits `VISUAL_STRATEGY_SHIFT`.

- [x] G5: the real Playwright UI QA suite catches all seven synthetic defects and passes a clean reference page
  CHECK: npm run ui-qa:eval
  EXPECT: fail 0
  EVIDENCE: `tests 17`, `pass 17`, `fail 0`; fixtures cover crash, mobile overflow, contrast, overlap, broken image/404, dead CTA, and a clean desktop+mobile reference page.

- [x] G6: the cognitive runtime wires design, UI defects and the UI QA gate into its bounded repair loop
  CHECK: node --test --test-reporter=tap --test-name-pattern="orchestrator applies|visual defect" tests/ui-qa.test.mjs
  EXPECT: # fail 0
  EVIDENCE: `# pass 2`, `# fail 0`; the runtime test observes design, UI QA, trace events and the persisted knowledge store.

- [x] G7: the CLI exposes preview selection/telemetry and UI QA controls without breaking dry-run runs
  CHECK: node --test --test-reporter=tap tests/brain-cli.test.mjs
  EXPECT: # fail 0
  EVIDENCE: `# pass 6`, `# fail 0`, including invalid viewport/threshold/interaction-limit rejects.

- [x] G8: browser service and studio sources compile under strict TypeScript
  CHECK: npm run browser:typecheck && npm run studio:typecheck && echo "browser and studio typecheck passed"
  EXPECT: browser and studio typecheck passed
  EVIDENCE: `browser and studio typecheck passed` (2026-11-22).

- [x] G9: the project typecheck passes
  CHECK: node -e "const{spawnSync}=require('child_process');const r=spawnSync('npm',['run','typecheck'],{stdio:'ignore',shell:true});console.log(r.status===0?'typecheck passed':'typecheck failed');process.exit(r.status===0?0:1)"
  EXPECT: typecheck passed
  EVIDENCE: `typecheck passed` (2026-11-22).

- [x] G10: the production build succeeds
  CHECK: npm run build
  EXPECT: --dry-run: exiting now
  EVIDENCE: Vite built `public/preview/kiln-preview.js` and `kiln-preview.css`; Wrangler dry-run read 29 assets and exited 0.

- [x] G11: the Worker chat contract this mission preserves still passes
  CHECK: node --test --test-reporter=tap tests/chat-route.test.mjs
  EXPECT: # fail 0
  EVIDENCE: `# pass 54`, `# fail 0` (2026-11-22).

- [x] G12: the brain records the UI QA decision and its links resolve
  CHECK: npm run brain -- lint-links
  EXPECT: lint-links: OK
  EVIDENCE: `lint-links: OK (41 pages, 6 root pages scanned, no broken links)`; decision page `visual-design-and-ui-qa` is linked to the existing verification and boundary decisions.

- [x] G13: the real Kiln preview surface injects the bridge and its live telemetry reaches the pane and bounded receiver
  CHECK: node --test browser/tests/previewSurface.test.mjs
  EXPECT: # fail 0
  EVIDENCE: `# pass 1`, `# fail 0`; the test runs `npm run studio:build` first, then loads `public/index.html` and the freshly built `kiln-preview.js`, opens `window.KilnPreview`, executes `window.__kilnPreviewBridge` inside the real sandboxed iframe, observes `CONSOLE_ERROR`/`RUNTIME_EXCEPTION` in the pane drawer, and feeds the same events into `createPreviewTelemetry`. A stale-artifact sentinel appended to `public/preview/kiln-preview.js` was removed by the test's build. The test exposed and fixed a `$'` replacement-pattern bug in `injectBridge` that corrupted the injected script and duplicated the page body.

- [x] G14: the dev-only JSX transform tags intrinsic elements with source locations and rejects production, node_modules and non-JSX input
  CHECK: node --test --test-name-pattern="JSX source transform|source plugin" tests/preview-inspector.test.mjs
  EXPECT: # fail 0
  EVIDENCE: `# pass 2`, `# fail 0`; the transform is idempotent, emits a source map, leaves uppercase components/member expressions/fragments alone, and the plugin object declares `enforce: 'pre'` + `apply: 'serve'`.

- [x] G15: the nonce-gated shadow-DOM inspector emits the exact source/computed payload and batches hydration/network failures
  CHECK: node --test tests/preview-inspector.test.mjs tests/ui-qa.test.mjs
  EXPECT: # fail 0
  EVIDENCE: `# pass 15`, `# fail 0`; includes a wrong-nonce rejection, `KILN_ELEMENT_SELECTED` source resolution, `KILN_TELEMETRY_BATCH`, fetch 503 duration, hydration mismatch, and existing bridge dedupe regressions.

- [x] G16: the rebuilt real preview surface still executes the bridge in its sandboxed iframe
  CHECK: npm run studio:build && node --test browser/tests/previewSurface.test.mjs
  EXPECT: # fail 0
  EVIDENCE: `# pass 1`, `# fail 0`; Vite rebuilt `public/preview/kiln-preview.js` and the Playwright surface test observed runtime errors through the pane into `createPreviewTelemetry`.

## Full-suite record (not a UI gate)

`npm test` ran 365 tests: **363 passed, 2 failed**. The two failures are the pre-existing corpus/weights skew in `tests/model.test.mjs` (`weights match the corpus, including provenance` and `the knowledge view lists every teacher`), owned by the corpus mission; no UI QA test fails. `npm run browser:test` independently passed 69/69 browser-service tests, including the ten UI fixtures, bounded telemetry transit and the real preview-surface injection test.
