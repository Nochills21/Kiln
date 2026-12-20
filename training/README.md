# Kiln training pipeline

> **Two separate training tracks:** the existing `train/` pipeline below is
> retained for legacy QLoRA/DPO coding-agent experiments. It uses pretrained
> base checkpoints and is **not** Kiln's independent language-model training
> path. For the new randomly initialized model, use
> [Kiln Foundry](scratch/README.md). Foundry does not load pretrained weights or
> pretrained tokenizers. Qwen may be used only as an explicitly identified teacher
> to generate candidate training examples; it never supplies Kiln's weights,
> tokenizer or inference runtime. Teacher output must pass source/licence provenance,
> quality review, deduplication, contamination and held-out evaluation gates before
> it can train Kiln.

See the [Qwen teacher-data contract](scratch/QWEN_TEACHER_DATA.md) for the exact schema and offline generation-harness requirements.

## Historical laptop CPT experiment (SmolLM2-360M; not Kiln Foundry)

The `kiln_cpt/` and `windows/` directories preserve an earlier continued-pretraining experiment using a third-party SmolLM2-360M base checkpoint on the owner's Windows laptop. It is kept for reproducibility and future comparison only. It is **not** the randomly initialized 6B Foundry path, does not establish Kiln's first-party base-model release, and must not be presented as a trained Kiln 6B checkpoint.

The source builder pins the React, TypeScript, Vue, Svelte and WHATWG HTML documentation revisions and records each source's licence and attribution. The trainer uses a held-out split, FineWeb-Edu replay, resumable checkpoints and a declared accept/reject evaluation gate. Start with [`windows/README.md`](windows/README.md). Later SFT and verified-code stages are tracked separately in the historical staged-training PR chain.

Production-oriented data curation, synthetic distillation, QLoRA fine-tuning,
DPO/ORPO alignment, and offline evaluation for the Kiln coding agent.

The pipeline trains the **runtime Kiln protocol**, not a generic tool-calling
format. Every planner sample contains a `<kiln_blueprint>` block; every builder
and debugger sample contains only `file_write`, `file_patch`,
`install_packages`, `verify`, and tolerated `think` tags. See
[`ARCHITECTURE_NOTES.md`](ARCHITECTURE_NOTES.md) for the exact Phase 0 mapping
to `agent/adapters/models.mjs`, `agent/blueprint.mjs`, `agent/patch.mjs`,
`agent/orchestrator.mjs`, and the verification/QA modules.

## Layout

```text
training/
├── ARCHITECTURE_NOTES.md       Phase 0 findings and runtime mapping
├── README.md
├── requirements.txt            CPU/core data + eval dependencies
├── requirements-gpu.txt        Unsloth/TRL/PEFT/bitsandbytes/vLLM
├── schemas/trajectory.py       Pydantic v2 contracts + exact XML parsers
├── scripts/
│   ├── 01_fetch_open_datasets.py
│   ├── 02_export_kiln_traces.py
│   ├── 03_distill_teacher.py
│   ├── 04_prepare_dataset.py
│   └── 05_eval_agent.py
├── hooks/trace_logger.mjs      Opt-in full-fidelity JSONL capture
├── configs/                    Mix, LLaMA-Factory registry, SFT/DPO presets
├── train/                      Unsloth QLoRA SFT and DPO/ORPO
└── tests/test_pipeline.py
```

## Prerequisites

- Node 20+ (Kiln currently uses modern ESM; Node 22+ is what the repo targets).
- Python 3.11 or 3.12 for the pinned tokenizer stack. The schema/parser code
  also runs on newer Python 3.x; `pydantic 2.14+` is installed here.
- A CUDA Linux host for `requirements-gpu.txt`. Unsloth/bitsandbytes are not a
  Windows training target.
- No credentials belong in this directory. Teacher keys come from the
  environment; scratch data belongs in `training/data/`.

```bash
cd training
python -m venv .venv
# Windows: .venv\Scripts\activate
source .venv/bin/activate
pip install -r requirements.txt
# GPU host only:
pip install -r requirements-gpu.txt
```

## 1. Capture real runs (optional but highest value)

The default `.kiln/brain/runs/*.jsonl` trace is privacy-redacted: it records
model identity and verification facts, but not prompts, completions, or
patches. Use the hook when you want actual SFT data.

```js
// scripts/run-agent-with-capture.mjs — your local runner
import { createTraceLogger } from '../training/hooks/trace_logger.mjs';
import { createModelAdapters } from '../agent/adapters/models.mjs';
import { createOrchestrator } from '../agent/orchestrator.mjs';

const logger = createTraceLogger({
  file: '.kiln/training/traces.jsonl',
  runId: `local-${Date.now()}`,
});

const adapters = createModelAdapters({ root: process.cwd(), fetchImpl: logger.fetch });
const orchestrator = createOrchestrator({
  planner: adapters.planner,
  builder: adapters.builder,
  debugger: adapters.debugger,
  onEvent: logger.onEvent,
});

const result = await orchestrator.run(brief);
logger.close();
```

The hook writes exact `system`, `user`, `assistant`, model/tier, usage,
duration, and orchestrator events (`apply`, `verify`, `blueprint`). It never
writes request headers, so `Authorization` is not persisted. Capture is
opt-in; nothing changes unless you pass `fetchImpl`/`onEvent`.

## 2. Fetch open coding and preference data

```bash
python scripts/01_fetch_open_datasets.py \
  --config configs/dataset_mix.yaml \
  --out data/open/open_sft.jsonl \
  --dpo-out data/open/open_dpo.jsonl \
  --max-per-dataset 5000
```

By default this streams small public coding/DPO datasets and maps common field
aliases (`instruction`/`prompt`, `input`, `output`/`completion`, `chosen`,
`rejected`). Override sources with `--dataset owner/name:split:kind` or a
`datasets:` block in YAML. The manifest records per-source kept/skipped counts
and any gated/failed dataset. Open data is auxiliary (weight 0.20); it is not
treated as Kiln protocol data.

## 3. Export live traces to SFT/DPO

```bash
python scripts/02_export_kiln_traces.py \
  --input .kiln/training/traces.jsonl \
  --sft-out data/kiln/sft.jsonl \
  --dpo-out data/kiln/dpo.jsonl \
  --rejects-out data/kiln/rejects.jsonl
```

- Planner completions are validated with `parse_blueprint`; builder/debugger
  completions with `parse_kiln_actions`.
- Malformed outputs go to `rejects.jsonl` and are not trained on (unless
  `--keep-invalid`, which is for parser diagnostics only).
- The exporter correlates following `apply`/`verify` events to a call.
- DPO pairs are created only when two calls share the **exact same** system +
  user prompt and have a known verifier/apply outcome. A valid patch is not a
  success signal by itself. No cross-task or cross-prompt pairs are invented.
- `--explicit-pairs pairs.jsonl` accepts hand-curated
  `{prompt, chosen, rejected}` records.
- `--scrub` removes secrets before writing; 04 also scrubs defensively.

## 4. Distill teacher trajectories

```bash
export KILN_TEACHER_API_KEY='...'   # never commit or paste this key
python scripts/03_distill_teacher.py \
  --base-url https://api.openai.com/v1 \
  --model gpt-5.2 \
  --tasks tasks.jsonl \
  --tier strong \
  --concurrency 4 \
  --out data/teacher/sft.jsonl
```

`03` loads the exact system prompts from `agent/adapters/models.mjs` via Node,
so teacher samples cannot drift from the runtime. Each seed task builds a
planner call, a builder call with the blueprint/existing files, or a debugger
call with real verification diagnostics. Invalid generations are retried fresh
and then dropped; no prose is silently converted into a different format.
`tasks.jsonl` rows look like:

```json
{"id":"task-1","task_kind":"planner","brief":"Build a dashboard","repo_map":"app/\ncomponents/"}
{"id":"task-2","task_kind":"builder","brief":"Create a card","blueprint":{...},"existing_files":{"package.json":"..."}}
{"id":"task-3","task_kind":"debugger","brief":"Fix the build","diagnostics":[...],"existing_files":{"components/Chart.tsx":"..."}}
```

Without `--tasks`, a small built-in web task bank is used to smoke-test the
teacher path. Synthetic data is marked `metadata.synthetic: true`.

## 5. Scrub, deduplicate, mix, split

```bash
python scripts/04_prepare_dataset.py \
  --config configs/dataset_mix.yaml \
  --out-dir data/processed \
  --tokenizer Qwen/Qwen2.5-Coder-7B-Instruct
```

Outputs:

| File | Purpose |
|---|---|
| `train.jsonl`, `val.jsonl` | canonical `kiln.sft.v1` for Unsloth/eval |
| `train_sharegpt.jsonl`, `val_sharegpt.jsonl` | LLaMA-Factory ShareGPT |
| `dpo_train.jsonl`, `dpo_val.jsonl` | LLaMA-Factory DPO/ORPO |
| `manifest.json` | hashes, allocation, token stats, every drop reason |
| `dataset_info.json` | generated registry matching the output paths |

Scrubbing covers API keys, bearer tokens, private keys, GitHub/Slack/Google
tokens, emails, home paths, and connection strings. Deduplication uses exact
normalized keys plus SimHash/LSH candidate banding and Jaccard verification;
higher-priority sources win. Token filtering drops (never silently truncates)
samples outside `min_tokens`/`max_tokens` from `dataset_mix.yaml`. If
`--tokenizer` is omitted, the manifest records `chars_div_4` as an estimate.

## 6. SFT: Unsloth 4-bit QLoRA

```bash
python train/train_sft_unsloth.py \
  --base-model Qwen/Qwen2.5-Coder-7B-Instruct \
  --train-file data/processed/train.jsonl \
  --eval-file data/processed/val.jsonl \
  --output-dir outputs/kiln-sft-7b \
  --gguf
```

- `FastLanguageModel.from_pretrained(load_in_4bit=True)` + LoRA on all attention
  and MLP projections.
- **Assistant-only loss masking:** the chat template is rendered once; assistant
  character spans are located, tokens are mapped through offset mappings, and
  every system/user/padding token gets label `-100`.
- The output includes the adapter, tokenizer, `training_report.json`, and
  `--gguf` export via `save_pretrained_gguf`. A GGUF failure is reported and
  exits non-zero rather than pretending the export succeeded.

QLoRA presets for LLaMA-Factory are also provided:

```bash
# 1 x 24 GB (7B, 4-bit, 8k context)
llamafactory-cli train configs/llamafactory_sft_24gb.yaml

# 1 x 80 GB (32B, 4-bit, 16k context)
llamafactory-cli train configs/llamafactory_sft_80gb.yaml
```

Run LLaMA-Factory from `training/` so `dataset_dir: .` resolves
`configs/dataset_info.json`. The registry points at `data/processed/*.jsonl`.

## 7. DPO / ORPO alignment

```bash
python train/train_dpo_unsloth.py \
  --base-model Qwen/Qwen2.5-Coder-7B-Instruct \
  --sft-adapter outputs/kiln-sft-7b \
  --train-file data/processed/dpo_train.jsonl \
  --eval-file data/processed/dpo_val.jsonl \
  --objective dpo \
  --output-dir outputs/kiln-dpo-7b
```

The trainer loads the SFT adapter with PEFT (`is_trainable=True`) and uses TRL
`DPOTrainer` with the adapter disabled as its implicit reference. `--objective
orpo` switches to `ORPOTrainer`. The LLaMA-Factory equivalent is
`configs/llamafactory_dpo.yaml`; set `pref_loss: orpo` for ORPO.

## 8. Offline evaluation

```bash
python scripts/05_eval_agent.py \
  --dataset data/processed/val.jsonl \
  --report eval/report.json \
  --workspace-root ./fixtures/project \
  --build-command "npm run build" \
  --min-action-validity 0.99 \
  --min-patch-apply 0.95
```

Metrics:

- **Blueprint validity**: strict JSON, required fields, safe relative paths,
  complete contracts.
- **Tool-call validity**: exact Kiln tags parse; paths safe; patches have
  SEARCH/REPLACE hunks.
- **Patch apply rate**: actions applied against `metadata.base_files` or
  `--workspace-root` using the runtime's exact -> whitespace-normalized ->
  unique-match rules. File-write-only records use an empty workspace.
- **Build pass rate**: only when `--build-command` is supplied and patch apply
  succeeded. Each record gets a clean temporary workspace.
- **Skipped is never a pass.** Threshold flags fail the process when a metric
  has no attempts or falls below the minimum.

The report includes per-task breakdowns, action-type counts, and the first 20
failures for each category.

## 9. Test suite

```bash
python -m pytest tests -q
```

Coverage: exact XML action parsing, hunk application (exact/fuzzy/ambiguous),
path traversal rejection, blueprint validation, scrubbing, exact/near dedupe,
export normalization, verifier-derived DPO pairing, eval accounting, and
assistant-only masking with a fake tokenizer.

## Data and secret hygiene

- `training/data/` and `training/outputs/` are generated artifacts; do not
  commit raw captures, adapters, or model weights.
- `.kiln/training/traces.jsonl` contains prompts and completions. Treat it as
  sensitive local data, scrub it, and delete it when no longer needed.
- Never put an API key in YAML, JSONL, a command line, or a notebook. `03`
  reads `KILN_TEACHER_API_KEY` (or `--api-key-env`) from the environment.
- The hook does not log headers, but downstream provider payloads can still
  contain secrets; run `04` before any training or sharing.
- Evaluation build commands run arbitrary shell commands by design. Only pass a
  command you trust, against a temporary workspace.


## First-party KACF prototype (experimental)

The from-scratch decoder exposes a differentiable router load-balancing
auxiliary loss in addition to per-layer expert assignment counts. The trainer
adds it to language-model loss using `--router-aux-coefficient` (default
`0.01`). This is a training signal and diagnostic, not proof that experts
have learned useful specializations or that collapse is impossible.

Run a small CPU smoke-training job with a local JSONL file containing one
`{"text":"..."}` object per line:

```bash
python -m training.train.train_kacf --data training/data/smoke.jsonl --steps 20
```

### CPU inference benchmark

Measure the randomly initialized prototype at every configured depth:

```bash
python -m training.benchmarks.benchmark_kacf --device cpu --warmup 5 --iterations 30
```

The JSON report includes median and p90 latency, tokens/second, parameter
count, environment metadata, process peak RSS where the platform exposes it,
and expert assignment totals. Compare runs on the same machine and software
stack. These measurements do not indicate model quality, trained-model
performance, or a production speedup. Use a representative trained checkpoint
and task-quality evaluation before making release decisions.

### Process RSS and cached-decode memory benchmark

Run each cache precision in a **fresh process** so the operating system's
process high-water mark and allocator state do not contaminate comparisons:

```bash
for precision in fp32 fp16 bf16 int8; do
  python -m training.benchmarks.benchmark_kacf_memory \
    --device cpu --cache-precision "$precision" \
    --prompt-tokens 128 --decode-tokens 32 --context 256 \
    --warmup 2 --iterations 5 \
    --output "artifacts/kacf-memory-$precision.json"
done
```

The report separates model parameter/buffer storage, KV payload, INT8 scale
buffers, current/peak process RSS snapshots, prefill latency and incremental
per-token decode latency. CUDA runs also report peak allocated and reserved
device memory. RSS deltas include PyTorch runtime temporaries and allocator
effects; they are **not** a direct measurement of activation memory, and
process RSS may not fall when tensors are freed. `/proc` metrics are used when
available, with optional `psutil` and platform resource fallbacks.

Use the same machine, Python/PyTorch build, model dimensions, prompt length,
thread count and warmup/iteration counts. The benchmark uses random weights
and random tokens, so it measures systems behavior only. It does not establish
task quality, production throughput, or that a quantized cache is beneficial
for every workload.

### Opt-in inference memory budget

The runtime can enforce a hard accounting budget for **model parameter storage
plus preallocated KV-cache tensors**. It keeps the selected cache precision,
reserves the measured model bytes first, then reduces prompt/generation capacity
to fit the remaining cache budget. If even a two-token cache cannot fit, it
fails closed rather than silently allocating beyond the cap.

For direct Python callers:

```python
result = generate(
    model, tokenizer, device,
    prompt="Your local task",
    max_new_tokens=128,
    cache_precision="fp16",
    memory_budget_mb=512,
)
```

For the resident JSONL runtime, set `"memory_budget_mb": 512` on an individual
generation request. The response's `usage.memory_plan` reports the model
bytes, estimated cache bytes and remaining accounting headroom. When prompt
truncation is required, the planner keeps the tail of the encoded prompt.

**Important:** this is an explicit model-plus-KV accounting cap, not a promise
that total process RSS stays below that number. Python, PyTorch, activations,
temporary attention/dequantization buffers, allocator fragmentation and other
processes require additional RAM. Leave substantial system headroom and use
the RSS benchmark on the target machine. Cache precision is never silently
changed by the planner.


### Per-token adaptive inference (experimental)

The prototype accepts a `token_depths` tensor shaped like `input_ids`.
Each value is the maximum transformer depth allocated to that token. A
token's state is held constant after its assigned depth, while it remains
available as a causal key/value for later tokens. During adaptive execution,
Kiln computes K/V for all positions but computes attention queries, attention
output projections, shared FFN rows, and specialist FFN rows only for tokens
still active at that layer. This is selective execution, not physical tensor
paging or a claim that all attention work disappears.

`AdaptiveDepthPolicy` maps externally calibrated per-token uncertainty and
risk signals to shallow, medium, or deep budgets. If calibration is not
available, it fails closed to maximum depth. Raw model logits are not treated
as calibrated confidence. Example:

```python
import torch
from training.kacf import AdaptiveDepthPolicy, KACFModel

policy = AdaptiveDepthPolicy(min_depth=1, max_depth=6)
decision = policy.decide(
    uncertainty=torch.tensor([[0.05, 0.30, 0.90]]),
    risk=torch.tensor([[0.02, 0.20, 0.80]]),
    calibrated=True,  # only set after a real calibration procedure
)
model = KACFModel()
output = model(input_ids, token_depths=decision.token_depths)
```

The static token_depths interface accepts an externally selected budget. For
layer-by-layer learned halting, use KACFModel.forward_adaptive with a ready
calibration artifact and the SHA-256 fingerprint of the exact checkpoint.
The adaptive path updates only active tokens, retains halted token states as
causal context, and falls back to full depth when calibration is absent or
mismatched. It still requires same-weight task-quality evaluation and
adversarial verification before release use.


### Supervised halting controller (experimental)

KACF now has a per-token, per-layer continuation head. Its output at layer `d` estimates whether the token needs another layer. The head is trained with explicit integer depth targets, not by treating the language-model softmax as confidence:

```python
result = model(input_ids, labels=input_ids, depth_targets=target_depths)
total_loss = result["loss"] + result["halting_loss"]
total_loss.backward()
```

Each target must be in `[1, model.config.layers]`. A target of `d` means continue after layers below `d`, and stop after layer `d`. These targets must come from a documented supervision/evaluation procedure; they must not be fabricated from the model's own uncalibrated confidence.

At inference, `AdaptiveDepthPolicy.decide_from_continue_probabilities` uses held-out-calibrated continuation probabilities. It stops at the first layer whose continuation probability is at or below the calibrated threshold, respects the configured minimum depth, and overrides stopping for high-risk tokens. If calibration is unavailable, it always selects maximum depth.

This is a trainable and runnable controller pipeline, but not a production-validated controller. The scripts do not manufacture depth labels, and no quality/latency gain is claimed. A release gate still needs independently curated depth supervision, held-out task-quality evaluation, same-weight dense/adaptive comparisons, and adversarial risk testing.



### Controller dataset, training and calibration

The controller dataset is local JSONL. Each line has one tokenized sequence,
one externally justified depth target per token, and label provenance:

{
  "format":"kiln-kacf-controller-data-v1",
  "sample_id":"sample-0001",
  "input_ids":[12,44,81,9],
  "depth_targets":[1,2,3,3],
  "label_source":"same_weight_quality_sweep_v1",
  "label_evidence":"earliest depth passing the frozen same-weight quality gate"
}

label_source must be same_weight_quality_sweep_v1 or human_review_v1.
label_evidence is required. IDs and targets must have equal non-zero length;
token IDs and depths are range-checked against the checkpoint. Optional risk
is a [0,1] value per token. Do not create targets from the controller's own
uncalibrated predictions. A quality-sweep label should represent the earliest
depth that passes the same frozen task-quality criteria as full-depth output.

Train only the controller heads while freezing all language-model weights:

```bash
python -m training.train.train_kacf_controller \
  --checkpoint artifacts/kacf-small.pt \
  --train-data training/data/controller_train.jsonl \
  --output artifacts/kacf-controller.pt \
  --steps 500 --device cpu
```

Use a separate, non-overlapping calibration file. Calibration fits per-layer
temperature scaling and selects the largest continuation threshold whose
observed false-stop rate on that calibration set stays within the requested
limit:

```bash
python -m training.train.calibrate_kacf_controller \
  --checkpoint artifacts/kacf-controller.pt \
  --calibration-data training/data/controller_calibration.jsonl \
  --output artifacts/kacf-controller-calibration.json \
  --min-samples 100 --max-false-stop-rate 0.01 --device cpu
```

The calibration command checks that the calibration file hash differs from
the controller-training file hash. The artifact records the exact checkpoint
SHA-256; adaptive inference requires that fingerprint as well as a ready
calibration artifact. Example:

```python
from pathlib import Path
import json
from training.kacf.controller import sha256_file

calibration = json.loads(Path("artifacts/kacf-controller-calibration.json").read_text())
fingerprint = sha256_file(Path("artifacts/kacf-controller.pt"))
result = model.forward_adaptive(
    input_ids,
    risk=risk_scores,  # one externally estimated [0, 1] value per token
    calibration=calibration,
    model_fingerprint=fingerprint,
)
```

A calibration artifact below its minimum sample count, lacking positive or
negative continuation examples, or belonging to another checkpoint is not
usable. The model then runs full depth. High-risk tokens also run full depth.
The controller's observed false-stop rate is a calibration-set statistic,
not a guarantee on new or adversarial inputs. This pipeline does not yet
prove that early-exited outputs preserve task quality or produce a speedup
on any particular CPU.


### Same-checkpoint depth sweep and supervision labels

Before training a controller, run the frozen KACF checkpoint on a held-out language-model evaluation set at every uniform depth. Input JSONL records use one expected next-token target per model output position; use `-100` for unscored positions:

```json
{"sample_id":"eval-0001","input_ids":[12,44,81,9],"target_ids":[44,81,9,-100],"risk":[0.0,0.0,0.0,0.0]}
```

Run:

```bash
python -m training.benchmarks.sweep_kacf_depth \
  --checkpoint artifacts/kacf-small.pt \
  --dataset training/data/kacf_eval.jsonl \
  --report artifacts/kacf-depth-sweep.json \
  --labels-out artifacts/kacf-controller-labels.jsonl \
  --max-nll-delta 0.05 \
  --device cpu
```

The sweep measures gold-token mean NLL, token accuracy, median latency and p90 latency for every depth using the **same checkpoint weights and prompts**. It exports token-level targets with the accepted `same_weight_quality_sweep_v1` provenance. A token receives the shallowest depth that predicts its gold token correctly and whose NLL is within the configured delta of the full-depth model. If full depth is wrong, or the position is unscored, it receives maximum depth.

This is deliberately conservative language-model supervision. It does not prove that code edits, tool calls, safety decisions or multi-step tasks remain equivalent at shallow depth. Use separate end-task evaluators and human-reviewed labels for those tasks. Keep controller-training and calibration sample IDs disjoint; the calibration command rejects overlapping IDs even when the files have different hashes.


### Router stabilization during first-party training

The sparse specialist router uses two separate auxiliary objectives. The
existing load-balancing loss encourages probability mass to track observed
expert assignments. The additional router z-loss penalizes the squared
log-partition value of router logits, helping discourage extreme router
logit magnitudes during training. It is computed only for layers with active
tokens, so fully halted layers do not introduce empty-tensor NaNs.

### Resumable first-party training

The experimental KACF trainer can atomically save model weights, AdamW state,
completed-step count, loss history, data/configuration fingerprint and Python
and PyTorch RNG states. Continue a compatible run with:

```bash
python -m training.train.train_kacf \
  --data training/data/kacf_text.jsonl \
  --output artifacts/kacf-small.pt --steps 1000 --save-every 100

# Continue toward 2,000 total steps:
python -m training.train.train_kacf \
  --data training/data/kacf_text.jsonl \
  --output artifacts/kacf-small.pt \
  --resume-from artifacts/kacf-small.pt --steps 2000 --save-every 100
```

Resume validates architecture, tokenizer, data SHA-256 and key training
settings before restoring state. Keep the same corpus and settings;
`--steps` is the total target, not additional steps. Checkpoints are written
to a temporary sibling and atomically replaced. This supports interruption
recovery in a compatible environment, not bitwise reproducibility across
different hardware, PyTorch builds or nondeterministic accelerator kernels.
The dedicated `test_kacf_training.py` suite checks optimizer/RNG restoration
and uninterrupted-versus-resumed CPU step equivalence.

The from-scratch trainer enables this term with a conservative default
coefficient of 0.001; adjust or disable it with
`--router-z-loss-coefficient 0` when running controlled experiments:

```bash
python -m training.train.train_kacf \
  --data training/data/kacf_text.jsonl \
  --router-aux-coefficient 0.01 \
  --router-z-loss-coefficient 0.001
```

The checkpoint records both coefficients. These are optimization aids, not
evidence of expert specialization or improved language-model quality; compare
held-out loss, routing utilization and downstream task evaluations.

The trainer also reports per-layer utilization snapshots at its normal logging
interval: dead-expert count, normalized assignment entropy, maximum-to-mean
load ratio and load coefficient of variation. The final checkpoint stores the
last training batch's measurements under `training.last_batch_router_load`.
These are diagnostic snapshots, not dataset-wide utilization estimates; run
evaluation over a representative held-out corpus before concluding that
specialists are healthy or useful. Telemetry is detached and collected only
when logging, avoiding per-step host synchronization.


### First-party BPE tokenizer (experimental)

The byte tokenizer remains the no-training fallback. To learn a compact,
reproducible vocabulary from a local JSONL corpus, run:

```bash
python -m training.train.train_kacf_tokenizer \
  --data training/data/kacf_text.jsonl \
  --output artifacts/kiln-bpe-tokenizer.json \
  --vocab-size 4096 \
  --min-frequency 2
```

The tokenizer starts from the 256 UTF-8 byte symbols and learns deterministic
pair merges from the supplied corpus. It does not download a vocabulary or
reuse another model's tokenizer. Its artifact is versioned JSON and can be
embedded in a KACF checkpoint. Train the model with it using:

```bash
python -m training.train.train_kacf \
  --data training/data/kacf_text.jsonl \
  --tokenizer artifacts/kiln-bpe-tokenizer.json \
  --steps 100
```

If `--tokenizer` is omitted, the trainer uses the original byte tokenizer.
The BPE trainer is a correctness-first reference implementation; its simple
corpus-wide pair counting is not yet optimized for multi-billion-token
pretraining. Measure token-count reduction on representative multilingual
code/text before selecting a production vocabulary size. BPE compression
reduces sequence length; it does not by itself improve model quality.


### Reduced-precision inference KV cache

The native runtime supports optional FP16 and BF16 storage for its fixed-size
per-layer KV buffers while retaining the model's normal compute dtype. Use
`--kv-cache-precision fp16` or `--kv-cache-precision bf16` with the
Python runtime, or set `KILN_KACF_KV_CACHE_PRECISION` for the Node adapter.
This halves K/V tensor storage versus FP32 but casts cached values back to the
query dtype for attention. It is a cache-storage experiment, not a fused low-
precision attention kernel; compare held-out next-token quality and process
peak RSS on target hardware before choosing a default. FP32 remains default.


The cache also supports experimental symmetric INT8 storage using independent
FP32 scales for each token/head and separately for keys and values. Select it
with `--kv-cache-precision int8` or the adapter environment variable.
The cache reports include both INT8 payload and scale-buffer bytes. Attention
currently dequantizes cached values to model precision before the standard
PyTorch attention operation; this is not a quantized attention kernel. Treat
INT8 as an opt-in memory experiment and validate held-out output quality.


### Bounded CUDA specialist residency (experimental)

Sparse routing skips computation for unselected experts, but eager loading still
keeps every specialist's weights on the CUDA device. The opt-in residency mode
moves all specialist weights to host memory after checkpoint loading, then stages
only routed experts onto the GPU through one model-wide least-recently-used
working set. The byte ceiling covers **specialist parameter and buffer storage
only**; shared transformer weights, KV cache, activations, CUDA context and
allocator overhead are outside this ceiling.

Enable it for the resident Node adapter:

```bash
KILN_KACF_DEVICE=cuda
KILN_KACF_EXPERT_RESIDENCY_MB=512
```

Or use the Python runtime directly:

```bash
python -m training.kacf.runtime \
  --checkpoint training/outputs/kacf-local.pt \
  --device cuda --expert-residency-mb 512
```

The option is disabled by default and cannot be combined with the CPU INT8/INT4
weight-quantization modes. It requires a CUDA device, a model already loaded on
one CUDA device, and enough budget for at least one expert. The runtime's model
identity and per-request usage report the total expert bytes, current GPU-
resident expert bytes, host-resident expert bytes, budget and resident expert
IDs.

A small budget can reduce specialist VRAM residency, but may repeatedly transfer
weights between host and GPU as layers and tokens route to different experts.
The model-wide ceiling accounts live expert tensor storage; PyTorch's caching
allocator may retain freed blocks in its reserved pool. Compare both allocated
and reserved peaks in the benchmark rather than treating the configured byte
budget as a cap on total process VRAM.
It can therefore increase latency and PCIe traffic. Host RAM still holds the
offloaded weights; this is a GPU-memory tradeoff, **not** a total-system-RAM
reduction. Use the fresh-process benchmark below to compare eager and offloaded
runs on the same GPU and checkpoint:

```bash
python -m training.benchmarks.benchmark_kacf_expert_residency \
  --checkpoint training/outputs/kacf-local.pt --mode eager
python -m training.benchmarks.benchmark_kacf_expert_residency \
  --checkpoint training/outputs/kacf-local.pt --mode offload \
  --expert-residency-mb 512
```

Each invocation measures its own CUDA allocated/reserved peaks and generation
latency. Run each mode in a fresh process with the same checkpoint, prompt,
thread count and generation settings. This is an experimental reference
implementation using module transfers, not asynchronous prefetch, a unified
memory allocator, physical paging, or a claim of faster inference.


### Asynchronous one-expert-ahead CUDA prefetch

The optional LRU mode can reserve a separate, explicit GPU-memory slot for
asynchronous expert staging. Configure both budgets in the resident adapter:

```bash
KILN_KACF_DEVICE=cuda
KILN_KACF_EXPERT_RESIDENCY_MB=512
KILN_KACF_EXPERT_PREFETCH_MB=128
```

The manager pins only the next expert's CPU tensors immediately before the
copy, starts its host-to-device transfer on a dedicated CUDA stream, and records
an event. The compute stream waits on that event only when the routed expert is
actually needed. The active expert is leased while it computes; release records
a use event so eviction cannot move weights while queued kernels still read
them. Only one next expert is prefetched at a time. When offloading, active experts are ordered by descending routed-token count (with expert ID as a deterministic tie-breaker), so the largest compute slice starts first and gives the next transfer the longest opportunity to overlap. The schedule does not change routing assignments or drop tokens.

`KILN_KACF_EXPERT_PREFETCH_MB` is an **additional** reservation beyond
`KILN_KACF_EXPERT_RESIDENCY_MB`. Total live expert tensor storage is bounded
by their sum. If the next expert does not fit the additional capacity,
prefetch is skipped and synchronous staging remains correct. The runtime
reports transfer starts, hits, waits, capacity skips and evictions. Pinned host
allocations are transient and are released after the CUDA copy completes.

Compare eager, offloaded and offloaded-plus-prefetch modes in separate fresh
processes using `benchmark_kacf_expert_residency`. The prefetch slot may reduce
visible transfer stalls when the copy overlaps useful expert compute, but it
also consumes extra VRAM and pinning/copy overhead. It is not guaranteed to
improve end-to-end latency; inspect measured median/p90, allocated/reserved
peaks and prefetch counters before choosing budgets.


### Bounded pinned-host expert staging cache

Expert residency now has a third independent resource limit: page-locked host
RAM. The manager keeps an LRU cache of pinned CPU snapshots for specialists.
When a specialist is evicted from GPU, its cached host snapshot is reattached
directly instead of copying the weights back from GPU. A later stage can issue a
non-blocking host-to-device copy from that pinned snapshot. A cache admission
planner evicts the oldest unprotected host snapshots before allocating more
locked memory; in-flight H2D sources cannot be evicted.

Configure the budget through the resident adapter:

```bash
KILN_KACF_DEVICE=cuda
KILN_KACF_EXPERT_RESIDENCY_MB=512
KILN_KACF_EXPERT_PREFETCH_MB=128
KILN_KACF_EXPERT_PINNED_HOST_MB=256
```

The pinned-host budget is separate from both GPU budgets. If it is omitted,
it defaults to the prefetch budget, so enabling a 128 MiB prefetch slot also
caps the default pinned-host cache at 128 MiB. Set it explicitly to control
the locked-memory ceiling independently. Setting a positive pinned-host budget
without prefetch also enables non-blocking copies for ordinary expert staging.
Experts larger than the configured host cache, pinning failures, and cache
admission failures safely use synchronous pageable staging or skip prefetch.

The runtime reports pinned bytes, cache membership, hits, misses, pin failures,
evictions and fallback counts. Pinned memory is a scarce OS resource and should
not be sized to all model weights by default. The configured value is a hard
cache ceiling; it is not a cap on ordinary pageable host RAM. Compare this
counter with OS-level locked-memory limits when deploying.


### Resumable first-party training

KACF training checkpoints now include the optimizer state, completed step,
loss history, CPU/Python/CUDA random-number-generator states, architecture and
tokenizer manifests, and a SHA-256 fingerprint of the exact JSONL training
file. Checkpoints are written atomically so an interrupted write does not
replace the previous valid checkpoint.

Use `--save-every` to persist periodic recovery points. `--steps` is the
**total target step count**, not the number of additional steps after resume:

```bash
python -m training.train.train_kacf \
  --data training/data/kacf_text.jsonl \
  --steps 10000 --save-every 250 \
  --output artifacts/kiln-kacf.pt

# Continue the same run to a total of 20000 steps:
python -m training.train.train_kacf \
  --data training/data/kacf_text.jsonl \
  --steps 20000 --save-every 250 \
  --resume-from artifacts/kiln-kacf.pt \
  --output artifacts/kiln-kacf.pt
```

Resume fails closed if the corpus bytes, tokenizer, architecture, optimizer
settings, batch/sequence dimensions, seed or device differ. Older inference
checkpoints without optimizer and RNG state remain loadable for inference but
cannot be resumed as training runs. Keep checkpoints private: they contain
learned weights and optimizer state derived from the training corpus.


### Held-out checkpoint evaluation

Evaluate a frozen checkpoint on a separately curated token-level JSONL corpus.
Each record has a unique sample ID, input IDs and target IDs aligned to model
output positions; use `-100` for positions that should not be scored:

```json
{"sample_id":"heldout-0001","input_ids":[12,44,81,9],"target_ids":[44,81,9,-100]}
```

Run the evaluator:

```bash
python -m training.benchmarks.evaluate_kacf \
  --checkpoint artifacts/kiln-kacf.pt \
  --dataset training/data/kacf_heldout.jsonl \
  --report artifacts/kacf-evaluation.json \
  --device cpu
```

The report records exact checkpoint and dataset SHA-256 fingerprints, sample
and scored-token counts, token-weighted mean NLL, perplexity, token accuracy,
per-sample NLL, and expert assignment totals/entropy/dead-expert counts
aggregated across the entire evaluation corpus. It rejects duplicate sample
IDs, invalid token IDs, unscored rows and malformed records. The evaluator
does not modify weights or create a split: keep this file independent from
training, controller training and calibration data, and preserve its hash with
the experiment results.

These are intrinsic next-token language-model metrics and router diagnostics.
They do **not** establish coding-agent performance, complex reasoning,
instruction following, safety, or user-facing quality. Those require separate
task suites with frozen prompts, explicit success criteria and human-reviewed
results. Compare checkpoints only on the same held-out dataset and protocol.
