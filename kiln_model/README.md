# kiln_model — Kiln's first-party local model stack

A local-first, offline, CPU-trainable model stack that belongs to Kiln:
its own byte-level BPE tokenizer, its own decoder-only transformer with
adaptive depth and specialist routing, its own training loop, KV-cached
inference runtime, weight quantisation and memory-aware weight residency.

> **Honest status:** the runnable checkpoint trained on this machine is a
> **862,180-parameter `tiny` model** (val perplexity 13.54 at step 1500).
> The **`kiln-6b` preset is 6,054,365,978 parameters (~6.05B, 3.93B active
> per token)** and is a configuration only — it was **not** trained here.
> This machine has no GPU (PyTorch 2.15 CPU only). See "Limitations".

## Layout

| File | What it does |
|---|---|
| `tokenizer.py` | Byte-level BPE: 256 byte tokens + 4 specials + learned merges; encode/decode/save/load; trained locally |
| `model.py` | Decoder-only transformer: RMSNorm, RoPE, causal attention, SwiGLU; MoE specialist FFN (shared expert + top-k routed experts); adaptive-depth exit gates; KV-cache generation |
| `quant.py` | Weight-only quantisation: per-row int8, group-wise packed int4; drop-in `QuantLinear` |
| `residency.py` | `ResidentWeightStore`: on-disk tensors with a fixed RAM budget and LRU eviction |
| `train.py` | CPU training loop: AdamW, cosine LR, gradient clipping, validation, checkpoint + JSONL log |
| `infer.py` | Generate text from a checkpoint |
| `bridge.py` | JSON stdin/stdout bridge the Node runtime spawns (`python -X utf8 -m kiln_model.bridge`) |
| `bench.py` | Benchmarks: RAM, latency, throughput, quality, adaptive-depth sweep, quantisation, residency |
| `eval_set.json` | 60 held-out corpus items for the deterministic validation split (seed 7, max_items 1200) |
| `artifacts/` | Trained tokenizer, checkpoint, training log, summary, benchmark report |
| `tests/` | 56 stdlib `unittest` tests |

## Quick start

```bash
# 1. Train the Kiln tokenizer from the local corpus
python -m kiln_model.train tokenize --corpus model/corpus.json \
  --tokenizer-out kiln_model/artifacts/tokenizer.json --vocab-size 512 --max-items 1500

# 2. Train the CPU-trainable tiny model (1500 steps ≈ 9 minutes on 6 CPU threads)
python -m kiln_model.train train --corpus model/corpus.json \
  --tokenizer kiln_model/artifacts/tokenizer.json --out-dir kiln_model/artifacts \
  --steps 1500 --batch-size 8 --seq-len 64 --lr 0.003 --max-items 1200

# 3. Benchmark (writes kiln_model/artifacts/bench.json)
python -m kiln_model.bench --checkpoint kiln_model/artifacts/checkpoint.pt \
  --tokenizer kiln_model/artifacts/tokenizer.json --out kiln_model/artifacts/bench.json --repeats 5

# 4. Generate text
python -m kiln_model.infer --prompt "Explain how a heat pump heats a house, in plain English." \
  --max-new-tokens 40 --temperature 0.4 --seed 7

# 5. Run the model tests
python -m unittest discover -s kiln_model/tests -t .
```

`npm run model:selftest`, `npm run model:train`, `npm run model:bench` wrap the
same commands.

## Runtime bridge (Node → kiln_model)

The Kiln Node runtime can answer chat turns with this stack when explicitly
enabled:

```bash
KILN_LOCAL_MODEL=1 npm run dev    # or KILN_LOCAL_MODEL=1 in .dev.vars
```

`KILN_LOCAL_MODEL` is off by default (`0`/unset keeps Kiln-1 retrieval).
`worker/local-model.js` spawns `python -X utf8 -m kiln_model.bridge` (argument
array, `shell: false`), writes one JSON request on stdin
(`{prompt, max_new_tokens, temperature, top_k, seed}`) and reads one JSON
reply on stdout. The bridge loads the checkpoint with `weights_only=True`,
generates with adaptive depth on, and returns the continuation without
special tokens plus `{parameters, step, stats}`. Failures are structured
(`{ok: false, reason, message}`) with reasons `empty_prompt`, `bad_request`,
`prompt_too_long`, `checkpoint_missing`, `tokenizer_missing`, `torch_missing`,
`empty_output`, `generation_error`; the Node side adds `python_missing`,
`platform_unsupported`, `timeout`, `bridge_error`, `spawn_failed` and keeps
the Kiln-1 retrieval reply. The bridge reads only `KILN_MODEL_CHECKPOINT` and
`KILN_MODEL_TOKENIZER` (optional path overrides) and never uses the network.

## Architecture

- **Tokenizer:** byte-level BPE trained on 1,500 corpus items → 512 tokens
  (256 bytes, 4 specials `<|endoftext|> <|pad|> <|user|> <|assistant|>`,
  252 merges). Lossless UTF-8 round trip.
- **Backbone:** pre-norm decoder-only transformer, RMSNorm, rotary position
  embeddings, causal multi-head self-attention, SwiGLU feed-forward blocks.
- **Specialist routing (MoE):** blocks from `moe_start_layer` on replace the
  dense FFN with a shared expert plus `n_experts` routed specialists and a
  top-k router, with a load-balancing auxiliary loss. `estimate_active_parameters`
  reports the parameters actually touched per token.
- **Adaptive depth:** every block has a learned exit gate. After each layer
  from `min_layers` on, an active token accumulates `sigmoid(gate)`; when the
  cumulative value reaches `exit_threshold`, its FFN work stops for the rest of
  the forward pass. Attention stays causal over all token states, and in
  generation halted tokens keep their cache entries via cheap k/v projections
  only, so deeper-layer compute is genuinely skipped. During training, the gate
  is supervised by a BCE loss against "this layer already predicts the target".
- **Quantisation:** per-row int8 and group-wise int4 (packed two nibbles per
  byte). `quantize_model` swaps all eligible `nn.Linear` layers; `lm_head`,
  routers and exit gates stay fp32.
- **Memory-aware residency:** `ResidentWeightStore` keeps tensors on disk and
  caches at most `budget_bytes` in RAM, evicting least-recently-used tensors.

## Measured results (this machine, 2026-12-18)

Run on the 1500-step `tiny` checkpoint (`kiln_model/artifacts/bench.json`).
107 validation windows / 6,848 tokens. AMD64 CPU, 6 PyTorch threads, no GPU.

| Metric | Value |
|---|---:|
| Parameters | 862,180 |
| Active parameters per token (MoE top-2 + shared) | 640,996 (74.3%) |
| Final training / validation loss | 2.6055 val loss, perplexity 13.54, token accuracy 39.65% |
| fp32 weights | 3.449 MB |
| int8 weights | 1.045 MB (**3.30×** smaller) |
| int4 weights | 0.712 MB (**4.85×** smaller) |
| Process RSS after load | 223.6 MB (PyTorch runtime dominates) |

**Adaptive depth** (validation quality, threshold sweep):

| Exit threshold | Validation perplexity | Token accuracy | Mean layers used | Depth fraction |
|---:|---:|---:|---:|---:|
| off | 13.77 | 39.16% | 4.000 | 100% |
| 0.85 (default) | 13.54 | 39.65% | 3.619 | 90.5% |
| 0.50 | 15.10 | 37.70% | 3.256 | 81.4% |
| 0.25 | 18.96 | 33.70% | 2.730 | 68.2% |

At the default threshold adaptive depth saves **9.5% of layer compute** on
validation and **9.1% of generation latency** (24 new tokens, 5 repeats:
p50 313.6 ms → 285.2 ms; p95 338.0 ms → 298.0 ms; 76.5 → 84.2 tokens/s)
with no quality loss. Lower thresholds trade quality for more savings.

**Quantisation** (107 validation windows, adaptive off):

| Mode | Loss | Perplexity | Token accuracy | Generation p50 (24 tok) |
|---|---:|---:|---:|---:|
| fp32 | 2.6222 | 13.77 | 39.16% | 313.6 ms |
| int8 | 2.6223 | 13.77 | 39.14% | 358.6 ms |
| int4 (group 32) | 2.6411 | 14.03 | 38.93% | 653.0 ms |

int8 costs no measurable quality; int4 costs +1.9% perplexity. Both are
slower in this unoptimised Python dequantise-per-forward path — their win is
memory (3.3× / 4.85×), which matters for the 6B target.

**Memory-aware residency:** 65 state-dict tensors (3.645 MB incl. tied embedding
duplicate), budget 0.69 MB (= 1/5 of weight bytes), 130 loads, 120 evictions,
**peak resident 0.6897 MB ≤ budget**, budget respected.

## The 6B target configuration

`preset("kiln-6b")` (analytic count matches the module layout):

| Field | Value |
|---|---:|
| Parameters | **6,054,365,978** |
| Active parameters per token | 3,930,999,578 |
| vocab_size | 32,768 (own tokenizer, must be trained at that size) |
| dim / layers / heads | 2,304 / 26 / 18 |
| ffn_dim | 6,144 |
| Experts | 4 routed (top-2) + shared, from layer 1 |
| max_seq_len | 8,192 |
| min_layers | 8 |
| Weight memory (fp32) | ~24.2 GB; int8 ~6.1 GB; int4 ~3.0 GB |

Training this needs a GPU cluster and a large corpus — neither is available on
this machine. The same `KilnModel`, `train.py` (device-agnostic PyTorch) and
`bench.py` code paths apply; the `small` preset (dim 512, 12 layers) is the
next checkpoint on a single GPU.

## Limitations

- **This is a validation-scale model, not a 6B model.** The trained checkpoint
  has 862,180 parameters and produces short fragments rather than fluent
  answers. It proves the architecture, tokenizer, training loop, adaptive
  depth, quantisation, residency and benchmarks work end to end.
- **No GPU here**, so the 6B (and even `small`) preset could not be trained or
  benchmarked.
- The tokenizer was trained on 1,500 corpus items (512 tokens). A production
  model needs a larger tokenizer (32k) over the full corpus.
- Quantisation is weight-only with dequantise-on-the-fly in Python: the memory
  win is real, the latency win is not (the fp32 path is faster on CPU here).
- The MoE router uses a simple top-k softmax and a Switch-style load-balancing
  loss; no expert parallelism or capacity factor yet.
- `bench.py` timings are single-process CPU measurements on a shared desktop;
  expect run-to-run variance (p50 is reported over 5 repeats).
- Existing Kiln-1 retrieval (`model/`, Worker, agent) is untouched; wiring the
  new model is opt-in through the Node runtime (`KILN_LOCAL_MODEL=1`); it is
  still not the default answer path and cannot run inside a hosted Worker.

## Data and safety

- Everything reads local files (`model/corpus.json`, `kiln_model/artifacts/`);
  no network calls, no hosted model providers, no uploads.
- Checkpoints load with `torch.load(..., weights_only=True)`; the loader rejects
  other formats.
- Generated artifacts contain no credentials; `artifacts/residency_store/` is
  scratch and gitignored.

## Ship, rollback and ownership

- **Run locally:** see "Quick start" above. Python 3.12 + `torch` (CPU) only;
  `pip install -r kiln_model/requirements-model.txt` if torch is missing.
- **Deploy:** not applicable to this package. It is a local Python model stack
  with no web server, no routes and no hosted dependency; it is not deployed to
  any host. The existing Kiln Worker site is unchanged and is deployed by its
  own workflow.
- **Secrets / accounts:** none. The bridge reads only optional
  `KILN_MODEL_CHECKPOINT` / `KILN_MODEL_TOKENIZER` path overrides; no keys are
  stored, no accounts or paid services are used. Nothing leaves the machine.
- **Usage limits:** prompts and generation are bounded by `max_seq_len`
  (128 for the tiny checkpoint); invalid or oversized inputs fail with a clear
  error. There is no cost to alert on (local CPU only).
- **Logging:** `artifacts/training_log.jsonl` stores loss/lr/depth/timing only.
  The package does not log prompts or outputs.
- **Rollback:** revert the model commit(s) with `git revert <sha>` (or restore
  `kiln_model/artifacts/checkpoint.pt` / `tokenizer.json` from git) and re-run
  `npm run model:eval` and `npm run model:selftest`. Checkpoints are versioned
  by `format: kiln-checkpoint-v1` and step number.
- **Reports:** `TEST-REPORT.md`, `TEST-PLAN.md`, `SECURITY-REVIEW.md`,
  `LAUNCH-CHECKLIST.md`, `docs/kiln-model-implementation-log.md`, `PLAN.md`.

### Next steps

1. Train the `small` preset on a single GPU, then `kiln-6b` on a GPU cluster
   with a 32k-token Kiln tokenizer and a larger corpus; re-run `bench.py`.
2. The opt-in runtime path (`KILN_LOCAL_MODEL=1`) is wired. Next: train a larger
   checkpoint and compare it with Kiln-1 retrieval on blind evaluation before
   making it the default; keep in mind a hosted Worker cannot spawn Python.
3. Run `pip-audit` / `osv-scanner` / `semgrep` where installed.
