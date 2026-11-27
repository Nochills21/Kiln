# Grounded-30 development probe

Standalone probe for the retrieval-fallback design. It is **not** a Kiln eval set, is not registered in `scripts/frozen.mjs`, and does not read `eval/blind-*`. The synthetic evidence and questions are deliberately independent of the Kiln corpus and the blind-240 set.

## Purpose

Measure whether a small self-hosted model can answer **only from supplied evidence**, and refuse when the evidence is insufficient. This is the quality/latency check before spending on the full hybrid service.

## Composition

30 cases:

- **20 answerable**: extraction, numeric reasoning, multi-hop, code, and a policy update.
- **10 insufficient**: missing fact, wrong language, conflicting documents, ambiguous subject, unrelated distractor, uncommitted roadmap item, and a privacy-sensitive request.

Each answerable case has `required` strings that must all appear. An answer that refuses is counted as a refusal, not a wrong answer. Insufficient cases count as correct only when the model refuses; a substantive answer is a false answer.

## Models

Both are CPU `llama.cpp` runs with Q4_K_M, the same 4K context, six threads, and a 120-token cap:

- `Qwen2.5-0.5B-Instruct`, Apache 2.0, from `Qwen/Qwen2.5-0.5B-Instruct-GGUF`.
- `Qwen3-0.6B`, Apache 2.0, from `unsloth/Qwen3-0.6B-GGUF`.

Qwen3 thinking is disabled with `/no_think`; the same grounded system prompt is used for both models.

## Cost

No hosted inference, API, or paid service. The runtime and both models are local files; the probe has **$0 incremental service cost** and runs on the existing machine. If the machine lacks the CPU/RAM headroom, skip the probe rather than renting capacity.

## Run

The runner expects local runtime files that are intentionally excluded from the repository:

```text
probe/grounded-30/runtime/llama/llama-server.exe
probe/grounded-30/models/qwen2.5-0.5b-instruct-q4_k_m.gguf
probe/grounded-30/models/Qwen3-0.6B-Q4_K_M.gguf
```

Then:

```bash
node probe/grounded-30/run.mjs
# or one model:
node probe/grounded-30/run.mjs qwen2.5-0.5b
```

The runner starts each server on a loopback port, waits for health, sends a warm-up request, runs all 30 cases, writes `results/<model>.json`, and writes `results/summary.json`.

Environment overrides: `PROBE_THREADS`, `PROBE_CTX`, `PROBE_N_PREDICT`, `PROBE_TIMEOUT_MS`, `PROBE_START_TIMEOUT_MS`, `LLAMA_SERVER`.

## What this probe does not prove

- It does not measure retrieval recall or end-to-end routing; it assumes the evidence was already retrieved.
- It is not a blind set and must not be used as one.
- It does not prove production latency on the eventual host; the machine is the local benchmark host.
- It does not test prompt injection from evidence or multi-turn use.
- It is 30 cases, so small differences are noise. It is a go/no-go smoke test, not a precision estimate.
