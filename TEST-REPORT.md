# TEST-REPORT.md — kiln_model stack

Date: 2026-12-18
Plan: `TEST-PLAN.md` · Machine: Windows, AMD64 CPU, 6 PyTorch threads, no GPU,
Node v26.10.0, Python 3.12.10, torch 2.15.0+cpu.

## Summary

| Check | Command | Result |
|---|---|---|
| Model test suite | `python -X utf8 -m unittest discover -s kiln_model/tests -t .` | **56 tests, OK** in 42.6 s (was 51; 5 bridge tests added) |
| Evaluation set | `npm run model:eval` | **passed: true** — loss 2.6055, perplexity 13.54, token accuracy 0.3965, 6,848 tokens |
| Existing Node suite | `npm test` | **612 tests, 612 pass, 0 fail** (58.5 s; was 603; 9 local-model tests added) |
| Runtime typecheck | `npm run typecheck` | exit 0 (now checks `worker/local-model.js`) |
| Runtime local-model bridge | `tests/local-model.test.mjs` | 9/9 pass: real generation, fallback reasons, timeout, platform, status |
| Worker dry-run build | `npm run build` | passes; no static `node:child_process` in the bundle |
| Secrets | `gitleaks dir kiln_model`; `gitleaks git f51242b..HEAD` | no leaks found |
| npm audit | `npm audit --omit=dev` | 0 vulnerabilities |
| Benchmarks | `npm run model:bench -- --repeats 5` | `kiln_model/artifacts/bench.json` (see below) |

## Journeys from TEST-PLAN.md

| # | Journey | Result | Evidence |
|---|---|---|---|
| J1 | Tokenizer train/encode/decode/save/load | **PASS** | tokenizer tests: vocab ≤ 512, deterministic merges, lossless round-trip incl. unicode, NUL bytes, 90k-char text, specials |
| J2 | Model training + checkpoint | **PASS** | synthetic 4-step training test; same-seed determinism test; real 1500-step run: val loss 2.6055 |
| J3 | Evaluation set | **PASS** | `eval_report.json`: `loss_under_bar`, `accuracy_above_bar`, `adaptive_not_worse`, `enough_tokens` all true; reproducible second run |
| J4 | Generation CLI | **PASS** | fixed-seed determinism; 0-new-token and batched generation; empty prompt / bad args / long prompt / bad or missing checkpoint → clear error (exit 2) |
| J5 | Quantisation + benchmark | **PASS** | int8 3.30× smaller, int4 4.85× smaller; logits finite; padding widths covered; quality delta recorded |
| J6 | Residency | **PASS** | budget 0.69 MB, peak 0.6897 MB ≤ budget; LRU eviction; oversized tensor not cached; traversal name stays inside store |
| J7 | Existing Kiln runtime preserved | **PASS** | `npm test`: 612/612 pass (603 prior + 9 new); existing paths unchanged when flag is off |
| J8 | Local generation through the runtime | **PASS** | `tests/local-model.test.mjs`: loopback `worker.fetch` with `KILN_LOCAL_MODEL=1` returns non-empty text from checkpoint, `via: local-model`, `parameters: 862180`, network stubbed with 0 calls |
| J9 | Runtime fallback paths | **PASS** | `python_missing`, `torch_missing`, `checkpoint_missing`, `timeout` (50 ms), `platform_unsupported` all return the identical Kiln-1 retrieval reply and structured `meta.localModel` reason; flag-off has no `localModel` field |
| J10 | Python bridge protocol | **PASS** | `kiln_model/tests/test_bridge.py`: validation, cleaning, missing files, real generation, stdio JSON round-trip |

## Benchmark numbers (1500-step tiny checkpoint)

- Parameters 862,180; active per token 640,996.
- Validation: adaptive off 4.0 layers, loss 2.6222, ppl 13.77, acc 0.3916;
  adaptive on 3.619 layers, loss 2.6055, ppl 13.54, acc 0.3965.
- Generation (24 tokens, 5 repeats): adaptive off p50 313.6 ms / p95 338.0 ms
  (76.5 tok/s); adaptive on p50 285.2 ms / p95 298.0 ms (84.2 tok/s).
- int8: 1.045 MB, ppl 13.77, p50 358.6 ms. int4: 0.712 MB, ppl 14.03,
  p50 653.0 ms.
- Residency: 65 tensors / 3.645 MB, budget 0.69 MB, peak 0.6897 MB, 120 evictions.
- Process RSS: 223.6 MB after load, 236.5 MB after benchmarks.

Note: a 3-repeat benchmark run on this shared desktop showed higher latency
variance (p50 784.9 ms off vs 649.3 ms on). The committed `bench.json` uses
5 repeats; treat absolute timings as machine-specific and compare ratios only.

## Defects found and fixed while testing

- MoE FFN received 3-D tensors in prefill/step → reshaped to 2-D (fixed; generation tests pass).
- Exit-gate tensor shape mismatch in the decode step → flattened to `(B,)`.
- Windows RSS query returned 0 → added ctypes `argtypes`/`restype` (now 223.6 MB).
- Benchmark timing noise → added warm-up, raised repeats to 5, restored stable report.
- Benchmark deleted `residency_store` next to arbitrary `--out` → private temp directory.
- Unbounded checkpoint config → `validate_config` bounds before allocation.
- Tokenizer vocabulary test assumed exactly 320 tokens on a tiny corpus → bounded assertion.

## Runtime integration results (follow-up pass)

- Flag: `KILN_LOCAL_MODEL=1` enables the path; unset/`0` keeps Kiln-1. Optional:
  `KILN_LOCAL_MODEL_TIMEOUT_MS` (45000), `KILN_LOCAL_MODEL_MAX_TOKENS` (48, cap
  128), `KILN_MODEL_PYTHON` (`python`), `KILN_MODEL_CHECKPOINT`,
  `KILN_MODEL_TOKENIZER`.
- Real end-to-end through `worker.fetch` (`KILN_LOCAL_MODEL=1`, loopback
  `/api/chat`, prompt `Explain how a heat pump heats a house, in plain English.`):
  status 200, `mode`/`via: local-model`, `localModel.used: true`,
  `parameters: 862180`, `step: 1500`, `tokens: 48`, `meanLayersUsed: 3.542`,
  `latencyMs: 14561`, text
  `How do I ask for a meeting to a service jobs?\n\nUse a client-side, a serpology`.
  The text is a short fragment from the 862K `tiny` checkpoint; latency is
  dominated by cold Python + PyTorch start (~14 s).
- Fallback tests compare the fallback reply byte-for-byte with a flag-off
  retrieval baseline for the same prompt.

## Not applicable (no web UI in this stack)

- Browser end-to-end tests on Chromium/Firefox/WebKit, axe accessibility,
  Lighthouse mobile/Core Web Vitals, responsive 360–1920 px, link check,
  generated-design slop lint, preview deploy and Convio browser-service
  `check`/`screenshot`: **the new `kiln_model/` package has no web pages**.
  The existing Kiln Worker/site was not modified and its browser suite was not
  re-run here (`npm run browser:test` needs Chromium); `npm test` (Node suite)
  passes 612/612.

## Open items

- **A trained ~6B model does not exist**: no GPU on this machine; only the
  `tiny` 862,180-parameter checkpoint was trained. The `kiln-6b` preset
  (6,054,365,978 params) is configuration + analytic parameter test only.
- The tiny model generates short fragments, not fluent answers; it is a scale
  validation of the stack.
- `osv-scanner`, `semgrep`, `pip-audit` are not installed → dependency
  vulnerability scan not run (recorded in `SECURITY-REVIEW.md`).
- The new model is wired into the local Node runtime behind `KILN_LOCAL_MODEL=1`
  (opt-in). A hosted Worker cannot spawn processes and falls back with
  `platform_unsupported`; the model is not the default answer path.

## Re-run commands

```bash
python -X utf8 -m unittest discover -s kiln_model/tests -t . -v
npm run model:eval
npm run model:bench -- --repeats 5
npm test
node --test tests/local-model.test.mjs
```
