---
id: corpus-review-gate
title: "Corpus review gate: unreviewed pairs never train Kiln"
category: decision
status: active
tags: [corpus, training, provenance]
created: "2026-12-17T14:28:58"
updated: "2026-12-17T14:28:58"
---

<!-- compiled_truth -->
The existing retrieval corpus (`model/corpus.json`) is kept but set aside from model training. About 90% of it was written by other models (Gemini, Llama via Workers AI, Nemotron, DeepSeek) and none of it has been reviewed.

- Tags live in `model/corpus-verification.json`, written by `scripts/tag-corpus.mjs`; `corpus.json` is never rewritten, because the released weights record a SHA-256 of the corpus objects.
- Each row carries origin (`model` / `unknown` / `human`) and status. Every pair starts `unverified`, human-written ones included. A pair is trainable only with status `verified` **and** a review record; an edit to a pair drops its review.
- `training/scripts/corpus_gate.py` drops every unreviewed corpus pair from every training source (exact or case/whitespace-normalised match), including copies inside teacher or open JSONL. Running the prepare script without the manifest fails.
- Retrieval chat still serves these answers unchanged; the gate is about training only.
- After the corpus grows, `npm run corpus:tag` must run; `npm test` fails while the manifest is stale.


## Timeline

- time: 2026-12-17T14:28:58
  kind: decision
  summary: "Created this page: Corpus review gate: unreviewed pairs never train Kiln"
  source: owner decision 2026-12-17
  affects: [corpus-review-gate]

- time: 2026-12-17T14:28:58
  kind: decision
  summary: "All 20,120 corpus pairs are tagged unverified in a separate manifest; only reviewed pairs may train"
  source: owner decision 2026-12-17
  affects: [corpus-review-gate]
