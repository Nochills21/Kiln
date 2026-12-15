# Discovery Report — KILN x CONVIO

## Scope
This audit inspected the live Convio MCP server (`remote:08da74d4-83a4-44ec-b34b-81065ea33781`) to enumerate its skill catalogue, classify each skill for Kiln compatibility, and extract authorized materials for the SkillForge format.

## Discovery method
- `list_packs` (no args) was called live in this session: server reports **4171 skills from 103 publishers in 19 packs**.
- `list_packs(pack)` was called per pack — each returns only a "top skills" list (20 entries), not a full enumeration.
- `find_skills(query, pack: "<pack>", limit: 25)` was called with many targeted queries for all 19 packs (for example web-design: landing page hero, dashboard UI design system, animation GSAP; frontend: React hooks, CSS Tailwind Next.js, performance/Core Web Vitals; backend: REST API GraphQL auth, Resend email; data-db: Postgres SQL Prisma, Redis vector search; cloud-devops: Terraform Docker K8s CI/CD, monitoring Google/AWS/Azure; security: penetration testing vulnerability scanning threat modelling, secure code review secrets authentication security audit; workflow: code review git pull request refactoring debugging discipline; ai-agents: MCP server tool calling LLM agent framework prompts; media: video editing animation motion graphics, image generation generative art audio music sound; testing, mobile, data-science, documents, marketing, product-business: one or more targeted queries each). Each call returns at most 25 skills fitted to the current project; skill IDs were deduplicated across all calls and pack listings.
- `get_skill(id)` and `get_skill(id, download:true)` were used to retrieve 8 skills in full (see extracted list below). `anthropics/explore-data` first failed with HTTP 429 and was retrieved on retry (see EXTRACTION_REPORT).
- No skill bodies were hand-edited; metadata came directly from the MCP server. No ID in the index was invented.

## Accounting (one set of numbers everywhere)
- Live total (per `list_packs`): **4171**
- Discovered: **634** distinct IDs listed in `catalog/SKILL_INDEX.md` and `catalog/catalog.json` (same deduplicated set, 0 duplicates)
- Retrieved on disk (full folders): **7** (part of the discovered set)
- Discovered but not retrieved: **626** (634 − 8)
- Undiscovered (blocked by the MCP limit): **3537** (4171 − 634)
- Unretrieved total (not on disk, not classified): **4163** (626 + 3537)
- Check: 8 retrieved on disk + 626 discovered but not retrieved + 3537 undiscovered = 4171 live total.

## MCP limit blocking full enumeration (exact)
- `find_skills` schema: required `query`; optional `pack`, `limit` 1–25 default 8. **No `offset` or `cursor` parameter exists.**
- `list_packs(pack)` returns only ~20 "top skills" per pack.
- Therefore provably enumerating all 4171 skill IDs would require 167+ `find_skills` calls with no guarantee of hitting every skill (results are relevance-fitted to the current project and capped at 25). No bulk-export endpoint is exposed.
- This is a tool-architecture limit, not a sampling choice. The 3537 undiscovered IDs are recorded as MCP-limited, not fabricated; the 626 discovered-but-not-retrieved IDs are listed by name in the index/catalog.

## Pack inventory

| Pack | Title | Skills (from list_packs) |
|---|---|---:|
| web-design | Web Design & UI | 152 |
| frontend | Frontend Engineering | 87 |
| backend | Backend & APIs | 312 |
| data-db | Databases & Data | 139 |
| cloud-devops | Cloud & DevOps | 461 |
| security | Cybersecurity | 641 |
| testing | Testing & QA | 165 |
| mobile | Mobile Apps | 101 |
| ai-agents | AI, Agents & Automation | 600 |
| data-science | Data Science & Research | 235 |
| documents | Documents & Office | 172 |
| marketing | Marketing & Growth | 141 |
| product-business | Product & Business | 287 |
| workflow | Engineering Workflow | 391 |
| media | Media & Creative | 94 |
| games | Game Development | 101 |
| 3d-modelling | 3D Modelling & Rendering | 8 |
| commerce | Commerce & Payments | 35 |
| writing | Writing & Content | 49 |
| **Total** | | **4171** |

Sum check: 152+87+312+139+461+641+165+101+600+235+172+141+287+391+94+101+8+35+49 = 4171. All 19 packs are accounted for in `catalog/catalog.json`.

## MCP tool inventory
- Remote (Convio): 9 unique tools (`find_skills`, `list_packs`, `search_capabilities`, `get_skill`, `install_pack`, `start_project`, `project_status`, `next_stage`, `find_references`).
- Device (Supabase on user's computer): 16 tool hits via `search_mcp_tools` in this session.
- Verified total: **25 distinct MCP tools** in this session (9 Convio + 16 Supabase device hits).

## Skill classification summary (from `compatibility/IMPORT_MATRIX.json`)
PARTIAL — 8 skills classified from full evidence; 4163 unclassified (MCP-constrained: 626 discovered but not retrieved + 3537 undiscovered).

| Classification | Count (classified samples) | % of 4171 |
|---|---|---:|
| NATIVE_IMPORT | 6 | 0.14% |
| ADAPTER_REQUIRED | 1 | 0.02% |
| MCP_DEPENDENCY | 1 | 0.02% |
| REFERENCE_ONLY | 0 | 0% |
| INCOMPATIBLE | 0 | 0% |
| RESTRICTED | 0 | 0% |
| Unclassified (MCP-constrained) | 4163 | 99.83% |

## Extracted skills (full SKILL.md + supporting files on disk)

1. `mukul975/performing-api-inventory-and-discovery` — backend, Apache-2.0 [EXTRACTED — 4 files incl. scripts/agent.py]
2. `browserbase/company-research` — data-science, MIT [EXTRACTED — 11 files incl. scripts/references]
3. `anthropics/seo-audit` — marketing, Apache-2.0 [EXTRACTED — 2 files]
4. `anthropics/testing-strategy` — testing, Apache-2.0 [EXTRACTED — 2 files]
5. `anthropics/statistical-analysis` — data-science, Apache-2.0 [EXTRACTED — 2 files]
6. `expo/expo-overview` — mobile, MIT [EXTRACTED — 4 files]
7. `anthropics/create-viz` — documents, Apache-2.0 [EXTRACTED — 2 files]
8. `anthropics/explore-data` — data-science, Apache-2.0 [EXTRACTED on retry — 2 files]

All 8 skills are stored under `skills/[skill-slug]/` in this deliverable, with SKILL.md, supporting files, LICENSE.txt and skill.json preserved verbatim. Supporting-file counts match the tarball member lists returned by `download:true`.

## Retrieved on retry (was HTTP 429)
- `anthropics/explore-data` (Apache-2.0): `get_skill(id)` returned the full SKILL.md body earlier, but the first `download:true` call returned **"Couldn't connect to that MCP server: it answered HTTP 429."** A retry on 2026-12-15 succeeded (2 files: SKILL.md + LICENSE.txt), so the folder now exists on disk and the skill IS counted in the 8 extracted skills above.

## Unavailable / restricted materials
- 3537 skills: never discovered — blocked by the `find_skills` 25-per-call no-pagination limit (above); no bulk export exists.
- 626 skills: discovered by name (listed in `catalog/SKILL_INDEX.md` / `catalog/catalog.json`) but not retrieved on disk.
- Skills requiring credentials: e.g. `browserbase/company-research` needs `BROWSERBASE_API_KEY` + browse CLI (classified MCP_DEPENDENCY; scripts not executed). Google Ads / NVIDIA / Firecrawl skills similarly require keys — not provisioned, not executed, not faked.
