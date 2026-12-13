# Kiln Typed Tool Registry — Read-Only Stage

## What is implemented

`tool_registry.py` adds a host-owned typed registry and the first real local
workspace adapter. Only two tools are registered and executable:

- `inspect_file`: reads a regular file beneath configured roots, bounded by
  a byte limit, and returns a SHA-256 digest.
- `search_files`: searches bounded numbers of regular files beneath an
  explicit allowed root and returns matching paths, excerpts and digests.

Arguments use strict Pydantic models (`extra="forbid"`, strict types and
explicit size limits). The registry exposes JSON schemas through
`describe()`, rejects duplicate registrations, and refuses mutating tool
specifications in this stage.

## Authorization and execution flow

For each call, the host-owned registry:

1. Validates arguments against the registered tool's strict schema.
2. Builds a canonical action proposal.
3. Calls the independent runtime policy engine.
4. Dispatches only to the handler registered by the host.
5. Returns a structured `kiln.tool-result.v1` event with status, duration,
   timestamp and result SHA-256.

The model cannot register handlers, widen roots, add tools or bypass policy.
Unknown tools are rejected. No write, patch, command or browser executor is
registered.

## Filesystem boundary

The reader pins an existing workspace root and uses descriptor-relative
`openat`-style operations with `O_NOFOLLOW` for every path component.
It rejects symlinks, non-regular files and paths outside its own roots.
Reads and searches are bounded. This is a read-only adapter, not a complete
hostile multi-tenant sandbox: production integration still needs a dedicated
workspace process/container, mount policy, resource limits and audit storage.

This implementation requires POSIX descriptor-relative open support and
fails closed when that support is unavailable. The workspace root should be
created and owned by the host, not supplied by model output.

## Minimal example

```python
from training.scratch.runtime_policy import RuntimePolicy
from training.scratch.tool_registry import create_read_only_registry

policy = RuntimePolicy(
    policy_id="project-session",
    allowed_tools=["inspect_file", "search_files"],
    readable_roots=["src", "docs"],
)
registry, reader = create_read_only_registry(
    "/absolute/host/selected/workspace",
    readable_roots=policy.readable_roots,
)
try:
    result = registry.execute(
        {
            "step_id": "inspect-1",
            "tool": "inspect_file",
            "arguments": {"path": "src/App.tsx"},
            "approval_required": False,
        },
        policy=policy,
    )
finally:
    reader.close()
```

Do not expose the workspace path or registry construction to model-generated
code. The host application creates and owns both.


## Envelope and error hardening

The registry independently enforces the call envelope even when invoked
without ToolRuntime: object-only calls, known top-level fields, bounded
step/tool identifiers, object arguments, a boolean approval flag, finite JSON
values and a 256 KiB serialized-call limit are checked before tool lookup or
schema validation. Schema errors return issue paths/codes without echoing
untrusted values. Handler exceptions return a generic failure rather than
reflecting host exception text into model-visible output.


The workspace root is opened from the filesystem root one component at a
time with no-follow semantics. This rejects symlinked ancestors and pins the
opened directory descriptor, so replacing the original path after runtime
initialization does not silently redirect reads. This does not by itself
prevent privileged mount manipulation or provide a container boundary.


## Runtime binding is immutable after construction

When a registry is attached to ToolRuntime, the runtime freezes registration so
handlers cannot be added later. The runtime also deep-copies its validated
host policy; mutating the caller's original policy object does not silently
change the active runtime authorization configuration.
