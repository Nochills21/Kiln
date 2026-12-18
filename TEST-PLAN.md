# TEST-PLAN.md — kiln_model stack

Scope: the new `kiln_model/` Python package and its trained artifacts
(2026-12-18). There are **no web pages or browser journeys** in this stack; the
interfaces are Python modules and local CLIs. Browser/axe/Lighthouse/responsive
checks and preview deployment are therefore not applicable and are recorded as
such in `TEST-REPORT.md`.

## Journeys under test

| # | Journey | Happy path | Edge cases | Correct means |
|---|---|---|---|---|
| J1 | Train a tokenizer from local corpus | `python -m kiln_model.train tokenize` writes `artifacts/tokenizer.json` | empty text, unicode, special tokens, tiny corpus, long text | valid `kiln-bpe-v1` JSON, lossless encode/decode, deterministic merges |
| J2 | Train a model checkpoint | `python -m kiln_model.train train` writes `checkpoint.pt`, training log, summary | tiny synthetic corpus, repeated runs with same seed, too-short corpus | loss finite and falling, checkpoint reloads, same seed reproduces |
| J3 | Run the evaluation set | `python -m kiln_model.eval` writes `eval_report.json` | missing checkpoint, bad format, bad eval-set format | `passed: true`; checks: loss ≤ 3.0, token accuracy ≥ 0.30, adaptive not worse, ≥ 1000 tokens |
| J4 | Generate text | `python -m kiln_model.infer --prompt "..."` | empty prompt, whitespace, max_new_tokens 0/-1, temperature 0, top_k -1, prompt too long, missing checkpoint | clear error and exit code 2 on bad input; deterministic for a fixed seed; tokens = requested |
| J5 | Quantise and benchmark | `python -m kiln_model.bench` writes `bench.json` | int4 group padding, non-divisible widths, zero tensors | compression > 1, logits finite, quality delta recorded, budget respected |
| J6 | Memory-aware residency | benchmark residency run | tensor larger than budget, unknown name, path-traversal name, LRU eviction order | resident bytes never exceed budget; path stays inside store |
| J7 | Existing Kiln runtime preserved | repo Node tests + typecheck | n/a | existing suite unchanged and passing |

## Adversarial and limit inputs

- Empty and whitespace-only prompts.
- `max_new_tokens` = 0 and negative; `temperature` ≤ 0; negative `top_k`.
- Prompt + generation length exceeding `max_seq_len`.
- Checkpoint with wrong `format`; missing checkpoint file.
- Checkpoint config with absurd sizes (e.g. `dim = 10**9`) — must reject before allocation.
- Residency tensor names containing `../`.
- Random unicode strings, NUL bytes, very long text (90k chars).
- Very small corpus that cannot fill one window.

## Tool and dependency failures

- No network calls exist; no external tool dependency at run time.
- `torch.load` failures (missing file, wrong format) are surfaced as clear errors.
- Environment: numpy and pytest are absent; tests use stdlib `unittest`.
- Scanners absent (`osv-scanner`, `semgrep`, `pip-audit`) — documented in
  `SECURITY-REVIEW.md`.

## Out of scope for this stack (not applicable)

- Browser end-to-end on Chromium/Firefox/WebKit, axe accessibility, Lighthouse
  mobile/Core Web Vitals, responsive 360–1920 px, link check, generated-design
  lint, preview deploy and Convio browser-service screenshots: **no web UI is
  part of `kiln_model/`**. The existing Kiln site is unchanged by this work.

## Commands to re-run

```bash
python -X utf8 -m unittest discover -s kiln_model/tests -t . -v   # or npm run model:selftest
npm run model:eval        # evaluation set + bar -> kiln_model/artifacts/eval_report.json
npm run model:bench -- --repeats 5
node --test tests/skills.test.mjs   # existing repo smoke check
npm test                  # existing Node suite (browser tests skipped)
```
