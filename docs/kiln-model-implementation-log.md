# Kiln model stack — implementation log

Date: 2026-12-18
Scope: KILN — FULL MASTER PLAN EXECUTION (local-first, CPU-only machine)

## Inputs checked first

- Repository at commit `f51242b` (main), working tree clean before this work.
- `Kiln_Production_Master_Plan.md` is **not present** in the repository
  (searched all paths with glob; 0 matches). Scope was derived from the mission
  text and the existing `training/` pipeline docs.
- Environment: Node v26.10.0, Python 3.12.10, torch 2.15.0+cpu
  (`cuda.is_available() == False`), 6 PyTorch threads, MKLDNN available,
  no numpy, no pytest (tests use stdlib `unittest`), 424 GB free disk.
- Existing Kiln-1 retrieval system at 20,120 corpus pairs; `training/` has
  QLoRA/DPO scripts for external base models on CUDA Linux hosts.

## What was built

All new code lives in `kiln_model/` (Python). No existing Kiln source was
modified except two `package.json` scripts and one `.gitignore` entry.

| Module | Content |
|---|---|
| `kiln_model/tokenizer.py` | Kiln byte-level BPE: 256 bytes + 4 specials + 252 learned merges (512 vocab), deterministic training, encode/decode, save/load JSON (`kiln-bpe-v1`) |
| `kiln_model/model.py` | `KilnConfig`, presets (`tiny`, `small`, `kiln-6b`), `RMSNorm`, RoPE, `CausalSelfAttention`, `SwiGLU`, `MoEFFN` (shared + top-k routed experts, load-balance aux loss), `KilnBlock` with learned exit gate, `KilnModel` with adaptive-depth forward and KV-cached `generate`, exact `estimate_parameters` / `estimate_active_parameters` |
| `kiln_model/quant.py` | per-row int8; group-wise packed int4; `QuantLinear`; `quantize_model`; weight byte accounting |
| `kiln_model/residency.py` | `ResidentWeightStore` with LRU eviction under a byte budget and stats |
| `kiln_model/train.py` | corpus formatting (`<|user|>…<|assistant|>…<|endoftext|>`), deterministic shuffled split, windowing, AdamW + cosine LR + grad clipping, gate BCE + MoE aux losses, `evaluate`, checkpoint save/load (`kiln-checkpoint-v1`, `weights_only=True`), JSONL log, CLI |
| `kiln_model/infer.py` | `generate_text` + CLI |
| `kiln_model/bench.py` | RMS via Win32 `GetProcessMemoryInfo` (psutil fallback), timed generation, adaptive threshold sweep, quantisation parity / quality / memory / speed, residency run, JSON report |
| `kiln_model/tests/` | 51 stdlib unittest tests (56 after the runtime bridge tests) |
| `kiln_model/eval.py` | evaluation-set runner against an explicit quality bar (`eval_report.json`) |
| `kiln_model/eval_set.json` | 60 held-out corpus items (seed 7) |

## Trained checkpoints

1. `kiln_model/artifacts/tokenizer.json` — 512-token Kiln BPE, trained on 1,500
   `model/corpus.json` items (`kiln-bpe-v1`).
2. `kiln_model/artifacts/checkpoint.pt` (3,473,589 bytes) — 862,180-parameter
   `tiny` model, 1500 steps, batch 8, seq 64, lr 3e-3, seed 7, max_items 1200,
   wall time 558.1 s, trained on CPU only.

No 6B or `small` checkpoint exists: those require GPU compute that this
machine does not have. The `kiln-6b` preset is validated by parameter-count
test (6,054,365,978 total / 3,930,999,578 active).

## Test results

`python -X utf8 -m unittest discover -s kiln_model/tests -t .`
→ **51 tests, OK** (tokenizer, model shape/causality/adaptive/MoE/generate,
quantisation, residency, training/checkpoint/inference end to end, evaluation
bar, cli errors, adversarial inputs, determinism).

Existing repo check: `npm test` → **603 tests, 603 pass, 0 fail** after all
changes; the new code does not touch Node runtime modules (`package.json`
scripts and `.gitignore` only).

Evaluation set: `npm run model:eval` → passed true (loss 2.6055 ≤ 3.0, token
accuracy 0.3965 ≥ 0.30, adaptive not worse, 6,848 tokens) written to
`kiln_model/artifacts/eval_report.json`.

Security review: `SECURITY-REVIEW.md`; gitleaks clean, npm audit 0,
`weights_only=True` everywhere, config bounds validation, private temp dir for
residency scratch, traversal test added.

## Benchmarks (1500-step tiny checkpoint, `kiln_model/artifacts/bench.json`)

- Model: 862,180 params; 640,996 active per token; fp32 weights 3.449 MB.
- Validation (107 windows / 6,848 tokens):
  - adaptive off: loss 2.6222, ppl 13.77, acc 39.16%, 4.0/4 layers
  - adaptive on (0.85): loss 2.6055, ppl 13.54, acc 39.65%, 3.619/4 layers
  - sweep 0.50: ppl 15.10, 3.256 layers (81.4%); 0.25: ppl 18.96, 2.73 layers (68.2%)
- Generation (24 new tokens, 5 repeats, seed 1234+):
  - adaptive off: p50 313.61 ms, p95 338.01 ms, 76.5 tok/s
  - adaptive on: p50 285.20 ms, p95 297.99 ms, 84.2 tok/s (−9.1% latency, 90.6% depth)
- Quantisation:
  - int8: 1.045 MB (3.30× smaller), loss 2.6223 (≈ fp32), p50 358.64 ms
  - int4 group 32: 0.712 MB (4.85× smaller), loss 2.6411 (+1.9% ppl), p50 653.01 ms
- Residency: 65 tensors / 3.645 MB (incl. tied duplicate), budget 0.6897 MB,
  130 loads, 120 evictions, peak 0.6897 MB ≤ budget (respected).
- RSS: 223.6 MB after load, 236.5 MB after benchmarks (PyTorch runtime).

## What was not done / blocked

- Training a ~6B model requires GPU hardware and a large token/data budget; not
  possible here. Only the config and analytic parameter accounting exist.
- Training the `small` preset was not attempted for the same reason.
- The new model is not wired into the Worker/agent runtime (it is a validated
  local stack + artifacts); the existing retrieval model stays the live one.
- Earlier `Kiln_Production_Master_Plan.md` referenced by the user was never
  found in the repo, so phases named in it could not be mapped one to one.
- A first benchmark run showed high timing variance (6.8 s vs 2.8 s) and a
  failing Windows RSS query; fixed with `argtypes`/`restype` and a warm-up,
  then rerun with 5 repeats for the stable numbers above.
- Early generated samples are short fragments, not fluent answers; the model
  is a scale validation, not a usable assistant.

## Follow-up: runtime integration (same day)

The gap noted above (model stack not reachable from the product) is closed
for the local Node/Wrangler runtime behind an explicit opt-in flag. The
trained checkpoint is still the 862K `tiny` model; nothing here trains a 6B
model.

### What was added

| File | Change |
|---|---|
| `kiln_model/bridge.py` | JSON stdin/stdout bridge: validates the request, checks checkpoint/tokenizer before importing torch, maps missing torch/checkpoint/tokenizer/oversized prompt to structured reasons, loads with `weights_only=True`, runs `generate_text` (adaptive depth on), strips special tokens, returns continuation + `{model, parameters, step, stats}` |
| `worker/local-model.js` | First-party Node bridge: `KILN_LOCAL_MODEL` parsing, bounded settings, platform check, computed dynamic import of `node:child_process` (keeps the hosted Worker bundle free of it), `spawn` with argument array and `shell: false`, prompt via stdin JSON, timeout kill, stdout/stderr caps, structured failure reasons |
| `worker/index.js` | `localModelReply`, chat path opt-in branch before escalation, `meta.localModel` status, teacher fields for `via: local-model`, `/api/status` localModel block |
| `worker/thinking.js` | Plan steps for `mode: local-model` |
| `public/app.js` | `local-model` mode label; generated text is not re-learned into local/shared training pairs |
| `tests/local-model.test.mjs` | 9 Node tests: truthy parsing, off-by-default, real generation through `worker.fetch` with network stubbed (0 calls), `python_missing`, `torch_missing`, `checkpoint_missing`, `timeout`, `platform_unsupported`, `/api/status` |
| `tests/fixtures/bridge-torch-missing.py` | Fixture bridge that reports `torch_missing` |
| `kiln_model/tests/test_bridge.py` | 5 Python tests: cleaning, validation, missing files, real generation, CLI JSON protocol |
| `package.json` | `typecheck` now also checks `worker/local-model.js` |

### Enable / disable

- Enable: `KILN_LOCAL_MODEL=1` (also `true`, `yes`, `on`) in `.dev.vars` or the
  environment, then `npm run dev`.
- Disable: unset or `0` (default). Behaviour and metadata shape are then
  unchanged; no subprocess is spawned.
- Tuning (optional): `KILN_LOCAL_MODEL_TIMEOUT_MS` (default 45000),
  `KILN_LOCAL_MODEL_MAX_TOKENS` (default 48, cap 128), `KILN_MODEL_PYTHON`
  (default `python`), `KILN_MODEL_CHECKPOINT`, `KILN_MODEL_TOKENIZER`,
  `KILN_MODEL_CWD`.

### Behaviour

- Normal question turns with the flag on attempt local generation. On
  success the reply is `mode`/`via: local-model`, `teacher: null`, and
  `meta.localModel` carries model, parameters, step, tokens, layers, latency.
- On any failure the existing Kiln-1 retrieval reply is returned unchanged
  and `meta.localModel` is `{ enabled: true, used: false, reason, fallback:
  kiln-1-retrieval, message, latencyMs }`. Reasons: `python_missing`,
  `torch_missing`, `checkpoint_missing`, `tokenizer_missing`,
  `platform_unsupported`, `timeout`, `empty_prompt`, `prompt_too_long`,
  `empty_output`, `bridge_error`, `generation_error`, `spawn_failed`.
- Page/app builds, exact tools and behaviour replies keep their existing
  paths. No hosted or external model is called anywhere; the real-generation
  test stubs `globalThis.fetch` and asserts zero calls.

### Real end-to-end generation through `worker.fetch`

Request: loopback `POST /api/chat`, env `{ KILN_LOCAL_MODEL: '1' }`, prompt
`Explain how a heat pump heats a house, in plain English.`

- status 200; `mode`/`via: local-model`; `teacherModel: Kiln local model`
- `localModel`: `{ enabled: true, used: true, model: kiln-local, parameters:
  862180, step: 1500, tokens: 48, meanLayersUsed: 3.542, depthFraction:
  0.885, latencyMs: 14561 }`
- generated text returned by the runtime:
  `How do I ask for a meeting to a service jobs?\n\nUse a client-side, a serpology`
- usage: prompt 11, completion 16, total 27

The text is a short fragment because the checkpoint is the 862K `tiny` model
(val loss 2.6055). Latency is dominated by the ~14 s cold Python + PyTorch
start on this machine; 48-token CPU generation itself is sub-second.

### Checks after integration

- `npm run typecheck` → exit 0 (includes `worker/local-model.js`)
- `npm test` → **612 tests, 612 pass, 0 fail** (58.5 s; prior 603 + 9 new)
- `npm run model:selftest` → **56 tests, OK** (prior 51 + 5 new bridge tests)
- `npm run model:eval` → **passed: true** (loss 2.6055, ppl 13.54, acc 0.3965)
- `npm run build` → dry-run bundle still builds; `node:child_process` is not
  statically bundled (computed dynamic import)

### Still not integrated / blocked

- The local model is not the default; it is opt-in and only on Node-like
  runtimes. A deployed Cloudflare Worker cannot spawn processes and returns
  `platform_unsupported` with the retrieval fallback.
- No trained 6B model exists (no GPU); only the 862K `tiny` checkpoint.
- Per-request cold start (~14 s) means with the flag on, local answers are slow
  compared with Kiln-1 retrieval (~0.7 s); a persistent model daemon would be
  the next optimisation if this path becomes default.
- The bridge uses the existing `tiny` preset's 128-token context, so long
  prompts fail over with `prompt_too_long`.

