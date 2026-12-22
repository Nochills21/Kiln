# Kiln performance and hardware profiles

Goal: performance-first local execution. Numbers below are measured on one
CPU-only Windows machine (2026-12-20) from the pinned base GGUF, unless a row
says "target" or "planned". Raw evidence:
`docs/evidence/v0.0.3/runtime-measurements.json`, `docs/evidence/v0.0.3/voice-resources.json`
and `docs/evidence/v0.0.3/runtime-api-report.json`.

## Measured hardware

| Item | Value |
|---|---|
| CPU | AMD Ryzen AI 7 445, 6 cores / 12 logical threads |
| RAM | 29.69 GB (29,690,810,368 bytes) |
| GPU | AMD Radeon 840M integrated (4,293,918,720 bytes reserved); **no CUDA** |
| OS | Windows 11 Home 10.0.26300 (build 26300) |
| Model file | `Qwen3-14B-Base.Q4_K_M.gguf`, 9,001,753,408 bytes (8.38 GiB) |
| Model SHA-256 | `30d27f5291ef4ec25caddbf6468fa9fbb3e4ceffadbcf098bc618b54b65d9708` |
| GGUF source | `mradermacher/Qwen3-14B-Base-GGUF` rev `7c835dd1a0c22634be5569f4d583279c7eb9cae0` |
| Quantisation | Q4_K_M (llama.cpp ftype `Q4_K - Medium`), 14,768,307,200 parameters |
| llama.cpp | `llama-server` version 1.2.0-dev, build 13549, commit `3b72f5d93`, Clang 22.1.8 Windows x86_64 |
| Runtime flags | `--host 127.0.0.1 --port 18080 --alias kiln-local --ctx-size <ctx> --threads 6 --n-gpu-layers 0 --parallel 1 --no-webui` |
| Server model metadata | `n_ctx_train` 32768, `n_vocab` 151936, `n_embd` 5120 |

Conditions: CPU-only, other desktop applications shared the machine, one
request at a time (`--parallel 1`). Load time is from process start to
`/health` ready. TTFT is the time to the first streamed content chunk. Prompt
processing is a 561-token system prompt with 8 generated tokens.

## Measured results — base Qwen3-14B Q4_K_M on CPU

| Context | Model load | Idle working set | Peak working set | Peak private bytes | Cold TTFT (20-token prompt) | Warm TTFT (22 / 19-token prompts) | Generation | Prompt processing | Average CPU |
|---|---|---|---|---|---|---|---|---|---|
| 4096 | 14.35 s | 14.61 GB | 14.78 GB | 6.92 GB | 2.41 s | 3.13 s / 3.00 s | 4.42 / 5.00 / 5.39 tok/s | 13.6 tok/s (561 tok in 44.6 s) | 510% of one core |
| 8192 | 18.46 s | 15.24 GB | 15.26 GB | 7.56 GB | 2.47 s | 3.40 s / 3.43 s | 4.43 / 3.23 / 5.29 tok/s | 12.8 tok/s (561 tok in 47.0 s) | 463% of one core |
| 16384 | 20.49 s | 15.49 GB | 15.51 GB | 8.82 GB | 2.62 s | 4.69 s / 3.47 s | 3.56 / 3.98 / 4.27 tok/s | 12.9 tok/s (561 tok in 47.0 s) | 450% of one core |

- Generation is three short prompts per context (cold, two warm). Generation
  speed while prompt processing runs is lower; the high-end 5.0–5.4 tok/s
  figure appeared at 4K and 8K.
- TTFT for a real Kiln chat is dominated by prompt processing of the system
  prompt: a 497-token prompt took about 33 s end to end for a 3-token reply;
  a 561-token prompt takes 44–47 s before the first generated token. TTFT
  p50/p95 for the full system prompt is therefore about 45 s on this machine,
  not the 2.4 s of the tiny smoke prompt. Both are measured values, not
  estimates.
- CPU figures come from OS process counters over each context run
  (392.6 / 403.1 / 422.3 CPU-seconds, 450–510% of one core average), so about
  4.5–5.1 of the 6 physical cores were busy during inference.
- Peak VRAM: not measured. There is no CUDA GPU and GPU offload was not used
  (`--n-gpu-layers 0`). The shared-memory iGPU was not tested.
- Why peak working set is larger than the 9.0 GB GGUF: the weights are
  memory-mapped from disk, and llama.cpp also allocates the KV cache, compute
  buffers and tokenizer structures in the process working set. Private
  (non-shared) bytes were 6.9–8.8 GB; the rest of the working set includes
  the mapped model file.
- Model storage: the GGUF is 9.0 GB on disk. Audio files add about 0.5 GB
  (whisper `ggml-small` 487.6 MB; two Piper voices at 63.2 MB each).

## 16 GB RAM verdict

**Not comfortable.** Measured peak working set was 14.8 GB at 4K context and
15.5 GB at 16K context. Windows 11 uses 2–4 GB on its own, so a 16 GB machine
would have under 1 GB free at 4K and would page or fail at 8K and above. Even
the 4K row is marginal and slow (about 3–5 tokens/s). For CPU-only Q4_K_M
14B, 32 GB RAM is the practical minimum. A GPU with 10–12 GB VRAM or more
would remove most of the RAM pressure and speed up prefill; this was not
tested here.

## Profile table (targets vs measured)

| Profile | Machine class | Model / quantisation | Expected weight size | Measured / expected runtime memory | Status |
|---|---|---|---|---|---|
| Minimum (small tier) | 8 GB RAM, CPU only or 4 GB VRAM | Smaller distilled / 4B class at Q4 (planned) | ~2.5–6 GB | ~4–7 GB | **Not built.** Qwen3-14B does not fit reliably here. |
| CPU-only 14B (this machine) | 32 GB RAM, CPU only | Qwen3-14B Q4_K_M | 9.0 GB | **Measured 14.8–15.5 GB peak working set** at 4K–16K; 3.2–5.4 tok/s generation; 12.8–13.6 tok/s prompt processing; 14–20 s load | Measured on AMD Ryzen AI 7 445 (6 cores), Windows 11. On 16 GB RAM see verdict above. |
| Recommended (v0.0.1 target) | 16 GB RAM CPU, or 8–12 GB VRAM GPU | Qwen3-14B Q4_K_M (pinned GGUF) | 9.0 GB | Target ~10–11.5 GB at 4K; measured 14.8 GB working set on CPU-only | Target was too low for CPU-only Windows; see verdict. GPU path not measured. |
| High performance | 32 GB RAM and/or 24 GB VRAM | Qwen3-14B Q5/Q6/Q8, or larger candidate | 10–18 GB | 16–32 GB | Planned; needs benchmark. |

Active parameters are not memory: Qwen3-14B is dense (14.77B active), and a
sparse model such as gpt-0ss-20b (3.6B active) still needs its full 12.8 GiB
weights resident. Do not select a model for low-end hardware from its active
parameter count.

## What to measure (checklist)

For each configuration record the hardware (CPU, GPU, RAM, OS, driver), model
file + SHA-256, quantisation, llama.cpp build, context size and thread count:

- model load time and cold start — measured above;
- time to first token (p50/p95) — measured for short prompts and the full
  system prompt;
- generation tokens per second (prompt and decode) — measured above;
- peak RAM and peak VRAM — RAM measured, VRAM not applicable here;
- KV-cache size at 4K/8K/16K/32K context — working-set growth measured at
  4K/8K/16K; 32K not run;
- quantised checkpoint size — 9.0 GB for Q4_K_M; Q5/Q6 not built or run;
- CPU and GPU utilisation — CPU measured; GPU not applicable;
- concurrent request behaviour (parallel = 1 vs 2) — only parallel 1 run;
- response quality after quantisation (baseline suite score) — see
  `docs/BASELINE_FINDINGS.md`.

## Voice components (measured on the same machine)

| Component | Model | Cold latency | Peak memory |
|---|---|---|---|
| whisper.cpp (STT) | `ggml-small.bin` 487.6 MB | 12.8–14.5 s CLI for a 4–5 s clip | ~766 MB |
| Piper (TTS) | `en_US-amy-medium.onnx` 63.2 MB | 3.2 s | 140–161 MB |
| Piper (TTS) | `ar_JO-kareem-medium.onnx` 63.2 MB | 5.7 s | 140–161 MB |

Raw evidence: `docs/evidence/v0.0.3/voice-resources.json`. Voice used a
virtual microphone (Chromium fake audio capture), not a physical microphone.

## How to measure

```bash
npm run runtime:doctor
KILN_LLAMA_SERVER_PATH="$HOME/.kiln/tools/llama/llama-server.exe" npm run runtime:serve
node scripts/verify-v0.0.3-runtime.mjs --contexts 4096,8192,16384   # restarts llama-server per context
npm run benchmark:runtime          # local inference runtime benchmark (agent/benchmark)
npm run eval:baseline              # frozen 24-task suite; writes not_run if no runtime
```

Adaptive budgets (`runtime/budgets.mjs`) keep simple chat cheap (512 tokens,
4K context) and give code/reasoning/build tasks more budget (2048–3072 tokens,
8K–16K context). Benchmark both latency and quality before raising or lowering
a budget; a smaller budget that lowers baseline scores is a regression. For
the v0.0.3 CPU runs the Worker budget was overridden with
`KILN_RUNTIME_MAX_TOKENS=160` and `KILN_RUNTIME_TIMEOUT_MS=900000`; these are
test caps, not tuned defaults.

## Quantisation plan

- Default: Q4_K_M (9,001,753,408 bytes, SHA-256 in `model/manifest.json`).
- Test Q5_K_M and Q6_K on 16–24 GB machines; Q8_0 on 32 GB.
- Record quality (baseline suite) for each quantisation; do not assume lossless.

## Known limits

- No CUDA GPU: GPU offload (`KILN_MANAGED_GPU_LAYERS`), VRAM numbers and GPU
  utilisation are untested.
- CPU-only prefill is slow: a 500-token system prompt costs about 40 s before
  any reply starts. Shorter system prompts or cached prefixes matter more than
  decode speed for chat responsiveness.
- Concurrent requests need `KILN_MANAGED_PARALLEL` > 1 and more KV memory;
  not benchmarked. 32K context was not measured.
- Measurements ran on a desktop that was also running a browser and dev
  server, so numbers include normal background load.
