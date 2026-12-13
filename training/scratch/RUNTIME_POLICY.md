# Kiln Runtime Policy Decisions

## Scope

runtime_policy.py is the first runtime-safety layer: a pure, fail-closed
authorization decision engine for proposed tool actions. It does not execute
anything and does not itself provide a security sandbox.

The host application owns the policy and consent UI. Model output is never
trusted as authorization.

## Policy controls

- Tools are denied unless explicitly listed in allowed_tools.
- File inspection is limited to readable_roots; writes and patches are
  limited to writable_roots.
- Commands are denied unless their complete argv exactly matches an entry in
  allowed_argv. There is no shell-string mode.
- Browser navigation is HTTPS-only by default and requires an exact
  allowed_browser_hosts match. HTTP can only be enabled explicitly.
- Mutating actions and verification always require approval_required=true
  plus a trusted host grant bound to the SHA-256 digest of the complete action
  payload. Editing an approved action invalidates that grant.
- Action count and serialized argument size are bounded.

Example policy:

    {
      "policy_id": "local-project",
      "allowed_tools": ["inspect_file", "write_file", "verify"],
      "readable_roots": ["src", "docs"],
      "writable_roots": ["src"],
      "allowed_argv": [],
      "allowed_browser_hosts": [],
      "require_approval_for": ["write_file", "patch_file", "run_command", "browser_click", "browser_type", "verify"],
      "max_actions": 16,
      "max_argument_chars": 200000,
      "allow_http": false
    }

Call authorize_plan(plan, policy, approved_action_hashes=...) from a trusted
host integration. Use action_approval_digest(action) to compute the digest
that the host consent UI must display and approve. Store grants in trusted
host state, never model output. The function returns per-action allow/deny
reasons and always sets execution_performed=false.

## Security boundary still required

This is policy evaluation, not the executor. Before enabling live tools, the
host must additionally:

- For read-only access, the current POSIX workspace adapter pins the absolute
  workspace root by opening every path component relative to a directory
  descriptor with no-follow semantics; it rejects symlinked ancestors and
  survives later path replacement. Future write adapters must independently
  implement equivalent race-resistant operations. Mount manipulation remains
  outside this adapter's security boundary.
- Execute commands only in disposable containers/VMs with network policy,
  CPU/memory/process/time limits, no host credentials, and a minimal
  environment. Exact argv allowlists are necessary but not sufficient.
- Enforce browser navigation and redirects at the network layer, including
  DNS/IP checks to prevent loopback, link-local and private-network access.
- Bind approvals to the exact action payload, workspace, user/session and
  expiry; invalidate approvals when the payload changes.
- Record append-only audit events, bound request sizes before hashing/validation, and provide cancellation and human handoff.

Do not treat this Python module as a sandbox or connect it directly to an
untrusted model without the host enforcement described above.


## Implemented host approval ledger and audit journal

See [RUNTIME_GOVERNANCE.md](RUNTIME_GOVERNANCE.md). The host can issue a
one-time approval only after its own consent UI reports explicit confirmation.
A grant is bound to the complete action digest, workspace, session, policy and
an expiry of at most ten minutes. Consumption is atomic and one-time; a
successful consume returns the digest mapping expected by
`authorize_plan(..., approved_action_hashes=...)`.

The append-only JSONL journal records approval issue/denial/consumption events
with a SHA-256 hash chain, sequence numbers, previous hashes, fsync and
restricted file permissions. Verification detects edits, reordering and
truncation. This is tamper-evident, not tamper-proof: a privileged actor able
to rewrite the complete journal can recompute the chain. Production needs
host-owned directory protection and signed/remote checkpoint anchoring.

The approval ledger is not a user-facing consent UI and is not wired into a
live mutating tool executor. The audited dispatcher currently executes only
read-only inspection/search. No write, patch, command or browser tools have
been enabled. See [TOOL_RUNTIME.md](TOOL_RUNTIME.md) for the bounded request
contract and audit lifecycle.
