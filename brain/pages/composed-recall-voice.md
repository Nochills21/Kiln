---
id: composed-recall-voice
title: "Composed recall uses Kiln's voice without rewriting facts"
category: decision
status: active
tags: [personality, synthesis, voice]
created: "2026-11-21T14:38:11"
updated: "2026-11-21T14:38:28"
---

<!-- compiled_truth -->
## What was decided

When Kiln composes a local answer from more than one memory, or restructures one how-to memory into points, the framing now carries the same first-person voice as research. The trained facts themselves are not rewritten.

- `worker/personality.js` owns `recallOpener(intent)` and `recallTransition(kind)`, beside the rest of Kiln's copy.
- Openers state provenance plainly: “I checked what I've learned,” then answer the intent (“Here's how I'd do it”, “Here's the trade-off”, “Here's what I know”).
- Bridges are first-person and practical: “Another way I'd do it”, “One caveat I'd flag”, “For comparison, I'd also look at”, “I'd also keep this in mind”.
- `worker/synthesis.js` adds the opener only when the answer is actually composed (multiple sources or structured points). A single plain recalled answer is returned unchanged.
- Every fact sentence stays byte-for-byte from the selected memory; only the opener, bullet layout and transition copy are product writing.
- The existing research extractive voice (“I read the page…”) remains the precedent: provenance first, then the evidence.

## Why

Research answers had a voice, but recalled answers jumped between bare facts with labels such as “Also:” and “Another approach:”. The product character was therefore inconsistent at the exact boundary where Kiln composes. The copy layer fixes that without turning recall into generative prose or changing the evidence contract.

## Verification

`tests/copy.test.mjs` locks the exact opener and transition copy, rejects stock assistant phrasing and exclamation marks, verifies multi-source and structured replies preserve every fact verbatim, and verifies a single plain recall is not wrapped. `tests/model.test.mjs` was updated for the composed copy.

See [[kiln-personality-app-builder]], [[grounded-synthesis-and-web-fallback]], and [[local-first-answer-path]].


## Timeline

- time: 2026-11-21T14:38:11
  kind: decision
  summary: "Created this page: Composed recall uses Kiln's voice without rewriting facts"
  source: "User request; worker/synthesis.js and tests/copy.test.mjs"
  affects: [composed-recall-voice]

- time: 2026-11-21T14:38:23
  kind: decision
  summary: Composed local recall now carries the same first-person voice as research while leaving facts verbatim
  source: "worker/personality.js, worker/synthesis.js, tests/copy.test.mjs"
  affects: [composed-recall-voice]

- time: 2026-11-21T14:38:28
  kind: evidence
  summary: "Copy and retrieval suites pass 87/87; live /api/chat streamed the new opener for a two-memory answer, and a single plain answer remains unwrapped."
  source: "node --test tests/copy.test.mjs tests/model.test.mjs tests/personality.test.mjs tests/device-memory.test.mjs tests/chat-route.test.mjs; live /api/chat probe"
  affects: [kiln-personality-app-builder, grounded-synthesis-and-web-fallback]
