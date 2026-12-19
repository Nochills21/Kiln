# Reasoning holdout evaluation

Run the deterministic reasoning holdout:

    npm run eval:reasoning:holdout

Optionally write a reproducible report:

    npm run eval:reasoning:holdout -- --out=eval/results/reasoning-holdout.json

The suite evaluates the deterministic reasoning tools directly, before retrieval or model generation. It covers multi-step arithmetic, rates, unit conversions, explicit-premise logic, causal caution and deliberate abstention. Expected tool names and result values are checked exactly (numeric results use a tight relative tolerance); keyword presence is not accepted as proof of a correct answer.

Abstention cases are first-class. A solver that guesses on an under-specified or unsupported prompt is counted as a false answer. A solver that declines a supported case is counted as a missed answer. The report includes category metrics and SHA-256 fingerprints for the suite and evaluator/runtime files.

This is a small, repository-authored regression holdout, not an independent third-party benchmark and not evidence of general intelligence. It covers only deterministic tools in `worker/reasoning.js`; it does not measure retrieval, model-generated reasoning, long-horizon planning, coding success, or real-world factuality. Keep it separate from training data and do not tune production thresholds solely against this suite.
