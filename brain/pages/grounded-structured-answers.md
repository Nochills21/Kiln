---
id: grounded-structured-answers
title: Structured answers are rendered only from grounded facts
category: decision
status: active
tags: [synthesis, formatting, evidence]
created: "2026-12-07T20:26:00"
updated: "2026-12-07T20:26:00"
---

<!-- compiled_truth -->
## What was decided

Kiln's existing local composer now renders a requested Markdown table or worked example without adding a second generator and without inventing values.

- A table is built only when the prompt names two comparable subjects, both appear in the selected evidence, and paired facts can be extracted from stored sentences. Each cell is a trimmed fragment of stored text; the headers are the two subject names supplied by the user/evidence. If the evidence is not aligned, the reply says it could not build a grounded table and keeps the normal grounded prose instead.
- A worked example is built only from an existing code block, an explicit example sentence, or a named procedure with ordered steps (`first/then/next/finally`). It preserves the stored wording; only list numbering and labels are deterministic scaffolding. If no example exists, the reply says so rather than inventing one.
- Tables and examples are suppressed unless requested. Explicit one-sentence or word-limit requests override both, and are applied after the requested structure would otherwise have been used.
- Inline code, lists, numbered steps and mathematical notation continue through the existing paths. The evidence guard remains the authority on claims.

The answer-quality eval now includes grounded table, grounded example, unsatisfiable table, unsatisfiable example, contradiction, empty retrieval, ambiguity and mixed multi-part cases. The same final 16-case file was run against a temporary pre-PATCH-005 behavior copy and the patched composer; both result sets are archived. The reproducible comparison is 9/16 before and 16/16 after, with eval SHA-256 `8e9e764cad186fd2abf523f32dc4ed2762b62fd63740c004c66a1b8912c08ce3`.

## Constraints

- No table row, cell, header, example value or source may be inferred from nothing.
- A format request is not evidence. Retrieval must still supply the content.
- Do not add a runtime model call to fill a table or example.
- Do not weaken the evidence, conflict or abstention checks.
- The same eval file and assertions must be used for both sides of a before/after comparison.


## Timeline

- time: 2026-12-07T20:26:00
  kind: decision
  summary: "Created this page: Structured answers are rendered only from grounded facts"
  source: PATCH 005 implementation and eval
  affects: [grounded-structured-answers]

- time: 2026-12-07T20:26:00
  kind: decision
  summary: Rewrote compiled_truth to the new best understanding
  source: "worker/synthesis.js, eval/answer-quality.json, 2026-12-07"
  affects: [grounded-structured-answers]

- time: 2026-12-07T20:26:00
  kind: evidence
  summary: "Grounded table/example rendering, honest format limitations and adversarial answer-quality coverage implemented; 16/16 after vs 9/16 on the pre-005 behavior copy."
  source: "worker/synthesis.js, tests/model.test.mjs, eval/results/answer-quality-before-final.json, eval/results/answer-quality-after-final.json"
  affects: [grounded-synthesis-and-web-fallback, local-first-answer-path]
