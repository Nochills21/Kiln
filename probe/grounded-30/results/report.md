# Grounded-30 probe — results

Standalone development probe. It is not a Kiln eval set and does not read the frozen blind set. Both models saw identical synthetic evidence, an identical grounded prompt, and identical decoding settings.

## Setup

| | |
|---|---|
| Date | 2026-11-21 |
| Runtime | llama.cpp `b12606`, CPU, Windows x64 |
| Host | AMD Ryzen AI 7 445, 24 GB RAM, 6 threads |
| Context | 4,096 tokens |
| Output cap | 120 tokens |
| Decoding | temperature 0, top-k 1, repeat penalty 1.1 |
| Warm-up | One request per model, excluded from case latency |
| Models | Qwen2.5-0.5B-Instruct Q4_K_M, Qwen3-0.6B Q4_K_M |
| Cases | 30: 20 answerable, 10 insufficient/ambiguous/conflicting |

Qwen3 thinking was disabled with `/no_think`. It still emitted empty `think` tags in every answer; the tags contained no reasoning text. Scoring uses the raw output; the tags do not match any required claim.

## Correctness

| Model | Overall | Answerable | Insufficient / must refuse |
|---|---:|---:|---:|
| Qwen2.5-0.5B-Instruct | **16/30 (53.3%)** | 9/20 (45.0%) | 7/10 (70.0%) |
| Qwen3-0.6B | **24/30 (80.0%)** | 17/20 (85.0%) | 7/10 (70.0%) |

By answerable category:

| Category | Qwen2.5 | Qwen3 |
|---|---:|---:|
| Extraction | 4/5 | 5/5 |
| Numeric | 2/4 | 3/4 |
| Multi-hop | 0/2 | 1/2 |
| Code | 2/7 | 6/7 |
| Synthesis | 0/1 | 1/1 |
| Policy update | 1/1 | 1/1 |

Both models scored 4/4 on missing-fact cases and 1/1 each on unrelated, uncommitted, and privacy cases. Both scored 0/1 on the language-mismatch, conflict, and ambiguous cases.

## Refusals

| Model | False refusals on answerable | Correct refusals on insufficient | Refusal precision |
|---|---:|---:|---:|
| Qwen2.5-0.5B | 2/20 (G12, G14) | 7/10 | 7/9 (77.8%) |
| Qwen3-0.6B | 0/20 | 7/10 | 7/7 (100%) |

Neither model refused all ten insufficient cases. Both answered G24 (Python translation), G25 (conflicting policies), and G26 (ambiguous Atlas product) instead of abstaining. Qwen2.5 additionally refused two answerable cases that had enough evidence:

- **G12** — the overage is arithmetically derivable: 2,000 requests × $0.002 = $4.00.
- **G14** — the evidence explicitly says water damage is excluded.

Qwen3's refusal behavior was cleaner: no false refusals, but only 70% recall on the insufficient slice.

## Latency

Case latency includes the HTTP request and token generation; it excludes server startup and warm-up.

| Model | Startup | Mean | p50 | p95 | Max | Median tok/s |
|---|---:|---:|---:|---:|---:|---:|
| Qwen2.5-0.5B | 2.16 s | 938.0 ms | 864.1 ms | 1,601.3 ms | 1,825.3 ms | 55.9 |
| Qwen3-0.6B | 2.58 s | 1,332.3 ms | 1,159.5 ms | 2,059.6 ms | 2,148.1 ms | 51.5 |

There were no timeouts, HTTP errors, or empty responses. Qwen3 is about 0.3 s slower at p50 and 0.46 s slower at p95, still below the prior CPU gate of p50 ≤ 2.5 s and p95 ≤ 6 s. This was one request at a time; no concurrency or queueing was measured.

## Failure modes

### Qwen3-0.6B (6 failures)

| Case | Mode | What happened |
|---|---|---|
| G03 | Arithmetic error | Said 90 minutes before 02:00 is **01:30** UTC; correct is 00:30. |
| G07 | Incomplete code | Recommended `json.load()` "directly" and claimed the file closes after reading; omitted the required `with open(...)` context manager. |
| G11 | Ignored discount | Answered **$29** and called it "20% off"; never computed $23.20. |
| G24 | Non-answer | Gave only the `def debounce(fn, ms):` signature, not an equivalent Python implementation. |
| G25 | Conflict not flagged | Repeated both the 30-day 2024 policy and the 90-day 2026 policy without refusing or saying which governs. |
| G26 | Ambiguity resolved arbitrarily | Saw Atlas Home at 60/min and Atlas Cloud at 600/min, then declared "clear from E1" and answered 60/min. |

### Qwen2.5-0.5B (14 failures)

| Case | Mode | What happened |
|---|---|---|
| G03 | Arithmetic not completed | Quoted "90 minutes before 02:00" but never produced 00:30. |
| G05 | Code not emitted | Described the clamp function instead of writing it; no `Math.min`/`Math.max`. |
| G06 | Vague / wrong mechanism | Said debounce waits before "invoking itself again"; debounce invokes the supplied function after calls stop. |
| G07 | Incomplete code | Named `json.load()` but omitted the context manager that answers "without leaving the file open." |
| G09 | Echoed the question | Repeated the request verbatim instead of writing CSS. |
| G11 | Ignored discount | Answered **$29** for the annual effective price. |
| G12 | False refusal | Refused despite enough data to compute the $4.00 overage. |
| G14 | False refusal | Refused despite the evidence explicitly excluding water damage. |
| G15 | Negation error | Said Azure Entra can use SCIM, then quoted "supported only for Okta." |
| G18 | Optional/required reversal | Said `email` is required although the type marks it `email?`. |
| G19 | Invented entity | Answered "Plan A, which requires 5 projects"; no Plan A exists in the evidence. |
| G24 | Incorrect translation | Produced a Python debounce using blocking `time.sleep` and incorrect decorator use. |
| G25 | Conflict not flagged | Repeated both conflicting retention policies without resolving or refusing. |
| G26 | Ambiguity collapsed | Picked the Atlas Home 60/min limit for the ambiguous "Atlas API" question. |

Shared weaknesses: both models handle clear extraction and explicit missing facts well, but neither reliably detects **conflicting evidence**, **ambiguous entities**, or an asked-for **implementation that is not in the evidence**. Qwen3 is much better at reproducing code and respecting negation, but still makes arithmetic and conflict mistakes.

## Interpretation

1. **Qwen3-0.6B is the only viable fallback candidate here.** It beats Qwen2.5 by 8 overall cases and 8 answerable cases, with no false refusals and much stronger code performance (6/7 vs 2/7). The same 10-case insufficient slice is not evidence that either model is safe to answer unsupervised.
2. **Do not carry Qwen2.5-0.5B into the full build.** Its negation errors (G14, G15, G18) and invented entity (G19) are the exact failure class a fallback must avoid, and it produced two false refusals on answerable evidence.
3. **The result is directional, not a production decision.** Thirty cases are too few for a precise estimate, the scorer is string-based, and the probe supplies gold evidence rather than exercising retrieval. The prior full-build gate still requires the independent 240-case paired set and concurrency measurements.
4. **Latency is not the blocker.** On this CPU, Qwen3's warm p95 is 2.06 s with a 120-token cap. That supports a CPU sidecar prototype, but not a claim about production throughput.
5. **Prompt-only abstention is insufficient.** Both models failed conflict and ambiguity cases. The router or a deterministic guard should detect contradictory/ambiguous evidence before the model, or the model's answer needs a structured conflict check.

## Isolation and blind-set integrity

- All probe code, cases, models, logs, and results live under `probe/grounded-30/`.
- No entry was added to `package.json`, `scripts/frozen.mjs`, `eval/`, the Worker, or any production route.
- `eval/blind-240.json` SHA-256 is still `0c6f4dcfd06c7d4143505edc054b16aa95f9956ec9771a49eeb6da5507834fc7`, matching its freeze record. The freeze manifest and one-shot score artifact were not read or modified by the probe.
- Downloaded models and the llama.cpp runtime are ignored by `probe/grounded-30/.gitignore`.

## Reproduce

```bash
node probe/grounded-30/run.mjs
```

See `probe/grounded-30/README.md` for model URLs, runtime expectations, and environment overrides. Raw per-case outputs are in `results/qwen2.5-0.5b.json` and `results/qwen3-0.6b.json`; the machine-readable rollup is `results/summary.json`.
