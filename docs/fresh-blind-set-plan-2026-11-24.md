# Fresh clean blind-set plan for the 9,086-pair model

## Goal

Measure the 9,086-pair weights on a new one-shot holdout that is clean against
**those** weights, not against a later or earlier corpus snapshot. The existing
`blind-240` cannot be reused: its `b240-u-063` case is a 0.75 word-set Jaccard
match to the 9,086 training prompt “What’s the best way to handle data caching
in a single-page application?”. It was frozen against the then-current 3,919
corpus; the 9,086 model later added the colliding memory. A new set needs the
9,086 weight docs themselves as the reference.

## Why blind-240 is not a clean reference

- `blind-240.freeze.json` records `maxInDomainSimilarity: 0.62`, but that was
  against the corpus available on 2026-11-21, not the 9,086 training docs.
- The 9,086 rescore records one 0.75 overlap: `b240-u-063` ↔
  “What's the best way to handle data caching in a single-page application?”.
- The set has already been scored and inspected. It is a historical benchmark,
  not a fresh holdout.
- Do not copy its prompts, source memories, OOD topics, or answers into the new
  set, even as “similar” examples. Exclude them at the reference-screen stage.

## Set design

Keep the same shape as blind-240 so the scores are comparable:

| Slice | Count | Gold |
|---|---:|---|
| Paraphrase of a 9,086 source memory | 60 | exactly one 9,086 source prompt |
| Unseen scenario answered by a 9,086 source | 60 | exactly one 9,086 source prompt |
| Code/framework question answered by a 9,086 source | 60 | exactly one 9,086 source prompt |
| Out-of-domain general knowledge | 60 | refusal only |
| **Total** | **240** | 180 in / 60 out |

If the decision needs better than roughly ±6 percentage points at 95% confidence,
build a 480- or 600-case companion set. Keep 240 as the primary comparable
benchmark and add cases rather than changing the primary composition.

Each in-domain case must carry:

- `acceptExact: true`
- exactly one `accept` entry, pointing to a source prompt present verbatim in
  the 9,086 weight docs
- `sourceIndex9086` and `sourcePromptSha256` (do not rely on a corpus array
  index that changes when the corpus grows)
- `sourceTeacher` for provenance

## Reference sets and exclusions

Use these as hard references:

1. **9,086 weight docs** — the model being measured. This is the primary
   reference for every lexical and semantic check.
2. **All 20,120 current corpus prompts** — secondary, to future-proof the set
   against the current model and later retrains.
3. **All existing eval prompts** — `eval/set.json`, `eval/fresh.json`,
   `eval/calib.json`, `eval/blind-holdout.json`, `eval/blind-aliases.json`,
   `eval/blind-240.json`, and the retired hybrid gate if it is still present.
4. **`model/phrasings.json` rewrites** — teacher-authored variants.
5. **Prior blind manifests’ source IDs** — do not reuse a source memory that
   already backed a blind case.

Additional exclusions:

- Every prompt in `blind-240`, plus every `blind-240` `sourceIds` memory.
- The specific pair `b240-u-063` / “data caching in a single-page application”
  and its source, so the known collision cannot recur.
- Every prompt and source in `blind-holdout`, `blind-aliases`, and the hybrid
  gate.
- All OOD topics already used by blind-240. Use a new topic list; do not recycle
  “Grand Canyon”, “roux”, “stoicism”, “apple trees”, “sourdough”, etc.

Use stable source keys (`sha256(normalize(source.prompt))` plus teacher), not
raw corpus indexes. Record both the 9,086 index and the hash in the manifest.

## Screening pipeline

The existing `freeze-broad-blind.mjs` uses word-set Jaccard at 0.7 and checks
the corpus available at generation time. The new generator should be stricter
and fail closed.

### 1. Lexical hard gate

For every candidate prompt, compute against every reference prompt:

- normalized exact equality → reject
- token-set Jaccard **≥ 0.60 → reject**
- containment (`shared / min(|A|,|B|)`) **≥ 0.80 → reject**, to catch a short
  question embedded in a longer training prompt
- shared 5-word shingle → reject if the candidate shares a distinctive
  five-word run with training text

The 0.60 threshold leaves a 0.15 margin below the known 0.75 collision. Put
0.50–0.60 matches into a manual-review queue rather than accepting them
silently. Do not lower the gate to make the quota; generate more candidates.

### 2. Semantic screen

Embed the candidate and all references with the same BGE model used by the
engine. Compute top-1 and top-5 cosine similarity. Calibrate the reject cut on
known-clean prompts (main/fresh prompts versus the same 9,086 docs) and the
known collision pair; do not invent a threshold. As a starting point, reject a
candidate above the 99.5th percentile of the clean control, and manually review
the 20 highest-scoring accepted candidates. Keep the semantic screen secondary
to the lexical gate; it catches paraphrases that share few words.

### 3. Intent verification

For every in-domain candidate, send the source question, source answer, and
candidate question to a verifier that is not the generator. It must confirm the
source answer directly answers the candidate question. Reject any “different
deliverable”, topic drift, or answer-shape mismatch. Use a second verifier or
human review for ambiguous cases.

### 4. Out-of-domain screen

- Reject technical/product vocabulary and anything about AI, software, models,
  training, websites, apps, data, or code.
- Reject above 0.45 word-set Jaccard against all references; use a lower
  semantic review queue than for in-domain prompts.
- Exclude every blind-240 OOD topic and prompt.
- Prefer topics with no cooking, gardening, geology, history, or philosophy
  overlap with the existing corpus/chat data, because those domains already
  caused false recalls in blind-240 (`roux`, `apple tree`, `Grand Canyon`).

### 5. Set-internal duplicate check

Run the same lexical and semantic screen within the new set. No two cases may
share a source memory or exceed 0.60 Jaccard. Cap repeated templates per
category (for example, no more than three “How do I …?” questions with the same
subject shape).

## Freeze and one-shot protocol

1. Generate candidates into a private cache; never print prompts to the build
   log.
2. Run all screens and write a manifest containing:
   - set SHA-256
   - composition and category counts
   - source IDs and source prompt hashes
   - reference-set names and hashes (9,086 weights, 20,120 corpus, eval/blind
     sets)
   - maximum lexical, containment, and semantic similarities
   - generator/verifier model names and seed
   - engine file hashes and weights/vector hashes used for scoring
3. Mark the set and manifest read-only.
4. Register the set in `scripts/frozen.mjs` with a new ID
   (`blind-9086-clean`), its manifest, and a new score artifact path.
5. Score once with the archived 9,086 weights and matching 9,086 vectors:
   `node scripts/eval.mjs --set eval/blind-9086-clean.json --holdout
   --weights .kiln/backups/snapshot-9086-2026-11-24/weights.js
   --vectors .kiln/backups/snapshot-9086-2026-11-24/memory-vectors.js
   --out eval/results/blind-9086-clean.json`
6. Record the engine revision (`worker/engine-core.js` and related file hashes)
   in the artifact. The historical 85 used an older engine revision; a new
   score is “9,086 weights + current engine hash”, not a reproduction of 85.
7. No second score except an audited `--rescore` with a new output path and a
   declared code/weights revision. Do not tune thresholds on this set after
   seeing the score.

## Acceptance criteria before freezing

The set is not frozen unless all of these pass:

- 240 cases: 60 paraphrase, 60 unseen, 60 code, 60 OOD.
- Every in-domain case has exactly one 9,086 source that appears verbatim in
  the 9,086 weights.
- No candidate has Jaccard ≥ 0.60, containment ≥ 0.80, or a shared five-word
  shingle with any reference.
- Semantic similarity is below the calibrated clean-control cut; the top 20
  borderline candidates were reviewed.
- No prompt or source overlaps blind-240, blind-holdout, blind-aliases, the
  hybrid gate, main, fresh, calib, or `model/phrasings.json`.
- No source ID overlaps any prior blind manifest.
- OOD prompts contain no product/technical domain vocabulary and have no
  blind-240 topic reuse.
- The generator never prints the questions; the manifest and set hash are
  written before any score exists.
- The set passes an independent `check-holdout`-style script against the 9,086
  weights and all references.

## Interpretation

Report in-domain and out-of-domain separately, and split in-domain failures into
refusals and wrong recalls. The primary comparison for the 9,086 model is the
new set’s own score; do not treat it as a replacement for the historical 85 or
91. If comparing against the current 20,120 model, score both on the same new
set with the same engine code and matching vectors; that is a paired comparison,
not a comparison to blind-240.

A 240-case set is enough for a directional check, not for narrow rankings. For a
paired McNemar comparison with meaningful power, use the 480–600 case companion
set. The set should remain untouched after its first score; all future
comparisons use the saved artifact.

## Implementation changes needed

The existing generator cannot produce this set as-is. Add a new
`scripts/freeze-clean-blind.mjs` (or parameterize `freeze-broad-blind.mjs`)
with:

- `--reference-weights` defaulting to
  `.kiln/backups/snapshot-9086-2026-11-24/weights.js`
- `--exclude-manifest` repeated for every prior blind manifest
- `--near-duplicate 0.60`, `--containment 0.80`, `--out-threshold 0.45`
- a semantic reference check using the archived 9,086 vectors
- stable source hashes instead of raw corpus indexes
- a fail-closed validation mode (`--verify`) that rechecks the set against all
  references before scoring
- a manifest writer that records code/weights/vector hashes
- a dedicated cache so blind-240’s generation cache is never reused

Keep the generation cache private and never commit generated questions before
freezing. The set should be generated after the engine/code revision is chosen,
not edited afterward to improve the score.
