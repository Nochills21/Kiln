# Kiln Tool-Use Intelligence

This stage defines a provenance-gated training format for multi-step tool-use
trajectories. It records a goal, ordered actions, observations, dependencies,
human review, provenance/license metadata and final verification evidence.

## What this does — and does not do

- Defines a strict schema for file inspection, search, file writes/patches,
  command execution, browser interactions and verification.
- Requires explicit approval metadata on mutating actions.
- Requires command arguments as argv arrays; shell interpreters and shell
  strings are rejected.
- Rejects unsafe relative paths, invalid dependencies and duplicate steps.
- Supports explicit recovery links from later actions to earlier failed steps.
  A successful trajectory must recover every failed step, end on a successful
  observation and include passing, hashed verification evidence.
- Curates JSONL records with duplicate detection and a rejection audit.

**This is a training-data contract, not a live tool runner or security
sandbox.** It does not execute actions, and its approval flag is evidence that
a human-approved workflow was represented in the data—not an authorization
mechanism at runtime. Runtime tools must independently enforce permissions,
path containment, command allowlists, network policy, timeouts and user consent.

## Input example

One JSON object per line:

```json
{
  "schema_version": "kiln.tool-trajectory.v1",
  "id": "task-0001",
  "goal": "Fix the broken page and verify the production build.",
  "source": "Kiln reviewed builder benchmark",
  "source_ref": "project://benchmarks/task-0001",
  "license": "first-party",
  "license_reviewed": true,
  "provenance": "first_party_authored",
  "human_reviewed": true,
  "outcome": "success",
  "steps": [
    {
      "step_id": "inspect",
      "action": {
        "tool": "inspect_file",
        "arguments": {"path": "src/App.tsx"},
        "approval_required": false
      },
      "observation": {
        "ok": true,
        "summary": "Found the component and its failing import."
      },
      "depends_on": []
    },
    {
      "step_id": "edit",
      "action": {
        "tool": "write_file",
        "arguments": {
          "path": "src/App.tsx",
          "content": "/* complete reviewed file content */",
          "overwrite": true
        },
        "approval_required": true
      },
      "observation": {
        "ok": true,
        "summary": "Updated the component."
      },
      "depends_on": ["inspect"]
    },
    {
      "step_id": "verify",
      "action": {
        "tool": "verify",
        "arguments": {"checks": ["typecheck", "unit-tests", "build"]},
        "approval_required": false
      },
      "observation": {
        "ok": true,
        "summary": "All configured checks passed."
      },
      "depends_on": ["edit"]
    }
  ],
  "verification": {
    "suite_id": "builder-v1",
    "verifier": "CI",
    "passed": true,
    "checks_passed": 3,
    "checks_total": 3,
    "report_sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  }
}
```

Replace placeholder content and evidence with real reviewed artifacts. A
success label without independently produced verification evidence is rejected.

## Prepare a dataset

```bash
python -m training.scratch.prepare_tool_trajectories \\
  --input training/data/tool-use/source.jsonl \\
  --output training/data/tool-use/accepted.jsonl \\
  --report training/data/tool-use/curation-report.json
```

The report records accepted/rejected counts, duplicate counts, accepted IDs
and line-level rejection reasons. Keep the original source and report with
the dataset version.

## Convert reviewed trajectories into SFT

The schema/curator and SFT converter are separate steps. First curate the raw
source, then convert only the accepted JSONL:

```bash
python -m training.scratch.prepare_tool_trajectories \
  --input training/data/tool-use/source.jsonl \
  --output training/data/tool-use/accepted.jsonl \
  --report training/data/tool-use/curation-report.json

python -m training.scratch.prepare_tool_sft \
  --input training/data/tool-use/accepted.jsonl \
  --output training/data/tool-use/sft.jsonl \
  --report training/data/tool-use/sft-conversion-report.json

python -m training.scratch.prepare_sft \
  --input training/data/tool-use/sft.jsonl \
  --tokenizer outputs/foundry/tokenizer/tokenizer.json \
  --config outputs/foundry/tokenizer/model_config.json \
  --output-dir outputs/foundry/tool-sft-data
```

The schema records `recovers` links when a later action repairs an earlier
failed action. Successful traces must account for every failed step and finish
with a successful tool observation plus passing final verification. This gives
training examples a concrete failure-to-recovery sequence instead of filtering
all failed attempts out of successful work.

The converter represents model actions as assistant messages prefixed by
`<|tool_call|>`, tool observations as tool messages prefixed by
`<|tool_result|>`, and the recorded final outcome/evidence as an assistant
`<|tool_summary|>`. Existing SFT masking therefore supervises assistant tool
calls and summaries while keeping tool observations as context only.

The converter passes messages through the shared SFT validator and writes its
scrubbed output, so secret redaction is retained in the converted dataset.

The tokenizer now registers these three markers as atomic special tokens.
**Retrain the tokenizer and scratch base model together** before using this
expanded vocabulary; an older checkpoint has a different embedding size and
is not compatible. No model training has been run by this data-preparation
implementation.

This remains a data-format and training-pipeline integration, not a live
tool executor. The next stage is runtime policy enforcement and a benchmark
that measures whether the model can select tools, recover from failed steps,
and complete tasks independently.
