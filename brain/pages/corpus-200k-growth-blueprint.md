---
id: corpus-200k-growth-blueprint
title: "200k-pair corpus growth blueprint (external research)"
category: reference
status: active
tags: [corpus, growth, licensing, evaluation]
created: "2026-11-24T16:54:50"
updated: "2026-11-24T17:11:00"
---

<!-- compiled_truth -->
# 200k-pair corpus growth blueprint

External research note, read 2026-11-24:
<https://share.gemini.google/iN2fd7D94CNc>. **Scope warning:** it targets Kiln
AI Desktop (`.kiln` TaskRuns, `kiln_ai` SDK), not this Worker/retrieval repo.
Use it as a data recipe, not an ingestion plan.

## Tiers and composition

100k / 150k / 200k tiers; 150k is the reference: **35% chatbot, 35% website,
30% mobile/full-stack app**, **68.8% curated open corpora / 31.2%
compiler-verified synthetic**, ~2,406 tokens per pair.

Seventeen strata name their sources: SmolTalk2, WildChat-1M, Dolci-Instruct-SFT,
tulu-3-sft, react-code-instructions, webui + WebSight, opc-sft-stage2,
OpenCodeInstruct, synthetic_text_to_sql, Code-Feedback, commitpackft,
SWE-smith, LongAlign-64k, plus synthetic clarifying/Next.js/auth/mobile/
Swift-Kotlin/architecture strata.

## Constraints worth adopting

- **Long context is a quota**: 6–10% of pairs from 8k–64k sources.
- **Deduplicate by a stable id** (webui repeats HTML across viewports).
- **8-gram decontamination** against benchmarks and the golden set.
- **Verify code mechanically** (`tsc`, `tree-sitter`, `dart analyze`) before a
  judge scores it (>= 4.5), then deduplicate.
- **Freeze splits** at 94/3/3.

## Compliance modes (decided: both)

The modes differ in the **provenance of the assistant text**:

- **Standard** may use proprietary-model outputs and judges.
- **Clean-room** traces every row to a permissive source and judges with
  open-weight models.

Both means two artifacts from one pipeline (`--compliance standard|cleanroom`),
not one mixed dataset. A pair belongs to one mode; the standard lake is the
superset.

## Licence audit of the current 20,120 pairs (2026-11-24)

| Teacher / model | Pairs | Governing licence | Clean-room verdict |
|---|---:|---|---|
| Google Gemini (3.1-flash-lite 10,469 / 3.6-flash 294 / 3.5-flash 46) | 10,809 | Gemini API Additional Terms (eff. 2026-03-23): "may not use the Services to develop models that compete with the Services" | **regenerate** |
| Workers AI Llama 3.1-8B 3,717 / 3.3-70B 1,340 | 5,057 | Llama 3.3 Community Licence: outputs may be used to create/train other models; requires "Built with Llama" and a "Llama" model-name prefix | **keep** (attribution) |
| Nemotron 3 Ultra 550B free 1,189 / 550B 66 | 1,255 | OpenMDW-1.1: "does not impose any restrictions or obligations ... on any outputs" | **keep** |
| DeepSeek API `deepseek/deepseek-chat` | 267 | DeepSeek Open Platform ToS 4.2: outputs may be used for "training other models (such as model distillation)" | **keep** |
| Kiln editor (human authored 1,675 / hand-authored 201 / in-session 7) | 1,883 | own work | **keep** |
| DeepSeek (local) "authored in-session" | 750 | own work, DeepSeek-styled | **keep** |
| seed | 72 | own work | **keep** |
| Kiln curriculum | 27 | own work | **keep** |

**Verdict: 9,311 keep (46.3%), 10,809 regenerate (53.7%), 0 drop.** The 267
DeepSeek-API pairs carry 12 rewrites and 1 derived row, all inside the kept set.

The corpus records `teacher` and `model` but **no licence field**, so this table
is reconstructed from model strings. A clean-room build needs a per-pair
`licence`/`origin` value written at generation time, or the next import cannot
prove anything.

## Regeneration cost

Only the 10,809 Gemini pairs need new assistant text. Measured volumes: average
prompt 54 chars (~13 tokens), average answer 160 chars (~40 tokens); the whole
Gemini slice is 2.33M chars (~582k tokens).

With 1.25x rejection buffer (80% acceptance), 13,511 generations at ~313 input
tokens (300 of system/topic instruction + 13 prompt) and ~80 output tokens:

| Line | Tokens | Qwen3-235B batch ($0.10/$0.30 per 1M) |
|---|---:|---:|
| Regeneration | 4.23M in / 1.08M out | **$0.75** |
| Judge pass (10,809 rows, ~500 in / 60 out) | 5.40M in / 0.65M out | **$0.73** |
| **Total, batch** | | **~$1.50** |
| Same at serverless rates (2x) | | ~$2.25 |
| DeepSeek V4.1 Flash (MIT) as teacher | | ~$2.00 + judge |

Regenerating the prompt as well as the answer adds only ~$0.15, because the
prompts are 13 tokens. Embedding the rebuilt pairs with bge-small runs locally
at no API cost. This is ~30x cheaper than the blueprint's $46–$88 figure because
those rows average 2,406 tokens while these average 108.

## What maps to this repository

Applies: stratum balance, mechanical verification, dedup, n-gram
decontamination, licence review, frozen splits, cost model. Does not apply:
`.kiln` storage, `kiln_ai` ingestion, `DatasetSplit` filters, Desktop Evals V2.
Growth runs through `scripts/grow-corpus.mjs`; evaluation through
`scripts/eval.mjs` with frozen gates — see [[corpus-scale-plan]],
[[corpus-daily-runner]], [[corpus-chat-and-build-domains]],
[[owner-only-training]], [[model-report-card-freeze-guard]].

## The retrieval-scale problem

A 200k in-isolate index is impossible (lexical index alone is 362 MiB at 200k
against a 128 MB isolate). See [[retrieval-ceiling-and-200k-plan]] for the
two-tier recommendation and the prerequisites.

## Open question

Is 200k a retrieval-memory target, a fine-tuning corpus, or both? This repo's
memories are single-turn prompt/answer pairs; the blueprint is multi-turn chat.


## Timeline

- time: 2026-11-24T16:54:50
  kind: decision
  summary: "Created this page: 200k-pair corpus growth blueprint (external research)"
  source: "https://share.gemini.google/iN2fd7D94CNc"
  affects: [corpus-200k-growth-blueprint]

- time: 2026-11-24T16:54:52
  kind: decision
  summary: "Transferable parts of the external 100k-200k blueprint, and why its Kiln AI ingestion path does not apply here"
  source: "https://share.gemini.google/iN2fd7D94CNc"
  affects: [corpus-200k-growth-blueprint]

- time: 2026-11-24T16:58:54
  kind: decision
  summary: "Owner wants both a standard and a clean-room build from one pipeline; current corpus is mostly standard-mode"
  source: "owner decision 2026-11-24; model/corpus.json teacher/model fields"
  affects: [corpus-200k-growth-blueprint]

- time: 2026-11-24T17:05:59
  kind: reversal
  summary: "Corrected clean-room eligibility after reading the actual licences: Llama 3.1+ permits training other models on outputs (attribution only), OpenMDW-1.1 places no restriction on Nemotron outputs, and DeepSeek Open Platform ToS 4.2 permits distillation. Eligible rises from an estimated 11% to 9,311/20,120 (46.3%); only Gemini's 10,809 pairs (53.7%) need regeneration; nothing is dropped."
  source: "model/corpus.json audit; ai.google.dev/terms; Meta Llama 3.3 licence; openmdw.ai/license/1-1; DeepSeek Open Platform ToS 4.2"
  affects: [corpus-200k-growth-blueprint]

- time: 2026-11-24T17:06:26
  kind: decision
  summary: "Licence audit of all 20,120 pairs: 9,311 clean-room eligible, 10,809 Gemini pairs to regenerate, none dropped, ~.50-2.25"
  source: "model/corpus.json; provider licence texts 2026-11-24"
  affects: [corpus-200k-growth-blueprint]

- time: 2026-11-24T17:11:00
  kind: decision
  summary: "grow-corpus now stamps licence + provenance on every appended pair (registry in LICENCE_RULES, unknown models recorded as unknown) and --compliance cleanroom refuses an ineligible teacher before any call and rejects ineligible pairs. Old pairs are never rewritten, so they have no licence and stay out of clean-room builds until an explicit migration."
  source: "scripts/grow-corpus.mjs, tests/compliance.test.mjs, README"
  affects: [corpus-200k-growth-blueprint]
