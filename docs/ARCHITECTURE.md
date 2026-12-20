# Kiln architecture (v0.0.1)

Kiln has one model path and clear layers. The inherited base checkpoint is
Qwen3-14B-Base (Apache-2.0, pinned in `model/manifest.json`; adapted Kiln weights are not trained yet); everything else is
Kiln-owned technology around it.

```
model/manifest.json ──► scripts/model-manager.mjs ──► ~/.kiln/models (weights, outside Git)
                                   │
                         runtime/managed-llama-server.mjs
                                   │  llama-server on 127.0.0.1:18080 (/v1 OpenAI-compatible)
                                   ▼
runtime/client.mjs ◄── runtime/budgets.mjs (task-size budgets)
        │
        ├── intelligence/personality.mjs + conversation.mjs + memory.mjs
        ├── worker/index.js  (/api/chat SSE, /api/status, /health; deterministic page/app builder)
        └── agent/adapters/models.mjs (coding agent: planner, builder, debugger)

training/adapt/ ── gates → CPT → SFT → DPO → checkpoints ──► adapted checkpoints (evaluated by eval/)
```

## Layers

### model/
Metadata only: `manifest.json` (base id, commit revision, licence, 18 pinned
files with sizes and SHA-256 hashes, GGUF entry, storage rule), `LICENSE`,
`NOTICE`, `QWEN_MODEL_CARD.md`. No weights, no tokenizer binaries, no legacy
retrieval assets.

### Model management (`scripts/model-manager.mjs`)
- `fetch`: resumable HTTP download to an immutable source directory under
  `KILN_MODEL_DIR` (default `~/.kiln/models`), size + SHA-256 verification,
  atomic rename from `.part`.
- `verify`: re-hash every pinned file.
- `working-copy`: hard-link or copy into a separate working directory for
  training/conversion; source weights are never modified.
- `fetch-gguf`: downloads the pinned Q4_K_M GGUF (sha256 in manifest).
- Only safe formats are accepted; `.pt`, `.pth`, `.bin`, `.pkl`, `.ckpt` are
  refused.

### runtime/
- `client.mjs`: Worker-safe loopback-only OpenAI-compatible client. Streaming
  SSE parser (`content`, `reasoning_content`, usage, finish reason), non-stream
  completion, health check, structured `RuntimeError` codes
  (`invalid_endpoint`, `runtime_unreachable`, `model_missing`, `upstream_error`,
  `context_too_long`, `aborted`) with user-facing messages.
- `budgets.mjs`: adaptive budgets per task class (chat 512 tokens/4k context,
  explain 1024/6k, code 2048/8k, reasoning 3072/12k, build 3072/16k; env
  overrides).
- `managed-llama-server.mjs`: spawns `llama-server` with a random per-process
  API key, loopback bind, context/threads/GPU-layer controls, readiness probes
  and bounded shutdown. `doctor.mjs` preflights binary, model, port and storage.
  `serve.mjs` starts the managed server.
- Performance measurement: `scripts/benchmark-inference-runtime.mjs` and
  `eval/run-baseline.mjs` (see `docs/PERFORMANCE.md`).

### intelligence/
- `personality.mjs`: `PERSONALITY_VERSION = kiln-persona-v1`, structured
  personality spec and `buildSystemPrompt({mode, customInstructions, language})`.
  The server owns the system prompt; client instructions are optional and
  bounded.
- `conversation.mjs`: sanitises turns (only user/assistant, no client system
  turns), trims oldest history to the context budget, keeps the latest user
  turn, never starts with an orphan assistant turn.
- `memory.mjs`: private memory validation, secret redaction, and strict opt-in
  rules for any training export.

### worker/ and public/
- `/api/chat`: auth + rate limit, deterministic page/app builder first, then
  streams from the local runtime with Kiln's system prompt and budget. No
  retrieval model, no fallback model, no hosted provider.
- `/api/status`: runtime health, model identity, builder counts, research state.
- `/health`: DB + runtime checks, 503 when degraded.
- Retained app features: auth (Google OAuth, loopback guest), shared learning
  (opt-in, owner moderation), published sites, research proxy to the private
  browser service, page/app builders with build-skill gates.
- Removed: legacy retrieval engine, embedding worker, model assets, fallback
  sidecar, training/knowledge/memory introspection endpoints.

### agent/
Node coding agent (orchestrator state machine, planner DAGs, patch engine,
verification, repair, SkillForge policy/registry). Adapters:
- `local` — loopback OpenAI-compatible server (default Ollama URL, or Kiln
  runtime via `KILN_LOCAL_MODEL_BASE_URL=http://127.0.0.1:18080/v1`).
- `managed` — Kiln starts and stops `llama-server` itself (`runtime/`).
- `live` — optional hosted development comparison; never required at runtime.
- `dry-run` — offline fixtures.
KACF and collective/federated subsystems were removed.

### training/adapt/
Dataset registry, gates, data preparation, CPT/SFT/DPO trainers, checkpoint
registry with approval gate and rollback, and salvaged host-side guards
(`runtime_policy.py`, `tool_plan_eval.py`, `builder_eval.py`, `builder_gate.py`).
See `docs/TRAINING_PLAN.md`.

### eval/
`eval/baseline-suite.json` (24 frozen tasks across chat, multi-turn,
instruction, English/Arabic, math, logic, reasoning, coding, debugging, website,
app, tool planning, uncertainty). `eval/run-baseline.mjs` records measured
scores or an honest `not_run` report when no runtime is available.

### browser/ and studio/
Retained private Playwright QA/research service on loopback and the Studio
preview bundle. Android and the Electron desktop shell were removed from
v0.0.1 scope (they carried legacy retrieval/foundry dependencies).
