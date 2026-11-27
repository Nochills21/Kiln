# Failure-driven curriculum

Status: **design for approval**. No code is changed by this document.

## Goal

Spend teacher batches on what Kiln is measurably missing. Today the loop rotates through a fixed topic bank and a skill curriculum regardless of the current gate report, so a persistent gate failure can sit untouched while unrelated topics are taught.

This design turns failures into teacher topics, bounded by three attempts, without weakening the held-out gate or turning the blind sets into a tuning loop.

## Settled defaults

| Decision | Default |
| --- | --- |
| What drives topics | Failures in the **gate sets** only: `main` (`eval/set.json`) and `fresh` (`eval/fresh.json`) |
| Blind holdouts | Read and **reported only**; never enqueue topics and never train on them |
| Manual misses | A manually maintained local file for **v1**; no automatic capture from chat |
| Attempt cap | **3 attempts**, then the item is demoted and no longer auto-selected |

These are the recommended defaults and the rest of this document assumes them.

## Current behavior

`scripts/knowledge-loop.mjs`:

1. Runs a baseline gate with `evaluateAll()`.
2. Picks a skill topic on skill batches, otherwise a topic from `model/topics.json` or the built-in default list.
3. Runs `scripts/distill.mjs`, retrains, rebuilds memory vectors.
4. Re-runs both gate sets and accepts only when aggregate counts do not regress.
5. On rejection, restores corpus, weights, and vectors.

`scripts/eval.mjs --out` already writes the evidence this design needs:

- `cases[]`: every case with `id`, `domain`, `prompt`, `mode`, `score`, `correct`, and `reason`.
- `failures[]`: the failing subset with `id`, `domain`, `prompt`, `mode`, `score`, and `reason`.

The loop currently throws that detail away and keeps only four counts.

`scripts/frozen.mjs` already verifies a frozen set against its manifest and verifies that a one-shot score artifact belongs to that set. The loop can report blind results without ever re-scoring them.

## Sources and precedence

One curriculum item per non-skill batch, in this order:

1. **Active gate failures** — `main` first, then `fresh`, round-robin across active items.
2. **Active manual misses** — round-robin after gate items.
3. **Topic bank** — the existing fallback when no curriculum item is active.

Skill batches keep their current cadence (`KILN_TEACH_SKILL_EVERY`, default every second batch). The failure curriculum fills the **non-skill** slots; it does not remove skills or shorten their rotation. If skills are disabled, every batch can be failure-driven.

Rationale: gate failures are measured and held out, so they outrank an unverified manual note. Manual misses are still explicit human signal and outrank the generic topic bank.

A failing case is identified by `gate:<set>:<caseId>`, so the same prompt failing in both sets produces two independent items and two independent attempt counters.

## Data

### Curriculum queue: `.kiln/curriculum.json`

Local runtime state, not model data. Atomic writes only (`tmp` + rename). Missing file means an empty queue.

```json
{
  "version": 1,
  "cursor": 0,
  "items": [
    {
      "key": "gate:main:in-09",
      "source": "gate",
      "set": "main",
      "caseId": "in-09",
      "topic": "teaching the cost and hardware trade-offs behind: cost, cheap, local, cpu",
      "attempts": 0,
      "status": "active",
      "firstSeen": "2026-11-22T10:00:00.000Z",
      "lastAttempt": null,
      "lastOutcome": null,
      "demotedAt": null,
      "reason": null
    }
  ]
}
```

- `status` is `active` or `demoted`. Resolved items are removed and logged, not retained.
- `topic` is fixed when the item is created. Retries use the same wording so results are comparable.
- `cursor` gives round-robin selection across restarts. After an attempt, the item moves behind the other active items.
- `reason` records why an item was demoted or could not be enqueued.
- A corrupt queue is renamed to `.kiln/curriculum.corrupt-<timestamp>.json`, logged, and replaced with an empty queue. It is never silently overwritten.

A manual reset is deleting `.kiln/curriculum.json` (or deleting one item). Demotion is sticky across restarts by design; it is not permanent if the operator removes the item.

### Manual misses: `.kiln/manual-misses.json`

Local input, not shipped with the project. It is read at startup and before each batch, so a newly filed miss joins without a restart.

```json
{
  "version": 1,
  "misses": [
    {
      "id": "m-001",
      "topic": "how a heat pump moves heat instead of burning fuel",
      "prompt": "Why does my heat pump feel cold?",
      "note": "answered with boiler advice",
      "filedAt": "2026-11-22T10:00:00.000Z"
    }
  ]
}
```

- `id` and `topic` are required. `topic` is the only field sent to the teacher.
- `prompt` is optional local reproduction context. It is never included in the teacher topic.
- Missing or malformed file: log once per session, ignore it, and continue with gate items/skills/topics.
- A manual item with the same normalized topic as an active gate item is skipped; the measured gate item wins.
- Manual items have no automatic pass check. They get the same 3-attempt cap and are then demoted with `reason: "manual_unverified"`. The operator removes the file entry or queue item to retry.

There is deliberately no chat endpoint, account UI, or automatic miss capture in v1. Filing a miss means editing this file.

## Turning a failure into a topic

The gate prompt is held out. It must not become the teacher topic, and it must not reach the teacher as context.

`topicForCase(testCase, failure)`:

1. **Behaviour case** (`testCase.behavior` present) → not enqueued. A failure here is a `worker/behavior.js` issue, not a trainable memory. Report as `curriculum: "behaviour"`.
2. **Out-of-domain failure** → `"recognising when a request is outside Kiln's knowledge and refusing honestly without inventing an answer"`.
3. **Expected concepts** — `testCase.expect` (main) or `testCase.accept` (fresh), first four, normalized and trimmed:
   - `mode === "unknown"` → `"teaching the concept behind: <concepts>"`.
   - any other incorrect mode → `"telling apart a correct answer about <concepts> from a nearby but wrong memory"`.
4. **No expected concepts** (and not case 1 or 2) → not enqueued. Report `curriculum: "needs_topic"` instead of spending a batch on a content-free topic.

Every generated topic ends with:

> Teach it with a fresh worked example. Do not reuse or paraphrase the assessment question.

The exact gate prompt is never stored in the queue, written to status, or passed to `distill.mjs`. The `expect`/`accept` phrases are already in the repository and describe the capability, not the question.

## Held-out contamination guard

Deriving topics from gate failures creates a new way to accidentally teach to the test: a teacher can still write a pair that closely matches a held-out question even when the topic is sanitized.

Add a guard to `scripts/distill.mjs` for **every** distillation, curriculum or not:

- References: all prompts from `eval/set.json`, `eval/fresh.json`, `eval/calib.json`, `eval/blind-holdout.json`, and `eval/blind-aliases.json`.
- Normalize and compare with Jaccard word overlap, reusing `scripts/holdout.mjs`.
- Reject a generated pair at **0.7** overlap (or an exact normalized match), before it is added to the corpus.
- Log only the rejected pair's number and the matching case ID/score, not the held-out prompt.
- A curriculum batch fails closed if the gate or blind reference files cannot be loaded; a generic manual distill only logs the skipped optional file. The loop passes `--strict-heldout` for curriculum batches so this distinction is explicit rather than inferred from the topic text.

Reading blind prompts locally for this guard is not training on them. The guard prevents training data from becoming a paraphrase of a blind question, which would invalidate the one-shot score. It is a lexical backstop, not proof: it reduces near-copy leakage but cannot detect a semantic paraphrase, so gate surprises still need human review before the next blind freeze.

## Loop integration

### Gate reports carry case detail

Refactor `runEval()` to return:

```js
{
  metrics: { in, inTotal, out, outTotal },
  cases: report.cases,
  failures: report.failures
}
```

`evaluateAll()` returns `{ main, fresh }` reports. `noRegression()` and `summary()` read `.metrics`; the baseline continues to compare the same four counts as today. The gate's acceptance policy is unchanged.

### Startup

1. Run the baseline gate. If it fails to run, block the loop exactly as today.
2. Read the queue and manual misses.
3. Reconcile gate failures from the **baseline** report:
   - New failing trainable cases become active items with `attempts: 0`.
   - Behaviour and `needs_topic` failures are reported but not enqueued.
   - Existing active items that now pass are removed and logged as resolved.
   - Existing demoted items stay demoted unless their case now passes, in which case they are removed as resolved.
   - Items whose case no longer exists in the eval set are removed as `retired`.
4. Add new manual items not already represented.
5. Print the blind report from the registered one-shot artifacts.

If `--no-gate` / `KILN_TEACH_GATE=off` is set, the failure curriculum is disabled for that session; manual items are not taught without a gate to verify the result. Skills/topics behave exactly as today and a line is logged explaining why.

### Selection

- On a skill batch, run the skill as today. Do not consume a curriculum attempt.
- On a non-skill batch:
  - Pick the next active gate item round-robin (`main`/`fresh` interleaved), else the next active manual item.
  - Otherwise use the existing topic bank.
- Curriculum batches are **teacher-only**. Do not add `--research`; neither the gate prompt nor web evidence is needed to teach the concept, and this keeps the lesson reproducible. Add `--strict-heldout` so a missing gate/blind reference file fails the batch instead of silently skipping the contamination check.
- Record `current: { key, source, attempts }` in status and the log line before distillation.

### After a batch

**Distillation failed before any gate result:** no attempt is consumed. Rotate the item to the back of its queue and continue the existing failure handling.

**Gate evaluated the candidate:**

- **Accepted:** `after` is live.
  - If the targeted gate case is now correct, remove the item as resolved.
  - Otherwise increment `attempts` for the targeted item.
  - Reconcile all gate failures from `after` (new failures may be enqueued; other cases may resolve).
  - `baseline = after.metrics`.
- **Rejected / rolled back:** the candidate is not live.
  - Increment the targeted item's attempts (the lesson did not survive the gate).
  - Do **not** enqueue failures from the rejected candidate report; those failures describe code that was rolled back.
  - Restore files as today.
- **Gate command/eval error:** no attempt is consumed; record `lastOutcome: "eval_error"`, rotate the item, restore, and let the existing consecutive-failure handling decide whether to stop.

For a **manual item**, there is no case to check: every completed gate-evaluated batch counts as one attempt; after 3 it is demoted with `manual_unverified`.

After incrementing:

- `attempts >= 3` → `status: "demoted"`, `demotedAt` set, reason `attempt_cap` (gate) or `manual_unverified` (manual). Log it. It is never selected again automatically.
- A demoted gate item that passes incidentally in a later accepted gate is removed as resolved.

### Status

Extend `writeStatus()` with:

```json
"curriculum": {
  "active": 2,
  "demoted": 1,
  "current": { "key": "gate:fresh:f-in-09", "attempts": 1, "source": "gate" },
  "demotedItems": [
    { "key": "gate:main:in-16", "attempts": 3, "reason": "attempt_cap" }
  ]
},
"blind": [
  { "id": "blind-holdout", "state": "scored", "pairs": 1249, "failures": ["b-03"] },
  { "id": "blind-aliases", "state": "unscored", "failures": [] }
]
```

No prompts, answers, or held-out question text in status. Log lines may name case IDs and topic text.

`--dry-run` prints the gate failures that would be enqueued, the manual items, the demoted list, and the blind report. It writes nothing.

## Blind reporting

At startup and at loop end, for each entry in `FROZEN_SETS`:

1. Verify the frozen set and manifest with `verifyFrozenSet()`.
2. If the registered score artifact exists, verify its cases with `scoreArtifactMatchesSet()`, then read its `cases[]` and list failures by ID, domain, mode, and reason.
3. If no artifact exists, report `state: "unscored"`.
4. If verification fails, report `state: "invalid"` with the error; do not use its numbers and do not stop the teacher loop.

Never call `eval.mjs --holdout` from the loop. Never enqueue a blind failure. Blind items do not affect attempts, demotion, or topic selection. Using a blind failure to choose a topic would turn a one-shot holdout into a tuning signal, which is exactly what the freeze guard exists to prevent.

`npm run report:card` remains the human-facing report; the loop status is the operational summary.

## Failure classes

| Failure | Enqueued? | Reason |
| --- | --- | --- |
| Gate in-domain refused (`unknown`) | Yes | Missing capability; topic from `expect`/`accept` |
| Gate in-domain wrong recall | Yes | Near-neighbour confusion; topic from `expect`/`accept` |
| Gate out-of-domain answered | Yes | Refusal behaviour; generic null-answer topic |
| Gate behaviour case failed | No | Code behaviour, not a memory; report only |
| Gate case with no expected concepts | No | `needs_topic`; report only |
| Blind failure (any) | No | Report only, by default |
| Manual miss | Yes | Owner-authored topic; 3-attempt cap |
| Distill/eval infrastructure failure | No | Not a curriculum attempt |

## Tests to add at build time

`tests/curriculum.test.mjs` (pure, no teacher/network):

- A gate failure creates one item; a blind failure with the same shape creates none.
- Topic derivation uses `expect`/`accept` and never contains the case prompt.
- Behaviour and no-concept failures are reported, not enqueued.
- Round-robin picks `main`, then `fresh`, then manual; skill batches do not consume attempts.
- Three failed attempts demote; a fourth batch does not select it.
- A passing case resolves an active item and a demoted item.
- A rejected candidate's new failures are not enqueued.
- A missing/corrupt manual file and queue file degrade without throwing.
- A manual item is demoted after three attempts with `manual_unverified`.

`tests/distill-contamination.test.mjs`:

- A generated pair identical or ≥0.7 similar to a gate prompt is rejected.
- The same against a blind prompt is rejected.
- An unrelated pair still passes.
- Missing gate reference files fail a curriculum batch closed.

`tests/knowledge-loop-curriculum.test.mjs` (integration, stub eval/distill):

- Status contains active/demoted counts and the blind report.
- Blind failures never change the queue.
- A curriculum batch uses a teacher-only call (no research flag).
- Gate metrics/acceptance behavior is unchanged when the feature is off.

## Files

| File | Change |
| --- | --- |
| `scripts/curriculum.mjs` | New: queue read/write, manual misses, topic derivation, reconcile, select, attempt/demote |
| `scripts/knowledge-loop.mjs` | Gate case detail, selection, reconciliation, attempt accounting, status, dry-run |
| `scripts/distill.mjs` | Held-out contamination guard |
| `scripts/frozen.mjs` | Reused for verified blind reporting |
| `scripts/holdout.mjs` | Reused normalization/Jaccard helpers |
| `tests/curriculum.test.mjs` | New pure tests |
| `tests/distill-contamination.test.mjs` | New guard tests |
| `tests/knowledge-loop-curriculum.test.mjs` | New loop integration tests |
| `.kiln/curriculum.json` | Local runtime queue (not shipped) |
| `.kiln/manual-misses.json` | Local manual input (not shipped) |

## Rollout

- Feature is **on by default when the gate is on**, but it has no effect while the gate has no trainable failures. Current main/fresh are clean, so behavior starts unchanged.
- Watch the first sessions for demotions, `needs_topic`, and contamination rejections. A demotion is expected after three unsuccessful attempts, not a loop failure.
- `KILN_TEACH_CURRICULUM=off` disables the feature and restores the pre-change topic/skill rotation.
- Do not widen the attempt cap, auto-reset demotions, or feed blind failures into the queue without a new design review.

## Out of scope

- Automatically capturing real chat misses (v1 uses the manual file only).
- Scoring or re-scoring blind sets, or using them for topics.
- Changing the gate's aggregate acceptance rule.
- Semantic/vector changes or corpus promotion.
- Automatic verification of manual misses.
- A UI or API for filing/curriculum management.
- Retrying demoted items without operator action.

## Definition of done (for the later build)

- A failing gate case creates an active item; the same failure in a blind artifact does not.
- The queue survives restarts; 3 attempts demote; passing resolves; rejected candidates cannot inject new failures.
- No gate or blind prompt is used as a teacher topic, and the contamination guard rejects near-duplicate generated pairs.
- `--dry-run` shows the queue and blind report without writing.
- Status/logs expose active, demoted, and blind failures without prompts.
- `npm test` and `npm run typecheck` pass; main/fresh gate counts are unchanged when the feature is off.
