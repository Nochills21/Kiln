---
id: skill-curriculum
title: Skill curriculum for Kiln
category: decision
status: active
tags: [teaching, skills, curriculum]
created: "2026-11-19T08:40:15"
updated: "2026-11-21T11:18:08"
---

<!-- compiled_truth -->
## What was decided

Kiln's continuous teacher loop teaches skills, not only isolated facts. `model/skills.json` is the curriculum: seven skills (task planning, code review, debugging, web research, writing, page building, honest uncertainty), each with a goal and learner drills. `scripts/skills.mjs` validates the file and builds the teacher topic; the loop runs a skill batch first and then one every `KILN_TEACH_SKILL_EVERY` batches (default 2), rotating through the curriculum.

A missing or malformed curriculum degrades to topic-only batches rather than stopping the loop. Skill batches skip web evidence because a procedural lesson does not need search sources.

Every accepted batch also rebuilds `model/memory-vectors.js`. The semantic path pairs one vector group with each memory, so a corpus/vector length mismatch silently disables semantic recall; the eval gate therefore snapshots and restores corpus, weights and memory vectors together.

## Consequences

- Editing `model/skills.json` changes what Kiln learns without touching the loop code.
- The first live skill batch taught task planning: 4 pairs accepted (628 -> 632 pairs), the eval gate held at 24/24 on both sets, and `/api/chat` recalled the new answer at score 1.
- Distillation is slower by one local embedding pass per accepted batch, but the shipped model never has a mismatched vector index.


## Timeline

- time: 2026-11-19T08:40:15
  kind: decision
  summary: "Created this page: Skill curriculum for Kiln"
  source: "model/skills.json, scripts/knowledge-loop.mjs"
  affects: [skill-curriculum]

- time: 2026-11-19T08:40:16
  kind: decision
  summary: Rewrote compiled_truth to the new best understanding
  source: brain update-truth
  affects: [skill-curriculum]

- time: 2026-11-19T08:43:43
  kind: decision
  summary: Rewrote compiled_truth to the new best understanding
  source: brain update-truth
  affects: [skill-curriculum]

- time: 2026-11-21T11:18:08
  kind: decision
  summary: "Failure-driven curriculum design defaults: gate-set failures drive topics, blind failures are report-only, manual misses use a local file for v1, and items demote after 3 attempts. Design at docs/failure-curriculum.md; not built pending approval."
  source: session 2026-11-22
  affects: [skill-curriculum]
