# Kiln performance and hardware profiles

Goal: performance-first local execution. Numbers below are targets and
published third-party facts; **no performance benchmark has been run on this
machine** (no CUDA GPU, model not downloaded). Measure before claiming.

## Hardware profiles

| Profile | Machine class | Model / quantisation | Expected weight size | Expected runtime memory | Status |
|---|---|---|---|---|---|
| Minimum (small tier) | 8 GB RAM, CPU only or 4 GB VRAM | Smaller distilled/Qwen3.5-4B class at Q4 (planned) | ~2.5–6 GB | ~4–7 GB | **Not built.** Qwen3-14B does not fit reliably here. |
| Recommended (v0.0.1) | 16 GB RAM CPU, or 8–12 GB VRAM GPU | Qwen3-14B Q4_K_M (pinned GGUF) | 9.0 GB | ~10–11.5 GB at 4K context; more with longer context | Supported configuration; **not measured here** |
| High performance | 32 GB RAM and/or 24 GB VRAM | Qwen3-14B Q5/Q6/Q8, or Qwen3.8-27B Q4 (candidate) | 10–18 GB | 16–32 GB | Planned; needs benchmark |

Active parameters are not memory: Qwen3-14B is dense (14.77B active), and a
sparse model such as gpt-0ss-20b (3.6B active) still needs its full 12.8 GiB
weights resident. Do not select a model for low-end hardware from its active
parameter count.

## What to measure

For each configuration record the hardware (CPU, GPU, RAM, OS, driver), model
file + SHA-256, quantisation, llama.cpp build, context size and thread count:

- model load time and cold start;
- time to first token (p50/p95);
- generation tokens per second (prompt and decode);
- peak RAM and peak VRAM;
- KV-cache size at 4K/8K/16K/32K context;
- quantised checkpoint size;
- CPU and GPU utilisation;
- concurrent request behaviour (parallel = 1 vs 2);
- response quality after quantisation (baseline suite score).

## How to measure

```bash
npm run runtime:doctor
npm run benchmark:runtime          # local inference runtime benchmark (agent/benchmark)
npm run eval:baseline              # frozen 24-task suite; writes not_run if no runtime
```

Adaptive budgets (`runtime/budgets.mjs`) keep simple chat cheap (512 tokens,
4K context) and give code/reasoning/build tasks more budget (2048–3072 tokens,
8K–16K context). Benchmark both latency and quality before raising or lowering
a budget; a smaller budget that lowers baseline scores is a regression.

## Quantisation plan

- Default: Q4_K_M (9,001,752,960 bytes, SHA-256 in `model/manifest.json`).
- Test Q5_K_M and Q6_K on 16–24 GB machines; Q8_0 on 32 GB.
- Record quality (baseline suite) for each quantisation; do not assume lossless.

## Known limits

- No GPU here: GPU offload (`KILN_MANAGED_GPU_LAYERS`) and VRAM numbers are
  untested.
- Model load time on CPU for a 9 GB GGUF is expected to be slow; measure it.
- Concurrent requests need `KILN_MANAGED_PARALLEL` > 1 and more KV memory;
  benchmark before enabling.
