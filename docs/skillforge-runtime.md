# SkillForge Runtime

## Status

The local SkillForge control plane is integrated into Kiln's Node coding agent. It discovers approved local skill packages, ranks them against the current build request, resolves declared skill prerequisites, and supplies bounded specialist guidance to the planner, builder, and debugger.

This is not a general-purpose script execution sandbox and does not alter Kiln-1, Worker chat retrieval, BuildDAG execution, or the existing verification policy.

## Runtime components

- `agent/skills/registry.mjs` validates, loads, ranks, and composes local skill packages.
- `kiln-convio-research/skills/` contains the eight skill folders retrieved during the Convio audit.
- `kiln-convio-research/compatibility/IMPORT_MATRIX.json` is the import eligibility gate.
- `kiln-convio-research/architecture/SKILL_SCHEMA.json` is the manifest schema source of truth.
- `agent/orchestrator.mjs` selects skills after perception and exposes the selection as a trace event and `run.skills`.
- `agent/adapters/models.mjs` adds selected guidance to the existing bounded prompt packer.

## Discovery and validation

The bundled library is resolved relative to `agent/skills/registry.mjs`, not the project currently being built. The orchestrator's optional `skillLibraryRoot` setting supports custom installations.

A package is eligible only when:
- Its `skill.json` is valid and has a semantic version, identity, license, and at least one compatible pack.
- Its `SKILL.md` exists, is a regular file, resolves inside its package, and is within the file-size limit.
- Its ID is unique in the local library.
- The compatibility matrix classifies it as `NATIVE_IMPORT` (unless a caller explicitly uses the low-level loader's inspection-only `allowUnclassified` option).

Malformed, oversized, incomplete, duplicate, unclassified, adapter-dependent, and MCP-dependent packages are not activated by default.

The manifest separates two dependency types:
- `skillDependencies`: other Kiln skill IDs that must be available and imported first.
- `dependencies`: external MCP/tool bindings. These are metadata only in this runtime and are never invoked.

## Selection and composition

Selection is local and deterministic:

1. Read the brief and available perception signals.
2. Match against skill IDs, names, descriptions, packs, tags, and trigger hints.
3. Include `anthropics/testing-strategy` as a baseline reference when installed.
4. Rank other matching skills by relevance, subject to the configured skill count.
5. Resolve declared `skillDependencies` recursively.
6. Order compatible skills dependency-first.
7. Block missing, non-native, or cyclic prerequisites instead of pretending the workflow is complete.
8. Load only the selected instructions that fit the total prompt-context budget. Full skill documents are included whole or omitted with an explicit reason; instructions are never silently truncated.
9. Resolve at most 16 skill nodes and 16 dependency levels in one workflow.

The workflow is a plan for how specialist guidance should be considered. It does not pipe executable outputs between skills or run their scripts. The current defaults are three selected roots, up to 16 composed nodes, a dependency depth of 16, an 18,000-character total context budget, and a 14,000-character per-skill limit.

The selection is exposed as a `skills-selected` event and `run.skills` metadata, including matched skills, selected skills, ordered workflow steps, omitted steps, and blocked dependencies.

## Safety boundaries

- Skill instructions are untrusted reference material; they cannot override the user request, Kiln policy, project rules, or security boundaries.
- The runtime never executes skill scripts, installs dependencies, provisions credentials, or calls external services.
- External MCP/tool dependencies remain inactive until a separately reviewed adapter and permission model exist.
- Skill files are treated as data, not executable code.
- Skill paths are resolved under the configured library root; symlink escapes, malformed packages, and duplicate IDs are skipped.
- Existing build execution, checkpoints, circuit breakers, and verification remain authoritative.

A future executor must provide an actual OS-level isolation boundary, explicit capability grants, resource limits, auditable inputs/outputs, and user approval for side effects. A child process alone is not a security sandbox.

## Configuration

The orchestrator accepts:
- `skillsEnabled` — defaults to `true`; set to `false` to disable selection for a run.
- `maxSkills` — defaults to `3`; capped at eight.
- `skillLibraryRoot` — optional override for the directory containing `kiln-convio-research/`.
- `skillSelector` — optional injected selector for tests or controlled integrations.

The module exports `validateSkillManifest()`, `loadSkillLibrary()`, `composeSkillWorkflow()`, `selectSkillContext()`, and `skillLibrarySummary()`.

The operator CLI is available through `npm run skills -- <command>`:
- `npm run skills -- list` — list approved native imports.
- `npm run skills -- validate` — inspect all local packages and report compatibility counts.
- `npm run skills -- select "Build an Expo mobile app"` — preview selection and dependency order for a brief.

The CLI is read-only. It does not execute scripts, install packages, or invoke MCP tools.

## Current Convio coverage

The audit reports 4,171 skills across 19 packs, but only eight skill folders were retrieved in full. Six are classified as native imports; one requires an adapter and one requires an external MCP dependency. The remaining 4,163 are not classified from full skill contents because discovery and retrieval are limited by the Convio MCP interface. See `reports/FINAL_SUMMARY.md`. The runtime uses the six imported native skills, not the whole Convio catalogue.

## Validation

The repository includes:
- `tests/skill-registry.test.mjs` for manifest validation, package loading, compatibility filtering, selection, path boundaries, prompt limits, duplicate protection, and dependency composition.
- `tests/skill-selection-benchmark.test.mjs` for specialist routing across charting, SEO, dataset profiling, statistical analysis, Expo, and a generic maintenance distractor.
- `tests/skillforge-orchestrator.test.mjs` for propagation into planner/builder contexts, external workspaces, and the disable switch.
- `npm run typecheck` includes a syntax check for the registry module.
- `npm test` includes the SkillForge tests through the existing test collector.

Run `npm run typecheck && npm test` locally after checkout.

## Next phases

1. Evaluate selection precision and false activations on a fixed task benchmark.
2. Add a Kiln-native skill authoring format and registry without losing source attribution.
3. Design adapters for MCP-dependent capabilities, beginning with read-only integrations.
4. Design an OS-isolated executor before allowing any skill script to run.
5. Add explicit capability grants, per-skill approvals, output validation, resource ceilings, and audit logs.
6. Expand beyond the retrieved packages only when content, provenance, licensing, and compatibility can be verified.
