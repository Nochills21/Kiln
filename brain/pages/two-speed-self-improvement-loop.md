---
id: two-speed-self-improvement-loop
title: Two-speed self-improvement loop from SaaStr AI 2026
category: reference
status: active
tags: [self-improvement, evaluation, agents, context, memory, research]
created: "2026-11-18T10:43:31"
updated: "2026-11-18T10:43:32"
---

<!-- compiled_truth -->
## What the research actually describes

The reliable loop is **two-speed and context-centered**, not open-ended autonomy and not weight retraining.

1. **Inner loop, real time** — execute deterministic tools first; log a structured trace; verify outputs with deterministic checks; turn a repeated one-off task into a reusable script; append a human correction as a durable rule.
2. **Outer loop, nightly** — harvest traces, cluster failures and cost outliers, compact active context (purge resolved bug logs, retain architecture), propose a bounded prompt/memory/script PR, and ship it only through shadow replay or A/B evaluation.
3. **Human loop, daily** — review a morning brief, approve irreversible actions, arbitrate contradictory rules, and watch for silent drift.

The unit of improvement is the **prompt, memory file, script, schema documentation, or deterministic workflow** — not the model weights. The reported Replit line is the clearest statement of the principle: improve the context, not the weights.

## Why it compounds

- Deterministic workflows and schema docs prevent the loop from scaling hallucinations, runaway queries, and silent failures.
- Traces supply evidence; A/B or shadow replay supplies a gate; human review supplies judgment and authority.
- Compaction keeps active context clean: solved bugs are disposable, while architecture decisions and verified query patterns are permanent.
- A single goal and isolated brain prevent cross-domain objectives from corrupting one another.

## Failure modes the research warns about

- Prompt optimization on top of a weak deterministic substrate.
- Retaining solved bug logs in active context until reasoning degrades.
- Unguided warehouse or CRM access with no cost/schema bounds.
- Silent string/schema mismatches that drop records.
- Removing shadow-mode and human gates before corrections plateau.
- Treating self-reported vendor economics as independently audited results; the source also lacks a complete transcript.

## Mapping to Kiln

Kiln already has pieces of the inner loop:

- `scripts/distill.mjs` grows the corpus and retrains weights with validation and holdout checks.
- `agent/` has a bounded plan → execute → verify → heal loop.
- `browser/` keeps verified fixes in `kiln_memory`; only externally validated proposals are stored.
- `brain/` holds durable architecture and decision memory.
- Tests, fresh holdout, and page-plan evaluations are the current deterministic gates.

Kiln does **not** yet have the outer production loop:

- No structured production trace store for chat/page outcomes.
- No nightly clustering of failures or cost outliers.
- No prompt/rule/script PR queue with shadow replay or A/B promotion.
- No automated context-compaction policy for active traces.
- No distinction between model-weight promotion and operational behavior promotion.

## Implication for Kiln

Do not conflate the Nemotron corpus/weight loop with the production self-improvement loop. More teacher Q&A pairs can improve model coverage, but they cannot fix a deterministic page-plan bug, a silent tool mismatch, or an unsafe web boundary. Those require tests, schema constraints, trace evidence, and human-gated changes.

A Kiln-appropriate adaptation is:

1. Define measurable outcomes: page-build pass rate, held-out answer accuracy, refusal correctness, preview QA health, latency, and token/query cost.
2. Capture privacy-safe structured traces for chat and page builds: mode, input hash, plan, template, test result, latency, failure code, teacher provenance. Do not store raw user content indefinitely.
3. Keep deterministic execution and tests as the inner gate; append verified fixes to `kiln_memory`, not to the public prompt.
4. Run an outer evaluator on demand or nightly: cluster failures, propose a bounded diff to a template, test, behavior rule, or corpus pair, and attach an evaluation report.
5. Keep the outer loop **proposal-only** until shadow/A-B evidence is reliable; require human approval for public behavior, model weights, and irreversible actions.
6. Promote durable decisions and architecture to `brain/`; purge solved traces and keep only the evidence needed to reproduce the decision.

This preserves Kiln's local-first public chat and owned-model premise while borrowing the research's strongest mechanism: evidence-gated context improvement with a human authority boundary.


## Timeline

- time: 2026-11-18T10:43:31
  kind: decision
  summary: "Created this page: Two-speed self-improvement loop from SaaStr AI 2026"
  source: User-supplied SaaStr AI 2026 kickoff research analysis
  affects: [two-speed-self-improvement-loop]

- time: 2026-11-18T10:43:32
  kind: decision
  summary: Distilled the production self-improvement model and mapped it to Kiln
  source: "SaaStr AI 2026 research; Kiln architecture, distill loop, agent heal loop, tests"
  affects: [two-speed-self-improvement-loop]
