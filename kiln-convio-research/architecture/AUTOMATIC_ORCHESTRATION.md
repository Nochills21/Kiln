# Automatic Orchestration — KILN SkillForge

## Goal

Use the smallest useful set of approved specialist skill references for a build task, resolve their prerequisites safely, and let Kiln's existing coding agent perform the work under its normal verification controls.

## Current implemented flow

### 1. Understand
The coding agent runs its existing perception stage and derives task intent, scope, risk, complexity, and UI signals.

### 2. Discover locally
`agent/skills/registry.mjs` scans Kiln's bundled `kiln-convio-research/skills/` directory. It does not make a live Convio request or depend on the target repository containing Kiln's skills.

### 3. Validate
Each package must have a valid `skill.json` and `SKILL.md`, valid semantic version and dependency declarations, a unique ID, safe in-root paths, and a `NATIVE_IMPORT` classification in the compatibility matrix.

### 4. Select
The selector compares the user's brief and perception signals with skill identity, purpose, pack, tags, and trigger hints. The testing-strategy reference is included as a baseline when installed. Other skills require a relevance match. The number selected is bounded.

### 5. Compose
The registry resolves `skillDependencies` recursively and orders prerequisites before dependents. Missing, non-native, or cyclic prerequisites block the affected skill rather than silently producing an incomplete workflow. Independent skills retain stable ordering.

### 6. Load
Only the selected `SKILL.md` instructions are loaded, within a per-skill and total context budget. The prompt states that skill content is untrusted reference material and cannot override Kiln policy or authorize tool use.

### 7. Execute the build with existing Kiln controls
Selected guidance is made available to the planner, builder, and debugger. The normal coding-agent flow remains responsible for planning, editing, checkpoints, BuildDAG, static checks, acceptance checks, Playwright QA, circuit breaking, and final reporting.

SkillForge itself does not execute skill scripts, install packages, provision secrets, or invoke MCP tools.

## Dependency model

Two different dependency fields are used:

| Field | Meaning | Current behaviour |
|---|---|---|
| `skillDependencies` | Other Kiln skill IDs | Resolved locally and ordered |
| `dependencies` | External MCP/tool bindings | Recorded as metadata; not invoked |

This prevents an MCP tool binding from being mistaken for another skill. Future adapters must declare exact tool schemas and capability requirements before any call is enabled.

## Safety contract

- Third-party skill text is untrusted input.
- No script execution occurs in the current runtime.
- No skill can grant itself credentials, filesystem access, network access, or permission to make external changes.
- Missing dependencies fail closed.
- The compatibility matrix is partial; unknown skills are not eligible by assumption.
- The existing verification pipeline remains authoritative.

A future script executor must use OS-enforced isolation, not just a child process. It needs deny-by-default networking, explicit filesystem mounts, bounded CPU/memory/time, reliable process-tree cancellation, credential brokering, approval for side effects, and tamper-evident logs.

## Runtime outputs

The `skills-selected` event and `run.skills` report:
- Available skill count.
- Direct matches.
- Skills actually included in prompt context.
- Dependency-first workflow steps.
- Steps omitted because of context limits.
- Blocked dependencies and warnings.

A workflow step is a selected guidance source, not a completed action or a claim that a skill script ran.

## Current coverage

The Convio audit reports 4,171 skills across 19 packs. Eight skill folders were retrieved in full; six have native-import classification, one requires an adapter, and one requires an external MCP dependency. The other 4,163 are unclassified due to discovery/retrieval limitations. Only the six native imports are eligible for the current default runtime.

See:
- `catalog/catalog.json`
- `catalog/SKILL_INDEX.md`
- `compatibility/IMPORT_MATRIX.json`
- `reports/FINAL_SUMMARY.md`
- `architecture/KILN_SKILL_SPEC.md`

## Evaluation and next phases

1. Build a frozen benchmark of build briefs, expected skills, and distractors.
2. Measure selection precision@k, recall@k, false activations, and context use.
3. Add a first-party Kiln-native skill authoring format with provenance and licence inheritance.
4. Implement read-only MCP adapters with exact allowlists and schema validation.
5. Design an OS-isolated script executor before allowing any skill code to run.
6. Add explicit capability grants, approval gates, resource limits, output validation, cancellation, and audit logs.
7. Expand the catalogue only when skills can be discovered, retrieved, licensed, and validated accurately.
