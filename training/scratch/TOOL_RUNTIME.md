# Kiln Audited Tool Runtime

## Purpose

`tool_runtime.py` connects the host-owned typed registry, fail-closed runtime policy and durable audit journal. It currently dispatches only `inspect_file` and `search_files`.

## Dispatch lifecycle

1. Derive bounded identity metadata and a digest of the proposed call.
2. Persist `tool.call_received` before invoking the registry. If this write fails, no tool runs.
3. Let the registry validate its strict argument schema and enforce the host policy before invoking its host-owned handler.
4. Persist one of `tool.policy_denied`, `tool.completed` or `tool.failed` with status, hashes and timing metadata.

The runtime rejects malformed, non-JSON, non-finite, oversized and overlong calls before schema validation or dispatch. The journal never receives raw tool arguments or file contents. A completion-log failure after a read is reported as `completion_write_failed` with `execution_performed=true`, because the read already happened. A failure to record admission returns `audit_unavailable` and `execution_performed=false`.

## Example

```python
from training.scratch.runtime_policy import RuntimePolicy
from training.scratch.tool_registry import create_read_only_registry
from training.scratch.tool_runtime import ToolRuntime

policy = RuntimePolicy(
    policy_id="local-workspace",
    allowed_tools=["inspect_file", "search_files"],
    readable_roots=["src", "docs"],
)
registry, workspace = create_read_only_registry(
    "/path/to/project",
    readable_roots=policy.readable_roots,
)
try:
    runtime = ToolRuntime(registry, policy, audit_journal)
    result = runtime.execute({
        "step_id": "inspect-1",
        "tool": "inspect_file",
        "arguments": {"path": "src/main.py"},
    })
finally:
    workspace.close()
```

The caller owns lifecycle/cleanup for the workspace adapter and audit journal. Do not pass an untrusted policy; construct it in host code.

## Explicit limits

- No writes, patches, command execution, browser navigation or verification executor is registered.
- The approval ledger is not a substitute for a consent UI; this runtime does not consume mutation grants because no mutation handler exists.
- The dispatcher is synchronous and does not yet provide cancellation or a disposable process boundary. Calls are capped at 256 KiB; read/search handlers also have per-operation byte and count limits.
- Audit chaining is tamper-evident, not tamper-proof against a privileged actor who can rewrite the entire journal. Protect the state directory and externally anchor checkpoints in production.
- The runtime is not evidence of model capability. It executes host-validated read-only calls only.
