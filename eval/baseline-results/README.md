# Baseline evaluation results

`node eval/run-baseline.mjs --model qwen3-14b-base --out eval/baseline-results/qwen3-14b-base.json`

The frozen suite is `eval/baseline-suite.json` (24 tasks, `kiln-baseline-v1`).
No baseline run has been recorded yet: this machine has no GPU and the pinned
Qwen3-14B GGUF is not downloaded. When a report is written with
`status: "not_run"`, that is an honest missing measurement, not a score.

Every adapted Kiln checkpoint must be evaluated with the same suite and
compared with the recorded baseline. Do not edit `eval/baseline-suite.json`
after the first recorded run; create a new versioned suite instead.
