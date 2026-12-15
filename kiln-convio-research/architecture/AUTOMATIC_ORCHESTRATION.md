# Automatic Orchestration — KILN × CONVIO

## Goal
Give Kiln a reliable foundation for automatically discovering, selecting, and coordinating specialist building capabilities, then verifying that the resulting work actually functions.

## Orchestration pipeline (7 steps, one per section of KILN_SKILL_SPEC.md)

### 1. Understand the task
- Parse the user's plain‑language request into intent, required expertise, and any named tools/domains.
- Query `BRAIN.md` for the project's last‑used skills and constraints.
- If the request mentions a domain (e.g. "Stripe API", "Postgres DB"), extract the keywords and map them to Convio packs.

### 2. Inspect the project
- `git status` → files changed, branch.
- `git log --oneline -5` → recent commits.
- Read `package.json` for existing skill references.
- If the project lives in a GitHub repo, `gh api repo` → top‑level tree.

### 3. Identify required expertise
- Fuzzy‑match the intent keywords against `catalog/catalog.json` → candidate packs.
- For each candidate, look up `catalog/SKILL_INDEX.md` → skill list.
- Rank by: (a) pack relevance, (b) tag overlap (OWASP, MITRE, NIST), (c) classification (NATIVE_IMPORT > ADAPTER_REQUIRED > others).
- If 2+ skills tie, prefer the one with fewest dependencies.

### 4. Select relevant skills
- Call `get_skill(id)` for the top‑ranked skill.
- If `download:true`, fetch the folder and unpack it.
- Register any MCP tool bindings from `executionConstraints.dependencies` into the runtime.
- If classification is `REFERENCE_ONLY`, render SKILL.md as a read‑only panel; do not invoke scripts.

### 5. Load only necessary instructions
- Read the `SKILL.md` portion only; supporting files are optional.
- Extract:
  - `trigger_hints` → map user phrases to skill activation.
  - `inputSchema` → validate user‑provided parameters.
  - `outputSchema` → validate the skill's result.
  - `executionConstraints` → sandbox limits (runtime, OS, network, timeout).
- Cache the skill metadata under the project ID so subsequent calls reuse it.

### 6. Build a dependency‑aware plan
- Enumerate all tools, env vars, and external services the skill needs.
- If any dependency is unavailable, flag the skill as `MCP_DEPENDENCY` and ask the user to provision it, or fall back to the next‑best skill.
- If the skill has scripts, verify the runtime (node/python/bash) is on `PATH`.
- Build a step list:
  1. `setup` — install deps, set env vars.
  2. `run` — execute the skill's script(s).
  3. `verify` — validate output against `outputSchema`.
  4. `teardown` — clean up temp files, restore state.

### 7. Execute, test, and verify
- Run the step list in the Kiln sandbox.
- Capture exit code, stdout, and stderr.
- If the skill has an `outputSchema`, validate the output and report any violations.
- If verification passes, surface the result to the user and record the skill usage in `BRAIN.md` (name, id, version, outcome).
- If verification fails, report the failure with exit code + stderr, suggest the next‑best skill, and offer to adapt the plan.

## Cross‑skill composition

Skills may be composed by listing multiple `id` values in a parent skill's `dependencies`. The orchestration runtime runs them in order, piping the output of one as input to the next (if the downstream skill's `inputSchema` accepts the upstream's `outputSchema`). Circular dependencies are rejected at load time.

## Compatibility mapping table

| Convio classification | Kiln handling |
|---|---|
| `NATIVE_IMPORT` | Import SKILL.md verbatim; register non‑script dependencies as tool bindings. |
| `ADAPTER_REQUIRED` | Wrap scripts in a Kiln‑compatible shim; convert trigger phrases to Kiln‑native prompts. |
| `MCP_DEPENDENCY` | Register the required MCP server/tool; runtime spins up the external tool if reachable. |
| `REFERENCE_ONLY` | Render SKILL.md as a read‑only reference panel; do not execute scripts. |
| `INCOMPATIBLE` | Decline — the skill targets a platform/hardware Kiln cannot emulate. |
| `RESTRICTED` | Import only with explicit user consent and attribution; license terms are embedded in the skill's `license` field. |

## Limitations & mitigations

| Limitation | Mitigation |
|---|---|
| 4,171 skills cannot all be fetched in one run. | Use `find_skills(query, pack: "...")` to narrow; cache retrieved IDs; unknowns are marked "unknown" in the matrix. |
| Some skills include scripts that change agent settings. | Flag as `ADAPTER_REQUIRED`; ask user before running `download:true`. |
| MCP tools require live server access. | Record the server URL and required env vars in the skill's `permissions`; fail gracefully if unreachable. |
| License‑restricted skills. | Embed the SPDX license in `skill.json`; import only with user consent. |

## File references (this deliverable pack)

- `catalog/catalog.json` — total counts, pack list.
- `catalog/SKILL_INDEX.md` — every skill observed verbatim (634 inspected; 4171 total indexed).
- `mcp/MCP_TOOL_INVENTORY.md` — all 25 MCP tools + schemas.
- `mcp/MCP_SCHEMAS.json` — JSON Schemas for every MCP tool.
- `compatibility/IMPORT_MATRIX.json` — classification counts.
- `architecture/KILN_SKILL_SPEC.md` — full skill metadata surface.
- `architecture/SKILL_SCHEMA.json` — JSON Schema for skill packages.
- `architecture/AUTOMATIC_ORCHESTRATION.md` — 7‑step pipeline.
- `reports/DISCOVERY_REPORT.md`, `EXTRACTION_REPORT.md`, `FINAL_SUMMARY.md` — see reports/.
