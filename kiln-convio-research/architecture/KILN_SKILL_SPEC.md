# Kiln SkillSpec — Architecture

## 1. Package contract

A skill is a directory containing:
- `skill.json`: identity, provenance, compatibility, dependency and permission metadata.
- `SKILL.md`: human-readable specialist instructions.
- Optional references, examples, templates, and scripts. Optional files are data until a separately approved adapter handles them.

The machine-readable source of truth is `SKILL_SCHEMA.json` in this directory. Do not duplicate or hand-maintain a second JSON Schema in this document.

Important manifest fields:

| Field | Meaning |
|---|---|
| `id` | Stable publisher/skill identifier |
| `version` | Semantic version |
| `license` | Original licence identifier |
| `author` | Publisher/author attribution |
| `compatiblePacks` | Skill categories/packs |
| `trigger_hints` | Phrases useful for selection |
| `tags` | Search and ranking metadata |
| `skillDependencies` | Other Kiln skill IDs that must be resolved first |
| `dependencies` | External tool/MCP bindings; metadata only until an adapter exists |
| `permissions` | Declared credentials, approvals, or capabilities; declarations do not grant access |
| `executionConstraints` | Intended runtimes, operating systems, network requirement, and timeout |
| `inputSchema` / `outputSchema` | Optional task contract for a future adapter |

Skill prerequisites and tool dependencies are deliberately separate. A skill depending on another skill creates an ordering constraint; a tool dependency describes an external capability and must not be interpreted as a skill ID.

## 2. Current runtime

The current implementation lives in `agent/skills/registry.mjs` and is called by `agent/orchestrator.mjs`.

Its phases are:

1. **Discover locally** — scan the bundled skill directory, not the target project.
2. **Validate** — check manifest fields, version, dependency declarations, package paths, file sizes, and compatibility classification.
3. **Rank** — compare the brief/perception with IDs, descriptions, packs, tags, and trigger hints.
4. **Choose** — apply the configured skill-count limit and include the testing-strategy baseline when available.
5. **Compose** — recursively resolve `skillDependencies`, reject missing/non-native dependencies and cycles, then order prerequisites before dependents.
6. **Load** — include only the selected `SKILL.md` guidance within a bounded context budget.
7. **Report** — emit `skills-selected` and expose selection/workflow metadata on the run.

The selected references are passed to planner, builder, and debugger through the existing model adapter prompt packer. The existing model-call budget, execution loop, BuildDAG, checkpointing, circuit breaker, and verifier remain in control.

## 3. Dependency composition

A workflow is a dependency-aware ordered set of references, not a claim that skill code was executed.

For each selected skill:
- Resolve all `skillDependencies` recursively.
- Require each dependency to exist in the local library and be classified `NATIVE_IMPORT`.
- Detect cycles.
- Block the dependent skill if any prerequisite is unavailable or incompatible.
- Preserve a stable order among independent skills. The current safety ceilings are 16 composed nodes and 16 dependency levels; the selector defaults to three direct matches.

The runtime does not currently pipe outputs between skills. A future workflow executor must define compatible input/output contracts and validate them before any handoff.

## 4. Trust and execution model

Skill content is third-party input. Instructions can guide model reasoning but cannot override system policy, the user's request, repository rules, or security controls.

The current runtime:
- Never runs scripts included in a skill.
- Never installs dependencies.
- Never reads credentials or provisions permissions from skill metadata.
- Never calls MCP tools declared by a skill.
- Never treats an instruction in a skill as authorization for a side effect.

A child process is not a sufficient sandbox. Before enabling execution, Kiln needs an OS-enforced isolation boundary, deny-by-default network access, explicit read/write mounts, resource and time ceilings, process-tree termination, credential brokering, user approval for side effects, and an auditable input/output record.

## 5. Compatibility handling

| Classification | Current handling |
|---|---|
| `NATIVE_IMPORT` | Eligible for local instruction loading after manifest validation |
| `ADAPTER_REQUIRED` | Not selected by default; needs a reviewed adapter |
| `MCP_DEPENDENCY` | Not selected by default; requires a separately approved MCP integration |
| `REFERENCE_ONLY` | Not selected as an executable capability; could later be exposed as read-only material |
| `INCOMPATIBLE` | Excluded |
| `RESTRICTED` | Excluded unless licence/permission scope is resolved and re-reviewed |

The Convio compatibility matrix is partial. Only eight skills have full retrieved content and classification evidence; the remaining catalogue entries must not be treated as compatible by assumption.

## 6. Future adapter contract

A future adapter should declare:
- A stable adapter ID and version.
- The exact skill IDs and hashes it supports.
- Required capabilities and least-privilege grants.
- Allowed runtimes, mounts, environment variables, network destinations, and timeout.
- Input/output JSON Schemas.
- Setup, execute, verify, and teardown handlers.
- Cancellation and cleanup behaviour.
- Human approval points for destructive, external, or cost-incurring actions.

Adapters must fail closed when requirements are absent. A skill's own text cannot grant these permissions.

## 7. Evaluation

Before increasing automatic usage, test the selector against a frozen set of build briefs with expected skills and forbidden distractors. Track:
- Precision@k and recall@k.
- False activation rate.
- Missing prerequisite detection.
- Cycle detection.
- Prompt-context size.
- Stability across repeated runs.
- Build regression rate with SkillForge enabled vs disabled.

Do not optimize only for the number of skills loaded. The objective is to provide the smallest useful set of specialist guidance for a task without increasing regressions.
