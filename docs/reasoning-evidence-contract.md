# Coding-agent reasoning evidence contract

The coding agent creates a deterministic reasoning frame before planning. It is
a control checklist, not a transcript of private model reasoning.

## Evidence handling

- Focus paths supplied by the workspace are listed first.
- The bounded repository map may contribute additional path-shaped candidates.
- Candidate paths are capped at 12, deduplicated, and checked for absolute paths,
  drive roots, traversal segments, backslashes and control characters.
- A path from a repository map is not proof that the file exists or was read.
  The planner must inspect source contents and existing tests before relying on it.
- Diagnostics are capped and labeled as observations, not root-cause conclusions.

## Planning and verification contract

The frame asks the planner to connect changes to observable acceptance conditions,
inspect source/configuration/tests, preserve unrelated public behavior, and keep
implementation scope bounded. Verification distinguishes pass, fail and not-run.
A failed check can motivate a targeted repair, but does not justify an unbounded
retry loop. The final report must state remaining risks and unperformed checks.

## Prompt budget

The rendered contract is deterministic and capped at 3,200 characters by default.
When a smaller budget is supplied, optional context is dropped before the fixed
safety rules. The hard-limit block is reserved and retained at the end so a
truncated prompt cannot silently lose the verification and honesty requirements.

## Limitations

This frame does not inspect files itself, prove that a path exists, guarantee a
model follows instructions, or replace workspace preflight, patch validation,
tests, acceptance checks, or human review. The actual orchestrator remains the
authority for tools, filesystem access, retries and verification.
