# Kiln SkillForge — Foundation

## Scope

The first implementation is a local, non-executing skill registry for the Node coding agent. It deliberately separates discovery from instruction loading and never imports or runs skill-provided code.

## Local format

```
.kiln/
  skills/
    frontend-design/
      skill.json
      SKILL.md
```

`skill.json` requires:
- `id`: lowercase slug matching the directory.
- `name`: human-readable name.
- `description`: concise purpose.

Optional fields include `version`, `publisher`, `license`, `tags`, `capabilities`, and `dependencies` (skill IDs).

## API

`createSkillRegistry({ root, directory, maxSkills, maxInstructions })` exposes:
- `list()`: validated metadata only.
- `search(query, options)`: deterministic lexical ranking.
- `load(id)`: explicit bounded instruction read.
- `select(query, options)`: ranked, dependency-aware, context-budgeted instruction loading.

## Dependency resolution

`resolveSkillDependencies({ skills, roots, maxSkills })` validates required skill references and returns deterministic dependency-first order. Missing dependencies, invalid IDs, cycles, and dependency-count limits reject the affected root. Selection returns a root only when its full required instruction closure fits the context budget; partial dependency chains are not passed to the models.

The registry rejects malformed IDs, directory escapes, unsafe symlink targets, invalid metadata, and oversized instruction files. Missing or invalid skills are excluded rather than crashing discovery. Skills are returned with `executable: false`; execution permissions and tool adapters are a later phase.

## Safety boundary

Skill text is untrusted input. It must be treated as guidance, not as authority to override user intent, repository policy, tool permissions, or verification. This foundation does not execute scripts, install dependencies, invoke MCP tools, or fetch remote content. Skill dependencies are metadata references only; they do not authorize code execution.


## Capability policy (phase 3 foundation)

Skills may declare exact capability names in the optional `permissions` array, for example `["workspace.read"]`. Supported names currently include `workspace.read`, `workspace.write`, `terminal.run`, `package.install`, `network.request`, `browser.control`, and `mcp.invoke`. Unknown names are denied. Wildcards are rejected.

The host may pass explicit `skillPermissionGrants` and `skillPermissionDenials` to the orchestrator. Permissions are default-deny, exact-match only, and an explicit host denial wins over a grant. A skill cannot grant itself access, dependencies do not inherit grants, and no grant overrides user intent or host/tool policy.

The orchestrator creates an immutable execution-context descriptor and includes its decision in trace/event data and model context. This descriptor is **not an executor**: `canExecute` remains false, no invocation function is exposed, and no skill scripts, terminal commands, network requests, browser actions, package installs, or MCP calls run. Real capability brokers, isolation, timeouts, and output validation remain future work; this phase does not claim OS-level sandboxing.


## Host capability broker (phase 4 foundation)

Trusted host code may create a `createSkillCapabilityBroker({ handlers, authorize, onAudit })` instance and pass it to `createOrchestrator` as `skillCapabilityBroker`. Each selected skill receives a scoped broker facade in the adapter context; model prompt construction deliberately does not serialize or expose that facade to skill instructions.

A call requires all of the following: the skill's immutable permission context includes the exact capability, a trusted host handler is registered for that capability, and the host's per-invocation `authorize` callback returns `true`. Approval defaults to denial. Inputs and outputs are JSON-object-only and size-bounded; invocations have an abort signal and timeout; requested, denied, completed, and failed outcomes can be audited.

This is an application-level capability gate, not an OS sandbox. A registered host handler is trusted code and must independently enforce filesystem roots, command allowlists, network destinations, and other resource boundaries. Do not register a general-purpose shell, unrestricted filesystem, or unrestricted network handler. No default handlers are registered by Kiln.


## Workspace adapters (phase 5 foundation)

`createWorkspaceCapabilityHandlers({ root, maxReadBytes, maxWriteBytes, maxListEntries })` provides two explicit host-owned handlers: `workspace.read` (read a UTF-8 file or list a directory) and `workspace.write` (create or atomically replace a regular file). The handlers are returned to the caller and are **not** registered automatically. To expose them, trusted host code must explicitly pass them into the capability broker, grant the exact permission, and approve each invocation.

Paths are relative to a configured, existing workspace root. Absolute paths, traversal segments, backslashes, symbolic links, non-regular file reads/writes, missing write parents, and oversized payloads are rejected. Reads use a no-follow file open where supported; writes use a unique same-directory temporary file and rename. List results omit symbolic links and special files. Operations honor broker abort signals and enforce byte/entry limits.

These checks reduce accidental and straightforward path escapes, but Node's path-based filesystem APIs cannot eliminate every time-of-check/time-of-use race against a concurrently hostile process. This adapter is not an OS sandbox and must not be treated as one. Run the agent with OS-level least privilege and isolate untrusted workloads separately where required. No shell, network, package-install, browser, or MCP handlers are provided.


## Controlled command adapter (phase 6 foundation)

`createCommandCapabilityHandlers({ root, commands, maxRunMs, maxOutputBytes, killGraceMs })` returns an explicit `terminal.run` host handler. The trusted host supplies a named command registry; every entry requires an absolute executable path. A command accepts no arguments by default. Dynamic arguments require a host-authored `validateArgs` function that returns the exact validated string array. Arguments are passed directly to `spawn` with `shell: false`; there is no shell-string API, command lookup by user-provided executable name, or user-controlled working directory.

Every process runs from one canonical, fixed workspace root. The environment is empty by default; each command may inherit only named variables in its host-defined `envAllowlist`. The adapter enforces a wall-clock timeout, sends termination signals, caps combined stdout/stderr bytes, and accepts the broker's abort signal. The handler returns structured process metadata, not an interactive terminal session.

The adapter is returned to trusted host code and is not registered automatically. The host must explicitly register it with the broker, grant `terminal.run`, and approve each invocation. Register only reviewed executables and strict argument validators. This is not an OS sandbox: a registered program can still access files, network, and other resources available to the Kiln process. Use OS-level least privilege and a separate sandbox/container for genuinely untrusted code. No shell, package manager, network, browser, or MCP command is registered by default.


## Restricted network adapter (phase 7 foundation)

`createNetworkCapabilityHandlers({ allowedHosts, allowedPorts, maxResponseBytes, maxRunMs })` returns one explicit `network.request` handler. It is read-only: only `GET` and `HEAD` over HTTPS are accepted. Hosts must be explicitly listed as exact lowercase hostnames; wildcards and implicit subdomain matching are not supported. Ports default to 443. Caller-supplied headers, request bodies, proxy settings, and arbitrary protocols are not exposed.

Before connecting, the adapter resolves the allowlisted hostname, rejects the request if any DNS answer is not a public address, and pins one validated address into that connection's custom DNS lookup callback while retaining the original hostname for TLS certificate/SNI validation. IP literals are checked too. Redirects are returned as response metadata and are never followed, so each subsequent destination requires its own separately allowlisted request. Response bytes and total request time are bounded; only a small safe response shape is returned.

The handler is returned to trusted host code and is not registered automatically. The host must explicitly register it with the capability broker, grant the exact `network.request` permission, and approve every invocation. This is a constrained outbound fetch primitive, not a browser, general-purpose HTTP client, or internet proxy.

DNS pinning and address filtering reduce SSRF and DNS-rebinding risk, but they do not replace network-layer egress policy, a hardened runtime, or OS/container isolation. Deployments should additionally restrict outbound traffic to the intended destinations. The adapter's injectable resolver/request functions are host-level dependency seams for deterministic testing; they must never be sourced from skill input or untrusted configuration.


## Persistent security ledger and revocation (phase 8 foundation)

`createSkillSecurityStore({ root, file, maxAuditEntries })` provides a local persistent ledger, defaulting to `.kiln/security/state.json`. The store persists exact per-skill capability grants and a bounded, newest-first audit history. State writes are serialized within the store instance and use a same-directory temporary file, file sync, and atomic rename. The directory chain rejects symlinks, the state file must be a regular file, and existing state is loaded fail-closed rather than silently reset when malformed. The state file is written with owner-only permissions where supported.

The host passes the store to `createSkillCapabilityBroker({ securityStore })`. With a store configured, persisted grants are authoritative for each skill; a skill must still have declared the capability in its metadata. The broker exposes the current persisted grants to the orchestrator so its permission guidance reflects the same ledger; invocation checks always consult the live store again. Use `broker.grant(skillId, capability, { actor })` and `broker.revoke(skillId, capability, { actor, reason })` for host-side permission management. `listPermissions()` and `listAudit(filters)` expose read-only snapshots for an administration surface. Without a security store, the broker retains the earlier in-memory permission-snapshot behavior.

The broker records requested, denied, completed, and failed invocation events, including request IDs, timestamps, duration where available, and the approving actor when the host authorization callback returns `{ approved: true, actor }`. Returning literal `true` remains supported. Grant and revoke operations are also recorded. Audit retention is bounded (5,000 entries by default) to prevent unbounded local growth.

Revoking through `broker.revoke()` first persists the removal and then aborts matching in-flight handler signals; pending invocations reject promptly. Handlers must honor their AbortSignal to stop underlying work. An already-completed external side effect cannot be rolled back, and a handler that ignores cancellation may continue running. This is immediate application-level revocation, not transactional rollback or a tamper-proof audit system. Protect the host account and workspace, back up the ledger if required, and use OS-level access controls for stronger integrity.


Example host wiring:

```js
import { createSkillSecurityStore } from '../agent/skills/security-store.mjs';
import { createSkillCapabilityBroker } from '../agent/skills/capability-broker.mjs';

const securityStore = createSkillSecurityStore({ root: process.cwd() });
const skillCapabilityBroker = createSkillCapabilityBroker({
  handlers: reviewedHostHandlers,
  securityStore,
  authorize: async ({ skillId, capability }) =>
    hostApprovalService.approve({ skillId, capability }),
});

// Explicit administrator action; do not derive grants from skill instructions.
await skillCapabilityBroker.grant('reviewed-skill', 'workspace.read', {
  actor: 'administrator',
});

const kiln = createOrchestrator({
  planner, builder, debugger: debuggerAgent, verify,
  root: process.cwd(),
  skillCapabilityBroker,
});

// Later, revoke and abort matching in-flight work.
await skillCapabilityBroker.revoke('reviewed-skill', 'workspace.read', {
  actor: 'administrator',
  reason: 'access no longer required',
});
```

The host approval service should return literal `true` or `{ approved: true, actor: '...' }` only after its own explicit approval step. The broker does not infer approval from a skill's request or from a persisted grant.
