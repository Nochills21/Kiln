# Final Summary — KILN x CONVIO SKILL DISCOVERY & INTEGRATION AUDIT

## Overview
This audit inspected the live Convio MCP server to discover, classify, and extract specialist building capabilities for Kiln integration. The result is a research pack at `kiln-convio-research/` that can be imported into Kiln to enable automatic skill discovery, selection, and orchestration. **Retrieval was partial: 8 of 4171 skills are on disk in full. Full completion is NOT claimed** — the MCP `find_skills` tool caps at 25 results per call with no pagination parameter, so 3537 skill IDs could not even be enumerated, and 626 discovered IDs were not retrieved (see Limitations).

## Totals (verified against files on disk)

| Metric | Value |
|---|---:|
| Total skills in Convio catalogue (per live `list_packs`) | 4171 |
| Total packs | 19 |
| Total publishers | 103 |
| MCP tools inspected (remote + device) | 25 |
| Discovered (skill IDs observed verbatim in this audit) | 634 unique IDs listed (0 duplicates across packs) |
| Inspected (`get_skill` body read in full) | 8 (all 8 saved on disk; anthropics/explore-data retrieved on retry after earlier HTTP 429) |
| Retrieved (full folders on disk) | 8 |
| Discovered but not retrieved | 626 |
| Undiscovered (MCP limit: 25/call, no pagination, no bulk export) | 3537 |
| Unretrieved (MCP-constrained) | 4163 |

Check: 8 retrieved on disk + 626 discovered but not retrieved + 3537 undiscovered = 4171 live total. The 634 discovered IDs are listed in `catalog/SKILL_INDEX.md` and embedded in `catalog/catalog.json` (same deduplicated set). The 8 retrieved IDs are part of that set and are stored as full folders under `skills/`. Earlier drafts with stale counts (for example a wrong unretrieved figure) are superseded by the files on disk; every number above matches `catalog/catalog.json`, `compatibility/IMPORT_MATRIX.json`, and both other reports.

## Classification breakdown (classified samples only — 8 skills)

| Classification | Count | % of 4171 |
|---|---:|---:|
| NATIVE_IMPORT | 6 | 0.14% |
| ADAPTER_REQUIRED | 1 | 0.02% |
| MCP_DEPENDENCY | 1 | 0.02% |
| REFERENCE_ONLY | 0 | 0% |
| INCOMPATIBLE | 0 | 0% |
| RESTRICTED | 0 | 0% |
| Unclassified (MCP-constrained) | 4163 | 99.83% |
| **Total** | **4171** | 100% |

Classified: `anthropics/seo-audit`, `anthropics/testing-strategy`, `anthropics/statistical-analysis`, `expo/expo-overview`, `anthropics/create-viz`, `anthropics/explore-data` (NATIVE_IMPORT); `mukul975/performing-api-inventory-and-discovery` (ADAPTER_REQUIRED — scripts); `browserbase/company-research` (MCP_DEPENDENCY — needs BROWSERBASE_API_KEY + browse CLI).

## Generated files

| Path | Description |
|---|---|
| `catalog/catalog.json` | Total counts, all 19 packs (sums to 4171), accounting block, and the 634 discovered IDs. |
| `catalog/SKILL_INDEX.md` | Every skill observed verbatim (634 unique IDs) + retrieved-skills table + accounting. |
| `mcp/MCP_TOOL_INVENTORY.md` | MCP tools + input schemas. |
| `mcp/MCP_SCHEMAS.json` | JSON Schemas for MCP tools. |
| `skills/[skill-slug]/` | 7 full skill folders (SKILL.md, supporting files, LICENSE.txt, skill.json). |
| `compatibility/IMPORT_MATRIX.json` / `.md` | Classification of the 8 retrieved skills + explicit unclassified remainder (626 discovered-not-retrieved + 3537 undiscovered). |
| `architecture/KILN_SKILL_SPEC.md` | Skill metadata surface. |
| `architecture/SKILL_SCHEMA.json` | JSON Schema for skill packages. |
| `architecture/AUTOMATIC_ORCHESTRATION.md` | 7-step orchestration pipeline. |
| `reports/DISCOVERY_REPORT.md` | Pack inventory, MCP limit, totals. |
| `reports/EXTRACTION_REPORT.md` | Per-skill retrieval + exact failures. |
| `reports/FINAL_SUMMARY.md` | This file. |

## Recommended integration order (based on classification evidence)
1. **NATIVE_IMPORT** — import verbatim (6 skills): anthropics/seo-audit, anthropics/testing-strategy, anthropics/statistical-analysis, expo/expo-overview, anthropics/create-viz, anthropics/explore-data.
2. **ADAPTER_REQUIRED** — wrap scripts (1 skill): mukul975/performing-api-inventory-and-discovery (read scripts/agent.py before any run; needs written authorization for scanning).
3. **MCP_DEPENDENCY** — provision credentials first (1 skill): browserbase/company-research needs BROWSERBASE_API_KEY + browse CLI.
4. **REFERENCE_ONLY / INCOMPATIBLE / RESTRICTED** — none observed among the 8 retrieved; do not infer counts for the unclassified 4163.

## Limitations
- **Partial retrieval.** 8 of 4171 skills (0.19%) are on disk; 634 IDs (15.2%) are discovered by name. The blocker is the MCP tool architecture: `find_skills` returns max 25 skills per call, has no `offset`/`cursor` parameter, and `list_packs(pack)` returns only ~20 top skills. There is no bulk-export endpoint. Full enumeration would need 167+ relevance-dependent calls with no coverage guarantee, and this audit's rate limit was hit (HTTP 429) on the first `anthropics/explore-data` download; a retry on 2026-12-15 succeeded.
- Skills requiring API keys (Browserbase, Google, NVIDIA, Firecrawl, etc.) were not executed and no credentials were exposed.
- All earlier inflated totals (e.g. invented class distributions for all 4171 skills) were removed; counts above match the files on disk.
- No Kiln source code was modified.

## Archive
`kiln-convio-research.zip` at the project root contains this directory tree, regenerated from disk after validation (entries use forward-slash paths and match the files on disk exactly).

## Next steps for the Kiln owner
1. Import the 8 retrieved skills under `skills/`; start with the 6 NATIVE_IMPORT skills.
2. For `browserbase/company-research`, set `BROWSERBASE_API_KEY` and install the browse CLI before use.
3. For `mukul975/performing-api-inventory-and-discovery`, review `scripts/agent.py` and obtain written authorization before scanning any target.
4. To complete the remaining 4163 skills (626 discovered but not retrieved + 3537 undiscovered), Convio must expose pagination or a bulk export on `find_skills`/`list_packs`; re-run this audit once available.
