# Kiln: brief (v0.0.1 reset)

**What it is:** A local-first AI workspace. Kiln adopts a permissively licensed
open-weight language model, legally transforms it into Kiln's own assistant
through adaptation training, gives it a defined personality and behaviour, and
runs it fully offline for chat and software building.

**For:** A single user on their own machine. First action: open Kiln and ask a
question or ask Kiln to build/fix software, then get a streamed answer from the
local model, with clear errors when the model is not installed.

**Success in month one:** One pinned, licence-audited base checkpoint; a
reproducible model download/verify/load path; an adaptation training pipeline
(continued pretraining → SFT → preference optimisation) with manifests and
provenance gates; a personality specification plus runtime instruction layer;
a working local chatbot with streaming and multi-turn context; the coding agent
and builder wired to the local model; honest evaluation and performance
measurements; one clean `main` branch with no competing model paths.

## Scope (v0.0.1)

- Base model: Qwen3-14B (instruction-tuned, Apache-2.0, pinned revision) as the
  primary checkpoint. gpt-oss-20b, Qwen3.8-27B, Gemma 4 12B, Qwen3.5-4B,
  Ministral 3 8B and others are compared and documented in
  `docs/MODEL_SELECTION.md` and `docs/MODEL_LICENSE_AUDIT.md`.
- Model management: manifest in `model/`, resumable downloader, SHA-256
  verification, immutable source weights stored outside Git, separate working
  copies, safe loading checks (no pickle), clear missing-asset errors.
- Training: `training/adapt/` pipeline for continued pretraining, SFT,
  preference (DPO) data and runs, with dataset manifests, licence/provenance
  gates, deduplication, contamination checks and checkpoint management.
- Runtime: `runtime/` local inference through llama.cpp `llama-server`
  (OpenAI-compatible, loopback only), streaming, KV/context controls, task-size
  inference budgets, load/health checks.
- Intelligence: `intelligence/` personality spec runtime prompt, conversation
  formatting, multi-turn context manager, opt-in private memory.
- Agent/builder: keep the Node coding agent, planning DAGs, verification,
  host-enforced permissions and isolated execution; point adapters at the
  local Kiln runtime; remove hosted-provider requirements from the default path.
- Evaluation: frozen baseline suites for chat, Arabic, reasoning, coding and
  builder tasks; every adapted checkpoint is compared with the baseline.
- Cleanup: remove the random-init 6B scratch plan, the old `kiln_model`
  mini-transformer, the legacy retrieval model (corpus/weights/memory-vectors),
  legacy QLoRA/DPO/teacher experiments that conflict with the new strategy,
  KACF/collective/federated subsystems, tracked caches, stale images and
  obsolete docs.

- **Not in v0.0.1:** a trained Kiln checkpoint release (no GPU on this machine),
  real multi-node training, Android carry-forward (assessed, not default),
  hosted inference fallbacks, uploading private data.

## Design

- Existing Kiln visual/product design stays unchanged for the app surface.
- No hidden cloud fallback. The adopted local model and the Kiln runtime are the
  only answer path. When the model is missing, the UI shows a clear model
  unavailable state with install steps.
- Branding is Kiln. Upstream licence texts and notices are kept intact; Kiln
  does not claim it created the inherited weights or architecture.

## Stack

- Node 22+ (existing Worker, agent, runtime, browser service).
- Python 3.12 + PyTorch + Transformers/TRL/PEFT/bitsandbytes for adaptation
  training (GPU-oriented configs; CPU validation possible at small scale).
- llama.cpp `llama-server` as the local inference engine (GGUF), pinned and
  verified by the runtime doctor.
- No hosted model provider in the default path. No external accounts required.

## Content and integrations

- Training data: legally sourced, curated, traceable datasets with per-source
  licence and provenance records; no bulk import of the old retrieval corpus or
  unreviewed generated examples.
- Runtime memory is local and opt-in; private conversations never enter shared
  training by default.

## Constraints and risks

- This machine has no CUDA GPU (`nvidia-smi` missing), so training runs cannot
  be executed here; pipeline code, configs, unit tests and dry runs are
  validated, and real training results are reported as not run.
- Checkpoints are 8–13 GB; they are not committed to Git. Download integrity can
  only be fully verified when the checkpoint is fetched.
- Adopting an open model does not remove upstream obligations; licence notices
  stay in `model/NOTICE` and `docs/MODEL_LICENSE_AUDIT.md`.

## Assumptions (please check)

- Qwen3-14B-Instruct (Apache-2.0) is the v0.0.1 base; a smaller distilled
  Qwen3.5-4B-class model is the follow-up for 8 GB machines.
- "Kiln personality" is implemented through a runtime instruction layer plus
  SFT/preference data specs, not by claiming new weights exist today.
- Local chat in the deployed Worker talks to the user's loopback Kiln runtime;
  when no runtime is reachable it reports that state instead of answering from
  the retired retrieval model.
