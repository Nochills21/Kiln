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
- A trajectory labelled successful must contain passing, hashed verification
  evidence and no failed intermediate observations.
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

## Training integration

This first batch does not silently mix tool traces into chat SFT. The next
stage will add a dedicated action-token representation, loss masking for
tool observations versus model actions, and a benchmark that checks whether
a model selects valid tools and completes tasks. Only then should these
trajectories become a training stream.
