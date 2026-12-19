# Kiln Foundry — 6B model and capability roadmap

**Product target:** a genuinely useful, independently trained, approximately
6-billion-parameter dense language model that can be run locally and serve as
both a natural chatbot and the planning/building/debugging brain behind Kiln.

**Training philosophy:** random initialization, Kiln-trained tokenizer,
first-party/human-curated data, reproducible training and independent quality
gates. No pretrained model weights, no teacher-generated completions, and no
external model is required at runtime.

## 1. Define "good" by actual user tasks

Kiln is not complete because it can autocomplete text. Its final model must
support these end-to-end workflows:

| Capability | What a successful Kiln task looks like | How success is verified |
|---|---|---|
| Chat | Natural multi-turn conversations; understands follow-ups, constraints and tone | Blind preference, context and instruction tests |
| Websites | Builds complete responsive pages and multi-page sites from a brief | Build, browser, accessibility, responsive and visual QA |
| Applications | Implements screens, state, navigation, data flows and error states | Typecheck, unit/integration tests and browser/device tests |
| General coding | Writes complete functions/modules and explains code accurately | Parse, typecheck, tests, static analysis |
| Debugging | Diagnoses an actual failure and makes a minimal repair | Reproduce failure, apply patch, rerun regression suite |
| Complex thinking | Decomposes a problem, reasons over constraints and revises a plan | Hidden multi-step tasks, exact checks and human review |
| Math and logic | Uses reliable operations, shows a concise explanation and catches mistakes | Exact calculation and formal/programmatic checks |
| Knowledge | Answers from its learned knowledge or retrieved evidence without inventing sources | Factual holdouts, evidence attribution, abstention tests |
| English and Arabic | Understands and writes both naturally, including mixed-language prompts | Separate native-speaker-reviewed evaluations |

For building and debugging, the model must learn to work with Kiln's existing
plan/action/verify protocol. The model proposes actions; the orchestrator
checks paths and permissions; a sandbox applies changes; tests and browser QA
decide whether the task actually succeeded. A fluent but broken site is a
failed task.

## 2. Architecture target

The current from-scratch model is a decoder-only Transformer with:

- RMSNorm pre-normalization;
- rotary positional embeddings;
- grouped-query causal attention;
- SwiGLU feed-forward blocks;
- tied token/output embeddings;
- PyTorch SDPA, with optimized kernels selected by the installed backend;
- optional activation checkpointing.

The 6B configuration currently defined in `config.py` has:

| Setting | Value |
|---|---:|
| Estimated parameters | 6,086,209,536 (~6.09B) |
| Layers | 33 |
| Hidden width | 4,096 |
| Attention heads | 32 |
| Key/value heads | 8 |
| MLP width | 11,264 |
| Vocabulary target | 32,768 |
| Initial context | 4,096 tokens |

This is an initial research configuration, not a proven optimal architecture.
Before committing to a full training run, compare a small set of architecture
ablations using the same data, token budget and held-out tests. Do not change
architecture and data mix simultaneously and then guess which helped.

## 3. Scale progression

The smaller presets are for engineering and controlled experiments. They are
not the final product target.

| Stage | Approx. parameters | Purpose |
|---|---:|---|
| Smoke | 4M | Verify forward/backward, checkpointing, token format and CI |
| Nano | ~90M | First learning-curve and tokenizer research |
| Desktop | ~349M | First meaningful architecture experiments |
| 1B | ~1.13B | Scale and task-quality checkpoint |
| 3B | ~2.92B | Pre-production quality and systems checkpoint |
| **Kiln target** | **~6.09B** | Full-capability research model |

Each stage gets its own run manifest, data/tokenizer hashes, checkpoints and
blind evaluation. A larger parameter count is not automatically a better
checkpoint. The 6B model must beat the smaller checkpoint on the actual task
suite without unacceptable regressions.

## 4. Data plan — this is the real critical path

The current Kiln retrieval corpus is useful for retrieval and project knowledge,
but its size/schema/provenance do not make it a 6B pretraining corpus. The new
Foundry pipeline deliberately refuses to treat it as one automatically.

### 4.1 Pretraining data

Create a large, diverse, traceable corpus from source material with reviewed
rights. A first mixture hypothesis (to be tuned with measured ablations) is:

- 45% high-quality general English text;
- 15% high-quality Arabic text;
- 15% other multilingual text;
- 15% code and software-engineering content;
- 10% mathematics, science and technical material.

The percentages are initial experiment settings, not established truths.
Avoid duplicating the same material across source dumps and languages. Preserve
source, license, revision, language, hashes and deduplication history.

Important distinctions:

- Publicly accessible does not automatically mean legally reusable for model
  training or redistribution.
- Open-source code licenses have conditions; record repository/file-level
  provenance and obtain legal review before adding a source.
- Public-domain and first-party material can be easier to reason about, but
  must still be verified.
- Do not include private repositories, user conversations, secrets, personal
  documents or opt-in traces without explicit authorization.
- Do not bulk-import old teacher-generated QLoRA traces into Foundry. Foundry
  rejects teacher/model-generated provenance by default.
- Keep held-out evaluation sources out of tokenizer training and model
  training. Deduplication must run across train/validation/test boundaries.

The 6B base model will need a very large token corpus. A commonly cited
compute-optimal research reference is approximately 20 training tokens per
parameter. At 6.086B parameters, that gives a rough planning anchor of about
122B tokens. The original Chinchilla study trained a 70B model on 1.4T tokens
and found model size and training-token count should scale together under its
compute assumptions. This ratio is an initial planning heuristic, not a
universal rule or guarantee of quality. The actual target depends on compute,
data quality, model architecture, training objective and downstream inference
requirements. See [Hoffmann et al., NeurIPS 2022](https://proceedings.neurips.cc/paper_files/paper/2022/hash/c1e2faff6f588870935f114ebe04a3e5-Abstract.html).

### 4.2 Post-training data

A general pretrained model is not automatically a good assistant. Kiln needs a
separate, high-quality post-training set that is authored or reviewed by
humans and never sourced from an external teacher by default.

Create four related collections:

1. **Conversation SFT:** multi-turn user/assistant dialogue covering helpful
   answers, follow-up references, writing, explanations, clarification,
   uncertainty, refusal boundaries and English/Arabic use.
2. **Builder SFT:** a brief, repository context, a valid plan, complete file
   actions, and acceptance criteria. Cover static sites, React applications,
   APIs, CLI tools, scripts, component libraries and small bug fixes.
3. **Debugging SFT:** a reproducible failing fixture, logs/diagnostics, the
   minimal repair, and evidence that the full relevant test suite passes.
4. **Reasoning/tool SFT:** tasks involving planning, constraints, calculations,
   structured data and tool use. The assistant message should contain the
   concise explanation and validated action format, not hidden private
   reasoning transcripts.

Every coding example should be executable wherever feasible. Record the
environment, dependency lockfile, tests, exit codes, changed files and
verification outcome. A patch that applies but fails its tests is not a
positive training target.

Preference data is built from human comparisons and trustworthy, reproducible
verifier outcomes. Do not automatically label a completion good merely because
it ran without crashing.

## 5. Training stages

### Stage A — Base pretraining

- Train tokenizer on the training split only.
- Train from random initialization on packed, shuffled document sequences.
- Use a stable optimizer/scheduler, appropriate mixed precision, gradient
  accumulation and activation checkpointing.
- Record tokens processed, learning rate, train/validation loss, gradient
  norms, throughput, GPU memory, checkpoint hashes and run configuration.
- Track validation perplexity by language and data domain; a single aggregate
  hides failures.
- Inspect samples periodically, but never treat fluency as the release gate.

### Stage B — Continued pretraining

Use the same Kiln-owned model and tokenizer. Adjust the blend toward code,
technical docs, Arabic and software engineering using ablation results. This
stage should not erase general language quality. Keep a stable general-data
replay portion and track catastrophic forgetting by domain.

### Stage C — Supervised instruction tuning

Train on curated chat and action trajectories. Loss is applied to assistant
tokens, not user prompts or system instructions. The first SFT format should
teach the model to:
- maintain context and obey constraints;
- produce clear natural responses;
- ask a single targeted clarification only when essential;
- create structured plans;
- produce complete, safe file changes;
- interpret diagnostics and revise failed plans;
- use deterministic tools instead of guessing at arithmetic or test results.

### Stage D — Verifiable builder training

Build a private, reproducible task harness for websites, apps and general code.
For every example:
1. start from a pinned repository fixture;
2. provide the user brief and relevant project context;
3. let the model propose a plan and file actions;
4. parse actions and reject path escapes or invalid dependencies;
5. apply in an isolated workspace;
6. run format/lint/typecheck/unit/integration/build/browser checks;
7. capture the exact failure or pass evidence;
8. use only human-reviewed, passing outputs as positive SFT examples.

This creates real training signal for building and debugging rather than
teaching the model to write plausible-looking code.

### Stage E — Preference and reinforcement improvement

Start with reviewed preference pairs. Only later consider online
reinforcement/verifiable rewards for tasks with trustworthy automatic checks,
such as compile/test success, exact math or structured output. Reward design
must not incentivize shortcutting tests, deleting failing tests, or returning
fake success. Human review remains necessary for visual quality, maintainability
and user intent.

## 6. Performance-first training infrastructure

The original `train.py` remains a single-process/single-device research path.
A separate experimental `train_distributed.py` now implements PyTorch FSDP2
(`fully_shard`) with per-decoder-block sharding, rank-aware sampling,
BF16/FP32 modes, gradient accumulation, distributed metrics, and sharded
model/optimizer checkpoints through Distributed Checkpoint. The model is
constructed on the meta device, sharded before storage allocation, then
materialized and initialized locally to avoid a full 6B CPU model copy in each
rank. This is meaningful infrastructure, but it is not yet production
validated: there has not been a real multi-GPU/NCCL run in this environment.

The next systems batch must validate and improve:

- two-GPU smoke training with finite loss and matching model/optimizer updates;
- DCP save/resume smoke test, including interrupted writes and changed-data
  rejection;
- checkpoint resharding when resuming with a different world size;
- BF16 and FP32 numerical stability on the actual target GPUs;
- correct activation checkpointing and memory use at increasing context;
- rank-aware input throughput and global tokens/second under load;
- checkpoint retention, preemption recovery, and failure handling;
- multi-node rendezvous/shared storage if multi-node training is required;
- profiling across sequence lengths and global batch-token counts.


PyTorch's current FSDP documentation recommends FSDP2's `fully_shard` path
for new code; it shards model parameters and gathers them around module forward
and backward execution. See the [FSDP2 API documentation](https://docs.pytorch.org/docs/main/distributed.fsdp.fully_shard.html). PyTorch SDPA can automatically select optimized kernels where supported; the selected implementation depends on hardware, dtype, shapes and runtime. See the [SDPA documentation](https://docs.pytorch.org/docs/main/generated/torch.nn.functional.scaled_dot_product_attention.html).

### 6.1 Rough 6B resource scale

The Foundry `scale_plan.py` computes estimates for the chosen preset. For the
current 6.09B configuration, using the illustrative 20 tokens/parameter
planning anchor:

- around 122B pretraining tokens;
- around 4.4 × 10^21 dense training FLOPs using the rough 6ND formula;
- around 11.3 GiB of BF16 model weights alone;
- around 3.2 GiB for an approximate 4.5-bit quantized weight payload, before
  format metadata/runtime overhead;
- around 0.52 GiB BF16 KV cache at 4K context for one sequence;
- roughly 68 GiB for BF16 weights + BF16 gradients + FP32 Adam moments before
  activations, temporary buffers and communication.

These are analytical estimates, not measured performance. They demonstrate
why 6B training needs a sharded multi-GPU strategy and why serving 6B locally
needs a proper quantized runtime, memory budgeting and real-device benchmarks.

## 7. Local inference and product integration

The user-facing product will not require central inference servers.

Once a checkpoint passes quality gates:
- export a documented, reproducible local inference format;
- implement a native runtime adapter with streaming and cancellation;
- verify exact model/tokenizer/config hashes before loading;
- support unload, memory pressure, crash recovery and model updates;
- benchmark CPU/GPU backends on the same prompt suite;
- provide a transparent no-model/resource-limited state rather than
  silently forwarding to another model;
- keep network access separate from inference and explicitly user-controlled.

A quantized 6B checkpoint may be practical on some desktop/workstation devices,
but "one 6B configuration on every device" is not a sensible product rule.
This roadmap selects performance-first training; device-specific inference
tiers can be designed later without changing the model's ownership.

## 8. Release gates

No model generation is called "good" until it passes all relevant gates.

**Base model**
- held-out perplexity improves on a broad test corpus;
- no major language/domain regressions;
- data provenance and contamination audits pass;
- repeatable checkpoints and exact run manifest exist.

**Chatbot**
- blind preference against previous Kiln checkpoints;
- instruction adherence and multi-turn context tests;
- English and Arabic human review;
- hallucination, uncertainty and refusal behavior.

**Builder**
- hidden website/app/code task sets;
- actual compile/build and browser tests;
- regression test pass rate;
- debugging repair success;
- design/accessibility/responsive checks;
- no fake tool calls or fake success claims.

**Systems**
- offline inference with networking disabled;
- measured load time, first-token latency, tokens/s and peak RAM/VRAM;
- stable long-context generation;
- cancellation and unload correctness;
- CPU/GPU energy/thermal measurements where practical.

Do not merge or promote a checkpoint because the training loss is lower or a
demo prompt looks impressive. Every evaluation suite must be versioned and
held out from training/tuning.

## 9. Implementation batches

| Batch | Deliverable | Gate |
|---|---|---|
| 01 | Foundry scratch architecture, CPU smoke tests | Forward/backward and deterministic initialization pass |
| 02 | Licensed corpus pipeline and Kiln tokenizer | Provenance, dedupe, train/validation isolation |
| 03 | Reliable single-GPU pretrainer and resume | Loss improves, checkpoint resumes exactly |
| 04 | Experimental FSDP2 trainer; next gate is hardware validation | Two-GPU forward/backward, DCP save/resume and measured scaling |
| 05 | 1B/3B architecture and training experiments | Same-data ablation comparison |
| 06 | 6B full pretraining plan and run | Compute/data budget approved and run stable |
| 07 | Conversation post-training | Chat evaluations improve |
| 08 | Builder/debugger post-training | Hidden task build/test pass rate improves |
| 09 | Preference/verified-reward optimization | Human preference and verifier gains |
| 10 | Local inference export/runtime | Fully offline streaming and cancellation |
| 11 | Quantization/hardware benchmarks | Quality/resource Pareto measurements |
| 12 | Desktop product integration and Aether bridge | Stable user workflows, one shared core |

## 10. Decisions for this branch

- The target is ~6.09B parameters, not 350M.
- 350M, 1B and 3B are research checkpoints and controlled milestones.
- Model weights and tokenizer are trained by Kiln from scratch.
- No Qwen/Llama/DeepSeek weights or teacher completions enter Foundry.
- PyTorch/Tokenizers and training algorithms may be used as infrastructure.
- Existing retrieval and coding-agent functionality remains separate and is not
  silently rebranded as the language model.
- Do not begin a 6B production run until the licensed token corpus, multi-GPU
  infrastructure, compute budget and frozen evaluation suite exist.
