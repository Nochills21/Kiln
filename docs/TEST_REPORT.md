# Test report — Kiln v0.0.1 reset

Date: 2026-12-20. Machine: Windows, Node v26.10.0, Python 3.12.10, no CUDA GPU
(`nvidia-smi` missing), no Qwen3-14B weights downloaded, no local runtime
running.

## What was run

| Check | Command | Result |
|---|---|---|
| Typecheck / syntax | `npm run typecheck` (node --check on Worker, runtime, intelligence, agent, scripts + tsc for studio, browser, core, test types) | **PASS** (exit 0) |
| Reset invariant gates | `node scripts/verify-reset.mjs checkpoint\|manifest\|legacy\|docs\|brain` | **PASS** after commit (see below) |
| New-reset tests | `node --test tests/model-manager.test.mjs tests/runtime.test.mjs tests/intelligence.test.mjs tests/training-pipeline.test.mjs` | **25 pass, 0 fail, 1 skipped** (26 tests) |
| Full Node suite | `npm test` | **513 pass, 5 fail, 1 skipped** (519 tests); all 5 failures pre-exist on Windows, see below |
| Eval harness tests | `node --test tests/eval-runner.test.mjs` | **5 pass, 0 fail** (checks scoring, passing/failing suite via injected local runtime, not_run on unreachable runtime, frozen suite shape) |
| Adaptation pipeline tests | `npm run train:test` (`python -m unittest training.adapt.tests.test_adapt`) | **10 pass, OK** |
| Salvaged guard tests | `python -m unittest discover -s training/adapt/tests -t .` | **not run here**: `pytest` and `pydantic` are not installed on this machine (they are in `training/requirements.txt`; CI installs them). Covered by the skipped Node test. |
| SFT dry-run | `python -m training.adapt.train_sft --dry-run` | verified in the pipeline test (`SFT trainer dry-run prints the pinned plan without downloading weights`) |
| Baseline evaluation | `npm run eval:baseline` | **not run**: `status: "not_run"`, `reason: "runtime_unreachable"` (recorded in `eval/baseline-results/latest.json`). The harness itself passes its offline tests; no model score exists and the agreed bar is not yet measured. |
| Model manager status | `npm run model:status` | reports Qwen3-14B pinned manifest; source files missing locally (not downloaded) |

## Pre-existing failures (also fail before the reset)

The pre-change baseline log (`.freebuff/test-baseline.log`, before any edit;
885 tests, 871 pass, 13 fail, 1 skipped) contains the same test classes:

1. `tests/verified-learning.test.mjs` — "verified lessons are recalled..." fails with `EPERM: operation not permitted, symlink` on Windows.
2. `tests/skill-security-store.test.mjs` file-level failure and "command environment is empty unless host allowlists inherited names" — Windows environment/allowlist expectations.
3. `tests/skill-workspace-adapter.test.mjs` — "workspace reads reject symlinks..." and "workspace write rejects symlinks..." fail with `EPERM` on `symlink`.

These need a POSIX runner with symlink permission or Windows Developer Mode;
they are not caused by, and were not hidden by, this reset. They must pass on
Linux CI.

## Skipped

- `tests/training-pipeline.test.mjs` guard-discovery test is skipped when
  `pytest`/`pydantic` are missing; it runs when `pip install -r training/requirements.txt`
  is done (as in CI).
- Browser/Playwright suites (`npm run test:browser`, `browser:test`) were **not run**
  here; no browser check was performed in this reset.

## Could not run (hardware / model absent)

- Real model load and generation on Qwen3-14B Q4_K_M (GGUF not downloaded, no
  GPU; CPU inference was not attempted on this machine).
- Runtime performance measurements (load time, TTFT, tokens/s, peak RAM/VRAM,
  KV cache) — **no numbers measured**; see `docs/PERFORMANCE.md`.
- Real CPT / SFT / DPO training and checkpoint evaluation — **not run** (no CUDA
  GPU). Only dry-run plans, gates and unit tests were executed.
- Model-manager download/verify against the real Hugging Face files — covered
  only with injected synthetic fetches in unit tests.

## Reset gates output

- `checkpoint`: PASS after committing on `main` (tag `pre-reset-v0.0.1-2026-12-20`
  at `d62211d`; `main` points at the reset commit).
- `manifest`: `MODEL MANIFEST OK` — 18 pinned files, revision `40c069824f42`, licence Apache-2.0.
- `legacy`: `LEGACY REMOVAL OK` — all listed legacy paths absent.
- `docs`: `DOCS OK` — required documents present and non-trivial; obsolete root plans removed.
- `brain`: `BRAIN OK` — `base-model-qwen3-14b` page active with Qwen3-14B and Apache-2.0.

## Honest conclusion

The reset's code, gates, pipeline dry-runs and tests pass, apart from the
Windows-only pre-existing failures above. No model-quality improvement is
claimed: no adapted checkpoint exists, no baseline was measured, and no
training ran.
