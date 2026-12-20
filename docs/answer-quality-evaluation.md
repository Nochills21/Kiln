# Answer-quality evaluation

Run the answer-level suite with:

    npm run eval:answer-quality

The suite exercises the composed reply after retrieval. It is separate from the
retrieval benchmark and covers direct answers, relevance, multipart
requests, length constraints, formatting, follow-ups, context switches,
abstention, attribution, partial answers, grounded tables/examples,
unsatisfiable requests, contradictions and clarification.

## Validation and reporting

Before loading model weights, the runner validates the case-set schema,
required identifiers, duplicate IDs, prompt/kind fields, group shapes,
supported constraints and boolean flags. This prevents malformed or silently
misspelled evaluation metadata from being treated as a valid score.

The report records a schema version and timestamp, Node runtime version,
SHA-256 hashes of the case file, model weights and the answer-generation runtime dependencies, overall passed/failed
counts and pass rate, per-kind counts and pass rates, and individual verdicts
with failure reasons.

Output files are written to a temporary sibling and renamed into place so an
interrupted write does not leave a partially serialized report.

## Scoring limitations

The current groups are lexical OR-groups: at least one term in each group
must appear in the answer. Forbidden terms are also lexical. These checks
are useful regression alarms, not semantic truth verification. They can
reward keyword stuffing, miss paraphrases, and cannot establish factual
correctness. Evidence checks only inspect metadata produced by the current
composer. Read this suite alongside held-out retrieval tests, deterministic
reasoning tests, human review and real task execution benchmarks.

Sentence counting ignores fenced code blocks, common abbreviations and
decimal points. It is a practical format constraint, not a linguistic parser.
