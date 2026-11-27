# Forensic intelligence audit — why Kiln's agent is dumb, and what replaces it

Status: audit + implemented architecture. Written after reading the source, not from the README.

Scope note: "Kiln" here has four runtimes. This mission touches the **Node agent** (`agent/`), the
part that plans work, edits files, runs checks and speaks about the result. The Worker chat path
(`worker/index.js` `chat()`, `worker/engine.js`, `worker/thinking.js`) is a retrieval model with a
deterministic answer router; its single-pass behaviour is deliberate and its SSE payload is a public
contract, so it is out of scope and unmodified. Corpus growth belongs to `GATES.md` and is live.

---

## 1. System inventory

| Layer | What it actually is | Evidence |
| --- | --- | --- |
| Language / runtime | ES modules on Node (`v26.10.0` here), TypeScript only in `studio/` and `browser/`; no build step for `agent/` or `worker/` | `package.json` `"type": "module"`, `typecheck` runs `node --check` per file |
| Worker | Cloudflare Worker, `worker/index.js`, `compatibility_date` 2026-11-01, D1 binding `DB`, static assets with `run_worker_first` | `wrangler.jsonc` |
| Chat brain | Lexical + vector memory scored in `worker/engine.js`; grounded composition in `worker/synthesis.js`; visible routing plan in `worker/thinking.js` `createPlan()` (line 162) | `worker/engine.js` thresholds `RECALL_THRESHOLD`, `MEMORY_COVERAGE`, `SEMANTIC_MIN` |
| Page/app builder | Deterministic brief understanding and template composition in `worker/templates.js` `understandBrief()` (line 637) | not an LLM call |
| Agent | `agent/orchestrator.mjs` plan→execute→verify→heal, adapters in `agent/adapters/`, tools in `agent/patch.mjs`, verification in `agent/verify.mjs` + `agent/runtime-probe.mjs` | CLI entry `agent/cli.mjs` |
| Model tiers | **Planner:** Nemotron Ultra (`NVIDIA_API_KEY`/`NEMOTRON_API_KEY`), **Builder/Debugger:** DeepSeek (`DEEPSEEK_API_KEY`) | `agent/adapters/models.mjs` `createModelAdapters()` |
| Persistence | D1 (`kiln-shared-learning`) for shared learning; private SQLite `kiln_memory` in `browser/`; local JSONL + `.kiln/snapshots` for the agent | `worker/schema.sql`, `agent/failures.mjs`, `agent/snapshots.mjs` |
| Tool surface (agent) | `file_write`, `file_patch` (SEARCH/REPLACE), `install_packages`, `verify`; QA tools live behind the private browser service | `agent/patch.mjs` header, `agent/qa-client.mjs` |
| Verification harness | `tsc --noEmit` when `tsconfig.json` exists, `npm run build` when a non-wrangler build script exists, headless Chromium probe of `dist|build|out/index.html`, optional `KILN_RUNTIME_CHECK` | `agent/verify.mjs` `detectStages()` line 66, `agent/runtime-probe.mjs` |
| Browser/QA harness | Private Node service on loopback (`BROWSER_SERVICE_URL`, default `http://127.0.0.1:8790`) owning Playwright, research, memory, teacher queue | `browser/src/`, `agent/qa-client.mjs`, `wrangler.jsonc` |
| Project memory | `brain/` Markdown + `skills/brain-page` CLI; `BRAIN.md` is the contract | `AGENTS.md`, `BRAIN.md` |

## 2. Current cognitive loop, exactly

Entry: `node agent/cli.mjs run <root> --adapter live --brief "…"` (`agent/cli.mjs`).

1. `createModelAdapters()` reads both provider keys and builds three closures (`planner`, `builder`,
   `debugger`). Missing keys throw before any work (`agent/adapters/models.mjs` `requireValue`).
2. `verify` closure holds `runVerification({ root, stages: detectStages(root) })` (`agent/cli.mjs:139`).
3. `createOrchestrator({ root, planner, builder, debugger, verify, maxAttempts })` (`agent/cli.mjs:146`).
   Nothing else is passed — no QA, no memory, no snapshots, no failure log.
4. `run(brief)` enters `plan`: `planner({ brief, memory })`; `memory` is `undefined` here
   (`agent/orchestrator.mjs:124`).
5. Planner prompt = system prompt + brief + a **freshly rebuilt repo map** + optional recalled fixes
   (`agent/adapters/models.mjs:250`, `repoContext()` line 139). The map is truncated at 12,000 chars.
6. `parseBlueprint()` requires strict JSON inside `<kiln_blueprint>`; on failure the whole run ends
   with `invalid blueprint` (`agent/orchestrator.mjs:126`).
7. `execute`: `builder({ brief, blueprint, attempt, diagnostics })` returns action tags; `applyActions`
   executes them (`agent/orchestrator.mjs:147`). Blueprint `contracts` and `dependencies` are never
   applied or validated; planned file order (`orderSteps`) is never used.
8. `verify`: local stages only. The runtime probe runs only if a built page already exists.
9. On red: diagnostics → `signatureOf` → repeat counter (`agent/orchestrator.mjs:208`). After the
   second identical signature and one replan allowed (`maxReplans = 1`, line 74), it re-plans.
   Otherwise it increments `attempt`, slices ≤4 files × 25 lines for the debugger, and heals.
10. Green: returns `{ ok, attempts, states, events, checkpoints, blueprint, diagnostics, verification, qa, applied }`.
    There is no user-facing summary; `agent/cli.mjs` prints a verification table and one JSON line.

## 3. Forensic root-cause diagnosis

### R1 — Planning is blind to the request's shape
`perceive` does not exist. The planner gets the raw brief with no intent, scope, risk, constraint or
ambiguity analysis, so "fix the build" and "build a payments dashboard with auth" take the same path
with the same temperature, model and attempt budget (`agent/adapters/models.mjs:259-260`).

### R2 — One model tier for every job
Planner is always Nemotron, builder/debugger always DeepSeek, at fixed temperature and `max_tokens`
(`agent/adapters/models.mjs:259, 279, 301`). A one-file typo fix burns the 550B planner; a
cross-cutting refactor never escalates its debugger even after three identical failures.

### R3 — Context is concatenated, then hard-sliced
Sections are joined and cut at 60,000 characters (`agent/adapters/models.mjs:185` `MAX_PROMPT_CHARS`).
Truncation is blind: it can drop the blueprint tail rather than the least useful section. Each prompt
rebuilds the repo map from disk (`repoContext()` line 139), so every model call pays a full tree scan.

### R4 — The repo map is a directory listing, not workspace awareness
`buildRepoMap` emits path/size/exports/types/imports under a char budget (`agent/repo-map.mjs`
`renderRepoMap`). It has no query interface and no symbol→definition resolution. The only use of
`relevantFiles` is a unit test; `relevantFiles` is never called by the runtime
(`agent/repo-map.mjs:193`). A planner can therefore name files that do not exist, and the first
signal is a failed `file_patch` after model spend.

### R5 — Half the tool surface is dead code
- `orderSteps` (`agent/blueprint.mjs`) is imported only by `tests/agent.test.mjs`.
- `createMemoryRecall` (`agent/planning-memory.mjs`) has no caller anywhere.
- `createQAGate` (`agent/qa-client.mjs`) has no caller anywhere.
- `createFailureQueue` is used only by `tests/browser-integration.test.mjs`.
- `createSnapshots` is used by the CLI's `snapshots` subcommand (`agent/cli.mjs:200`) and by its own
  test, but the orchestrator never receives it; `checkpoint` therefore falls back to a no-op.

Consequence: no verified-fix recall, no browser QA gate, no rollback, no failure curriculum in a real
run. The wiring, not the modules, is the failure.

### R6 — No loop detection beyond one diagnostic signature
`signatureOf` uses at most four `file:line:code` tuples (`agent/verify.mjs` `signatureOf`) and
`repeats` compares only consecutive signatures (`agent/orchestrator.mjs:209`). It cannot see that the
builder returned the *same action stream* twice, that two edits oscillate (A→B→A), or that it applied
changes with zero diagnostic movement. `maxReplans = 1` is a fixed constant, not a policy.

### R7 — Attempt accounting can exit without a new idea
The only strategy change is a re-plan with the same planner and no instruction about what to avoid
(`agent/orchestrator.mjs:240`). After `maxAttempts` the run returns `attempts exhausted` and the user
is told nothing about what was tried, what remained broken, or what would unblock it.

### R8 — Verification stops at compile and one blank-page probe
`detectStages` looks for `tsconfig.json`, a `build` script, and a built `index.html`
(`agent/verify.mjs:66-96`). Not covered: planned files that never landed, contracts that were not
written, dropped exports after a rewrite, and acceptance criteria from the blueprint. A green
`tsc` is treated as "done" even when the plan says otherwise, so a plausible-looking but incomplete
change passes.

### R9 — Blind full-file writes are possible, silently
`file_write` refuses to overwrite without `overwrite="true"` (`agent/patch.mjs`), but the builder can
legitimately pass `overwrite="true"` and drop code; nothing compares the file's export surface before
and after. `applyHunks` is careful (exact → whitespace-insensitive → unique), but there is no
post-condition on what the file used to export.

### R10 — Leverage from failed runs is thrown away
`agent/failures.mjs` can record `healed` pairs and export a distillation set, but the orchestrator's
`onFailure` hook is optional and the CLI never passes it (`agent/cli.mjs:146`). Successful repairs
teach nothing, so the same failure is re-derived next run — the amnesia the mission names.

### R11 — The speaking phase is a JSON dump
`run()` returns a record and `agent/cli.mjs` prints `result: {…}` plus stage lines. Nothing
distinguishes "verified by typecheck + build + runtime probe" from "no stages configured"; nothing
lists unverified acceptance criteria. `verification.ok` is `configured > 0 && all ok`
(`agent/verify.mjs`), but the CLI prints the same `result.ok` for a run whose QA was skipped.

### R12 — Worker-side chat is single-pass by design (boundary, not a defect)
`chat()` (`worker/index.js:556`) resolves follow-ups, splits multi-part turns, tries local tools and
behaviour, scores memories, optionally asks the private research path, then streams one SSE `meta`
then `token` events. There is no planning loop, no tool loop and no revision. That is correct for a
sub-second answer model and the SSE shape is consumed by `public/app.js`; it must not be restructured
here.

## 4. Hard preservation boundaries

1. **Worker SSE contract.** `chat()` streams `data: {"meta":…}` then `data: {"token":…}` /
   `{"done":…}` (`worker/index.js:556+`). No change in this mission.
2. **`createOrchestrator` public shape.** `createOrchestrator(options)` returns `{ run }`;
   `run(brief)` resolves to a record with `ok`, `attempts`, `states`, `events`, `checkpoints`,
   `blueprint`, `diagnostics`, `verification`, `qa`, `applied`. New keys may be added; existing keys
   keep their meaning. `onEvent` stays `(event) => void` with `{ type, ... }`.
3. **Action grammar.** `<file_write>`, `<file_patch>` SEARCH/REPLACE, `<install_packages>`,
   `<verify/>` (`agent/patch.mjs`) are the model-facing contract; the new runtime must not require a
   new tag.
4. **Verification diagnostic shape.** `{ stage, file, line, column, code, message }` is shared by
   tsc, Vite, the runtime probe and QA (`agent/verify.mjs`, `agent/runtime-probe.mjs`). New checks
   must emit the same shape.
5. **Data the mission must not touch.** `model/corpus.json`, `model/weights.js`, `model/memory-vectors.js`
   and the daily runner's `.kiln/grow-daily.*` state belong to `GATES.md`. No schema migration is
   needed for this work; agent persistence is additive JSONL under `.kiln/`.
6. **Secrets.** Provider keys stay in `.env`/`.dev.vars`; the new modules read them only through
   `agent/adapters/models.mjs`, exactly as before.

## 5. What replaces it

A cognitive runtime under `agent/brain/`, with code owning every transition and bound, and models
owning only judgement:

| Module | Role | Deterministic guarantee |
| --- | --- | --- |
| `machine.mjs` | explicit state machine | illegal transitions throw; hard caps on phases, attempts, replans, model calls |
| `perception.mjs` | intent, scope, risk, constraints, ambiguity | regex/lexical rules; vague briefs produce recorded assumptions, never a silent guess |
| `router.mjs` | effort + model tier + budgets | policy table on intent×risk×complexity; escalation is a named, bounded rule |
| `workspace.mjs` | grounded index, query retrieval, plan pre-flight | planner paths are checked against the real tree before any edit |
| `context.mjs` | budgeted context packer | per-section priority; drops lowest priority first, never mid-section |
| `memory.mjs` | verified lessons with belief revision | only verified fixes stored; a newer fix supersedes the older one for a signature |
| `loop-guard.mjs` | stuck detection | identical action streams, oscillating file hashes, no-progress runs force a new strategy |
| `acceptance.mjs` | plan conformance + export regression | planned files/contracts must land; dropped exports become diagnostics |
| `synthesis.mjs` | honest final report | distinguishes verified, skipped and unverified; never claims an unrun check |
| `trace.mjs` | run record | one structured record per phase; optional JSONL under `.kiln/brain/runs` |

The orchestrator keeps its name and options, and the CLI keeps its commands; both gain the wiring that
was missing (`qa`, `memory`, snapshots, failure log, lesson store, `--effort`, `--trace`).
