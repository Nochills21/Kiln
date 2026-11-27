# Gates: Kiln cognitive runtime (agent brain)

OWNS: docs/brain-audit.md, agent/brain/*.mjs, agent/orchestrator.mjs, agent/cli.mjs, agent/adapters/models.mjs, tests/brain.test.mjs, tests/brain-cli.test.mjs, tests/agent.test.mjs, tests/model-adapters.test.mjs, package.json, GATES.brain.md

Scope: replace the single-pass, under-wired agent loop with a deterministic cognitive runtime — perception, effort/model routing, grounded workspace index, budgeted context packing, verified lesson memory with belief revision, loop-breaking escalation, plan/regression verification, and honest synthesis — natively in Kiln's Node agent, without touching the Worker chat/SSE contract or the live corpus mission.

Note on tooling: the `unlazy` gate-check/gate-lint scripts are not vendored in this repository (only the four brain skills are under `skills/`). Every `CHECK:` below was inspected and executed manually in the project shell on 2026-11-22; the recorded output is the real terminal output. This ledger is additive: the corpus mission's `GATES.md` is untouched.

Out of scope (explicit handoff):
- The Worker chat answer path (`worker/index.js` `chat()`, `worker/engine.js`, `worker/thinking.js`) and its SSE event contract are not modified. Its retrieval/rerank tuning is a separate mission.
- Corpus growth and model weights stay owned by `GATES.md`; no corpus or model file is edited here.
- No new provider or package is added; the runtime reuses the DeepSeek + Nemotron adapters and the existing Playwright probe/QA path.

- [x] G1: the forensic audit is grounded — every cited repo path exists
  CHECK: node -e "const fs=require('fs');const t=fs.readFileSync('docs/brain-audit.md','utf8');const p=[...new Set([...t.matchAll(/`((?:agent|worker|browser|studio|scripts|tests|docs)\/[A-Za-z0-9_./-]+)`/g)].map(m=>m[1]))];const missing=p.filter(x=>!fs.existsSync(x));if(p.length<10||missing.length)throw new Error('citations '+p.length+' missing '+missing.join(','));console.log('audit citations OK',p.length)"
  EXPECT: audit citations OK
  EVIDENCE: 2026-11-22 `audit citations OK 23` exit 0. The audit cites the agent loop, adapters, patch grammar, verification stages, runtime probe, QA client, Worker chat route and Brain contract; all 23 paths resolve.

- [x] G2: perception and effort routing are deterministic and risk-aware
  CHECK: node --test --test-reporter=tap --test-name-pattern="perception and routing" tests/brain.test.mjs
  EXPECT: ok 1 - perception and routing are deterministic and risk-aware
  EVIDENCE: 2026-11-22 `ok 1 - perception and routing are deterministic and risk-aware`, `# pass 1 # fail 0`. Covers repeated identical perception across 20 interleaved briefs (catches shared-regex state), high-risk/deep routing, ambiguous-brief questions, effort override, capability degradation, and escalation that does not raise the attempt cap.

- [x] G3: workspace retrieval and plan pre-flight reject hallucinated paths and imports before execution
  CHECK: node --test --test-reporter=tap --test-name-pattern="workspace retrieval and plan pre-flight" tests/brain.test.mjs
  EXPECT: ok 1 - workspace retrieval and plan pre-flight reject impossible plans
  EVIDENCE: 2026-11-22 `ok 1 - ...`, pass 1 fail 0. `modify` on a missing file and `create` on an existing file are blocking errors; an unplanned contract is a warning; an unresolved relative import is reported; a named import of a symbol the target does not export is reported (`IMPORT_SYMBOL_MISSING`) while a real export, a type-only import, and an `export *` barrel are not false-positived.

- [x] G4: context packing enforces a hard character budget and drops low-priority sections first
  CHECK: node --test --test-reporter=tap --test-name-pattern="context packer" tests/brain.test.mjs
  EXPECT: ok 1 - context packer enforces a hard budget and drops the lowest priority first
  EVIDENCE: 2026-11-22 pass 1 fail 0. A 200-char budget keeps brief + blueprint (187 chars) and drops the log; a 400-char section is truncated with a recorded marker; duplicate ids are ignored; diagnostics dedupe.

- [x] G5: the loop guard detects repeated action streams and non-progress and forces a strategy change
  CHECK: node --test --test-reporter=tap --test-name-pattern="loop guard" tests/brain.test.mjs
  EXPECT: ok 1 - the loop guard detects repetition, stagnation and oscillation
  EVIDENCE: 2026-11-22 pass 1 fail 0. Detects an identical non-empty action stream, two identical diagnostic signatures, an A→B→A workspace surface, and does not fire when a new signature appears.

- [x] G6: verified lessons are recalled by failure signature and a newer fix supersedes an older one
  CHECK: node --test --test-reporter=tap --test-name-pattern="verified lessons" tests/brain.test.mjs
  EXPECT: ok 1 - verified lessons are recalled by signature and a newer fix supersedes the older one
  EVIDENCE: 2026-11-22 pass 1 fail 0. The second verified fix supersedes the first, recall serves only the newer belief, an unrelated failure recalls nothing, and a corrupt JSONL line is counted instead of thrown.

- [x] G7: verification catches a dropped export and a plan that did not land, as diagnostics
  CHECK: node --test --test-reporter=tap --test-name-pattern="verification catches dropped exports" tests/brain.test.mjs
  EXPECT: ok 1 - verification catches dropped exports and plans that did not land
  EVIDENCE: 2026-11-22 pass 1 fail 0. `PLAN_FILE_NOT_CREATED`, `PLAN_FILE_NOT_DELETED`, `CONTRACT_INCOMPLETE` and `REGRESSION_DROPPED_EXPORT` are produced; a planned delete is not treated as a regression.

- [x] G8: synthesis never claims a check that did not run
  CHECK: node --test --test-reporter=tap --test-name-pattern="synthesis never claims" tests/brain.test.mjs
  EXPECT: ok 1 - synthesis never claims a check that did not run
  EVIDENCE: 2026-11-22 pass 1 fail 0. Verified status requires run checks plus QA; a run without QA is `partial` and says so; skipped stages appear under "Not verified"; a failed run lists blockers; an unrun plan check is never claimed as "the plan landed".

- [x] G9: illegal phase transitions are refused by the state machine
  CHECK: node --test --test-reporter=tap --test-name-pattern="state machine refuses" tests/brain.test.mjs
  EXPECT: ok 1 - the state machine refuses illegal transitions
  EVIDENCE: 2026-11-22 pass 1 fail 0. `perceive -> route -> verify` throws `TransitionError` and leaves the machine at `route`; active phases may exit through `synthesize`.

- [x] G10: the orchestrator runs perceive -> route -> recall -> plan -> execute -> verify -> heal -> synthesize with bounded attempts, and reports honestly
  CHECK: node --test --test-reporter=tap --test-name-pattern="cognitive runtime perceives" tests/brain.test.mjs
  EXPECT: ok 1 - the cognitive runtime perceives, routes, grounds, heals, verifies and reports
  EVIDENCE: 2026-11-22 pass 1 fail 0. Exact state sequence `perceive route recall plan execute verify heal verify synthesize done`; a feature brief routes to `standard`; the repair is stored as a verified lesson; synthesis is `partial` because browser QA did not run and does not claim it.

- [x] G11: a replayed failing action stream forces a re-plan before the attempt cap
  CHECK: node --test --test-reporter=tap --test-name-pattern="repeated identical action stream" tests/brain.test.mjs
  EXPECT: ok 1 - a repeated identical action stream forces a strategy change before the cap
  EVIDENCE: 2026-11-22 pass 1 fail 0. The second identical failure emits a `loop` event, the planner is called again with a changed plan, and the run still terminates at `attempts exhausted` rather than looping.

- [x] G12: the documented CLI runs the cognitive loop end to end and persists a trace
  CHECK: node --test --test-reporter=tap tests/brain-cli.test.mjs
  EXPECT: # pass 2
  EVIDENCE: 2026-11-22 `# pass 2 # fail 0`. `agent/cli.mjs run <dir> --adapter dry-run --turns … --trace … --no-checkpoints` exits 0, writes `src/b.ts`, prints the full state sequence and the synthesis, and the JSONL trace contains perception, route, plan, apply, verify and synthesis events. An unknown `--effort` exits 2 before running.

- [x] G13: the existing agent contracts still pass (patch, verify, dry-run, live adapters, failure log)
  CHECK: node --test --test-reporter=tap tests/agent.test.mjs tests/model-adapters.test.mjs
  EXPECT: # pass 11
  EVIDENCE: 2026-11-22 `# pass 11 # fail 0`. The live adapter test still routes the standard planner to Nemotron and the routine debugger to DeepSeek, and still asserts the provider, model, auth header, file context and slice formatting.

- [x] G14: the changed sources pass the project typecheck
  CHECK: node -e "const{spawnSync}=require('child_process');const r=spawnSync('npm',['run','typecheck'],{stdio:'ignore',shell:true});console.log(r.status===0?'typecheck passed':'typecheck failed');process.exit(r.status===0?0:1)"
  EXPECT: typecheck passed
  EVIDENCE: 2026-11-22 `typecheck passed` exit 0. Includes `node --check` for all ten `agent/brain/*.mjs` modules, the orchestrator, CLI and adapters, plus the existing studio and browser TypeScript projects.

- [x] G15: the Worker chat contract this mission promises not to change still passes
  CHECK: node --test --test-reporter=tap tests/chat-route.test.mjs tests/thinking.test.mjs
  EXPECT: # pass 59
  EVIDENCE: 2026-11-22 `# pass 59 # fail 0`. No Worker, public asset or studio file was edited in this mission.

- [x] G16: the strong builder is opt-in and recorded; deep work builds with the fast model by default
  CHECK: node --test --test-reporter=tap --test-name-pattern="deep routing builds with the fast model" tests/model-adapters.test.mjs
  EXPECT: ok 1 - deep routing builds with the fast model unless the strong builder is opted in
  EVIDENCE: 2026-11-22 pass 1 fail 0. A high-risk brief routes to `deep` with `policy.builder === 'fast'` and the adapter calls the DeepSeek endpoint with `DEEPSEEK_BUILDER_PROMPT`; `overrides.strongBuilder` (CLI `--strong-builder`) switches the same deep policy to `strong` and the Nemotron endpoint with `NEMOTRON_BUILDER_PROMPT`. The orchestrator records the tier actually used in `run.builtBy`, the synthesis text and trace, covered by `tests/agent.test.mjs` and `tests/brain-cli.test.mjs`.

- [x] G17: the existing end-to-end build and QA-gate suites still pass through the new runtime
  CHECK: node --test --test-reporter=tap tests/agent-e2e.test.mjs tests/browser-integration.test.mjs
  EXPECT: # pass 5
  EVIDENCE: 2026-11-22 `# pass 5 # fail 0`. The real Vite/React dry-run still fails once, heals and passes build plus runtime; a failed QA gate still enters the heal loop once; a healthy QA gate skips the debugger. Those fixtures now declare a blueprint the workspace can actually satisfy (create `src/b.ts`), which the old ungrounded tests did not.

- [x] G18: the brain records the runtime decision and its links resolve
  CHECK: npm run brain -- lint-links
  EXPECT: lint-links: OK
  EVIDENCE: 2026-11-22 `lint-links: OK (40 pages, 6 root pages scanned, no broken links)` after adding `agent-cognitive-runtime` and updating the architecture root page with the cognitive loop and its constraints.

Full-suite result at the end of this mission (2026-11-22, reported not overclaimed):

- `npm test` → 314 tests, 312 pass, 2 fail.
- The 4 `tests/neuron-budget.test.mjs` failures were a test-isolation defect, now repaired: the tests ran the real grower against the shared `model/corpus.json`, so live corpus state at/past the 20,000 target stopped the grower before it called the stub. `fixture()` now sets the grower's documented `KILN_CORPUS` / `KILN_STATE_DIR` seam to a one-pair fixture in its temp dir. No assertion, budget, script, corpus entry or the corpus mission's `GATES.md` was changed. `node --test tests/neuron-budget.test.mjs` → 4 pass / 0 fail; the real corpus mtime and pair count are unchanged by the run.
- The 2 remaining failures are the pre-existing corpus/weights skew in `tests/model.test.mjs` (`weights match the corpus`, `the knowledge view lists every teacher`), owned by the corpus mission's pending retrain. Evidence, since this workspace has no `.git` (`fatal: not a git repository`), so no blame is possible: `model/weights.js` was compiled at **14:17:57** with **9,086 pairs**; `.kiln/gemini-app.log` starts its stage at **9,811 pairs** and `gemini-app.pid` is dated **15:02** — both before the first file of this mission (`agent/brain/machine.mjs`, **15:36:02**) — so `modelInfo().pairs` and the teacher total already disagreed with the corpus at the base state. The pipeline then reached 14,639 (15:29), 17,764 (15:47) and 20,120 at **15:59:50**; the 120 entries above the target are all `Google Gemini` / `gemini-3.1-flash-lite` / domain `web`, with **0 duplicate prompts**, so they are legitimate append-only knowledge and were not deleted. No file under `model/`, `scripts/` or `tests/model.test.mjs` was edited by this mission.
