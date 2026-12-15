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
