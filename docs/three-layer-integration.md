# Incremental integration plan

Add the layers in this order. Each phase has a check that must pass before the next phase.

## Phase 0 — install and baseline

```bash
npm install
npm run studio:build
npm run browser:build
npm test
npm run typecheck
```

Keep the existing 57 tests green. The new browser service is Node-only; do not import `browser/` from `worker/` or `public/`.

## Phase 1 — Layer 1 preview and telemetry

1. `public/__kiln_preview_bridge.js` — telemetry bridge. It has no dependencies and no storage access.
2. `studio/src/KilnPreviewPane.tsx` — pane, viewport switcher, route sync, issue drawer, Fix button.
3. `studio/src/KilnPreviewPane.css` — split-screen layout and drawer styles.
4. `studio/src/mount.tsx` — mounts the React component into `#kiln-preview-root`, exposes `window.KilnPreview`, listens for `kiln:preview`.
5. `studio/vite-plugin-kiln-preview.ts` — injects/serves/emits the bridge for generated Vite apps.
6. `studio/vite.config.ts`, `studio/tsconfig.json` — build to `public/preview`.
7. `public/index.html` — add the preview CSS/JS, `#kiln-preview-root`, and the Preview button.
8. `public/app.js` — add “Open workspace preview” to built-page cards and wire the topbar button.
9. `public/styles.css` — card action styling.

Check:

```bash
npm run studio:typecheck
npm run studio:build
# reload the app, build a page, open Preview, confirm route/back/forward/reload and viewport toggles
```

The pane also accepts an inline test page:

```js
window.KilnPreview.open({
  html: '<div id="root"><h1>Preview</h1><script>console.error("boom")</script></div>',
  title: 'Telemetry test',
});
```

Expect `CONSOLE_ERROR` in the drawer and a working “Fix with Kiln” request to the service.

## Phase 2 — Layer 2 QA

1. `browser/src/types.ts` — shared QA/fix/research types.
2. `browser/src/qaRunner.ts` — isolated Playwright verification, origin-locked router, blank detector, `[ref=eN]` serializer.
3. `browser/src/qaTools.ts` — tool schemas, validation, stateful handlers.
4. `browser/src/server.ts` — `/api/qa/verify` and `/api/qa/tool` (add `/api/fix` here too; it is used by Layer 1).
5. `agent/qa-client.mjs` — HTTP client, `createQAGate`, `createFailureQueue`.
6. `agent/orchestrator.mjs` — optional `qa` hook after verify, `onFailure` after the second failure, `memory` recall before plan/re-plan.
7. `tests/browser-integration.test.mjs` — green QA skips debugger; failed QA heals; queue waits for attempt 2.

Check:

```bash
npm run browser:build
node --test browser/tests
npm test
```

Wire the host:

```js
import { createOrchestrator } from './agent/orchestrator.mjs';
import { createBrowserServiceClient, createQAGate, createFailureQueue } from './agent/qa-client.mjs';
import { createMemoryRecall } from './agent/planning-memory.mjs';

const client = createBrowserServiceClient();
const kiln = createOrchestrator({
  planner,
  builder,
  debugger,
  verify,
  previewUrl: 'http://127.0.0.1:8787/',
  qa: createQAGate({ client, previewUrl: 'http://127.0.0.1:8787/' }),
  onFailure: createFailureQueue({ client }),
  memory: { recall: createMemoryRecall({ client }) },
});
```

The pass path makes zero extra LLM calls. A QA failure becomes diagnostics and uses the existing `maxAttempts = 3` heal loop.

## Phase 3 — Layer 3 research and teacher memory

1. `browser/src/sanitize.ts` — SSRF guard, capped redirects, Readability, hidden/zero-width stripping, Markdown, untrusted wrapper.
2. `browser/src/internetResearch.ts` — Tavily/Brave/SearXNG search, `fetch_clean_docs`, separate research browser, tool schemas.
3. `browser/src/memory.ts` — SQLite schema, verified-only store, exact-hash + vector recall, durable queue.
4. `browser/src/prompts.ts` — Nemotron/DeepSeek prompt blocks (mirrors `agent/prompts/*.md`).
5. `browser/src/llm.ts` — OpenAI-compatible Nemotron/DeepSeek clients; keys stay in the Node service.
6. `browser/src/teacherDistiller.ts` — research → proposal → external validator → `kiln_memory`; queue draining.
7. `browser/src/teacherWorker.ts` — background queue consumer.
8. `browser/src/server.ts` — `/api/research/search`, `/api/research/fetch`, `/api/research/browse`, `/api/research/answer`, `/api/fallback/answer`, `/api/memory/recall`.
   `/api/research/answer` serves the explicit Web research mode and the chat route's local-miss fallback. It returns an answer plus server-selected citations; the explicit mode may use a private teacher if configured, while the fallback sends `allowTeacher:false` and gets extractive evidence. The Worker exposes only `/api/research/answer` as a same-origin proxy; it never imports the service or a teacher key.
   `/api/fallback/answer` is the private CPU route. It is disabled unless `FALLBACK_ENABLED` is on, and then only called for an information-seeking local miss whose top memory has both lexical coverage and a two-word phrase match (or strong semantic similarity). A deterministic guard runs before the service: unresolved references (`How does it work?`) and close, strong candidates with different answers are refused rather than handed to the model. The service talks only to a loopback llama.cpp sidecar, validates that the answer is grounded in the supplied evidence, and returns `INSUFFICIENT` as a null answer. The Worker falls through to research and then the honest miss on any failure.
9. `agent/planning-memory.mjs` — planner recall/formatter.
10. `agent/prompts/deepseek.md`, `agent/prompts/nemotron.md` — exact prompt blocks.

Check:

```bash
npm run browser:build
node --test browser/tests
npm run browser:teacher -- --limit 3   # requires model, search, validator env
```

`browser:teacher` exits non-zero rather than storing an unverified fix when `KILN_VALIDATOR_URL` is missing.

## Phase 4 — continuous teaching and the front plan

`scripts/knowledge-loop.mjs` is the always-on learning process. It is a Node process on the private host, not a Worker request and not a `wrangler dev` background task. Each batch asks the configured teacher for new validated pairs, retrains the local weights, rebuilds `model/memory-vectors.js`, then runs both eval sets against the candidate. The rebuild matters: the semantic path pairs one vector group with each memory, so a corpus/vector length mismatch silently turns semantic recall off. A regression restores the previous `model/corpus.json`, `model/weights.js` and `model/memory-vectors.js` before the next batch.

A truncated or unparseable teacher answer is retried once with a doubled token budget, then with half the requested pairs, before the batch fails. `tests/distill-retry.test.mjs` drives both fallbacks against a stub teacher.

Locally authored lessons use the same validator and trainer without a teacher key:

```bash
npm run distill -- --from model/lessons/deepseek-session-1.json
npm run distill -- --from model/lessons/deepseek-session-2.json --from model/lessons/deepseek-session-3.json
```

The file is labeled with its own provenance (`DeepSeek (local)`) so it is never confused with API-generated pairs. `tests/lessons.test.mjs` checks question shape, answer length and duplicates before ingestion.

```bash
npm run teach:loop -- --dry-run   # show topics/routing; no keys, no writes, no PID
npm run teach:loop                # run until stopped (default)
npm run teach:loop -- --once      # exactly one gated batch
```

Batch 1 and every other batch after it teach one skill from `model/skills.json` (planning, review, debugging, research, writing, page building, honest uncertainty); the loop rotates the curriculum and passes the skill's goal plus two learner drills to the teacher. Set `KILN_TEACH_SKILL_EVERY` to change the cadence or `KILN_TEACH_SKILLS=off` for topic-only batches.

Topic coverage comes from `model/topics.json` (over 100 domains) merged with the built-in list, so daily batches do not recycle the same questions. Batch size is capped at 32 pairs per teacher request; 24 is the tested default. Embeddings are rebuilt incrementally: only the newly appended corpus tail is encoded, and the eval gate restores corpus, weights and vectors together.

Defaults: every 30 minutes, 24 pairs per batch, web evidence on every batch, OpenRouter's Nemotron 3 Ultra teacher, eval gate on. Free OpenRouter models allow 50 requests/day (about 1,200 pairs/day at 24 pairs); 1,000 requests/day after a $10 credit purchase. Set `KILN_TEACH_RESEARCH_EVERY=0` for teacher-only batches, `KILN_TEACH_HOURS` for a bounded run, or `KILN_TEACH_MAX_BATCHES` for a batch cap. Research batches call the private `/api/research/search` and `/api/research/fetch` endpoints; the evidence is sanitized and wrapped as untrusted before it reaches the teacher. Without a search provider the loop logs that research is disabled and continues with teacher-only batches, retrying the provider periodically.

Operational controls:

- `touch .kiln/knowledge-loop.stop` requests a clean stop; the PID is in `.kiln/knowledge-loop.pid`.
- `.kiln/knowledge-loop-status.json` records state, batch, topic, deadline and last result. `.kiln/knowledge-loop.log` is append-only.
- Three consecutive failed or rolled-back batches stop the loop. `KILN_TEACH_GATE=off` (or `--no-gate`) is an explicit, unsafe opt-out for experimentation.
- The loop never starts automatically, never writes a teacher/search key into the Worker, and never restarts the Worker. New weights become live when the Worker is rebuilt/reloaded.
- A 24/7 process needs a host/service manager that keeps Node alive across reboots. The loop only provides the process contract; it cannot survive a reboot by itself.

The front path stays local-first. For a turn with independent questions, `worker/thinking.js` splits at most three parts, recalls a separate local memory for each, and combines them only when every part passes the same local confidence gate. The reply metadata carries a small `thinking` plan (route, part count, high-level steps) that the UI shows under “How Kiln thought about this”; it is not a hidden chain-of-thought. Page briefs, exact persona examples and behavior replies keep precedence.

## Environment

| Variable | Owner | Purpose |
|---|---|---|
| `KILN_BROWSER_URL` | agent | Service base URL, default `http://127.0.0.1:8790`. The pane uses the same-origin `/api/fix` proxy by default; `window.KILN_BROWSER_URL` is only a direct-service override. |
| `BROWSER_SERVICE_URL` | Worker var | Private browser-service base URL used by the `/api/fix`, `/api/research/answer` and `/api/fallback/answer` proxies. Defaults to `http://127.0.0.1:8790` locally; set it to the private service address in deployment. |
| `FALLBACK_ENABLED` | Worker var | `false` by default. Set to `1`/`true` only after the loopback sidecar is healthy. With it off, the chat path is byte-for-byte the previous local-first/research behavior. |
| `KILN_FALLBACK_URL` | service | Loopback llama.cpp endpoint; defaults to `http://127.0.0.1:8791`. The service, not the Worker, owns this address. |
| `KILN_FALLBACK_MODEL` | sidecar | Path to a local GGUF. No download is attempted. |
| `KILN_FALLBACK_MODEL_LABEL` | service | Optional public label for the local model in metadata (default `Qwen3-0.6B local`). |
| `KILN_FALLBACK_TIMEOUT_MS` | service | Sidecar request timeout, default 6000 ms. The Worker's nested timeout defaults to 6000 ms and is capped at 8000 ms. |
| `BROWSER_SERVICE_TOKEN` | Worker secret | Optional bearer token the Worker sends to the service. Never expose it in `public/`. |
| `KILN_BROWSER_PORT` / `KILN_BROWSER_HOST` | service | Listen address; default `127.0.0.1:8790`. |
| `KILN_APP_ORIGINS` | service | Exact CORS allowlist, default `http://127.0.0.1:8787,http://localhost:8787`. |
| `KILN_PREVIEW_ORIGINS` | service | Allowed origins for QA; add each generated app dev-server origin. |
| `KILN_SERVICE_TOKEN` | service | Optional bearer token for non-browser callers. |
| `KILN_BROWSER_CHANNEL` | service | Playwright channel, default `chrome`. |
| `KILN_MEMORY_DB` | service | SQLite path, default `.kiln/kiln_memory.sqlite`. |
| `KILN_QUEUE_DIR` | service | Failure queue directory, default `.kiln`. |
| `TAVILY_API_KEY` or `BRAVE_SEARCH_API_KEY` or `KILN_SEARXNG_URL` | service | Search provider. Without one, research returns 503. |
| `NEMOTRON_API_KEY` / `NVIDIA_API_KEY`, `NEMOTRON_MODEL`, `NEMOTRON_BASE_URL` | service | Optional synthesis for `/api/research/answer`; without one, the service returns extractive cited evidence. Teacher calls never run in the Worker. |
| `NEMOTRON_API_KEY` / `NVIDIA_API_KEY`, `NEMOTRON_MODEL`, `NEMOTRON_BASE_URL` | service | Nemotron distillation. Model is required; no guessed default. |
| `DEEPSEEK_API_KEY`, `DEEPSEEK_MODEL`, `DEEPSEEK_BASE_URL` | agent | DeepSeek patch loop. |
| `KILN_VALIDATOR_URL` / `KILN_VALIDATOR_TOKEN` | service | Sandbox validator that applies and verifies a proposed fix. |
| `KILN_FIX_WEBHOOK` / `KILN_FIX_WEBHOOK_TOKEN` | service | Optional immediate DeepSeek patch-loop entry for the Fix button; otherwise queued. |
| `KILN_TEACH_*`, `BROWSER_SERVICE_URL` | loop host | Continuous teacher/research loop settings: interval, hours, batch cap, topic list, research frequency, teacher and eval gate. Never expose these as Worker vars or client values. |

### Local CPU fallback (development)

The fallback is a loopback llama.cpp sidecar, not a hosted model. It never downloads a model and adds no paid service. It is off unless `FALLBACK_ENABLED` is explicitly on.

```bash
# 1. Start the private sidecar. Use the local GGUF already used by the probe.
KILN_LLAMA_SERVER=probe/grounded-30/runtime/llama/llama-server.exe \
KILN_FALLBACK_MODEL=probe/grounded-30/models/Qwen3-0.6B-Q4_K_M.gguf \
  npm run fallback:sidecar

# 2. Tell the private browser service where it is, then restart that service.
KILN_FALLBACK_URL=http://127.0.0.1:8791 npm run browser:start

# 3. Enable the Worker flag in .dev.vars (not in a public client file).
# FALLBACK_ENABLED=true

# 4. Evaluate only the development sets; this script never opens the blind set.
npm run fallback:dev
```

The sidecar binds only to `127.0.0.1` by default. It is intentionally not reachable from the Worker bundle, and the Worker never receives the model path or a model credential. The fallback is attempted only for an information-seeking local miss whose top memory clears both the coverage and phrase/semantic gate; otherwise behavior is the previous local-first path. A refusal, timeout or unavailable sidecar falls through to research and then the honest miss. Fallback answers are labelled in metadata and excluded from automatic training and sharing.

The paired gate is separate from the consumed blind set. It uses `eval/hybrid-gate-240.json` (60 paraphrases, 60 unseen, 60 code, 60 out-of-domain), frozen with its own manifest before scoring. `npm run eval:hybrid-gate` runs retrieval-only and hybrid on the same cases, weights, reranker and embeddings. Hybrid calls the fallback only after a local miss and only when the guard allows it; there is no research call inside the gate. The result is written once to `eval/results/hybrid-gate-240.json` and the set is retired afterward. Peak/safety limits are the G2 thresholds (in-domain gain ≥15, wrong-recall delta ≤3, OOD loss ≤2 and trigger ≤10%, precision ≥45%, unsafe ≤10%, coverage ≥25%, p50 ≤2.5s, p95 ≤6s, timeout ≤1%, $0).

Never put these keys in `worker/`, `public/`, or a client bundle. `NEMOTRON_API_KEY`, `TAVILY_API_KEY`, `DEEPSEEK_API_KEY` and `KILN_VALIDATOR_TOKEN` belong only in the Node service/agent environment.

## Security checks before production

- QA request to a second origin is aborted and reported as `EXTERNAL_REQUEST_BLOCKED`; the second server receives zero hits.
- Research rejects `localhost`, `127.0.0.1`, `169.254.169.254`, `file:`, credentials in URLs, and private DNS answers.
- The research sanitizer removes scripts, styles, hidden nodes and zero-width characters; docs are wrapped as untrusted.
- `kiln_memory` count stays zero when the validator rejects a proposal.
- The preview iframe never has `allow-same-origin`, for `srcdoc` or served URLs. The bridge maps history calls onto the hash; the parent validates `event.source` in both modes.
- The Worker bundle contains no Playwright, SQLite, research keys or teacher keys.
