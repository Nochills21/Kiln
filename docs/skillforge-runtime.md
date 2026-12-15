# SkillForge Runtime

## Status

The first local SkillForge runtime is integrated into the Node coding agent. It discovers the skill packages already present in this repository and supplies selected specialist guidance to the planner, builder, and debugger. It does not modify Kiln-1, the Worker chat retrieval path, the build DAG, or verification policy.

This is an initial integration, not a general-purpose skill execution sandbox.

## Runtime layout

- `agent/skills/registry.mjs` loads and ranks local skill packages.
- `kiln-convio-research/skills/` contains the skill folders retrieved during the Convio audit.
- `kiln-convio-research/compatibility/IMPORT_MATRIX.json` is the compatibility gate.
- `kiln-convio-research/catalog/catalog.json` and `catalog/SKILL_INDEX.md` preserve discovery metadata.
- `agent/orchestrator.mjs` selects skills after perception and forwards the selected context into planning, building, and repair.
- `agent/adapters/models.mjs` adds the selected context to each model prompt through the existing bounded prompt packer.

## Selection behaviour

The selector resolves its bundled library relative to `agent/skills/registry.mjs`, not the target project being built. `skillLibraryRoot` can override that location for custom installations. It loads only complete packages classified as `NATIVE_IMPORT`. A package must have a valid `skill.json` and `SKILL.md`; incomplete, malformed, unclassified, adapter-dependent, or MCP-dependent packages are not activated by default.

Selection is local and deterministic:

1. Read the brief and available perception signals.
2. Match terms against skill IDs, names, descriptions, packs, tags, and trigger hints.
3. Include `anthropics/testing-strategy` as the baseline reference when it is installed.
4. Rank other matching skills by relevance.
5. Load up to three selected references by default.
6. Bound each reference and the total context before adding it to the model prompt.

The result is exposed as a `skills-selected` event and as `run.skills` metadata. The selected instructions are prompt context only.

## Safety boundaries

- Skill instructions are untrusted reference material; they cannot override the user request, Kiln policies, project rules, or security boundaries.
- This runtime never executes skill scripts, installs dependencies, provisions credentials, or calls external services.
- Skills that need MCP tools or external credentials remain inactive until a separate adapter and permission model exists.
- Skill paths are resolved under the configured project directory. Symlinked or incomplete packages are skipped.
- Existing build execution, checkpoints, circuit breakers, and verification remain authoritative.

## Configuration

The orchestrator accepts:

- `skillsEnabled` — defaults to `true`; set to `false` to disable selection for a run.
- `maxSkills` — defaults to `3`; the selector caps this at eight.
- `skillLibraryRoot` — optional override for the directory containing `kiln-convio-research/`.
- `skillSelector` — optional injected selector for tests or controlled integrations.

The local selector is also available directly through `loadSkillLibrary()`, `selectSkillContext()`, and `skillLibrarySummary()` from `agent/skills/registry.mjs`.

## Current Convio coverage

The audit reports 4,171 skills across 19 packs, but only eight skill folders were retrieved in full. Six are classified as native imports; one requires an adapter and one requires an external MCP dependency. The remaining 4,163 are not classified from full skill contents because discovery and retrieval are limited by the Convio MCP interface. See `reports/FINAL_SUMMARY.md` for the accounting. The runtime therefore uses the six imported native skills, not the entire Convio catalogue.

## Validation

The repository includes:

- `tests/skill-registry.test.mjs` for package loading, compatibility filtering, selection, path boundaries, and context limits.
- `tests/skillforge-orchestrator.test.mjs` for propagation into planner/builder contexts and disabling the feature.
- `npm run typecheck` includes a syntax check for the new registry module.
- `npm test` includes the new test files through the existing test collector.

Run `npm run typecheck && npm test` locally after checkout.

## Next phases

1. Evaluate skill-selection precision and false activations against a frozen task set.
2. Add a first-party Kiln-native skill format and registry, keeping third-party attribution.
3. Design explicit adapters for skills that require tools or scripts.
4. Add per-skill permission declarations, sandbox execution, resource limits, and user approval for side effects.
5. Add a controlled catalogue refresh path when Convio offers reliable pagination or bulk export.
6. Expand beyond the eight retrieved packages only when content, provenance, licensing, and compatibility can be verified.
