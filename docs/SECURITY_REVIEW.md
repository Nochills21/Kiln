# Security review — Kiln v0.0.1 reset

Date: 2026-12-20. Scope: the v0.0.1 reset changes (adopted local model path,
model manager, runtime, Worker chat cut-over, adaptation pipeline, agent and
repository cleanup). This is an engineering self-review, not a third-party
penetration test. Automated checks are in `docs/TEST_REPORT.md`.

## Checklist

### 1. Local-only inference / no hidden cloud fallback — PASS
- `runtime/client.mjs` (`resolveRuntimeConfig`) accepts only `http`/`https`
  URLs on `127.0.0.1`, `::1` or `localhost`, rejects credentials, query and
  fragment, and is covered by `tests/runtime.test.mjs`.
- `worker/index.js` `/api/chat` streams only from the loopback runtime; when
  unavailable it answers `503 model_unavailable`/`runtime_unreachable`. The
  legacy retrieval engine, fallback sidecar, hosted teacher calls and
  browser embedding worker were removed; `tests/surface.test.mjs` guards
  against provider keys/fallback returning to the request path.
- `agent/adapters/models.mjs` local mode rejects non-loopback endpoints and
  redirects; KACF and collective adapters were removed.
- Deployed Worker note: a Cloudflare Worker cannot reach a user's loopback
  runtime, so hosted chat intentionally answers `model_unavailable` rather than
  falling back to a cloud model.

### 2. Safe checkpoint loading and supply chain — PASS (limited verification)
- Only pinned files from `model/manifest.json` (Qwen/Qwen3-14B, revision
  `40c0698…`) are downloaded; each file is size + SHA-256 verified to a `.part`
  temp file and atomically renamed.
- `assertSafeModelFile` refuses `.pt`, `.pth`, `.bin`, `.pkl`, `.pickle`,
  `.joblib`, `.ckpt`, `.h5`, `.pb`, `.msgpack`; allowed formats are
  `.safetensors`, `.gguf` and plain config/tokenizer text. The manager never
  deserialises a checkpoint itself.
- Source weights are immutable; `createWorkingCopy` copies files (never hard
  links) so edits cannot write through. Unsafe/traversal paths are rejected.
- Not exercised here: actual download/load of the 9 GB GGUF and llama.cpp
  binary (not present on this machine). The GGUF hash is pinned from the
  upstream repository metadata.

### 3. Secrets and credentials — PASS
- No provider keys or secrets are committed; `.env`, `.dev.vars`, `.cf-token`
  are ignored, `.env.example` carries names only.
- Managed `llama-server` binds loopback with a random per-process API key.
- Hosted teacher keys (`DEEPSEEK_API_KEY`, `NVIDIA_API_KEY`, `OPENROUTER_API_KEY`)
  and their `.env.example` entries were removed from the Worker surface; no
  teacher generation code remains in the repository.
- Weights, adapters and datasets (`*.gguf`, `*.safetensors`, checkpoints,
  `training/data`, outputs) are gitignored.

### 4. Private data and training data privacy — PASS
- Private conversations/device memory never enter training by default;
  `intelligence/memory.mjs` requires explicit consent and redacts secrets;
  shared learning remains opt-in and owner-moderated.
- `training/adapt/gates.py` enforces source licence allowlist, provenance,
  duplicate removal, secret/PII scanning and eval-contamination checks before
  a dataset can be used. Teacher-generated data needs recorded human review.
- The old 20,120-pair unreviewed/model-generated corpus was removed and is
  excluded from every training source.

### 5. Workspace isolation and tool permissions — PASS (retained, not weakened)
- The agent's host-owned orchestrator, patch engine, verification loop,
  workspace allowlists, command sandbox and SkillForge policy/registry are
  unchanged in behaviour; only the model adapter wiring changed.
- Salvaged host-side guards (`runtime_policy.py`, `tool_plan_eval.py`,
  `builder_eval.py`, `builder_gate.py`) moved to `training/adapt/guards/` with
  their tests. The model still proposes actions; host policy authorises them.
- Removed experimental execution paths (KACF, collective) reduce surface area.

### 6. Web / auth / Worker hardening — PASS
- Existing same-origin checks for mutating `/api/*` requests, CSRF state/PKCE
  OAuth flow, signed sessions with revocation and owner allowlist/claim logic
  are retained; updated auth tests cover owner routes.
- `/health` reports only error codes, never D1 exception text or secrets.
- Preview/page output stays in an opaque sandbox (`allow-scripts`, no
  same-origin).

### 7. Dependency and repository hygiene — PASS
- `@huggingface/transformers` removed from `package.json` with the browser
  embedding worker.
- Tracked Python bytecode/caches, screenshots, research archives, Android and
  desktop shells and obsolete experiments removed; `.gitignore` updated.

## Residual risks and follow-ups

1. The real GGUF download, hash verification and llama.cpp runtime were not
   executed on this machine (no GPU, model not downloaded). Verify on target
   hardware before release.
2. Symlink-escape tests for the skill workspace/security store fail on this
   Windows machine with `EPERM` (pre-existing environment limit, also failing
   before the reset). They must pass on a Linux CI runner with symlink
   permission to keep that guarantee verified.
3. A full working copy of Qwen3-14B duplicates ~30 GB of safetensors; ensure
   target machines have disk space (or add a staging option later, with tests).
4. No third-party security audit of the training data licences or the deployed
   Cloudflare configuration was performed in this reset; licence decisions are
   recorded in `docs/MODEL_LICENSE_AUDIT.md`.
