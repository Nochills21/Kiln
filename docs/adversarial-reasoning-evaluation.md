# Adversarial reasoning evaluation

Run the authored adversarial regression suite with:

    npm run eval:reasoning:adversarial

Run the existing reasoning suite with:

    npm run eval:reasoning

The new set contains 18 cases across exact multi-step arithmetic, order of
operations, logical fallacies, chained implications, contradictions, causal
overreach and questions that cannot be answered from the supplied facts.

## Scoring contract

The evaluator validates the suite before loading model weights and supports:

- Token-bounded required and forbidden phrases (so `no` does not match
  `nobody`, and `6` does not match `60`).
- Exact numeric-token checks, including comma grouping and equivalent trailing
  decimal zeros (`64.8` and `64.80`).
- Forbidden numeric values to catch common wrong-answer collisions.
- Explicit abstention and contradiction signals.
- Expected reply mode checks.
- Per-category pass/fail summaries and a SHA-256 digest of the exact suite bytes.

The report records the suite digest, scorer version, runtime and individual
verdicts. Output is written atomically with restrictive file permissions.

## Important limitations

This is an authored regression set, not a blind holdout, and its phrase,
number, abstention and contradiction checks are still shallow signals. A model
can produce a semantically wrong explanation that passes lexical checks, or a
correct paraphrase that misses a phrase. The score is therefore a regression
alarm, not a factuality certificate or a measure of frontier-level reasoning.

Do not use this suite to tune weights and then describe the same score as
independent generalization evidence. Keep genuinely blind evaluation sets
separate, freeze them before a run, and report their provenance independently.
The new suite is not yet a CI release gate; first record the current baseline
and review false positives/negatives in its scoring rules.
