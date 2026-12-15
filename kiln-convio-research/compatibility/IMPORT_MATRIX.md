# Import Matrix — Compatibility Classification (PARTIAL)

Status: PARTIAL. 8 skills were classified from full `get_skill`/`download:true` evidence and saved on disk. Discovered IDs total 634. The remaining 4163 skills are UNCLASSIFIED due to the MCP pagination limit (see `reports/DISCOVERY_REPORT.md`): 626 were discovered but not retrieved, and 3537 were never discovered. Do not use distribution totals for all 4171 skills — none were verified.

## Categories defined
- NATIVE_IMPORT — plain SKILL.md, no scripts/external APIs.
- ADAPTER_REQUIRED — scripts or format conversion needed.
- MCP_DEPENDENCY — requires MCP tools/external services/credentials.
- REFERENCE_ONLY — documentation only.
- INCOMPATIBLE — hardware/platform Kiln cannot execute.
- RESTRICTED — licence/provenance prevents free import.

## Classified samples (evidence-based, retrieved on disk)

| Skill | Class | Evidence |
|---|---|---|
| mukul975/performing-api-inventory-and-discovery | ADAPTER_REQUIRED | get_skill noted: includes scripts |
| browserbase/company-research | MCP_DEPENDENCY | get_skill noted: changes agent settings, includes scripts |
| anthropics/seo-audit | NATIVE_IMPORT | get_skill + download:true (2 files, Apache-2.0): SKILL.md only plus LICENSE.txt |
| anthropics/testing-strategy | NATIVE_IMPORT | download:true (2 files, Apache-2.0): SKILL.md + LICENSE.txt |
| anthropics/statistical-analysis | NATIVE_IMPORT | download:true (2 files, Apache-2.0): SKILL.md + LICENSE.txt |
| expo/expo-overview | NATIVE_IMPORT | download:true (4 files, MIT): SKILL.md + agents/openai.yaml + references/ + LICENSE.txt |
| anthropics/create-viz | NATIVE_IMPORT | download:true (2 files, Apache-2.0): SKILL.md + LICENSE.txt |
| anthropics/explore-data | NATIVE_IMPORT | download:true retry (2 files, Apache-2.0): SKILL.md + LICENSE.txt |

## Counts (classified samples only)

| Class | Count |
|---|---:|
| NATIVE_IMPORT | 6 |
| ADAPTER_REQUIRED | 1 |
| MCP_DEPENDENCY | 1 |
| REFERENCE_ONLY | 0 |
| INCOMPATIBLE | 0 |
| RESTRICTED | 0 |
| Unclassified (MCP-constrained) | 4163 |
| **Total** | **4171** |

Classification split of the unclassified remainder: 626 discovered but not retrieved + 3537 undiscovered = 4163. Check: 8 classified/retrieved + 4163 unclassified = 4171.

Machine-readable: IMPORT_MATRIX.json
