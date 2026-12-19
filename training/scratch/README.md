# Kiln Foundry — Train the model we own

Kiln Foundry is the independent, from-scratch language-model track. It is kept
separate from the legacy coding-agent QLoRA/DPO experiments in
`training/train/`.

**Foundry starts with random weights.** It never loads a pretrained base
checkpoint, adapter, Qwen weights, or a third-party tokenizer. Kiln trains its
own tokenizer from the curated training split. A separate offline process may
use Qwen to author candidate examples; that teacher relationship is data
provenance only, not a model-weight, tokenizer, or inference dependency. Qwen
candidates are rejected by default and are only admitted by an explicit flag
after the human-review and rights gates documented below. PyTorch, the Rust
Tokenizers library, and optimized attention kernels are implementation
infrastructure, not model dependencies.

## What exists in this first implementation

- `config.py`: validated architecture presets and parameter estimates.
- `model.py`: original decoder-only Transformer with RMSNorm, RoPE,
  grouped-query causal attention, SwiGLU, tied embeddings, and optional
  gradient checkpointing.
- `prepare_corpus.py`: local-only corpus curation; requires reviewed licenses
  and traceable source/provenance. Qwen-generated candidates require the
  explicit `--allow-reviewed-qwen-data` flag and a complete human approval record.
- `train_tokenizer.py`: trains a new byte-level BPE tokenizer from the
  training split only.
- `encode_corpus.py`: writes local `uint32` training/validation token streams.
- `prepare_sft.py` and `train_sft.py`: rights-gated chat curation and assistant-only supervised fine-tuning from a Kiln scratch checkpoint.
- `generate.py`: local autoregressive chat generation from a Kiln scratch/SFT checkpoint; no hosted inference service.
- `train_distributed.py`: experimental CUDA/NCCL multi-GPU FSDP2 pretraining with per-block sharding and distributed checkpoints.
- `builder_eval.py`: deterministic, timeout-bounded builder-task evaluation with isolated fixture copies, command exit checks, required-output checks and JSON reports. It is not an OS sandbox; run it inside a disposable container/VM for untrusted code.
- `builder_gate.py`: checkpoint promotion gate for frozen builder suites, category-specific pass-rate floors and baseline regression checks.
- `training/schemas/tool_trajectory.py` and `prepare_tool_trajectories.py`: provenance-gated multi-step tool-use trajectory contracts, approval metadata, dependency validation, command/path checks and curation audit reports.
- `prepare_tool_sft.py`: converts accepted tool trajectories into assistant tool-call targets and masked tool observations for the existing SFT pipeline. It does not execute tools.
- `train.py`: mixed-precision, gradient-accumulated pretraining with SDPA,
  CUDA fused AdamW where available, optional `torch.compile`, evaluation,
  resumable checkpoints, and JSONL metrics.
- `training/tests/test_scratch_*.py`: architecture, gradient, data-rights, and
  corpus-splitting tests.

## Builder evaluation and checkpoint promotion

Run builder evaluation only inside a disposable container/VM with network
disabled, resource limits enabled, and no credentials mounted. The evaluator
is not a security sandbox by itself.

After producing a report with `training.scratch.builder_eval`, evaluate
whether a candidate checkpoint is eligible for promotion:

```bash
python -m training.scratch.builder_gate \\
  --candidate training/outputs/builder/candidate/report.json \\
  --baseline training/outputs/builder/baseline/report.json \\
  --policy training/eval/builder/promotion-policy.json \\
  --output training/outputs/builder/candidate/promotion.json
```

The policy requires minimum overall and per-category pass rates, a minimum
task count, identical task IDs for baseline comparisons, and a maximum
permitted overall regression. The example policy under
`training/eval/builder/promotion-policy.example.json` is illustrative; expand
it to a reviewed, frozen benchmark suite before using it for real checkpoint
promotion. The example task IDs are placeholders, not a benchmark dataset.

A passing gate is necessary but not sufficient for release. Add human review,
hidden tests, visual/responsive checks, accessibility checks and security
review before promoting a builder model.

## Tool-use trajectory data

See [TOOL_USE.md](TOOL_USE.md) for the reviewed JSONL format and curation command. Tool trajectories are not yet mixed into SFT; the schema/curator is the data foundation for a dedicated action-token and tool-use training stage. It is not a runtime executor or a security sandbox.

## Tool-use SFT integration

See [TOOL_USE.md](TOOL_USE.md) for the complete data workflow. The tokenizer now includes atomic `<|tool_call|>`, `<|tool_result|>` and `<|tool_summary|>` tokens. Retrain the tokenizer and random-initialized base model together before using this expanded vocabulary; older checkpoints have a different embedding size. The converter creates training examples only—it does not add a runtime executor or prove task competence.

## Architecture presets

| Preset | Approx. parameters | Context | Intended use |
|---|---:|---:|---|
| `smoke` | 4M | 512 | CPU correctness / pipeline smoke tests |
| `nano` | 90M | 2,048 | first research checkpoint |
| `desktop` | 349M | 4,096 | first desktop architecture experiments |
| `1b` | 1.13B | 4,096 | intermediate scale experiment |
| `3b` | 2.92B | 4,096 | large-scale systems and quality experiment |
| `6b` | **6.09B** | 4,096 | **final product model target** |

The 6B architecture is 33 layers, width 4096, 32 query heads and 8 KV heads.
It now has an experimental FSDP2 training path, but it is not yet a
production-validated distributed run or a claim that the model is capable. See
[6B_ROADMAP.md](6B_ROADMAP.md) for the complete chatbot, website/app builder,
coding, debugging, reasoning, data, systems and evaluation plan.

Counts are estimates from the architecture configuration. A larger model is
not automatically better; each scale must pass the same held-out task suites.

## Environment

Use Python 3.11 or 3.12 and select a PyTorch wheel that matches the training
GPU/CUDA driver. The Foundry requirements are separate from the existing
agent-training environment:

```bash
python -m venv .venv-foundry
# Windows PowerShell:
.venv-foundry\\Scripts\\Activate.ps1
# macOS/Linux:
source .venv-foundry/bin/activate

python -m pip install --upgrade pip
python -m pip install -r training/requirements-scratch.txt
```

For NVIDIA GPUs, install the appropriate PyTorch CUDA wheel using the official
PyTorch selector before or instead of the generic PyPI PyTorch package. Do not
install a wheel for a CUDA version that does not match the host.

## Qwen teacher data — opt-in, traceable, and human-reviewed

See [QWEN_TEACHER_DATA.md](QWEN_TEACHER_DATA.md) for the complete generation-harness requirements, review workflow, provenance contract, and held-out-split rules.

The generator and the trainer are separate processes. Qwen may create **candidate
documents or candidate conversations** offline. The Foundry trainer never
calls Qwen, imports Qwen weights, or uses Qwen's tokenizer. The data-preparation
scripts do not make network requests; they only validate JSONL that has already
been generated.

Human-authored, first-party, public-domain, and appropriately open-licensed
records continue to use their existing provenance values. Qwen-generated rows
must use the exact provenance value `qwen_teacher_generated_reviewed` and
include all of the metadata below. They are rejected unless the operator
explicitly passes `--allow-reviewed-qwen-data`.

Example document record:

```json
{
  "id": "qwen-doc-0001",
  "text": "A reviewed candidate document written by the Qwen teacher...",
  "source": "Qwen-generated candidate",
  "source_ref": "qwen-generation://run-2026-001/item-0001",
  "license": "owner-reviewed-output-use-basis",
  "license_reviewed": true,
  "license_review_reference": "review://qwen-output-terms/version-and-review-record",
  "provenance": "qwen_teacher_generated_reviewed",
  "language": "en",
  "teacher": {
    "provider": "local-or-provider-name",
    "model": "Qwen model identifier",
    "model_revision": "immutable revision or exact local build",
    "generation_run_id": "run-2026-001",
    "generated_at": "2026-12-19T12:00:00Z",
    "prompt_template_sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  },
  "evidence_refs": [
    "https://primary-source.example/reference"
  ],
  "human_review": {
    "decision": "approved",
    "reviewer": "reviewer-id-or-role",
    "reviewed_at": "2026-12-19T14:00:00Z",
    "checks": {
      "factuality": true,
      "source_support": true,
      "quality": true,
      "privacy": true,
      "rights": true,
      "deduplication": true,
      "eval_contamination": true
    }
  }
}
```

For SFT, use the same teacher, rights, evidence, and human-review metadata,
but put the conversation in the normal `messages` field instead of `text`.
Every assistant response must be reviewed as part of the whole conversation.

**Do not infer output rights from the Qwen model-weight license.** The
`license` and `license_review_reference` fields must identify the actual
human-reviewed basis for using the generated output in this dataset. An
unknown, missing, or unreviewed basis must be rejected. Never label teacher
output as human-authored or first-party-authored.

The review checklist is intentionally strict. A Qwen candidate is not accepted
until a human reviewer has checked factuality against the cited evidence,
source support, answer quality, privacy/secrets, output-use rights, duplicate
content, and contamination against validation/test/blind evaluation sets.
For code or builder examples, add task-specific tests and retain the test
results as evidence. Keep raw candidates separate from reviewed/approved
records; never overwrite the original generation output.

Opt in explicitly when preparing pretraining documents:

```bash
python -m training.scratch.prepare_corpus \
  --input training/data/foundry/qwen-reviewed-candidates.jsonl \
  --output-dir training/data/foundry/curated-qwen \
  --validation-fraction 0.02 --seed 1337 \
  --allow-reviewed-qwen-data
```

Opt in separately for supervised chat examples:

```bash
python -m training.scratch.prepare_sft \
  --input training/data/foundry/sft/qwen-reviewed-conversations.jsonl \
  --tokenizer training/outputs/foundry/tokenizer/tokenizer.json \
  --config training/outputs/foundry/tokenizer/model_config.json \
  --output-dir training/data/foundry/sft/qwen-reviewed \
  --allow-reviewed-qwen-data
```

The flag does not generate, verify, or approve any sample. It only allows rows
that already meet the complete Qwen metadata and review contract to pass the
curation gate. The default remains deny. Both manifests record whether the
Qwen opt-in was enabled and report provenance/rights distributions.

The Qwen generation service, credentials, raw candidates, and generated files
must stay outside the Cloudflare Worker and runtime inference path. Use
environment variables or a local provider configuration for generation
credentials; never commit keys. Freeze validation and blind evaluation data
before generation, and do not expose their prompts or answers to Qwen or the
reviewer who is preparing training rows.

The initial 20,120-pair Kiln-1 retrieval corpus is not automatically treated as
pretraining data. It has a different schema and mixed provenance. Any import
must explicitly audit each source/license and convert it into this document
contract; do not bypass the gate or infer rights from availability.

## Reproducible workflow

Run from the repository root:

```bash
# 1. Curate reviewed, local documents and split by whole document.
python -m training.scratch.prepare_corpus \\
  --input training/data/foundry/source.jsonl \\
  --output-dir training/data/foundry/curated \\
  --validation-fraction 0.02 --seed 1337

# 2. Train the tokenizer from raw_train only. No pretrained tokenizer.
python -m training.scratch.train_tokenizer \\
  --train-jsonl training/data/foundry/curated/raw_train.jsonl \\
  --output-dir training/outputs/foundry/tokenizer \\
  --preset desktop --vocab-size 32768

# 3. Encode train/validation splits using the new tokenizer.
python -m training.scratch.encode_corpus \\
  --train-jsonl training/data/foundry/curated/raw_train.jsonl \\
  --validation-jsonl training/data/foundry/curated/raw_val.jsonl \\
  --tokenizer training/outputs/foundry/tokenizer/tokenizer.json \\
  --output-dir training/data/foundry/tokens

# 4. Train the randomly initialized model on the local device.
python -m training.scratch.train \\
  --config training/outputs/foundry/tokenizer/model_config.json \\
  --train-bin training/data/foundry/tokens/train.bin \\
  --val-bin training/data/foundry/tokens/val.bin \\
  --output-dir training/outputs/foundry/desktop-run-001 \\
  --device cuda --batch-size 1 --grad-accum 16 \\
  --max-steps 10000 --compile --gradient-checkpointing
```

Use `--device cpu` with the `smoke` preset to validate correctness without a
GPU. Use `--resume training/outputs/.../last.pt` to resume an interrupted run.
The `best.pt` and `last.pt` files contain the model, optimizer, scaler, RNG
state, architecture configuration, and training step.

## Experimental multi-GPU pretraining (FSDP2)

For multi-GPU CUDA workstations, Foundry includes a separate FSDP2 trainer.
The single-device `train.py` path remains available and unchanged. FSDP2
constructs the model on the meta device, shards every decoder block and then
the root module, allocates local shards with `to_empty`, and initializes only
after sharding. Its optimizer is created afterwards so it owns the sharded
parameters without first creating a full 6B CPU copy on every rank.

Launch from the repository root with `torchrun`:

```bash
torchrun --standalone --nproc_per_node=2 -m training.scratch.train_distributed \
  --config training/outputs/foundry/tokenizer/model_config.json \
  --train-bin training/data/foundry/tokens/train.bin \
  --val-bin training/data/foundry/tokens/val.bin \
  --output-dir training/outputs/foundry/fsdp2-run-001 \
  --precision bf16 --batch-size 1 --grad-accum 8 \
  --max-steps 10000 --gradient-checkpointing

# Resume from the checkpoint directory recorded by last_checkpoint.json.
torchrun --standalone --nproc_per_node=2 -m training.scratch.train_distributed \
  --config training/outputs/foundry/tokenizer/model_config.json \
  --train-bin training/data/foundry/tokens/train.bin \
  --val-bin training/data/foundry/tokens/val.bin \
  --output-dir training/outputs/foundry/fsdp2-run-001 \
  --resume training/outputs/foundry/fsdp2-run-001/last-step-00000500 \
  --precision bf16 --batch-size 1 --grad-accum 8 --max-steps 10000
```

`--batch-size` is per GPU. The effective sequence batch is
`world_size × batch_size × grad_accum`; the run manifest also records the
effective token batch. Use `--precision fp32` when BF16 is unsupported.
This trainer requires at least two CUDA devices/ranks, NCCL, and the same
dataset/checkpoint paths visible to every rank. For multi-node runs, use
`torchrun` rendezvous settings for your cluster and a shared filesystem.

Model and optimizer state are written with PyTorch Distributed Checkpoint.
Each checkpoint directory contains rank-sharded files and a trainer metadata
file with the architecture and exact input-data hashes. The resume path
rejects a different architecture or changed dataset. The active `best` and
`last` pointers are recorded as JSON; older checkpoints for the same alias
are pruned after the replacement has been saved.

**Validation status:** CPU CI can compile this code and test rank-seed and
batch-size helpers, but the hosted test runner has no CUDA/NCCL devices. A
real multi-GPU forward/backward, checkpoint-save, and checkpoint-resume smoke
run is still required before using this as a production 6B training setup.

## Supervised chat fine-tuning (SFT)

Foundry now includes a separate assistant-only SFT stage. It starts from a
checkpoint produced by `training.scratch.train`; it does not initialize from
Qwen, Llama, DeepSeek, another model, or a teacher-generated dataset.

Create one JSONL record per complete conversation:

```json
{
  "id": "chat-0001",
  "messages": [
    {"role": "system", "content": "Be accurate and concise."},
    {"role": "user", "content": "Explain what a variable is."},
    {"role": "assistant", "content": "A variable is a named place to store a value."}
  ],
  "source": "Kiln first-party human-reviewed examples",
  "source_ref": "project://datasets/chat-0001",
  "license": "first-party",
  "license_reviewed": true,
  "provenance": "first_party_authored",
  "language": "en"
}
```

Every conversation needs traceable source metadata, an explicitly reviewed
license, at least one user message and one assistant message. The accepted
provenance values are the same human/first-party/public-domain/open-license
classes used by pretraining. Qwen-generated conversations are rejected by default. To accept only fully
reviewed Qwen candidates, pass `--allow-reviewed-qwen-data`; the same teacher
lineage, human-review checklist, evidence references, and output-rights review
required for pretraining documents also apply. Review actual rights before
marking a license as reviewed.

Run from the repository root, using the same tokenizer and model config used
for pretraining:

```bash
# 1. Validate the conversation data and create assistant-only token labels.
python -m training.scratch.prepare_sft \
  --input training/data/foundry/sft/conversations.jsonl \
  --tokenizer training/outputs/foundry/tokenizer/tokenizer.json \
  --config training/outputs/foundry/tokenizer/model_config.json \
  --output-dir training/data/foundry/sft/packed \\
  --allow-reviewed-qwen-data  # only for fully reviewed Qwen candidate conversations

# 2. Fine-tune the best checkpoint from Kiln's own scratch pretraining run.
python -m training.scratch.train_sft \
  --config training/outputs/foundry/tokenizer/model_config.json \
  --base-checkpoint training/outputs/foundry/desktop-run-001/best.pt \
  --train-ids training/data/foundry/sft/packed/train_ids.bin \
  --train-labels training/data/foundry/sft/packed/train_labels.bin \
  --val-ids training/data/foundry/sft/packed/val_ids.bin \
  --val-labels training/data/foundry/sft/packed/val_labels.bin \
  --output-dir training/outputs/foundry/sft-run-001 \
  --device cuda --batch-size 1 --grad-accum 16 \
  --max-steps 2000 --gradient-checkpointing

# Resume an interrupted SFT run from its own last checkpoint.
python -m training.scratch.train_sft \
  --config training/outputs/foundry/tokenizer/model_config.json \
  --base-checkpoint training/outputs/foundry/desktop-run-001/best.pt \
  --train-ids training/data/foundry/sft/packed/train_ids.bin \
  --train-labels training/data/foundry/sft/packed/train_labels.bin \
  --val-ids training/data/foundry/sft/packed/val_ids.bin \
  --val-labels training/data/foundry/sft/packed/val_labels.bin \
  --output-dir training/outputs/foundry/sft-run-001 \
  --resume training/outputs/foundry/sft-run-001/last.pt \
  --device cuda --max-steps 2000
```

Only assistant content and assistant turn-ending tokens contribute to the
cross-entropy loss. System, user, tool, role-marker and padding positions are
masked with `-100`. Conversations are split into train/validation before
tokenization to prevent turn leakage across splits. Long conversations are
chunked with a one-token overlap; fixed-width padding is masked from loss.
The SFT checkpoint records the hash of its exact scratch base checkpoint and
refuses to resume against a different base.

This is conversational SFT infrastructure, not a completed chat-quality
claim. Tool-use, builder-specific SFT, preference optimization, reward
modeling, and task-suite promotion gates remain future stages. A checkpoint
must pass held-out English/Arabic, coding, reasoning, refusal, and real
builder verification before being treated as a useful Kiln release.

## Local generation

Once you have a pretraining or SFT checkpoint, generate a response directly
on the machine that has the checkpoint and tokenizer:

```bash
python -m training.scratch.generate \
  --checkpoint training/outputs/foundry/sft-run-001/best.pt \
  --config training/outputs/foundry/tokenizer/model_config.json \
  --tokenizer training/outputs/foundry/tokenizer/tokenizer.json \
  --prompt "Explain how a web server handles a request." \
  --device cuda --max-new-tokens 256 \
  --temperature 0.7 --top-k 50 --top-p 0.95
```

The decoder loads local Kiln weights and the locally trained tokenizer. It
does not contact a model API or inference server. Checkpoints must be marked
as Kiln scratch-trained, and the architecture config must match exactly.

This first decoder is correctness-first: it recomputes the context for every
generated token and has no KV cache yet. It is suitable for verifying the
prompt format, checkpoint loading and generation behavior, but is not yet a
fast 6B production runtime. KV-cache decoding, memory-mapped/quantized weight
loading, batching, and throughput benchmarks are follow-up runtime work.
The current CLI uses full-precision model weights; large models will require
substantial RAM/VRAM until dtype-aware and quantized loading is added.

## Performance strategy

- PyTorch SDPA automatically dispatches to a supported fused attention kernel.
- Grouped-query attention reduces KV head count.
- CUDA uses BF16 when supported, otherwise FP16 with gradient scaling.
- CUDA AdamW uses fused mode when supported, then safely falls back.
- Gradient accumulation allows an effective batch larger than device memory.
- Gradient checkpointing trades compute for activation memory.
- `torch.compile` is opt-in because first-run compilation time and device
  compatibility need to be measured on the target workstation.
- The original trainer remains single-process/single-device. The separate
  FSDP2 path is experimental until GPU/NCCL smoke tests and scaling benchmarks
  pass. Inference export, quantization, KV-cache decoding and batching remain
  future runtime work.

## Data scale and realistic expectations

A 350M model trained from random initialization on a few thousand Q&A pairs
will not become a ChatGPT-class general assistant. Scratch pretraining requires
a large, diverse and legally usable corpus, careful deduplication, held-out
evaluation, and substantial compute.

The Chinchilla research found that model size and training-token count should
scale together for a fixed compute budget; its 70B model used 1.4T tokens.
A rough 20-token-per-parameter planning heuristic would put a 350M dense model
near 7B tokens, but this is not a universal law or a guaranteed optimum. It is
a warning that data scale, not just model code, is a major part of the project.
See the original [NeurIPS paper](https://proceedings.neurips.cc/paper_files/paper/2022/hash/c1e2faff6f588870935f114ebe04a3e5-Abstract.html).

## Gates before calling a checkpoint useful

1. Architecture/unit tests pass and training is deterministic under a fixed
   seed on the same software/hardware stack.
2. Tiny smoke training decreases held-out loss and can resume exactly.
3. Tokenizer, dataset, license manifest, config, and checkpoint hashes are
   recorded.
4. A meaningful held-out text set shows improving perplexity and no
   train/validation divergence.
5. Separate blind evaluations cover English, Arabic, code, reasoning,
   mathematical operations, instruction following, and refusal/uncertainty.
6. No checkpoint is promoted based only on training loss or fluent sample
   generations.

Foundry is the model's training foundation. It is not yet wired into the
public Worker, desktop shell, or Android app. Runtime integration follows
after the first checkpoint is independently evaluated.


## Tool-plan evaluation

Use [TOOL_PLAN_EVAL.md](TOOL_PLAN_EVAL.md) for the non-executing evaluator
that scores proposed action sequences against a versioned benchmark manifest.
The small committed manifest is an example contract, not a model capability
benchmark. The evaluator never runs proposed actions.


## Runtime policy decisions

See [RUNTIME_POLICY.md](RUNTIME_POLICY.md). The fail-closed policy engine
checks host-owned tool allowlists, read/write roots, exact command argv,
HTTPS browser hosts, bounded plans and action-payload-bound approval grants.
It only returns authorization decisions; it does not execute tools or replace
a disposable command/browser sandbox or race-resistant filesystem layer.


## Typed read-only tool registry

See [TOOL_REGISTRY.md](TOOL_REGISTRY.md). The first host-owned registry
registers only strict-schema `inspect_file` and `search_files` tools. Calls
are authorized through runtime policy before dispatch. The POSIX workspace
reader uses descriptor-relative no-follow opens, bounded reads/searches and
rejects symlinks and non-regular files. No write, command or browser executor
is registered.


## Host approvals and audit journal

See [RUNTIME_GOVERNANCE.md](RUNTIME_GOVERNANCE.md). Kiln now has a host-owned
SQLite approval ledger for one-time grants bound to the exact action digest,
workspace, session, policy and short expiry. A separate append-only JSONL
journal hash-chains events and detects edits, reordering and truncation.
This is governance infrastructure only: it does not provide a consent UI,
execute tools, or make the journal resistant to a privileged attacker who can
rewrite the entire file. Production must protect the host-owned state directory
and externally anchor/sign audit checkpoints.


## Audited read-only runtime

See [TOOL_RUNTIME.md](TOOL_RUNTIME.md). The host dispatcher connects the typed
read-only registry, fail-closed policy and hash-chained audit journal. It logs
call admission and completion/failure metadata without copying file contents
or raw arguments into the journal. If audit admission cannot be persisted,
the tool is not dispatched. This runtime still has no write, command or
browser executor.


## Runtime envelope hardening

The dispatcher and registry independently reject malformed or oversized call
envelopes before dispatch. The 256 KiB limit, strict JSON checks, bounded
identifiers and redacted schema/handler errors are documented in
[TOOL_REGISTRY.md](TOOL_REGISTRY.md) and [TOOL_RUNTIME.md](TOOL_RUNTIME.md).


## Multi-step read-only agent plans

See [PLAN_RUNTIME.md](PLAN_RUNTIME.md). The deterministic plan runtime
validates bounded DAGs, topologically orders dependencies, binds plans to
workspace/session/policy identity, and executes each action only through the
audited read-only `ToolRuntime`. It supports stop-on-failure, explicit
independent-branch continuation, cooperative host cancellation and structured
per-step traces. It adds no write, shell, browser, or generated-code executor.


## Persistent read-only agent tasks

- `task_store.py`: SQLite-backed durable task and per-step checkpoints, unique idempotency keys, atomic worker claims, expiring leases, heartbeats and crash recovery.
- `persistent_plan_runtime.py`: resumes validated plans through the existing audited read-only `ToolRuntime`, skips completed steps, records per-step result hashes, and checkpoints cancellation/failure states.
- See [TASK_STORE.md](TASK_STORE.md) and [PERSISTENT_PLAN_RUNTIME.md](PERSISTENT_PLAN_RUNTIME.md) for storage, lease and recovery semantics.

The store does not persist file contents or raw tool results. A crash between a read completing and its checkpoint committing can replay that in-flight read after recovery; this is at-least-once behavior for read-only operations, not exactly-once execution. No mutating executor is enabled.
