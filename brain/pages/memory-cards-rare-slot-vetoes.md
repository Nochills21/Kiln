---
id: memory-cards-rare-slot-vetoes
title: Use memory cards for rare-slot vetoes
category: decision
status: active
tags: [retrieval, evaluation, memory]
created: "2026-11-18T12:02:48"
updated: "2026-11-24T16:51:52"
---

<!-- compiled_truth -->
## What was decided

Kiln keeps hard-negative retrieval metadata in `model/memory-cards.json`. Each card names a trained memory's `rareSlots` (the identifying context that makes that memory the right answer) and `hardNegatives` (neighboring questions that must not be answered by it). `scripts/train.mjs` embeds the cards into `model/weights.js`; `worker/engine.js` builds a normalized card index and applies it to alias, exact-phrasing, lexical, rewrite, and semantic candidates.

A carded memory is rejected when none of its rare slots are present in the current question, or when one of its hard negatives is present. A rare-slot hit is a positive identity check: it can keep the carded memory eligible when generic overlap alone would miss the normal coverage gate. It does not lower the recall thresholds for uncarded memories. Cross-negatives reject hybrid questions instead of picking one neighbor by score.

The named collisions are covered:

- Unsupported-language questions cannot be answered by support-ticket memories; support-ticket questions cannot be answered by the unsupported-language memory.
- Website-content verification questions cannot be answered by the S3 hosting memory, and S3 website questions cannot be answered by website-content memories. A question containing both signals is vetoed by both cards.
- Unrelated questions containing only a single generic word, such as S3 photo storage, remain out of domain.

Cards are retrieval metadata only. They never enter answer text and add no teacher or API call to the request path.

## Alternatives considered

- Lower the global recall thresholds — rejected; it would make unrelated neighbors answerable and weaken out-of-domain refusal.
- Put the rules only in aliases — rejected; aliases route exact phrases but do not express rejected neighbors or contextual rare slots.
- Add prompt-specific exclusions in the engine — rejected; the rules belong next to the memory and should be reviewable as data.
- Require one rare token alone — rejected; generic words such as `content`, `support`, or `s3` are not enough without their identifying context.

## Consequences

- New collision clusters need a card with contextual rare slots and cross hard negatives.
- The trainer silently skips cards whose `of` prompt is not in the corpus; card data should be checked when memories change.
- Regression tests cover both named collisions, the hybrid refusal, a single-rare-word OOD question, and the combined website-content/S3 case.
- `npm test` passes 84/84, typecheck passes, and the main and fresh eval gates each score 24/24 in-domain and 6/6 out-of-domain.
- The inspector labels a rare-slot win as `rare slot` and explains that the normal thresholds were not relaxed.

See `[[local-first-answer-path]]` for the no-request-time-model-call boundary.


## Timeline

- time: 2026-11-18T12:02:48
  kind: decision
  summary: "Created this page: Use memory cards for rare-slot vetoes"
  source: "retrieval-card implementation, 2026-11-18"
  affects: [memory-cards-rare-slot-vetoes]

- time: 2026-11-18T12:02:51
  kind: decision
  summary: "Recorded the card schema, veto order, and evaluation boundary"
  source: "worker/engine.js, scripts/train.mjs, tests/model.test.mjs, eval gates"
  affects: [memory-cards-rare-slot-vetoes]

- time: 2026-11-24T16:51:52
  kind: evidence
  summary: "validate-aliases.mjs now encodes the card layer: 3,537 aliases must route exactly and 74 card-vetoed aliases must not route to their memory. Previously the gate predated cards and reported 8 false failures. The same pass fixed a real engine bug where a truncated end slice was scored as a longer phrase, letting a 2-word alias tie with a 3-word alias and cancel both."
  source: "scripts/validate-aliases.mjs, worker/engine-core.js, tests/model.test.mjs"
  affects: [memory-cards-rare-slot-vetoes, worker-performance-budgets]
