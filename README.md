# Kiln

Kiln is a local-first AI workspace and first-party model research project.
The repository now contains two distinct model tracks; do not confuse them:

- **Kiln-1 (legacy runtime):** the lexical/vector retrieval system built around
  `model/corpus.json`, its trained retrieval snapshot, and the existing Worker
  chat path. It remains in the application while Foundry develops.
- **Kiln Foundry (first-party model):** the independent language-model path in
  `training/scratch/`. Its target architecture is approximately 6.09B
  parameters, initialized from random weights with a tokenizer trained from
  curated data. It has not yet produced a validated 6B release checkpoint.

Qwen is a **data-generation teacher only**. It may produce candidate training
examples through a separate offline data-preparation process. Kiln must never
load Qwen's weights or tokenizer as its own model, or rely on Qwen for inference.
Qwen output is not training-ready until its origin, model revision, prompt
template, usage-rights review, evidence, human quality review, deduplication,
privacy review, and held-out contamination checks are recorded and approved.
See `training/scratch/README.md` and `CLAUDE.md`.

The existing application stack includes three runtimes:

1. a **Cloudflare Worker** that serves the public site, the chat assistant, the
   deterministic page/app builder, Google sign-in and shared learning in D1;
2. a **Node coding agent** that plans, edits, verifies and repairs a real
   repository from the command line;
3. a **private browser/QA service** on loopback that owns Playwright, UI QA,
   research, memory inspection and the preview surface.

The existing Kiln-1 chat path is a lexical + vector retrieval engine trained from
`model/corpus.json`, not the Foundry language model. It answers from grounded
memories, composes several memories when useful, and abstains when it has not
been trained. Its retrieval evaluation is separate from Foundry's language-model,
reasoning, coding, and builder evaluation.

---

## Historical Kiln-1 runtime snapshot (2026-12-17; not Foundry model evidence)

| Signal | Value |
|---|---|
| Corpus | **20,120 pairs** — 6,311 chat (31.4%), 13,809 web/app (68.6%), no duplicate prompts at Jaccard 0.8 (`verify-corpus-goal.mjs` passes) |
| Trained weights | **20,120 pairs** (`model/weights.js`, full-corpus snapshot, 7.5 MB) |
| Test suite | **613/613 pass** (`npm test`), including the seven retrieval regressions and the corpus-review gate |
| Typechecks | `typecheck`, `core:typecheck`, `types:check`, `browser:typecheck`, `studio:typecheck` all pass |
| Browser tests | **76/76** browser-service tests (`browser:test`) and **25/25** page tests (`test:browser`) |
| Training tests | **17/17** (`training/`, pytest) |
| Corpus review | **0 of 20,120 pairs verified** — all set aside from training until reviewed (`model/corpus-verification.json`) |
| CI | `.github/workflows/ci.yml` — all documented typechecks + Node suite, the browser suite with Chromium, and the Python training tests on every push and PR |
| Known advisories | `npm audit --omit=dev`: **0 vulnerabilities** |

Corpus growth and model release are deliberately separate: `model/corpus.json`
is append-only (the daily grower targets 20k+ pairs), while `model/weights.js`
is a trained snapshot. This snapshot and `model/memory-vectors.js` are aligned
at **20,120 pairs**; both record the same corpus-prefix hash and BGE-small
embedding provenance. The model tests still assert snapshot integrity — every
weighted pair is accounted for, provenance sums to the pair count, and every
trained prompt exists in the corpus — instead of requiring future corpus growth
to keep matching the released weights. Retraining and re-embedding
(`npm run train`, `node scripts/embed-memory.mjs`) move the snapshot forward;
they are explicit operations because they can change retrieval behavior.

The former load-sensitive failures are fixed at the source: the static-gate
correctness tests pass an explicit 30s budget, and the Vite/React end-to-end
test sets `KILN_STATIC_BUDGET_MS=30000` for the spawned agent. The DAG,
BuildDAG and preview-bridge tests use explicit gates and condition polling
instead of fixed sleeps, so they do not depend on runner scheduling. The
product's interactive default remains 1.5s, so a loaded machine may skip tsc in
a live turn and fall back to the full verifier — but tests no longer depend on
sub-second subprocess startup.

---

## The three runtimes

| Runtime | Source | Runs on | Entry point |
|---|---|---|---|
| Worker | `worker/`, `public/` | Cloudflare Workers (Wrangler locally) | `worker/index.js`; `npm run dev` |
| Coding agent | `agent/`, `src/core/` | Node CLI | `agent/cli.mjs`; `npm run agent -- …` |
| Browser/QA service | `browser/src/`, `studio/` | Node on loopback | `browser/dist/server.js`; `npm run browser:start` |

### 1. Worker

- `/` is the marketing site, `/app` is the signed-in app; local loopback opens as
  a local guest without sign-in.
- `/api/chat` streams one SSE `meta` event followed by `token`/`done` events.
  That shape is a public contract consumed by `public/app.js`.
- Chat is single-pass by design: lexical + vector memory scoring, a
  deterministic router, grounded synthesis, optional explicit research mode.
- Page and app requests are composed by deterministic code in
  `worker/templates.js` and `worker/apps.js`, not by a request-time model.
- Google OAuth, signed session cookie, owner allowlist and D1-backed shared
  learning live here. See `docs/auth.md`.
- `wrangler.jsonc` declares the `DB` D1 binding and the `./public` assets
  binding. The committed `database_id` is a placeholder; replace it before
  deploying.

### 2. Coding agent

The planner can emit a validated dependency-aware task DAG for multi-part changes; independent tasks run within a concurrency cap, dependent tasks wait for prerequisites, and the normal whole-run verifier still decides success. See [`docs/agent-planning.md`](docs/agent-planning.md).

For an already-running local model server use `--adapter local`. To have Kiln manage a local llama.cpp process for one run, use `--adapter managed`; run `npm run agent -- runtime doctor` first to check the executable, GGUF path and loopback port. Managed mode still requires an installed llama-server binary and local GGUF file.

`agent/orchestrator.mjs` runs a bounded state machine:
`perceive → route → recall → plan → execute → verify → heal|replan → synthesize`.

- Planning produces a strict `<kiln_blueprint>` JSON block; the workspace index
  pre-flights every path before any edit.
- Execution applies `<file_write>`, `<file_patch>` (SEARCH/REPLACE),
  `<install_packages>` and `<verify/>` actions.
- Verification layers: tsc static gate (syntax, imports, typecheck),
  Biome/Oxlint/ESLint, project build, headless runtime probe, plan conformance,
  export-regression checks, optional Playwright UI QA.
- Repairs are bounded by a circuit breaker, loop guard, attempt budget and a
  frontier-escalation packet; successful fixes can be recorded as lessons.
- A `BuildDAG` can run independent build nodes in dependency waves; AST repo
  maps keep planner context structural rather than replaying file bodies.
- Shadow-git checkpointing makes each turn reversible without touching the
  user’s repository.

### 3. Browser/QA service

A private Node service bound to loopback (`127.0.0.1:8790` by default), never a
public Worker route. It owns:

- Playwright Chromium/Chrome for `/api/qa/verify`, `/api/qa/ui`,
  `/api/qa/tool` and `/api/fix`.
- Multi-viewport UI QA: blank screens, overflow, clipping, overlap, contrast,
  broken assets, tiny targets, bounded interaction probes, optional vision
  critique (skipped, never invented, when unconfigured).
- Research (`/api/research/answer`, `/browse`, `/fetch`, `/search`, `/papers`).
  An answer cites only the pages it fetched and ranked; if no cited page can be
  opened it fails with `could not read any result page` rather than returning
  the search blurbs as if they were evidence,
  memory recall (`/api/memory/recall`), preview telemetry and teacher/fix queues.
- The Studio preview surface (`studio/`, built into `public/preview/`) with the
  sandboxed iframe bridge, element selection and live telemetry.

`UNAVAILABLE` is never reported as `PASSED`; unrun checks appear under
"Not verified" in the agent’s final report.

---

## Requirements

- **Node 22+** and npm (developed on Node 26).
- Chrome or Playwright’s bundled Chromium for UI QA and the browser tests.
- Provider keys only for the features that call models (see below).
- A Cloudflare account only for deploying the Worker; local development runs
  under Wrangler/Miniflare.

```bash
npm install
```

---

## Environment variables

Never commit real values. `.env` and `.dev.vars` are gitignored; `.env.example`
is the template. The Worker reads `.dev.vars` under `wrangler dev`; scripts and
the agent read `.env` (or the process environment). Browser-service secrets must
never be put in the Worker.

### Worker (`.dev.vars`, or `wrangler secret put` in production)

| Variable | Required | Purpose |
|---|---|---|
| `GOOGLE_CLIENT_ID` | for sign-in | Google OAuth web client |
| `GOOGLE_CLIENT_SECRET` | for sign-in | Google OAuth secret |
| `AUTH_SECRET` | for sign-in | 32+ random bytes; signs session/state cookies |
| `GOOGLE_REDIRECT_URI` | optional | Exact registered callback when a proxy changes the origin |
| `KILN_OWNER_EMAILS` | optional | Comma-separated owner accounts (training, memory, owner APIs) |
| `KILN_OWNER_CLAIM` | optional | First-run ownership claim code (16+ characters) |
| `KILN_REVOKED_SESSIONS` | optional | Per-account session revocation list |
| `KILN_LOCAL_OWNER` | optional | Elevates a *signed-in* loopback account; never applies behind a proxy |
| `BROWSER_SERVICE_URL` | optional | Sidecar URL for research/fix forwarding; loopback in `.dev.vars` (a deployed Worker ignores a loopback value) |
| `BROWSER_SERVICE_TOKEN` | optional | Bearer token the Worker sends to the sidecar; must equal the sidecar’s `KILN_SERVICE_TOKEN` |
| `FALLBACK_ENABLED` | optional | Off by default; enables the local fallback model path |
| `KILN_LOCAL_MODEL` | optional | Off by default; `1`/`true`/`yes`/`on` answers normal chat turns with Kiln's own `kiln_model` checkpoint through a local Python subprocess (Node/`wrangler dev` only; a hosted Worker falls back) |
| `KILN_LOCAL_MODEL_TIMEOUT_MS` | optional | Timeout for one local-model generation, default `45000` ms |
| `KILN_LOCAL_MODEL_MAX_TOKENS` | optional | Max generated tokens per local-model reply, default `48` (cap 128) |
| `KILN_MODEL_PYTHON` | optional | Python executable for the local-model bridge, default `python` |
| `KILN_MODEL_CHECKPOINT`, `KILN_MODEL_TOKENIZER` | optional | Override the default `kiln_model/artifacts/` files |

The `DB` binding is declared in `wrangler.jsonc`. Local loopback works without
any auth variables; deployed hosts require a real session.

### Coding agent

| Variable | Required | Purpose |
|---|---|---|
| `DEEPSEEK_API_KEY` | for `--adapter live` | Builder and debugger |
| `NEMOTRON_API_KEY` **or** `NVIDIA_API_KEY` | for `--adapter live` | Planner |
| `NEMOTRON_MODEL` | for `--adapter live` | Planner model id |
| `DEEPSEEK_MODEL`, `DEEPSEEK_BASE_URL`, `NEMOTRON_BASE_URL` | optional | Hosted provider overrides |
| `KILN_LOCAL_MODEL` | for `--adapter local` | Installed model id for a local OpenAI-compatible server |
| `KILN_LOCAL_FAST_MODEL`, `KILN_LOCAL_STRONG_MODEL` | optional | Separate local model tiers; otherwise one model serves both |
| `KILN_LOCAL_MODEL_BASE_URL` | optional | Loopback endpoint; defaults to Ollama at `127.0.0.1:11434/v1` |
| `KILN_LOCAL_API_KEY` | optional | Bearer token only when the local server requires it |
| `KILN_SERVICE_TOKEN` | optional | Bearer token for the private browser service |
| `BROWSER_SERVICE_URL` | optional | Sidecar URL when using `--preview` |
| `KILN_RUNTIME_CHECK` | optional | Extra runtime check command for verification |
| `KILN_STATIC_BUDGET_MS` | optional | Static-gate budget override in ms; the interactive default is 1500 |
| `KILN_LLAMA_SERVER_PATH` | for `--adapter managed` | Installed llama-server executable (or executable name on PATH) |
| `KILN_MANAGED_MODEL_PATH` | for `--adapter managed` | Existing local GGUF model file |
| `KILN_MANAGED_MODEL_ALIAS`, `KILN_MANAGED_PORT` | optional | Local model id and loopback port; defaults to `kiln-local` and `18080` |
| `KILN_MANAGED_CONTEXT`, `KILN_MANAGED_THREADS`, `KILN_MANAGED_GPU_LAYERS`, `KILN_MANAGED_PARALLEL` | optional | Managed llama-server context, CPU, GPU offload and concurrency limits |
| `KILN_MANAGED_STARTUP_TIMEOUT_MS` | optional | Model readiness deadline; default 120000 ms |

Dry-run agent runs need no keys.

### Browser/QA service

| Variable | Required | Purpose |
|---|---|---|
| `KILN_SERVICE_TOKEN` | recommended | Requires `Authorization: Bearer …` on every route when set |
| `KILN_PREVIEW_ORIGINS` | recommended | Allowlist of preview origins QA may reach |
| `KILN_APP_ORIGINS` | recommended | Exact-origin CORS allowlist |
| `KILN_BROWSER_CHANNEL` | optional | Browser channel, default `chrome` with bundled Chromium fallback |
| `KILN_QA_HEADED` | optional | Run the QA browser visibly |
| `KILN_UI_ARTIFACT_DIR`, `KILN_UI_IDLE_MS`, `KILN_UI_TIMEOUT_MS` | optional | Artifacts and timeouts |
| `KILN_VISION_MODEL`, `KILN_VISION_API_KEY` | optional | Vision critique; without both, critique is `SKIPPED` |
| `KILN_VISION_BASE_URL`, `KILN_VISION_TIMEOUT_MS` | optional | Vision endpoint overrides |
| `TAVILY_API_KEY`, `BRAVE_SEARCH_API_KEY`, `KILN_SEARXNG_URL`, `KILN_DDG_SEARCH`, `KILN_RESEARCH_MCP_URL` | optional | Research providers; without any, research returns 503 |
| `KILN_MEMORY_DB` | optional | Private memory SQLite path |
| `KILN_QUEUE_DIR` | optional | Fix/teacher queue directory |
| `KILN_FALLBACK_*` | optional | Local fallback model service settings |

### Corpus growth and teaching (scripts only)

| Variable | Purpose |
|---|---|
| `DEEPSEEK_API_KEY`, `NVIDIA_API_KEY`/`NEMOTRON_API_KEY`, `OPENROUTER_API_KEY` | Teachers used by `npm run distill` and the daily grower |
| `KILN_TEACH_*` | Teacher, interval, batch size, topic and gate controls for `npm run grow:daily` |

The Worker never reads teacher or research keys.

#### Licence and provenance on grown pairs

`scripts/grow-corpus.mjs` writes two fields on every pair it appends:
`licence` (the licence governing the assistant text, for example
`llama-3.3-community`, `openmdw-1.1`, `gemini-api-terms`, `own-work`) and
`provenance` (`human-authored`, `open-weight-teacher`, `proprietary-teacher`,
`unknown-teacher`). The mapping lives in `LICENCE_RULES` in that script; an
unrecognised model is recorded as `unknown` with a one-time warning rather than
guessed at.

`--compliance cleanroom` refuses a teacher whose licence is not clean-room
eligible before any call is made, and rejects any pair that would carry an
ineligible licence. A publishable lake is grown into its own file:

```bash
KILN_CORPUS=model/corpus-cleanroom.json node scripts/grow-corpus.mjs \
  --source workers-ai --compliance cleanroom
```

`--compliance standard` (the default) records the fields without filtering.
Pairs written before these fields existed are never rewritten: they carry no
`licence`, read as unknown, and only enter a standard build unless an explicit
migration stamps them. `npm test` covers the stamping, the refusal and the
untouched-old-pair guarantee in `tests/compliance.test.mjs`.

---

#### Corpus review status (set aside from training)

Owner decision, 2026-12-17: the existing corpus is kept for retrieval but set
aside from model training, because about 90% of it was written by other models
and none of it has been reviewed. `scripts/tag-corpus.mjs` writes
`model/corpus-verification.json`, one row per pair with its origin (`model`,
`unknown` or `human`) and status. Every pair starts `unverified`, human-written
ones included. A pair may enter training only when its status is `verified`
**and** it has a review record; `training/scripts/corpus_gate.py` drops every
other corpus pair from every training source, including copies hidden in
teacher or open JSONL files. `corpus.json` itself is never rewritten, so the
released weights' corpus hash stays valid.

After the corpus grows, run `npm run corpus:tag`; `npm test` fails while the
manifest is stale.

## Commands that work

✓ = run in this repository on 2026-11-23. Commands without ✓ are the documented
workflow and are covered by the project gates, but were not re-run for this
README.

### Install and check

```bash
npm install
npm run typecheck        # ✓ node --check for Worker/agent/scripts plus core, studio and browser tsc
npm run size:check       # ✓ model assets + studio build + Wrangler dry-run + 10 MiB gzip gate
npm run core:typecheck   # ✓ tsc for src/core
npm run browser:typecheck# ✓ tsc for browser/src
npm run studio:typecheck #   tsc for studio/src
npm run types:check      # ✓ compiles the public DAG consumer fixture
npm test                 # ✓ 613/613 pass (~60s)
npm run browser:test     # ✓ build + 76 browser-service tests (needs Chromium)
npm run corpus:check     # ✓ corpus review manifest is current with model/corpus.json
npm run ui-qa:eval       #   build + real Playwright UI QA fixtures
```

Run one test file when iterating:

```bash
node --test tests/agent.test.mjs
node --test tests/verification.test.mjs tests/agent-e2e.test.mjs
```

### Worker and preview

```bash
npm run dev              # Wrangler dev; predev creates local D1 state. Wrangler prints the port (8787 by default)
npm run build            # Studio preview bundle + `wrangler deploy --dry-run` (no deploy)
npm run studio:build     # rebuild public/preview only
```

The OAuth example in `docs/auth.md` uses port 8788; register whatever origin and
port your dev server actually reports, exactly, in the Google client.

### Local model through the runtime (opt-in)

By default `/api/chat` answers with Kiln-1 retrieval. One switch makes the
Node/Wrangler runtime answer normal question turns with Kiln's own
`kiln_model` checkpoint:

```bash
KILN_LOCAL_MODEL=1 npm run dev
# or put KILN_LOCAL_MODEL=1 in .dev.vars, then: npm run dev
```

`KILN_LOCAL_MODEL=1` (also `true`, `yes`, `on`) enables the path; unset or `0`
disables it. It needs Python 3 with PyTorch and the trained checkpoint at
`kiln_model/artifacts/checkpoint.pt` — currently the **862K-parameter `tiny`**
checkpoint, not a 6B model. The Worker spawns
`python -X utf8 -m kiln_model.bridge` with an argument array (no shell), sends
the prompt as JSON on stdin and reads one JSON reply on stdout. It is 100%
local: no hosted/external model API, no network call, no telemetry.

Bounds: the prompt is trimmed to 2,000 characters, generation defaults to 48
tokens (cap 128), and the subprocess is killed after
`KILN_LOCAL_MODEL_TIMEOUT_MS` (default 45,000 ms; cold Python + PyTorch start
is ~10–15 s on the dev machine). Overrides: `KILN_MODEL_PYTHON` (default
`python`), `KILN_MODEL_CHECKPOINT`, `KILN_MODEL_TOKENIZER`, `KILN_MODEL_CWD`.

When the switch is on, `meta.localModel` in the chat SSE stream reports:

- success: `{ enabled: true, used: true, model: "kiln-local", parameters:
  862180, step: 1500, tokens, meanLayersUsed, depthFraction, latencyMs }` with
  `mode`/`via: "local-model"`;
- fallback: `{ enabled: true, used: false, reason, fallback:
  "kiln-1-retrieval", message, latencyMs }`, and the ordinary Kiln-1 retrieval
  reply is returned.

Reasons: `python_missing`, `torch_missing`, `checkpoint_missing`,
`tokenizer_missing`, `platform_unsupported` (a hosted Worker cannot spawn
processes), `timeout`, `empty_prompt`, `prompt_too_long`, `empty_output`,
`bridge_error`, `generation_error`, `spawn_failed`. When the flag is off the
`localModel` field is absent and behaviour is unchanged. Page/app builds,
exact local tools and greeting/behaviour replies keep their existing paths;
the local model replaces the retrieval answer for normal question turns.
`/api/status` reports `localModel: { enabled: false }` or
`{ enabled: true, platform, maxTokens, timeoutMs }`.

### Performance budgets

`npm run perf` measures Worker module evaluation, cold start to the first
answer, and p95 end-to-end `/api/chat` latency on the 240 frozen blind
prompts. `npm run perf:check` exits non-zero when a budget is missed. The
latest run is
`eval/results/perf-20120-packed-semantic-index-2026-11-24.json`.

Measured 2026-11-24 on the current 20,120-pair `model/` snapshot (local Node,
not workerd; Windows) after packing the semantic index and preparing each
query's weights once:

| Metric | p50 | p95 | Budget | Result |
|---|---:|---:|---:|---|
| Worker module evaluation | 52 ms | 57 ms | — | — |
| Cold start to first answer | **695 ms** | — | 1,000 ms | **pass** |
| Query total (includes 6 ms pacing) | 686 ms | 1,071 ms | 1,500 ms | **pass** |
| Query compute (handler) | 85 ms | 177 ms | 400 ms | **pass** |

The first answer loads only `weights.json` (230 ms), builds the lexical engine
(320 ms), and builds templates (15 ms). The semantic vectors are fetched and
decoded after the first SSE answer (3,005 ms in this run), so they never count
against the cold budget. Two changes removed most query compute: the centered
memory vectors are packed into one contiguous `Float32Array` so a single tight
loop takes each memory's closest variant (2.3× faster than the per-variant
scan), and each question's content terms, synonyms and weights are prepared
once instead of rebuilt for all 20,120 memories. Both semantic paths in a reply
share one scan. Token-key, IDF, and content-check caches keep the lexical index
build near 320 ms instead of roughly 500 ms.

### Bundle size gate

The Worker script must stay under Cloudflare's 10 MiB gzip limit. The model
payloads live in `public/model/` (generated by `npm run model:assets`) and are
loaded lazily from `env.ASSETS`; they are not part of the script. On
2026-12-17 the Wrangler dry-run reported **0.11 MiB gzip** for the Worker
(0.42 MiB raw), down from 8.78 MiB gzip when the payloads were bundled at
9,086 pairs. The 20,120-pair snapshot would have exceeded the limit.

`npm run size:check` runs the dry-run and then
`scripts/check-bundle-size.mjs`, which fails above 10 MiB gzip (override with
`KILN_WORKER_GZIP_LIMIT_MB`) and also fails if the weights or memory-vector
object shapes reappear in the script — the size ceiling alone would still
allow the 9,086-pair payloads back in. CI runs it on every push and pull
request, so the payloads cannot quietly return to the bundle.

### Agent

```bash
npm run agent -- map . --chars 4000          # ✓ budgeted repo map
npm run agent -- verify .                    # configured typecheck/build/runtime stages
npm run agent -- run <root> --adapter dry-run --turns <script.json>
npm run agent -- run <root> --adapter live --brief "Add a settings page"
KILN_LOCAL_MODEL=qwen2.5-coder:7b npm run agent -- run . --adapter local --brief "Add a settings page"
npm run agent -- run <root> --adapter live --brief "…" --preview http://localhost:5173
npm run agent -- snapshots <root> list       # shadow-git checkpoints
npm run agent -- failures .kiln/failures     # summarize recorded failures

The `local` adapter connects Kiln's planner, builder and debugger to a user-installed OpenAI-compatible model server. It defaults to a loopback endpoint and refuses remote endpoints. Supply `KILN_LOCAL_MODEL` (or separate fast/strong model names) and `KILN_LOCAL_MODEL_BASE_URL`. This is an inference adapter, not proof that the independent 6B Foundry model has been trained; the historical SmolLM2 checkpoint remains a separate pretrained-base experiment.
```

Live runs need the DeepSeek and Nemotron keys above. Local runs use an
OpenAI-compatible model server on loopback and need only an installed model;
see `docs/local-model-runtime.md`. The local adapter refuses non-loopback
endpoints and redirects. `--effort fast|standard|deep`,
`--max-attempts`, `--strong-builder`, `--no-ui-qa`, `--viewports`,
`--visual-threshold`, `--interaction-limit`, `--trace` and `--no-checkpoints`
are documented in `npm run agent --` usage output.

### Browser/QA service

```bash
npm run browser:build    # compile browser/src -> browser/dist
npm run browser:start    # serve loopback QA/research/memory service
```

### Model, corpus and eval

```bash
npm run model:selftest                 # kiln_model Python tests (56)
npm run model:eval                     # held-out evaluation bar (passed: true)
npm run train                          # retrain model/weights.js from model/corpus.json
node scripts/embed-memory.mjs          # rebuild model/memory-vectors.js
npm run eval                           # ✓ main set: 29/30 at 20,120 pairs
npm run eval -- --set fresh            # ✓ fresh holdout: 25/30 at 20,120 pairs
node scripts/eval.mjs --report-card    # ✓ captured in eval/results/report-card-20120-2026-11-23.txt
node scripts/verify-corpus-goal.mjs --target 20000 --min-domain-share 0.3   # ✓ passes at 20,120
node scripts/check-provenance.mjs      # corpus authorship audit
node scripts/corpus-domains.mjs --check-banks 20000
npm run distill -- --topic "…" --count 4
npm run grow:daily                     # quota-aware corpus growth loop
```

Blind sets are frozen and one-shot: `node scripts/eval.mjs --set eval/blind-240.json --holdout`.

For a reproducible evaluation of the exact current checkout, use **Actions → Fresh retrieval evaluation** and choose `fresh` or `main`. The manual workflow caches the local BGE-small embedding model, runs the full retrieval evaluation, writes the score summary to the Actions run, and uploads the complete JSON report. It is separate from fast unit CI because embedding inference is substantially heavier.

Normal `--set` scoring refuses after the first run by design. An audited rerun for
tracking uses `--rescore` plus a new `--out` path (and optionally `--compare`);
it verifies the frozen hash but never overwrites the registered artifact.

### Project brain

```bash
npm run brain -- list-pages
npm run brain -- read-root architecture
npm run brain -- read-page inner-loop-verification
npm run brain -- lint-links
```

Never hand-edit files under `brain/`; see `BRAIN.md`.

---

## Evaluation numbers with dates

Kiln-1 is scored on retrieval: in-domain cases pass only when the recalled memory
is an accepted source; out-of-domain cases pass only when the model abstains.

| Set | Date | Weights | In-domain | Out-of-domain | Overall |
|---|---|---:|---:|---:|---:|
| Main (`eval/set.json`) | 2026-11-23, `eval/results/main-20120-2026-11-23.json` | 20,120 pairs | 24/24 (100%) | 5/6 (83.3%) | 29/30 (96.7%) |
| Fresh (`eval/fresh.json`) | 2026-11-23, `eval/results/fresh-20120-2026-11-23.json` | 20,120 pairs | 20/24 (83.3%) | 5/6 (83.3%) | 25/30 (83.3%) |
| Fresh (recorded) | 2026-11-18, `eval/results/fresh-gold-current-after.json` | 628 pairs | 24/24 (100%) | 6/6 (100%) | 30/30 (100%) |
| Blind-240 (one-shot) | 2026-11-21, `eval/results/blind-240.json` | 3,919 pairs | 37/180 (20.6%) | 54/60 (90%) | 91/240 (37.9%) |
| Blind-240 (audited rescore) | 2026-11-23, `eval/results/blind-240-9086-2026-11-23.json` | 9,086 pairs | 31/180 (17.2%) | 53/60 (88.3%) | 84/240 (35.0%) |
| Blind-240 (audited rerun) | 2026-11-23T17:52Z, `eval/results/blind-240-9086-2026-11-23-rerun.json` | 9,086 pairs | 32/180 (17.8%) | 53/60 (88.3%) | 85/240 (35.4%) |
| Alias-blind (frozen) | 2026-11-18, `eval/results/alias-blind.json` | 628 pairs | 7/24 (29.2%) | 6/6 (100%) | 13/30 (43.3%) |
| Website | 2026-11-17, `eval/results/website-final.json` | 545 pairs | 5/16 (31.3%) | 4/4 (100%) | 9/20 (45%) |
| Hybrid gate (retired) | 2026-11-22, `eval/results/hybrid-gate-240.json` | local Qwen3-0.6B | 62/180 (34.4%) | 53/60 (88.3%) | 115/240 (47.9%) |

The report card was rerun at 20,120 pairs and captured in
`eval/results/report-card-20120-2026-11-23.txt`; it agrees with the main/fresh
rows above and reads the frozen blind scores as historical one-shots.

How to read this:

- The live main/fresh numbers measure **recall on the training distribution**,
  not general intelligence: main is 29/30 and fresh is 25/30 at 20,120 pairs.
  The blind-240 result is the honest generalization number. The original one-shot artifact (3,919-pair weights) scored **37.9%
  overall and 20.6% in-domain**; the audited 2026-11-23 rescore on the
  9,086-pair weights scored **35.0% overall and 17.2% in-domain** (88.3%
  out-of-domain), and the 2026-11-23T17:52Z rerun on the same weights scored
  **35.4% overall and 17.8% in-domain** (88.3% out-of-domain). Both rescore
  artifacts record one 0.75-Jaccard near-duplicate between a blind prompt and
  the 9,086 trained prompts, so the comparison is indicative rather than a
  fully clean holdout. The rerun is +1 overall and +1 in-domain over the prior
  9,086-pair rescore, and remains below the one-shot 37.9%/20.6%. The
  20,120-pair retrain has no new blind rescore; its main/fresh rows measure the
  training distribution, not held-out generalization.
- Abstention remains the strongest property: 88–100% out-of-domain on the
  frozen sets, but the 20,120-pair live runs each missed one OOD refusal.
- The hybrid experiment (retrieval + local Qwen fallback) failed its gate:
  fallback precision 0.45 was required, observed 0; coverage 0.25 required,
  observed 0.06. It is retired.
- The blind rows predate the 20,120-pair snapshot and remain historical
  one-shot/rescore artifacts; they were not rerun during this retrain.

---

## Repository map

| Path | What lives there |
|---|---|
| `worker/` | Cloudflare Worker: chat, router, synthesis, page/app builders, auth, D1 |
| `public/` | Marketing site, app shell, preview bridge, built preview bundle |
| `agent/` | Coding agent: orchestrator, adapters, patch engine, verification, brain modules |
| `agent/adapters/` | Hosted DeepSeek/Nemotron and loopback-only local inference adapters, dry-run adapter |
| `agent/brain/` | Perception, routing, workspace index, design, UI defects, memory, synthesis, trace |
| `src/core/` | Typed core modules: static verification, shadow checkpoints, DAG executor, AST repo map, circuit breaker, preview telemetry |
| `browser/src/` | Private Playwright/QA/research service |
| `studio/` | Preview pane and Vite plugin that injects the telemetry bridge |
| `model/` | Corpus, weights, aliases, memory vectors, lessons, templates |
| `scripts/` | Training, corpus growth, eval, freeze/holdout, provenance, brain helpers |
| `tests/`, `browser/tests/` | Node and Playwright test suites |
| `docs/` | Audits and design notes (`brain-audit.md`, `ui-qa-audit.md`, `auth.md`, …) |
| `brain/` | Project brain pages (read/write through the CLI only) |

---

## Known limitations

- **Research is light by design.** Research stays on, but the Worker forwards
  only the question to the private service, which runs one search pass (at most
  five sources) and composes the answer from the fetched pages. No outside model
  writes a research answer through the Worker, and the deep interactive research
  browser is not exposed. Answers are plainer as a result.

- **The 20,120-pair Kiln-1 retrain changed retrieval behavior.** Main is 29/30 and
  fresh is 25/30. The six false-recall regressions it introduced (one curated
  fact, one unknown-answer explanation, four out-of-domain/card-veto cases)
  are fixed in `worker/engine-core.js`: a marginal two-word overlap no longer
  answers when the query's subject words are unaccounted for, and a curated
  fact reports the research record it displaced as the runner-up. The original
  assertions still pass. Retraining is manual and behavior-changing;
  re-run evals after it.
- **Generalization is weak.** The last blind evidence is **17.2% in-domain** on
  the 9,086-pair rescore (20.6% on the 3,919-pair one-shot); the 20,120-pair
  snapshot has not been blind-rescored. The model is a retrieval system with
  strong abstention, not a general assistant.
- **Embeddings are a build-time artifact.** `@huggingface/transformers` 4.3.2
  runs BGE-small with q8 ONNX locally; `model/memory-vectors.js` is rebuilt at
  the current 20,120-pair snapshot. The browser's vendored
  `public/vendor/transformers.min.js` is the matching 4.3.2 browser build, run
  by `public/embed-worker.js` with `dtype: 'q8'`; it is not a separately
  audited artifact, but it is copied from the audited npm package.
- **No linter/formatter config.** CI runs typecheck, the Node suite and the
  browser suite; it does not lint.
- **Deployment needs your account values.** The code is ready: `npm run
  deploy:check` names every remaining value, and `docs/production.md` walks the
  sequence (D1 id and schema, Google OAuth secrets, `AUTH_SECRET`, owner
  allowlist, sidecar). `wrangler.jsonc` ships with a placeholder D1 id on
  purpose.
- **UI QA needs a local browser.** Without Chrome/Chromium it reports
  `UNAVAILABLE`, never a pass; vision critique stays `SKIPPED` without a model.

---

## Licence

Kiln is proprietary: all rights reserved (see `LICENSE`). Third-party
components, such as the vendored skills and fonts, keep their own licences.

## Further reading

- `docs/brain-audit.md` — why the agent is shaped the way it is, with an audit of
  the old loop.
- `docs/ui-qa-audit.md` — design contract, preview telemetry and Playwright QA.
- `docs/android.md` — the Trusted Web Activity APK, its CI artifact and the local
  JDK/Android SDK toolchain it needs.
- `docs/desktop.md` — the Electron desktop app, its Windows installer, and the
  macOS build that only a macOS machine can produce.
- `docs/auth.md` — Google sign-in, loopback mode, session and ownership model.
- `docs/failure-curriculum.md`, `docs/memory-index-scale.md`,
  `docs/three-layer-*.md` — repair lessons, retrieval scale, browser layers.
- `GATES.md`, `GATES.ui-qa.md` — corpus and UI missions with dated evidence.
- `BRAIN.md` — the project-brain read/write contract.


## Local agent benchmark

Kiln includes a reproducible end-to-end benchmark for comparing installed local models through its real perceive, route, plan, build, verify and repair loop.

```bash
KILN_LOCAL_MODEL=qwen2.5-coder:7b npm run benchmark:local-agent
npm run benchmark:local-agent -- --models qwen2.5-coder:7b,qwen2.5-coder:14b --repeat 3
```

Each model/task/repeat runs in a fresh disposable workspace. A task passes only when Kiln's run succeeds and its Node regression tests pass. Reports include success, attempts, changed files, model calls by role, latency and verification status. The small committed suite is a smoke benchmark, not a statistically strong model ranking. Results are local artifacts under `.kiln/benchmarks/`, not training data. Non-loopback inference endpoints and hosted fallbacks are refused.
