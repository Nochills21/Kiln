# Margin-based abstention

Status: design ready, not implemented.

When two trained memories explain a question almost equally well, Kiln should
ask which one the person meant instead of silently picking a winner. This is a
**disambiguation policy**, not an accuracy fix. It changes what the chat route
does with a close lexical result; it does not change retrieval scores, the
corpus, or the eval gate.

## Why the scope is narrow

Measured on the 60 eval cases (46 with a recalled winner, 1,227-pair model):

| Gap between top two | Cases | Currently correct |
| --- | --- | --- |
| 0 | 4 (in-04, in-22, f-in-14, f-in-19) | 4 |
| 0.047 | 1 (in-16) | 1 |
| 0.060 | 1 (in-24) | 1 |
| 0.072 | 1 (in-21) | 1 |
| > 0.1 | 33 | 33 |

Two facts shaped the design:

1. **Near-ties are not where the wrong answers were.** The known in-09 failure
   had a gap of 0.261 and was a single confident winner. Margin abstention would
   not have caught it; the cost/CPU synonym fix did.
2. **A naive rule would turn correct answers into questions.** Every measured
   tie is currently answered correctly. The policy is only defensible because a
   tie with two *different* answers is genuinely ambiguous to a reader, even
   when the eval's keyword check accepts either.

After excluding deliberate evidence (`alias`, `rare-slot`, `phrasing`, user
examples) and ties where the two answers say the same thing, the rule fires on
**3 of 60 cases (5%)** at a 0.05 margin, and **4 of 60 (7%)** at 0.08. All are
currently correct. That is the expected cost, not a hidden regression.

## Rule

A recalled reply is ambiguous when all of these hold:

- `mode === 'recalled'` and `via === null` (lexical winner, no deliberate path).
- The winner is not a user example (`own`) and not a shared pair (`shared`).
- A runner-up exists with a different source that **also passes the answer
  gate**: `hits >= 2` and (`score >= 0.4` or `coverage >= 0.6`). This is the same
  `answers()` predicate the engine uses for the winner.
- Neither candidate is `own` or `shared`.
- `winner.score - runner.score < AMBIGUITY_MARGIN` (default **0.05**, override
  with `KILN_AMBIGUITY_MARGIN`).
- The two answers disagree: Jaccard overlap of their stemmed content words
  (stopwords removed) is **< 0.5**. Duplicate memories that tie at 0 while saying
  the same thing must simply answer.

`alias`, `phrasing`, `rare-slot`, `meaning`, `rerank`, and `own` winners are
excluded because each is a deliberate signal; second-guessing them would undo
work the corpus already did. Shared winners are excluded because their prompts
belong to another account.

The margin is absolute, not a ratio: scores are bounded to `[0, 1]` and a ratio
would make low-scoring ties look safer than they are.

## Behavior

- **Close tie → ask.** The reply becomes `mode: 'unsure'`, `via: 'ambiguous'`.
  The text is a short prompt ("I have two close matches. Which did you mean?")
  and two buttons carry the candidate questions.
- **No local answer → research.** Unchanged: `mode === 'unknown'` still triggers
  the private research fallback when configured.
- **No automatic web call for a tie.** Research costs up to ~12 s and the tie is
  between two *known* memories; a one-tap choice is faster and keeps the answer
  local. If the user wants the web, they can ask.
- An `unsure` reply is **never learned**. It teaches nothing about the model's
  voice, and replaying a clarifying question would poison the local examples.

## File map

| File | Change |
| --- | --- |
| `worker/ambiguity.js` | New: answer overlap + pure ambiguity decision |
| `worker/engine.js` | Find an accepted runner-up; attach internal `confidence` |
| `worker/index.js` | Convert a flagged recall to `unsure`; expose `alternatives` |
| `worker/thinking.js` | `ambiguous` / `local-clarify` plan branch |
| `public/app.js` | Mode label, alternatives rendering, `data-ask` handler, stream field |
| `public/learning.js` | Add `unsure` to `UNTRAINABLE_MODES` |
| `public/styles.css` | Alternate-question button row |
| `scripts/report-ambiguity.mjs` | New: ask-rate report, not a gate |
| `tests/ambiguity.test.mjs` | New: pure rule tests |
| `tests/chat-route.test.mjs` | Unsure route + no research call |
| `tests/learning.test.mjs` | `unsure` is never learned |

## Engine changes

New pure module `worker/ambiguity.js`:

```js
export const ANSWER_OVERLAP = 0.5;

export function contentOverlap(left, right) {
  // tokenize -> filter stopwords -> stem -> Jaccard
}

export function ambiguityOf({ winner, runnerUp, margin }) {
  // assumes both candidates already passed answers()
  // returns null or { margin, options: [{ prompt, answer, score }] }
}
```

`createReply` in `worker/engine.js`, after the accepted `winner` is chosen and
before composition:

```js
const confidence = ambiguityOf({
  winner: best,
  runnerUp: acceptedRunnerUp,   // first ranked doc with answers() and a different source
  margin: AMBIGUITY_MARGIN,     // 0.05, env-overridable
});
if (confidence) reply.confidence = confidence;
```

`confidence` is **not** added to `why` and **not** sent in chat metadata. It is
an internal decision object; the route turns it into the public
`alternatives` array. `why` keeps its current shape and privacy rules.

`scripts/eval.mjs` calls `createReply` directly, so its scores and the gate are
unchanged by this feature.

## Route changes

In `worker/index.js`, after `reply = answerFor(query)` and before the
`unknown` research branch:

```js
if (reply.mode === 'recalled' && reply.confidence) {
  reply = clarifyReply(reply);
}
```

`clarifyReply` builds a normal streamable reply. The engine's `chunkText` is
internal; export it or use `text.match(/\S+\s*/g)` in the route so the stream
has the same chunk shape as every other reply:

```js
{
  mode: 'unsure',
  score: reply.score,
  via: 'ambiguous',
  source: null,
  teacher: null,
  tokens: tokenize(text),
  chunks: chunkText(text),
  why: reply.why,
  alternatives: reply.confidence.options.map(({ prompt }) => ({ prompt })),
}
```

Metadata adds `alternatives` (prompts only) and omits `confidence`. The client
shortens each label with the existing `suggestionPhrase()`; the full prompt is
the click payload, so the chosen question stays precise.

`worker/thinking.js` gets an `unsure` branch before the generic miss:

- intent: `ambiguous`
- route: `local-clarify`
- steps: "Two trained memories passed the confidence gate within 0.05 of each
  other." / "Asked which one the user meant instead of choosing silently."

Multi-part turns keep the current behavior: `combineReplies` only combines
`recalled`/`combined` parts, so an ambiguous part falls back to the single
reply path and is handled by the same rule.

## Client changes

`public/app.js`:

- `MODE_LABELS.unsure = 'needs a nudge'`.
- After the prose, render `message.alternatives` as
  `<div class="alternatives"><button data-ask="<full prompt>"><short label></button>…</div>`.
- Delegate `[data-ask]`: set the composer to the full prompt (no
  "Tell me more about:" prefix), submit, refuse while streaming.
- `public/learning.js`: add `'unsure'` to `UNTRAINABLE_MODES`.
- `readStream` stores `meta.alternatives` alongside `citations`/`why`.
- `public/styles.css`: `.alternatives` row using the existing suggestion button
  treatment, full-width on narrow screens.

## Tests

1. `tests/ambiguity.test.mjs` (new, pure): overlap ignores stopwords and stems;
   two different answers at gap 0 are flagged; same answer is not; gap 0.1 is
   not; a runner-up that fails the gate is not; alias/phrasing/rare-slot/own/
   shared winners are not.
2. `tests/chat-route.test.mjs`: a synthetic ambiguous reply returns
   `mode: 'unsure'` with two `alternatives`, no research fetch; `unknown` still
   researches; `why` still hides shared prompts.
3. `tests/learning.test.mjs`: `isTrainableExchange(..., 'unsure')` is false and
   `learnFromExchange` leaves the model unchanged.
4. `scripts/report-ambiguity.mjs`: runs both eval sets through the policy and
   prints asks by correct/wrong and by margin bucket. Report only, never a gate.
5. Live check: one close pair (e.g. in-22 or in-16), click each alternative,
   confirm the sent message is the full candidate question and that an `unsure`
   exchange creates no learned example.

## Rollout

- Ship behind `KILN_AMBIGUITY=off` by default; enable with `KILN_AMBIGUITY=on`.
  The report gives the ask rate on real weights before anyone turns it on.
- No D1, corpus, weights, vector, or eval-set changes.
- If the ask rate exceeds ~10% on main/fresh, lower the margin to 0.03 or stop;
  do not widen the gate to compensate.

## Out of scope

- Learning from which alternative the user picks.
- Auto-research for ties.
- Cross-path (lexical vs semantic) disagreement; semantic candidates are
  excluded in this version.
- Corpus promotion or retraining triggered by abstention.

## Definition of done

- Ambiguity is computed in the engine from the same gate used to accept the
  winner, and the engine's reply mode/scores are unchanged otherwise.
- The route returns `unsure` + two alternatives only for the rule above.
- The client can send either candidate question in one click.
- `unsure` never becomes training data.
- Main and fresh eval results are identical with the feature on and off.
- `report-ambiguity` shows the ask rate and no wrong answer is counted as fixed.
