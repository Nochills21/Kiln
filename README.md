# Kiln

Kiln is a local-first AI assistant and software builder. Kiln v0.0.1 adopts a
large, permissively licensed open-weight language model, transforms it into
Kiln through continued pretraining, supervised fine-tuning and preference
optimisation, gives it Kiln's own personality and behaviour, and runs it fully
offline on the user's machine.

- **Base checkpoint:** [Qwen/Qwen3-14B](https://huggingface.co/Qwen/Qwen3-14B)
  at revision `40c069824f4251a91eefaf281ebe4c544efd3e18`, licence **Apache-2.0**.
- **Provenance:** the inherited weights, architecture and tokenizer were created
  by Qwen (Alibaba Cloud), not by Kiln. Kiln adapts them and keeps the upstream
  licence and notices (`model/LICENSE`, `model/NOTICE`, `model/QWEN_MODEL_CARD.md`).
- **Runtime:** llama.cpp `llama-server` on loopback (`127.0.0.1`) with the pinned
  Q4_K_M GGUF. There is no hosted model fallback.

The previous from-scratch 6B plan, the `kiln_model/` mini-transformer and the
legacy lexical/vector retrieval model were retired in the v0.0.1 reset. See
`docs/STATUS.md` and `docs/archive/LEGACY_RETRIEVAL.md`.

## What is in the repository

| Path | Purpose |
|---|---|
| `model/` | Pinned checkpoint manifest (revision, SHA-256 file list, licence, notice, model card). No weights in Git. |
| `runtime/` | Loopback inference client, adaptive budgets, managed `llama-server` launcher, runtime doctor. |
| `intelligence/` | Kiln personality prompt, conversation shaping, opt-in private memory rules. |
| `training/adapt/` | Adaptation pipeline: data gates, CPT, SFT, DPO, checkpoint registry, salvaged safety/eval guards. |
| `eval/` | Frozen baseline suite and runner. |
| `worker/`, `public/`, `studio/` | Cloudflare Worker app: chat UI, local-runtime chat streaming, deterministic page/app builder, auth, shared learning, sites. |
| `agent/` | Node coding agent: perception, planning DAG, patching, verification, repair, host-enforced permissions. |
| `browser/` | Private Playwright QA and research service on loopback. |
| `docs/` | Authoritative engineering documents. |
| `brain/` | Project memory (use the CLI only; see `BRAIN.md`). |

## Quick start (local)

Requirements: Node 22+, npm, Python 3.12 for training tools, and a llama.cpp
`llama-server` binary for local inference.

```bash
npm install
npm run model:status        # shows pinned manifest and local storage state
npm run model:fetch-gguf    # downloads Qwen3-14B-Q4_K_M.gguf (~9 GB) with SHA-256 check
KILN_LLAMA_SERVER_PATH=/path/to/llama-server npm run runtime:doctor
KILN_LLAMA_SERVER_PATH=/path/to/llama-server npm run runtime:serve
npm run dev                 # Worker UI on loopback; /api/chat streams from the runtime
```

When the model or runtime is not running, `/api/chat` returns `503
model_unavailable` with install steps, and `/api/status` reports the runtime
state. The UI shows that state instead of an answer.

Optional environment (`.dev.vars` for Wrangler, `.env` for scripts):

| Variable | Purpose |
|---|---|
| `KILN_MODEL_DIR` | Where weights live (default `~/.kiln/models`). |
| `KILN_LLAMA_SERVER_PATH` | `llama-server` executable for managed runtime mode. |
| `KILN_MANAGED_MODEL_PATH` | GGUF path; defaults to the pinned downloaded GGUF. |
| `KILN_RUNTIME_URL` | Loopback runtime URL (default `http://127.0.0.1:18080/v1`). Remote URLs are refused. |
| `KILN_RUNTIME_API_KEY` | Bearer token when the runtime requires one. |
| `KILN_RUNTIME_MAX_TOKENS`, `KILN_RUNTIME_CONTEXT_TOKENS` | Optional budget override. |

## Checks

```bash
npm run typecheck                      # syntax checks + TypeScript for core/browser/studio
npm test                               # Node test suite (skips browser tests)
node --test tests/model-manager.test.mjs tests/runtime.test.mjs tests/intelligence.test.mjs tests/training-pipeline.test.mjs
npm run train:test                     # Python adaptation pipeline tests (no GPU needed)
npm run verify:reset                   # reset invariants: manifest, legacy removal, docs, brain
npm run eval:baseline                  # frozen baseline suite; records "not_run" if no runtime
```

## Training

See `docs/TRAINING_PLAN.md` and `training/adapt/README.md`. The pipeline runs on
a CUDA GPU; this repository can be validated without one through `--dry-run`
and the unit tests. Real training runs are not part of v0.0.1 on CPU-only
hardware.

## Documentation

- `docs/ARCHITECTURE.md` — how the pieces fit.
- `docs/MODEL_SELECTION.md` — candidates, ranking, recommendation.
- `docs/MODEL_LICENSE_AUDIT.md` — licence and provenance audit per candidate.
- `docs/TRAINING_PLAN.md` — CPT, SFT, preference optimisation, data gates.
- `docs/KILN_PERSONALITY.md` — personality and behaviour specification.
- `docs/PERFORMANCE.md` — hardware profiles and measurement method.
- `docs/ROADMAP.md` — implementation sequence.
- `docs/STATUS.md` — what is implemented, tested, measured and not run.
- `docs/SECURITY_REVIEW.md`, `docs/TEST_REPORT.md` — release gate records.

## Licence

Kiln is proprietary: all rights reserved (see `LICENSE`). The adopted base model
and its notices keep their own licence (`model/LICENSE`, `model/NOTICE`).
Third-party components such as vendored skills and fonts keep their licences.
