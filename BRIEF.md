# Kiln: brief

**What it is:** A local-first, first-party Kiln AI system — its own model
architecture, tokenizer, training pipeline and inference technology — running
fully offline on CPU.
**For:** Kiln's own workspace and coding agent; the first thing a user does is
ask Kiln to reason about or build software, and get a grounded, verified answer
with an honest abstention when it does not know.
**Success:** real, integrated, tested components that move Kiln toward the
~6B local model goal, with benchmarks that prove what works and an honest record
of what is blocked.

## Scope (v1)

- Model: Kiln-owned transformer architecture with adaptive depth, specialist
  (expert) routing, efficient quantisation, memory-aware weight residency and
  a native CPU inference runtime.
- Tokenizer: Kiln-owned byte-level BPE tokenizer trained locally on the Kiln
  corpus, with save/load and round-trip tests.
- Training: a real local training loop (data pipeline, batching, optimizer,
  checkpointing, validation loss) that runs on CPU at small scale and can scale
  unchanged to larger hardware.
- Inference + benchmarks: RAM, latency, throughput and quality measurements;
  quantisation and routing improvements proven with before/after numbers.
- Integration with the existing Kiln repository (agent, worker, model/) without
  breaking existing tests; an honest implementation log.
- Not in v1: an actually trained 6B-parameter checkpoint (needs GPU hardware
  and a large compute budget that this machine does not have), hosted model
  fallbacks, uploading user data.

## Design

- Direction: existing Kiln visual/product design stays unchanged; this is
  backend model and training work.
- Keep the existing Kiln-1 retrieval system working; add the new model stack
  alongside it under `training/` and `model/` without hidden hosted fallbacks.

## Stack

- Node 22+ (existing Worker, agent, browser service) — reason: already the
  product runtime.
- Python 3.12 + PyTorch 2.15 (CPU) — reason: available locally; needed for
  tensor training and inference experiments.
- Pure-JS inference path for Kotlin/Node runtime where practical — reason:
  keeps the local-first runtime dependency-free.

## Content and integrations

- No hosted model provider. No external accounts. No user data leaves the
  machine.
- Uses the existing `model/corpus.json` (20,120 pairs) and `training/` data
  contracts.

## Constraints and risks

- **Missing source document:** `Kiln_Production_Master_Plan.md` is not in the
  repository (searched at 2026-12-18). This brief derives scope from the
  mission text; the plan is recorded as an assumption to confirm.
- No GPU on this machine (`torch.cuda.is_available() == False`). A 6B model
  cannot be trained here; architecture, tokenizer, training loop and inference
  runtime are built and validated at small scale, with GPU scaling configs.
- Preserve working systems: existing tests must keep passing.

## Assumptions (please check)

- The ~6B goal means "~6B parameters at production scale"; this environment
  validates the design at a smaller scale and records checkpoint configs for a
  6B run.
- "Own architecture" means a transformer implementation inside this repo (not
  a fine-tune of an external base model as the primary path).
- No paid services or accounts are available or needed.
