# Extraction Report — KILN x CONVIO

## What was retrieved
For each skill whose licence and permissions allowed integration, the full SKILL.md, supporting files, metadata, and where available scripts were retrieved via `get_skill(id, download:true)` (15-minute signed tarball links from mcp.convio.dev, no key required) and saved verbatim under `skills/[skill-slug]/`. Each tarball's file list below is the exact member list returned by the server.

## Retrieval summary

| # | Skill ID | Pack | License | Files retrieved (from tarball) | Status |
|---|---|---|---|---|---|
| 1 | mukul975/performing-api-inventory-and-discovery | backend | Apache-2.0 | SKILL.md, references/api-reference.md, scripts/agent.py, LICENSE.txt (4 files) | Full |
| 2 | browserbase/company-research | data-science | MIT | SKILL.md, profiles/example.json, references/example-research.md, references/report-template.html, references/research-patterns.md, references/workflow.md, scripts/compile_report.mjs, scripts/extract_page.mjs, scripts/list_urls.mjs, scripts/package.json, LICENSE.txt (11 files) | Full |
| 3 | anthropics/seo-audit | marketing | Apache-2.0 | SKILL.md, LICENSE.txt (2 files) | Full |
| 4 | anthropics/testing-strategy | engineering | Apache-2.0 | SKILL.md, LICENSE.txt (2 files) | Full |
| 5 | anthropics/statistical-analysis | data-science | Apache-2.0 | SKILL.md, LICENSE.txt (2 files) | Full |
| 6 | expo/expo-overview | mobile | MIT | SKILL.md, agents/openai.yaml, references/launch-without-dev-menu.md, LICENSE.txt (4 files) | Full |
| 7 | anthropics/create-viz | documents | Apache-2.0 | SKILL.md, LICENSE.txt (2 files) | Full |
| 8 | anthropics/explore-data | data-science | Apache-2.0 | SKILL.md, LICENSE.txt (2 files) | Full (on retry after HTTP 429) |

Each folder also contains a `skill.json` (metadata: name, id, version, license, compatiblePacks, retrievedVia). For mukul975 and browserbase these existed on disk from earlier retrieval; for the other five they were generated from the SKILL.md frontmatter (version read from frontmatter where present, else 1.0.0) — see `skills/[slug]/skill.json`.

## Files stored per skill
Each `skills/[skill-slug]/` directory contains the verbatim tarball contents (SKILL.md, references/, scripts/, profiles/, LICENSE.txt as listed above) plus `skill.json`. No files were fabricated. Scripts were NOT executed (e.g. `scripts/agent.py`, `compile_report.mjs` were read/saved only); no credentials were exposed.

## Accounting
- Live total: 4171. Discovered IDs: 634 (listed in `catalog/SKILL_INDEX.md` and `catalog/catalog.json`). Retrieved on disk: 8. Discovered but not retrieved: 626. Undiscovered (MCP limit): 3537. Unretrieved total: 4163.
- Check: 8 retrieved on disk + 626 discovered but not retrieved + 3537 undiscovered = 4171 live total.

## Unavailable or restricted / failed retrievals (exact tool + error)

| Skill ID | Tool / error encountered | Why |
|---|---|---|
| `anthropics/explore-data` | First `get_skill(id, download:true)` returned: **"Couldn't connect to that MCP server: it answered HTTP 429."** Retry on 2026-12-15 succeeded. | Rate-limited at first download. The plain `get_skill(id)` call DID return the full SKILL.md body earlier. On retry the 2-file tarball (SKILL.md + LICENSE.txt, Apache-2.0) was saved, so this skill IS now counted as retrieved (8th folder). |
| 626 discovered skill IDs | Discovered verbatim via `list_packs(pack)` / `find_skills` (see index/catalog) but never downloaded. | Only 8 skills were retrieved in full; the rest are listed by ID, not on disk. |
| 3537 undiscovered skill IDs (of 4171) | `find_skills` hard limit: max 25 skills per call, **no pagination parameter** (schema has only `query`, optional `pack`, `limit` 1-25). `list_packs(pack)` returns only ~20 top skills per pack. No bulk-export endpoint exists. | Full ID enumeration is blocked by the MCP's tool architecture. These skills cannot even be listed yet; they are counted, not named, and never fabricated. |
| `browserbase/company-research` scripts | Retrieved but NOT executed: SKILL.md requires `BROWSERBASE_API_KEY` env var and the `browse` CLI (`npm install -g browse`); server note: "changes the agent's own settings or hooks; includes scripts". | Classified MCP_DEPENDENCY. Materials saved; execution requires user-provisioned credentials. |
| `mukul975/performing-api-inventory-and-discovery` script | Retrieved but NOT executed: `scripts/agent.py` requires `requests` and network scanning of target domains ("Do not use without written authorization" per SKILL.md). | Classified ADAPTER_REQUIRED. Materials saved; do not run without written authorization. |

## Licence summary (8 retrieved)
Apache-2.0: mukul975/performing-api-inventory-and-discovery, anthropics/seo-audit, anthropics/testing-strategy, anthropics/statistical-analysis, anthropics/create-viz, anthropics/explore-data.
MIT: browserbase/company-research, expo/expo-overview.
No retrieved skill carries a licence that prohibits import; restrictions above are tool-access/credential restrictions, hence RESTRICTED = 0.

## Attribution preserved
Every retrieved folder includes the original LICENSE.txt verbatim and the publisher credit from the server header (e.g. "By Anthropic (official), Apache-2.0, source: https://github.com/anthropics/knowledge-work-plugins/..."). No content was fabricated.

## What was NOT retrieved
- 626 discovered IDs (listed in the index/catalog) and 3537 undiscovered IDs — see table above.
- `anthropics/explore-data`: first HTTP 429 on download:true, then retrieved on retry (see table above).
- No Kiln source code was modified; no credentials were exposed; no scripts were executed.
