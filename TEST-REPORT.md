# TEST-REPORT.md — kiln_model stack

Date: 2026-12-18
Plan: `TEST-PLAN.md` · Machine: Windows, AMD64 CPU, 6 PyTorch threads, no GPU,
Node v26.10.0, Python 3.12.10, torch 2.15.0+cpu.

## Summary

| Check | Command | Result |
|---|---|---|
| Model test suite | `python -X utf8 -m unittest discover -s kiln_model/tests -t .` | **51 tests, OK** in 13.4 s |
| Evaluation set | `npm run model:eval` | **passed: true** — loss 2.6055, perplexity 13.54, token accuracy 0.3965, 6,848 tokens |
| Existing Node suite | `npm test` | **603 tests, 603 pass, 0 fail** (45.8 s) |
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
| J7 | Existing Kiln runtime preserved | **PASS** | `npm test`: 603/603 pass; no existing source changed apart from `package.json` scripts and `.gitignore` |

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

## Not applicable (no web UI in this stack)

- Browser end-to-end tests on Chromium/Firefox/WebKit, axe accessibility,
  Lighthouse mobile/Core Web Vitals, responsive 360–1920 px, link check,
  generated-design slop lint, preview deploy and Convio browser-service
  `check`/`screenshot`: **the new `kiln_model/` package has no web pages**.
  The existing Kiln Worker/site was not modified and its browser suite was not
  re-run here (`npm run browser:test` needs Chromium); `npm test` (Node suite)
  passes 603/603.

## Open items

- **A trained ~6B model does not exist**: no GPU on this machine; only the
  `tiny` 862,180-parameter checkpoint was trained. The `kiln-6b` preset
  (6,054,365,978 params) is configuration + analytic parameter test only.
- The tiny model generates short fragments, not fluent answers; it is a scale
  validation of the stack.
- `osv-scanner`, `semgrep`, `pip-audit` are not installed → dependency
  vulnerability scan not run (recorded in `SECURITY-REVIEW.md`).
- The new model is not wired into the Worker/agent runtime yet.

## Re-run commands

```bash
python -X utf8 -m unittest discover -s kiln_model/tests -t . -v
npm run model:eval
npm run model:bench -- --repeats 5
npm test
```
