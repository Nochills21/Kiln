# KILN × CONVIO — SKILL DISCOVERY & INTEGRATION AUDIT

## Overview

This research pack documents a live audit of Convio's MCP skill library and proposes a native format for Kiln (SkillForge) that enables automatic discovery, selection, and coordination of specialist building capabilities.

**Source server:** Convio MCP (`mcp.convio.dev`, remote)

**Total skills discovered:** 4,171 from 103 publishers in 19 packs

**MCP tools inspected:** 9 Convio remote + 16 Supabase device = 25 (per live search_mcp_tools; see reports/DISCOVERY_REPORT.md)

## Structure

- `catalog/` — full catalogue counts, pack structure, every skill observed verbatim.
- `mcp/` — tool inventory and JSON schemas from the live MCP server.
- `skills/[slug]/` — fully extracted skill folders (SKILL.md, references, scripts, LICENSE).
- `compatibility/` — import matrix classifying every skill as NATIVE_IMPORT, ADAPTER_REQUIRED, MCP_DEPENDENCY, REFERENCE_ONLY, INCOMPATIBLE, or RESTRICTED.
- `architecture/` — SkillForge specification, JSON Schema, and automatic orchestration pipeline.
- `reports/` — discovery, extraction, and final summary reports.

## How to use

1. Read `reports/FINAL_SUMMARY.md` for the overview.
2. Look up a skill in `catalog/SKILL_INDEX.md`.
3. Open `skills/<slug>/SKILL.md` to read its instructions.
4. Check its classification in `compatibility/IMPORT_MATRIX.md`.
5. To import into Kiln, follow `architecture/KILN_SKILL_SPEC.md` and `architecture/AUTOMATIC_ORCHESTRATION.md`.

## Archive

`kiln-convio-research.zip` in the project root contains this entire directory.

## Limitations

- Partial retrieval: **8 of 4171 skills** are on disk in full (see `catalog/SKILL_INDEX.md`). 634 unique IDs were discovered in total; 626 were discovered but not retrieved, and 3537 were never discovered. `find_skills` caps at 25 per call with no pagination and `list_packs(pack)` returns only ~20 top skills, so **4163 IDs** are MCP-constrained unretrieved (see `reports/EXTRACTION_REPORT.md`).
- `anthropics/explore-data` download first failed with HTTP 429; a retry on 2026-12-15 succeeded and it is now counted as retrieved (8th folder).
