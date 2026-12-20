# Kiln Adaptive Compute Fabric (KACF)

**Status: experimental first-party architecture prototype, KACF milestone 0.7.0.**

KACF is Kiln's proposed joint model/runtime architecture for delivering high
task quality under strict local CPU and memory budgets. Its defining idea is
that the model's total representational capacity, the work performed for one
token, and the weights resident in RAM are separate quantities.

This document describes a Kiln-owned design and implementation direction. It
does not claim that every underlying research primitive is new, that the
6B-parameter model exists, or that a hardware/quality target has been met.

## 1. The design problem

A conventional dense inference path repeatedly executes the same model depth
for every generated token and commonly keeps a large portion of the checkpoint
resident. That can waste compute on predictable tokens and memory on specialist
weights that a particular task never uses.

KACF treats four budgets independently:

1. **Capacity:** total learned parameters available to the model.
2. **Active compute:** model work actually executed for a token.
3. **Weight residency:** model bytes the process keeps resident.
4. **Working state:** KV/context, activations, scratch buffers and runtime data.

A 6B total-parameter target is not a promise of 6B active parameters per token,
nor does it imply that only the active parameters occupy disk. The runtime must
measure all four budgets separately.

## 2. Architecture

### 2.1 Kiln Core

A compact shared trunk is always available and processes each token. It learns
general language, code, and task representations. Embeddings, output head,
normalization state and core blocks are part of the pinned resident set.

The core is not allowed to disappear from the working set. If the core alone
exceeds the device's assigned weight-residency budget, the runtime rejects the
configuration instead of quietly exceeding the cap.

### 2.2 Elastic Cells

Specialist residual cells provide additional capacity for domains or operations
such as code structure, debugging, mathematics, planning, retrieval grounding,
and long-context synthesis.

A cell is not activated just because it exists. A candidate router supplies
normalized relevance and confidence signals. The compute planner ranks eligible
cells and places them into remaining residual-compute slots. Specialist cells
replace generic residual work; they do not create an unbounded second budget.

The 6B target may eventually be distributed across a shared core and a bank of
elastic cells. Parameter allocation must be selected by measured ablations,
not fixed by this first prototype.

### 2.3 Token-adaptive depth

After the core produces a candidate state, the controller combines available
signals:

| Signal | Meaning |
|---|---|
| uncertainty | calibrated uncertainty of the next-token distribution |
| disagreement | disagreement between independent lightweight heads/checks |
| task complexity | task-level estimate of required computation |
| retrieval gap | how much required evidence is not covered by retrieved state |
| novelty | distance from well-supported training or memory regions |
| risk | consequence of a wrong or unsupported result |

The first reference policy uses a weighted, missing-signal-aware demand score.
It is a scheduling score, **not** a probability that an answer is correct.

Easy, well-calibrated tokens can use the core path. More demanding tokens get
additional residual stages and relevant specialist cells. High-risk tokens
request the deepest available path and verification. If a hard compute ceiling
prevents the requested work, the plan marks the result unresolved rather than
pretending that the smaller path is equivalent.

Early exit is intentionally strict. It requires an explicit calibrated
confidence value, low uncertainty, low disagreement, and low risk. Missing
diagnostics disable early exit. These initial thresholds are research defaults
and must be calibrated on frozen held-out evaluations before release use.

Implementation: `engine/kacf/compute.mjs`.

### 2.4 Supervised halting controller (experimental)

The neural prototype now includes a small continuation head at each layer. For each token, the head predicts whether another layer is needed. It is supervised with explicit depth targets: a target of `d` labels continuation after layers below `d` and stopping after `d`. This separates the compute controller from the language-model next-token distribution.

At inference, the adaptive policy accepts continuation probabilities only when they have been calibrated on held-out data. It selects the first eligible stop layer, enforces a minimum depth, and forces maximum depth for high-risk tokens. Without calibration it fails closed to maximum depth. The controller-only trainer freezes the language-model backbone and learns the continuation heads from provenance-bearing depth labels. A separate calibration tool fits per-layer temperature scaling and a false-stop-constrained threshold on a different dataset. Adaptive inference verifies that the calibration artifact belongs to the exact checkpoint; absent, stale, undersized or mismatched artifacts fall back to full depth. These tools do not establish task-quality parity or a speedup. Depth targets must come from a documented external supervision/evaluation procedure.

Depth supervision is generated by a same-checkpoint sweep over fixed evaluation prompts and expected next-token labels. At every depth it reports NLL, token accuracy and latency. It selects the shallowest depth whose gold-token prediction is correct and whose NLL remains within a configured delta of the full-depth model. Full-depth mistakes and unscored positions receive maximum depth. This is token-level LM supervision only, not proof of end-task parity for coding actions or tool use.

Implementation: `training/kacf/model.py`, `training/kacf/adaptive.py`, `training/kacf/controller.py`, and `training/benchmarks/sweep_kacf_depth.py`.

### 2.5 First-party tokenizer

The bootstrap byte tokenizer is retained as a deterministic fallback. KACF now
also includes a trainable byte-pair tokenizer that starts from the UTF-8 byte
alphabet and learns merges only from a supplied local corpus. Its versioned
artifact can be embedded in a KACF checkpoint, and the base-model trainer can
consume it directly. This removes the requirement to use a third-party
pretrained tokenizer, while keeping tokenizer training reproducible.

The current BPE implementation is a correctness-first reference trainer with
corpus-wide pair recounting. It is not yet suitable for very large-scale
pretraining throughput. Vocabulary size must be selected using measured
multilingual code/text tokenization statistics; a smaller token stream is a
memory/compute opportunity, not evidence of improved model quality.

Implementation: `training/kacf/bpe_tokenizer.py` and
`training/train/train_kacf_tokenizer.py`.

### 2.5 Bounded weight residency

The residency planner keeps core modules pinned and ranks optional cells using
a bounded heat score based on recent use, access frequency, predicted need, and
a small anti-churn bonus for already-resident modules.

It returns explicit load, evict, and defer sets under a byte ceiling. The
future native runtime must implement the actual memory mapping, page loading,
and eviction policy and measure peak RSS. A logical residency plan is not a
claim about physical RAM savings.

Implementation: `engine/kacf/residency.mjs`.

### 2.6 Verified learning

Kiln's learning loop should produce versioned candidate deltas, not mutate the
active backbone blindly during a live conversation.

A candidate learning update must:
- be derived from permitted local training material;
- be scoped to a user/workspace or an explicitly approved collective process;
- pass privacy and provenance checks;
- improve frozen task evaluations without unacceptable regressions;
- retain a rollback point and a clear parent checkpoint.

This allows Kiln to keep local knowledge and improve specialist cells without
risking catastrophic forgetting in its core model. A correction is evidence
for a candidate update, not automatic permission to modify production weights.

## 3. First-party ownership requirements

The eventual Kiln release must own and version its:

- tokenizer vocabulary and tokenizer training recipe;
- model graph, parameter layout and initialisation;
- training and calibration code;
- checkpoint and quantised-weight format;
- CPU kernels and scheduler;
- specialist routing and weight-residency policies;
- evaluation sets, scorecards and release gates.

Standard operating systems, compiler toolchains, CPU instruction sets and
audited data sources remain normal dependencies. The distinction is that the
shipped model must not require another vendor's checkpoint, hosted inference,
or another vendor's inference engine to think.

Third-party checkpoints and runtimes may be used as labelled research
baselines. They are not Kiln weights and must not be required by the release.
Teacher-generated data, when used in an experiment, must be separately tagged;
the first-party model must be evaluated without requiring a teacher at runtime.

## 4. Training and scaling path

Do not start by attempting a 6B run before the architecture is validated.
Build the smallest useful model from random initialisation, then scale only
after the training and inference path works end-to-end.

1. Train a small KACF core and a few specialist cells from scratch.
2. Verify tokenizer, checkpoint round-trip, deterministic inference and
   end-to-end training on a tiny corpus.
3. Measure dense execution against adaptive execution using the **same weights**.
4. Train the continuation heads with explicit provenance-bearing depth labels; calibrate them on a separate held-out set with a false-stop constraint.
5. Add bounded weight paging and measure actual process RSS and CPU time.
6. Scale model/data/sequence length in controlled steps; preserve quality gates.
7. Attempt the 6B parameter allocation only when smaller runs demonstrate
   stable learning, routing, residency and measurable quality/resource gains.

A model that has many parameters but fails to train, calibrate, or fit the
target hardware is not a successful milestone.

## 5. Release evidence

Every KACF evaluation must report:

- total parameter count and parameter bytes by module;
- average and p95 active parameters or an explicitly defined compute proxy;
- core and optional weight bytes resident;
- process peak RSS, including runtime overhead;
- context/KV memory at stated sequence lengths;
- time-to-first-token and generated tokens/second;
- CPU-seconds per 1,000 generated tokens;
- task success, patch-apply, verification and regression rates;
- early-exit frequency and error rate for early-exited tokens;
- specialist selection frequency and routing misses.

The first quality comparison is adaptive versus dense execution with identical
weights and prompts. That isolates the benefit and cost of KACF's compute
policy. A second comparison against larger external models can show where
Kiln is competitive, but must not be confused with the same-weight ablation.

No claim of "larger-model performance" is accepted without a held-out benchmark
and hardware measurements from reproducible runs.

## 6. Current prototype scope

The current 0.5.0 prototype provides:
- normalized compute-demand scoring with missing-signal handling;
- bounded token-level depth planning and specialist scheduling;
- a calibrated-evidence gate for early exit;
- explicit unresolved/verification flags when a budget blocks requested work;
- pinned-core and bounded optional-weight residency planning;
- a from-scratch PyTorch decoder prototype with shared attention/FFN blocks,
  sparse top-k specialist MLPs, explicit depth control, and tied embeddings;
- a deterministic UTF-8 byte tokenizer and a locally trained byte-pair tokenizer for bootstrap experiments;
- per-token, per-layer continuation heads with a supervised halting loss;
- a same-checkpoint depth-sweep benchmark with NLL/accuracy/latency reports and provenance-tagged controller labels;
- a controller-only trainer that freezes the language-model backbone;
- a held-out temperature-scaling calibrator with a false-stop-constrained threshold;
- checkpoint-bound calibration artifacts and layer-by-layer adaptive inference with minimum-depth and high-risk overrides;
- a CPU-capable JSONL training script that initializes weights randomly and
  writes a versioned Kiln checkpoint envelope;
- a native PyTorch runtime that loads a local checkpoint once and accepts generation requests over private process stdio, with no model-server socket or hosted fallback;
- a Node adapter and CLI entry point that route planner, builder and debugger turns through that resident KACF process;
- tests for scheduler limits, residency, model gradients, routing, depth and
  tokenizer round-trips.

The neural model is a **small architecture prototype**, not a trained capable
assistant. The byte tokenizer is intentionally inefficient for language and is
only a bootstrap. The base language-model smoke trainer does not yet implement
validation splitting, packing across documents, learning-rate scheduling,
checkpoint resume, distributed training, or large-corpus quality controls.
Controller training has a separate train/calibration split and a same-weight
language-model depth-label generator. This does not replace independent
end-task quality evaluation for coding, tool use or safety.

Install the optional dependencies using a CPU-only PyTorch build appropriate
for the machine, then install training/requirements-kacf.txt. A tiny run uses:

```bash
python -m pip install -r training/requirements-kacf.txt
python -m training.train.train_kacf --data path/to/text.jsonl --steps 20 --device cpu
```

Each JSONL line must be an object with a non-empty text field. This command
trains a tiny randomly initialized experiment; it does not produce the 6B model.

It does **not** yet provide:
- a trained production KACF neural network or a 6B checkpoint;
- a subword tokenizer or first-party pretraining corpus;
- native CPU kernels, fused operators, quantized inference, preallocated native cache kernels, or optimized inference performance;
- actual tensor paging or physical memory eviction;
- trained production controller weights, a ready calibration artifact for a released checkpoint, or held-out task-quality parity evidence;
- held-out accuracy, latency, RAM or CPU improvements.

Those are the next engineering gates, not assumed capabilities. The stdio runtime now prefills the prompt once and uses per-layer KV caching for incremental one-token decoding. It preallocates fixed-capacity K/V tensors sized to each request's prompt and generation budget, then writes new K/V values into the next slot without reallocating or changing tensor storage. The cache remains in process memory and is not paged or quantized; runtime execution remains full-depth PyTorch without native CPU kernels. This is a bounded-allocation improvement, not proof of a speedup, overall low-memory operation, useful coding-agent quality, or feasibility of the 6B target.
