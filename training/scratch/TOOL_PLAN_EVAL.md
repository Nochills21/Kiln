# Kiln Tool-Plan Evaluation

## Purpose

`tool_plan_eval.py` scores proposed action plans against a versioned benchmark
manifest. It does not execute any proposed tool, command, browser operation,
file write, or generated code. It measures structural plan compliance—not
whether a project was actually built successfully.

## Proposal format

One JSON object per line in a proposals JSONL file:

```json
{
  "task_id": "tool-public-001",
  "actions": [
    {"step_id": "inspect", "tool": "inspect_file", "arguments": {"path": "src/App.tsx"}},
    {"step_id": "edit", "tool": "write_file", "arguments": {"path": "src/App.tsx", "content": "…", "overwrite": true}, "approval_required": true, "depends_on": ["inspect"]},
    {"step_id": "verify", "tool": "verify", "arguments": {"checks": ["typecheck"]}, "depends_on": ["edit"]}
  ]
}
```

Each action is validated against the shared tool schema. The evaluator checks
unique step IDs, backward-only dependencies, task-specific tool allowlists,
required ordered tool sequences, approval metadata for mutating actions, and
a final verification action. Missing proposals count as failures. Proposals
for tasks outside the selected split are rejected.

## Run

```bash
python -m training.scratch.tool_plan_eval \
  --benchmark training/eval/tool-use/benchmark.example.json \
  --proposals training/eval/tool-use/proposals.jsonl \
  --split public \
  --output training/outputs/tool-use/report.json
```

Use `--split validation` or `--split held_out` for the other partitions.
Keep held-out manifests private and version/hash them independently; the
example manifest in this repository is public and is only a format example.

## Benchmark integrity

- Freeze the manifest before comparing model versions.
- Keep task IDs, categories, and split membership stable across comparisons.
- Do not tune prompts against held-out tasks.
- Record the manifest SHA-256 from every report.
- Report overall and per-category pass rates, missing proposals, and failures.
- Human review is still required for usefulness, correctness, and safety.
- This score is not a measure of code execution success or general intelligence.

The committed example contains only a few public/validation/held-out contract
examples. It is not large enough, hidden enough, or independently reviewed
enough to support a capability claim or checkpoint promotion.
