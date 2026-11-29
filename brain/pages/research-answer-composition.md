---
id: research-answer-composition
title: "Research answers: one paragraph led by the answering sentence"
category: decision
status: active
created: "2026-11-29T13:19:57"
updated: "2026-11-29T13:19:57"
---

<!-- compiled_truth -->
## Shape

`composeAnswer` in `worker/research.js` writes 2–3 sentences as one paragraph,
each carrying its own citation (`sentence [n]`). `renumberAnswer` numbers by
first mention, so the lead is always `[1]` and the citations array is ordered by
the paragraph, not by search rank. Previously sentences were grouped per source
in search order, which is why the first result's abstract opening led.

## Ranking

All candidates, from every source, go into one pool and are scored:

- query-term coverage (dominant), plus the raw overlap count;
- `authority(url)`: gov/int, `docs|developer|support.` hosts, wikipedia/mdn;
- a bonus for starting with a query term, because definitions answer directly;
- a small bonus for a figure, a decay by search rank, a penalty past 240 chars.

The lead is the global top, so a direct answer in result three beats a generic
opening in result one.

## Filters

- **Boilerplate**, anchored at the start: "In recent years", "This paper
  presents/investigates…", "The purpose of this study", "We propose/present…",
  and copyright / open-access / keywords / received / conflict-of-interest / DOI
  lines. These describe the paper, not the subject, so they are never evidence.
- **Fragments**: sentences that start lowercase (the split at "e.g."), and the
  existing 40–320 character bounds.
- **Duplicates**: `sameClaim` (Jaccard ≥ 0.8, or ≥ 0.9 containment, on stemmed
  stopword-filtered tokens) drops a federated record repeating an abstract and a
  sentence that only re-orders another. `addsLittle` then drops a sentence whose
  content words are ≥ 70% already used and that brings no figure, which is what
  keeps a second source's re-worded definition out of a short paragraph.
- **Balance**: at most two sentences per source, and the second sentence prefers
  a different source when its score is within 40% of the lead's.
- **Whole sentences only** at `MAX_ANSWER_CHARS` (1200): trailing sentences are
  dropped rather than sliced mid-word.

## Evidence

`tests/research-worker.test.mjs` (14 total): the lead is the answering sentence
while the abstract's "In recent years" and "This paper presents" are absent; a
claim repeated across two records appears once; a three-source answer is one
paragraph of 2–3 sentences with a citation after every sentence and no newline;
citation numbers ascend with first mention and the lead source becomes `[1]`.
Full suite 542/542. Rendered samples on 2026-11-29: a heat-pump question led with
the docs definition instead of the ScienceDirect abstract and cited
`[1] (docs) … [2] (journal)`; "what is a cache" dropped Mozilla's re-worded
definition and kept Wikipedia's definition plus the hit-ratio sentence.


## Timeline

- time: 2026-11-29T13:19:57
  kind: decision
  summary: "Created this page: Research answers: one paragraph led by the answering sentence"
  source: created via brain create-page
  affects: [research-answer-composition]

- time: 2026-11-29T13:19:57
  kind: decision
  summary: "Global sentence ranking, boilerplate and duplicate filters, paragraph shape, citation order"
  source: "worker/research.js, tests/research-worker.test.mjs, 2026-11-29"
  affects: [research-answer-composition]
