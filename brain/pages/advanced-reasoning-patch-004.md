---
id: advanced-reasoning-patch-004
title: "Advanced reasoning: logic, evidence and deterministic multi-step tools"
category: decision
status: active
tags: [reasoning, engine, evaluation, logic]
created: "2026-12-07T19:18:10"
updated: "2026-12-07T19:52:28"
---

<!-- compiled_truth -->
---
id: advanced-reasoning-patch-004
title: "Advanced reasoning: logic, evidence and deterministic multi-step tools"
category: decision
status: active
tags: [reasoning, engine, evaluation, logic]
created: "2026-12-07T19:18:10"
updated: "2026-12-07T19:48:51"
---

<!-- compiled_truth -->
---
id: advanced-reasoning-patch-004
title: "Advanced reasoning: logic, evidence and deterministic multi-step tools"
category: decision
status: active
tags: [reasoning, engine, evaluation, logic]
created: "2026-12-07T19:18:10"
updated: "2026-12-07T19:24:39"
---

<!-- compiled_truth -->
---
id: advanced-reasoning-patch-004
title: "Advanced reasoning: logic, evidence and deterministic multi-step tools"
category: decision
status: active
tags: [reasoning, engine, evaluation, logic]
created: "2026-12-07T19:18:10"
updated: "2026-12-07T19:21:40"
---

<!-- compiled_truth -->
---
id: advanced-reasoning-patch-004
title: "Advanced reasoning: logic, evidence and deterministic multi-step tools"
category: decision
status: active
tags: [reasoning, engine, evaluation, logic]
created: "2026-12-07T19:18:10"
updated: "2026-12-07T19:18:11"
---

<!-- compiled_truth -->
# PATCH 004 — Advanced reasoning, logic and evidence intelligence

Date: 2026-12-07. Scope: improve reasoning reliability inside the existing local-first answer path without changing corpus, weights, vectors, the reranker policy, or adding dependencies. This is an implementation report with an authored evaluation; it is not a claim of general reasoning ability.

## 1. Existing reasoning architecture (before)

The answer path was deterministic but narrowly tool-assisted:

- `worker/thinking.js` split independent questions (`splitPrompt`) and combined independent replies (`combineReplies`); follow-ups were resolved by `resolveFollowUp`. This is decomposition of separate questions, not dependency-aware subproblems.
- `worker/tools.js` `toolReply` handled only a single arithmetic expression, one percentage (`X% of/off Y`), unit conversion, and word count. It returned `null` for word problems, rates, unit prices, chains, or several constraints.
- Retrieval in `worker/engine-core.js` scored corpus memories (content coverage, IDF, teacher phrasings, aliases), applied the rare-subject gate, and used the calibrated reranker. `worker/retrieval.js` selected related evidence and already classified near-duplicates and contradictions, but the engine exposed only counts.
- `worker/synthesis.js` copied sentences and code blocks from memories, added a grounded lead/transition, and returned source metadata. It did not return claim-level units.
- No layer validated whether a composed sentence was supported by its named source. A synthesis bug could therefore put an unsupported sentence into an answer.
- There was no explicit premise solver, no demonstrated deduction over all/no/conditional facts, no claim-level uncertainty propagation, and no causal caution. Contradiction handling was retrieval heuristics (numeric disagreement, lead negation) and was not shown to the user.

## 2. Weaknesses found

1. **No dependent-step solver.** Multi-step quantities had no state, operation order, or validation that every stated number was consumed.
2. **No structured math tools** for rates, unit prices, speed, mixed-unit addition, equal-group totals, or percentage-plus-amount.
3. **No logical validation.** Simple keyword overlap could not prove a conclusion; conditional and categorical premises were unanswered.
4. **Evidence was not claim-validated.** Related passages were selected, but no answer claim was checked against its source.
5. **Contradictions were invisible.** Conflicts were filtered and counted in `why.evidence`, but the answer did not preserve the disagreement.
6. **No explicit uncertainty or abstention for reasoning.** The engine abstained on retrieval misses, but an explicit insufficient-information word problem or logic puzzle had no path.
7. **Causal wording was absent.** A sequence could be answered as if it established causation.
8. **Route coupling bug.** The page matcher treated an arithmetic word problem ("A jacket costs $80...") as a business/page brief, so the computed path was never reached.

## 3. Files modified

New:

- `worker/reasoning.js` (608 lines) — deterministic quantity chains, rates, unit prices, speed, mixed units, percentage-plus-amount, explicit-premise logic, causal caution, claim/evidence assessment.
- `tests/reasoning.test.mjs` (11 tests, 151 lines) — successful and adversarial math, logic, causal, cycle, and evidence cases.
- `scripts/eval-reasoning.mjs` (119 lines) — authored reasoning evaluation with `--no-reasoning` baseline mode, `--json`, `--out`, `--set`.
- `eval/reasoning.json` (21 cases) — 10 math/insufficient, 10 logic, 1 causal.
- `eval/results/reasoning-baseline-2026-12-07.json` — original baseline.
- `eval/results/reasoning-baseline-current-suite-2026-12-07.json` — same-suite baseline with the reasoning layer disabled.
- `eval/results/reasoning-after-2026-12-07.json` — post-change result.
- `eval/results/main-after-reasoning-2026-12-07.json`, `eval/results/fresh-after-reasoning-2026-12-07.json`.

Modified:

- `worker/tools.js` — exports the existing `UNITS` table for reuse; no behavior change.
- `worker/synthesis.js` — returns `claims` (`text`, `source`, `type`) for selected units; composition text is unchanged.
- `worker/engine-core.js` — calls `assessEvidence`, falls back to the accepted primary answer when a composed claim is unsupported, appends a disagreement caveat when a conflict remains, and reports `why.reasoning`.
- `worker/index.js` — runs `reasoningReply` in the local tool path, prevents exact tool questions from being swallowed by the page matcher, and keeps the existing computed reply shape.
- `tests/retrieval.test.mjs` — asserts `why.reasoning` conflict/uncertainty and the visible disagreement note.
- `tests/chat-route.test.mjs` — end-to-end `/api/chat` tests for multi-step math, explicit-premise logic, causal caution, insufficient evidence, simple/ordinary non-hijack, and page intent.
- `package.json` — `eval:reasoning` script; typecheck includes `worker/reasoning.js` and `scripts/eval-reasoning.mjs`.

No model weights, corpus pairs, vectors, reranker, safety gate, secret, or dependency changed.

## 4. Improvements implemented

### 4.1. Multi-step and mathematical reasoning

`worker/reasoning.js` handles only prompts whose values are explicit:

- **Quantity chains:** a stated starting value plus at least two ordered operations. It supports percent off, tax/tip, percent increase/decrease, add/subtract, multiply/divide, and split. It requires every number in the prompt to belong to the chain; an unhandled condition number makes it return `null` instead of guessing. Results must be finite and non-negative.
- **Equal groups:** `N groups with M each`, followed by an explicit removal.
- **Rate × duration:** `200 requests per second` in `5 minutes`.
- **Unit price:** `2 kg costs $12` → price per kg, converting compatible units.
- **Speed:** distance ÷ time, converting metres/kilometres/miles and minutes/hours.
- **Mixed-unit arithmetic:** `5 km + 300 m in metres`, using the existing `UNITS` factors.
- **Percentage plus amount:** `20% of 80 plus 5`.

These are calculated, not guessed. Missing values and unhandled numbers route back to the normal engine. No internal reasoning trace is shown; the reply is a short computed conclusion.

### 4.2. Logical consistency

Only an explicit `Premises:`/`Given:`/`Assume:`/`Suppose:` plus `Question:` prompt enters the proof tool. This gate is deliberate: an ordinary technical conditional in chat must not be hijacked by a toy prover.

Within that mode it supports:

- modus ponens and modus tollens;
- chains of implications;
- `all`/`every`/`no` categorical premises with universal instantiation;
- positive and negative facts;
- contradictory premises → an explicit contradiction answer, not a pick;
- insufficient facts, affirming the consequent, denying the antecedent → "do not determine";
- cycles in the implication graph → `circular: true` metadata without treating a valid independent fact as false.

This is a small propositional/categorical prover, not a general theorem prover. It does not use keyword matching as proof: every answer is derived from parsed premises or returns undetermined.

### 4.3. Evidence-based conclusions

- `composeGroundedReply` now returns each selected sentence/code unit with its source.
- `assessEvidence` normalizes claim text and checks it against the **named source** first, then any provided source. A claim is `direct` only when its text is actually present; otherwise it is `unsupported`.
- Metadata reports counts for direct claims, unsupported claims, conflicts and uncertainty, plus source/status provenance. It does not expose claim text or chain-of-thought.
- If a composed reply contains an unsupported claim, `createReply` keeps the accepted primary memory instead and records `fallback`.
- The distinction between direct, inferred, unverified and contradicted is explicit in the metadata. Inference is currently `0`: this patch only certifies copied claims; it does not invent new inferred claims.

### 4.4. Contradiction handling

Existing `selectEvidence` numeric/negation conflict detection now reaches the answer:

- `why.reasoning.contradicted` and `uncertainty: "sources disagree"`;
- conflict source/reason in metadata;
- a short answer caveat: another local memory disagrees and the disagreement is not resolved here;
- explicit premise contradictions are answered as contradictions.

No source is selected by frequency, and no conflict is silently resolved. Source reliability, publication date, scope and directness are not available in the corpus metadata, so they are not invented.

### 4.5. Causal and relational caution

A direct causal question about a temporal sequence returns that the sequence does not establish causation and that other causes are not ruled out. It does not infer a cause from correlation and does not claim positive causal knowledge without evidence. Broader similarity/difference, dependency and process reasoning remains retrieval/synthesis work, not a new inference engine.

### 4.6. Integration

- `worker/index.js` runs local tools/reasoning before page/app matching, so a math word problem cannot be turned into a page. Page revision and exact taught examples keep their existing priority.
- Reasoning answers use the existing `computed` reply shape (`via: 'tool'`, `model: 'local tool'`), so the existing route, SSE contract, metadata and client do not need a new API.
- Engine answers keep the existing accepted-memory answer path; evidence metadata is additive.

## 5. Tests executed and exact results

Final state after all edits:

- `npm run typecheck` — exit 0.
- `npm test` — **591 tests, 591 pass, 0 fail** (29.9 s).
- `npm run test:browser` — **25 tests, 25 pass, 0 fail** (29.2 s).
- `node --test tests/reasoning.test.mjs` — 11/11.
- `node --test tests/retrieval.test.mjs` — 15/15 (including new `why.reasoning` assertions).
- `npm run eval:reasoning` equivalent — **21/21 (100%)**.
- Main eval — **30/30 overall, 30/30 answer quality**, 0 unsupported claims, 24/24 evidence aligned, questions 30/30.
- Fresh eval — **27/30 overall, 29/30 answer quality**, same three pre-existing failures (`f-in-03`, `f-in-15`, `f-out-03`), 0 unsupported claims, 22/22 evidence aligned, questions 30/30.
- Retrieval benchmark — unchanged from PATCH 003: fused calib R@1 93.1 / R@5 96.6 / MRR .948; exact 100 / 100 / 1.000; fresh 89.5 / 100 / .947; abbrev 60 / 100 / .745. Evidence selection: 1,431 kept, 19 cases with a filtered near-duplicate, 14 with a filtered contradiction.

## 6. Before-and-after evaluation

Suite: `eval/reasoning.json`, authored for this patch, 21 cases. Baseline is the same route without `reasoningReply`; it still includes existing `toolReply` and the memory engine.

| set | baseline | after |
|---|---|---|
| overall | **1/21 (4.8%)** | **21/21 (100%)** |
| math | 0/9 | 9/9 |
| insufficient | 1/1 | 1/1 |
| logic | 0/10 | 10/10 |
| causal | 0/1 | 1/1 |

The original baseline file (`reasoning-baseline-2026-12-07.json`) was captured before the logic prompts were normalized to the explicit `Premises:` format and also scored 1/21. The same-suite baseline file scores 1/21, so the comparison is not caused by the prompt-format change.

Exact baseline failures included all multi-step math cases, all logic cases and the causal case; retrieval sometimes returned unrelated memories for them. Exact after results are in `eval/results/reasoning-after-2026-12-07.json`.

## 7. Remaining limitations

- **Logic is opt-in.** Natural-language conditionals without the explicit premise/question marker are left to retrieval so the prover cannot hijack ordinary technical chat. No disjunction, quantifier nesting, probabilistic reasoning, analogy, or general theorem proving.
- **Math covers stated patterns only.** No algebra with unknowns, multi-entity systems, constraint solving, or decomposition of a word problem into subquestions beyond the implemented chain. Any unhandled number rejects the tool rather than guessing.
- **Evidence validation is textual, not entailment.** A claim must appear in its source; paraphrase, semantic entailment, and inference are not certified. `inferred` is therefore always 0. The fallback path is implemented but only reachable if synthesis produces a unit not present in its source.
- **Contradiction resolution is incomplete.** The patch reports numeric/negation conflicts and premise contradictions. It does not rank source reliability, publication dates, scope, or directness, because those fields are not in the corpus. It intentionally does not pick a winner.
- **Causal support is a caution, not a causal model.** No positive cause/effect graph, temporal calculus, entity relation extraction, or similarity computation was added.
- **Heuristic scores remain heuristic.** No retrieval/reranker score was relabelled as a probability. The patch does not claim calibrated certainty.
- **No UI work.** `why.reasoning` is metadata on the existing API; there is no new reasoning panel.
- **No model or corpus retraining.** This is a deterministic reasoning layer over the existing corpus, not a new language model.

## 8. Recommended next milestone

**PATCH 005 — source-aware claim graph and contradiction policy.** Add optional source metadata (publisher, date, scope, directness) to memories, build a claim/evidence graph at composition time, and define a transparent conflict policy that can say which source is more relevant to the exact claim without frequency voting. Pair it with a natural-language reasoning mode that requires an explicit "reasoning" intent but parses ordinary premises, and with a typed arithmetic word-problem parser. That addresses the largest remaining gap: the current system can certify copied claims and reject unsupported ones, but it cannot compare the quality of two conflicting sources or handle broad natural-language deduction.


## Timeline

- time: 2026-12-07T19:18:10
  kind: decision
  summary: "Created this page: Advanced reasoning: logic, evidence and deterministic multi-step tools"
  source: created via brain create-page
  affects: [advanced-reasoning-patch-004]

- time: 2026-12-07T19:18:11
  kind: decision
  summary: "PATCH 004 adds deterministic multi-step math, explicit-premise logic, causal caution, claim validation and surfaced contradictions; reasoning eval improves from 1/21 to 21/21 with no regression in main or fresh evals."
  source: brain update-truth
  affects: [advanced-reasoning-patch-004]


## Timeline

- time: 2026-12-07T19:18:10
  kind: decision
  summary: "Created this page: Advanced reasoning: logic, evidence and deterministic multi-step tools"
  source: created via brain create-page
  affects: [advanced-reasoning-patch-004]

- time: 2026-12-07T19:18:11
  kind: decision
  summary: "PATCH 004 adds deterministic multi-step math, explicit-premise logic, causal caution, claim validation and surfaced contradictions; reasoning eval improves from 1/21 to 21/21 with no regression in main or fresh evals."
  source: brain update-truth
  affects: [advanced-reasoning-patch-004]

- time: 2026-12-07T19:21:40
  kind: decision
  summary: "PATCH 004 adds deterministic multi-step math, explicit-premise logic, causal caution, claim validation and surfaced contradictions; reasoning eval improves from 1/21 to 21/21 with no regression in main or fresh evals."
  source: brain update-truth
  affects: [advanced-reasoning-patch-004]


## Timeline

- time: 2026-12-07T19:18:10
  kind: decision
  summary: "Created this page: Advanced reasoning: logic, evidence and deterministic multi-step tools"
  source: created via brain create-page
  affects: [advanced-reasoning-patch-004]

- time: 2026-12-07T19:18:11
  kind: decision
  summary: "PATCH 004 adds deterministic multi-step math, explicit-premise logic, causal caution, claim validation and surfaced contradictions; reasoning eval improves from 1/21 to 21/21 with no regression in main or fresh evals."
  source: brain update-truth
  affects: [advanced-reasoning-patch-004]

- time: 2026-12-07T19:21:40
  kind: decision
  summary: "PATCH 004 adds deterministic multi-step math, explicit-premise logic, causal caution, claim validation and surfaced contradictions; reasoning eval improves from 1/21 to 21/21 with no regression in main or fresh evals."
  source: brain update-truth
  affects: [advanced-reasoning-patch-004]

- time: 2026-12-07T19:24:39
  kind: decision
  summary: "PATCH 004 adds deterministic multi-step math, explicit-premise logic, causal caution, claim validation and surfaced contradictions; reasoning eval improves from 1/21 to 21/21 with no regression in main or fresh evals."
  source: brain update-truth
  affects: [advanced-reasoning-patch-004]

## 9. Independent verification (2026-12-07)

The verification pass reproduced the reported 585/585 Node tests, 25/25 browser tests, typecheck exit 0, 21/21 reasoning after, 1/21 baseline, and the main/fresh counts exactly before repairs. It then found and fixed three gaps:

- computed replies had no `why.reasoning` metadata; they now expose `{ kind: 'deterministic', tool, verified, result?, steps?, premises?, circular? }` without parser state;
- the one-step "jacket costs $80, 25% off" prompt was still being turned into a page, and page briefs that mention prices could be intercepted; a math-question guard and explicit build-intent guard now separate the two;
- evidence-insufficient answers had no explicit abstention metadata; an unknown result now reports `{ kind: 'insufficient-evidence', tool, reason, insufficient: true }`.

The one-step word problem is now guarded out of both the new reasoning tools and the page builder; it remains an honest miss rather than being silently turned into a page. The existing single-step percentage tool is unchanged.  `createReply` now has a composer seam (`compose`) used to exercise a deliberately tampered composed answer; the test confirms the tampered sentence is rejected and the primary answer is kept with `why.reasoning.fallback`.

The test additions raise the final Node count from 585 to **591**; the earlier 585/585 result was accurate for the code it measured, but the verification suite is now larger.


## Timeline

- time: 2026-12-07T19:18:10
  kind: decision
  summary: "Created this page: Advanced reasoning: logic, evidence and deterministic multi-step tools"
  source: created via brain create-page
  affects: [advanced-reasoning-patch-004]

- time: 2026-12-07T19:18:11
  kind: decision
  summary: "PATCH 004 adds deterministic multi-step math, explicit-premise logic, causal caution, claim validation and surfaced contradictions; reasoning eval improves from 1/21 to 21/21 with no regression in main or fresh evals."
  source: brain update-truth
  affects: [advanced-reasoning-patch-004]

- time: 2026-12-07T19:21:40
  kind: decision
  summary: "PATCH 004 adds deterministic multi-step math, explicit-premise logic, causal caution, claim validation and surfaced contradictions; reasoning eval improves from 1/21 to 21/21 with no regression in main or fresh evals."
  source: brain update-truth
  affects: [advanced-reasoning-patch-004]

- time: 2026-12-07T19:24:39
  kind: decision
  summary: "PATCH 004 adds deterministic multi-step math, explicit-premise logic, causal caution, claim validation and surfaced contradictions; reasoning eval improves from 1/21 to 21/21 with no regression in main or fresh evals."
  source: brain update-truth
  affects: [advanced-reasoning-patch-004]

- time: 2026-12-07T19:48:51
  kind: decision
  summary: "PATCH 004 adds deterministic multi-step math, explicit-premise logic, causal caution, claim validation and surfaced contradictions; independently re-verified, repaired computed metadata, page-intent separation, insufficient-evidence metadata and tampered-claim fallback; final 591/591 tests."
  source: brain update-truth
  affects: [advanced-reasoning-patch-004]


## Timeline

- time: 2026-12-07T19:18:10
  kind: decision
  summary: "Created this page: Advanced reasoning: logic, evidence and deterministic multi-step tools"
  source: created via brain create-page
  affects: [advanced-reasoning-patch-004]

- time: 2026-12-07T19:18:11
  kind: decision
  summary: "PATCH 004 adds deterministic multi-step math, explicit-premise logic, causal caution, claim validation and surfaced contradictions; reasoning eval improves from 1/21 to 21/21 with no regression in main or fresh evals."
  source: brain update-truth
  affects: [advanced-reasoning-patch-004]

- time: 2026-12-07T19:21:40
  kind: decision
  summary: "PATCH 004 adds deterministic multi-step math, explicit-premise logic, causal caution, claim validation and surfaced contradictions; reasoning eval improves from 1/21 to 21/21 with no regression in main or fresh evals."
  source: brain update-truth
  affects: [advanced-reasoning-patch-004]

- time: 2026-12-07T19:24:39
  kind: decision
  summary: "PATCH 004 adds deterministic multi-step math, explicit-premise logic, causal caution, claim validation and surfaced contradictions; reasoning eval improves from 1/21 to 21/21 with no regression in main or fresh evals."
  source: brain update-truth
  affects: [advanced-reasoning-patch-004]

- time: 2026-12-07T19:48:51
  kind: decision
  summary: "PATCH 004 adds deterministic multi-step math, explicit-premise logic, causal caution, claim validation and surfaced contradictions; independently re-verified, repaired computed metadata, page-intent separation, insufficient-evidence metadata and tampered-claim fallback; final 591/591 tests."
  source: brain update-truth
  affects: [advanced-reasoning-patch-004]

- time: 2026-12-07T19:52:28
  kind: decision
  summary: "PATCH 004 adds deterministic multi-step math, explicit-premise logic, causal caution, claim validation and surfaced contradictions; independently re-verified, repaired computed metadata, page-intent separation, insufficient-evidence metadata and tampered-claim fallback; final 591/591 tests."
  source: brain update-truth
  affects: [advanced-reasoning-patch-004]
