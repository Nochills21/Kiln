---
id: conversation-follow-up-context
title: Short follow-ups inherit the last substantive topic
category: decision
status: active
tags: [chat, context, continuity, local-first]
created: "2026-11-19T12:07:27"
updated: "2026-11-19T23:20:22"
---

<!-- compiled_truth -->
## What was decided

`worker/thinking.js` exports `resolveFollowUp(messages)`. `/api/chat` uses it only for normal question turns, never for page/app briefs or exact persona examples. A turn inherits context only when one of three things is true:

- It opens with an explicit back-reference: `what about`, `how about`, `what if`, `does it/that/this`, `can it/they`, `explain that`, `tell me more`, `more details`, or `how/why does that/it/this`. These continue the thread whatever follows, up to 12 words.
- It is at most 8 words, opens with a conjunction (`and`, `also`, `but`, `plus`, `then`, `so`), and the remainder is not itself a full question or command. A pronoun in the turn keeps it a follow-up even then: "then how do I center it?" inherits, "so how do I write a cover letter?" does not.
- It is at most 8 words and contains a pronoun pointing back (`it`, `that`, `this`, `they`, `them`, `those`, `these`).

A complete question or imperative is never merged with the previous turn, even when it opens with a conjunction or an imperative verb. "So how do I write a cover letter?" and "Show me how to center a div" both stay standalone. `show me` is no longer an opener, and `so`/`and`/`then` only continue a fragment.

Unchanged: the resolver walks back to the last substantive question, keeps up to two bridge turns capped at 800 characters, never uses assistant text as evidence, disables the browser embedding for contextual turns, and disables multi-part splitting for a follow-up. The reply exposes `context: { previous, anchor, query }` and the plan gains a "Resolved the short follow-up" step.

## Tests

`tests/thinking.test.mjs` covers resolution, chains, first-turn refusal, and both full-question refusals. `tests/chat-route.test.mjs` covers the flexbox follow-up plus two route regressions asserting `meta.context` is null and the plan has no follow-up step for the cover-letter and imperative prompts.

## Evidence

2026-11-19: full suite 160/160, typecheck exit 0, `npm run eval` 30/30 (100% in-domain, 100% out-of-domain). A control run confirmed both new prompts matched the previous opener regex, so the route tests would have failed before the tightening.


## Timeline

- time: 2026-11-19T12:07:27
  kind: decision
  summary: "Created this page: Short follow-ups inherit the last substantive topic"
  source: "conversation: make Kiln smarter and a better brain"
  affects: [conversation-follow-up-context]

- time: 2026-11-19T12:07:29
  kind: decision
  summary: "Short follow-ups are resolved against the last substantive user question, including chains, without using assistant text as evidence."
  source: brain update-truth
  affects: [conversation-follow-up-context]

- time: 2026-11-19T12:07:30
  kind: evidence
  summary: "Live follow-up and three-turn chain both recalled the intended flexbox/div topic; full suite 156/156 and eval 30/30."
  source: "curl /api/chat, tests/thinking.test.mjs, tests/chat-route.test.mjs, npm run eval"
  affects: [grounded-synthesis-and-web-fallback]

- time: 2026-11-19T23:20:21
  kind: decision
  summary: Rewrote compiled_truth to the new best understanding
  source: "Follow-up resolver tightening, 2026-11-19"
  affects: [conversation-follow-up-context]

- time: 2026-11-19T23:20:22
  kind: reversal
  summary: "Tightened follow-up detection: conjunction openers only continue fragments, show me is no longer an opener, and full questions or imperatives are never merged; added two route regressions."
  source: "Follow-up resolver tightening, 2026-11-19"
  affects: [conversation-follow-up-context]
