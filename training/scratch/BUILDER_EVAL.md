# Kiln Builder Evaluation

This harness measures whether a code-building task actually succeeds. It copies
a trusted starter fixture into a temporary workspace, runs declared checks,
enforces timeouts, checks required output files, and writes a machine-readable
JSON report.

## Important security boundary

**This is not an OS security sandbox.** It uses subprocess argument arrays
without a shell, temporary working directories, a reduced environment and
timeouts, but a child process still has the host user's operating-system
permissions and may access the network. Never run model-generated code,
untrusted repositories, or unreviewed task manifests directly on a host.
Run the evaluator inside a disposable container/VM with network disabled,
read-only base fixtures, CPU/memory/process limits and no credentials mounted.
The `--execute-trusted-fixtures` flag is an explicit acknowledgement, not a
security control.

## Manifest format

One JSON object per line:

```json
{
  "id": "landing-page-build",
  "fixture": "landing-page-starter",
  "commands": [
    ["npm", "ci"],
    ["npm", "run", "build"],
    ["npm", "test", "--", "--runInBand"]
  ],
  "required_files": ["dist/index.html"],
  "timeout_seconds": 300
}
```

- `fixture` is a directory below the fixture root.
- `commands` are argv arrays; shell strings are rejected.
- `required_files` must exist as regular files after all commands.
- Fixture symlinks and path traversal are rejected.
- Each task gets a fresh temporary copy; the source fixture is not modified.
- The first failed command or timeout stops that task.
- stdout/stderr are bounded in the report to keep artifacts manageable.
- Duplicate task IDs and invalid manifests fail closed.

## Run

```bash
python -m training.scratch.builder_eval \
  --manifest training/eval/builder/tasks.jsonl \
  --fixture-root training/eval/builder/fixtures \
  --output training/outputs/builder-eval/report.json \
  --execute-trusted-fixtures
```

Run only inside the disposable sandbox described above. A passing result means
the declared checks passed for that fixture; it does not prove visual quality,
accessibility, security, maintainability or correctness beyond the checks.
Those require separate hidden tests and human review.

## Score

The report contains task-level results, command exit codes, timeouts, bounded
logs, required-output checks, duration, aggregate pass count and pass rate.
Compare checkpoints on the same frozen task suite. Do not train on hidden
evaluation fixtures or promote a checkpoint solely from aggregate pass rate.
