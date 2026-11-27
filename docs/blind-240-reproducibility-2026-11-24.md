# Blind-240 reproducibility check (2026-11-24)

Command used for both new runs:

```bash
node scripts/eval.mjs --set eval/blind-240.json --holdout --rescore \
  --weights .kiln/backups/snapshot-9086-2026-11-24/weights.js \
  --vectors .kiln/backups/snapshot-9086-2026-11-24/memory-vectors.js \
  --out <new artifact>
```

Frozen set hash: `0c6f4dcfd06c7d4143505edc054b16aa95f9956ec9771a49eeb6da5507834fc7`.
Weights: 9,086 pairs. Vectors: matching 9,086 backup. No corpus, weights or
vectors were modified.

## Results

| Run | Artifact | Run at (UTC) | In-domain | Out-of-domain | Overall |
|---|---|---|---:|---:|---:|
| Historical 85 | `eval/results/blind-240-9086-2026-11-23-rerun.json` | 2026-11-23T17:52 | 32/180 (17.8%) | 53/60 (88.3%) | 85/240 (35.4%) |
| New run 1 | `eval/results/blind-240-9086-2026-11-24-rerun2.json` | 2026-11-24T10:10 | 35/180 (19.4%) | 55/60 (91.7%) | 90/240 (37.5%) |
| New run 2 | `eval/results/blind-240-9086-2026-11-24-rerun3.json` | 2026-11-24T10:11 | 35/180 (19.4%) | 55/60 (91.7%) | 90/240 (37.5%) |

The same 9,086 weights now score **90/240**, not 85. The current result is
deterministic: new run 1 and new run 2 have **zero case differences** in
`mode`, `score`, `source`, `correct`, or `answer` across all 240 cases.

## Refusals vs wrong recalls

| Run | In correct | In refused | In wrong recall | Out correct refusals | Out wrong recalls |
|---|---:|---:|---:|---:|---:|
| Historical 85 | 32 | 69 | 79 | 53 | 7 |
| Current 90 | 35 | 74 | 71 | 55 | 5 |

The current engine is more conservative: wrong recalls fell by 8, refusals rose
by 5, and correct in-domain answers rose by 3. Out-of-domain improved by 2.

Category totals:

| Category | Historical 85 | Current 90 |
|---|---:|---:|
| paraphrase | 13/60 | 17/60 |
| unseen | 7/60 | 6/60 |
| code | 12/60 | 12/60 |
| out | 53/60 | 55/60 |

## Why it differs: code drift, not nondeterminism

The historical artifact was written on 2026-11-23. Current
`worker/engine-core.js` was modified on 2026-11-24 and contains the
under-specified-query gate added after that run. There is no Git history in
this workspace, so the exact 2026-11-23 engine revision cannot be restored from
the repository. The 85 result is therefore a historical artifact, not a
reproducible result of the current code.

The 22 deterministic case changes are grouped below. They are not flapping
cases: both current-code runs agree on every one.

### Current gains

| Case | Cat | Historical 85 | Current 90 | Current source |
|---|---|---|---|---|
| `b240-p-014` | paraphrase | refused | correct (0.704) | How does soap remove oil? |
| `b240-p-050` | paraphrase | wrong recall | correct (0.852) | Should I use uppercase or lowercase filenames? |
| `b240-p-053` | paraphrase | refused | correct (0.659) | What does a 401 response mean? |
| `b240-p-060` | paraphrase | wrong recall | correct (0.773) | How to ignore certain files from linting? |
| `b240-out-014` | out | wrong recall | correct refusal | — |
| `b240-out-018` | out | wrong recall | correct refusal | — |
| `b240-out-046` | out | wrong recall | correct refusal | — |

### Current losses

| Case | Cat | Historical 85 | Current 90 | Current source |
|---|---|---|---|---|
| `b240-u-085` | unseen | correct (0.841) | wrong recall (0.230) | Why should I design a good error page? |
| `b240-out-043` | out | correct refusal | wrong recall (0.707) | When should I prune a shrub? |

### Abstention shifts (same correctness)

These 13 cases changed status without changing the correctness count:

- Wrong recall → refusal: `p-008`, `p-009`, `p-021`, `p-025`, `p-026`,
  `p-052`, `p-054`, `c-135`, `c-146`, `c-164`.
- Refusal → wrong recall: `u-107`, `c-123`, `c-157`.

Net: 10 wrong recalls removed, 3 added; 3 refusals removed, 10 added.

## Conclusion

**85/240 is not stable under the current engine.** The current code, with the
same 9,086 weights and vectors, is deterministic at **90/240** across two
consecutive runs. There are **no nondeterministic cases** to report.

The 22 differing cases are all deterministic consequences of the engine
revision between the 2026-11-23 artifact and the current code — most visibly
the under-specified gate, which converts marginal recalls into refusals and
fixes several out-of-domain false positives.

Do not use these reruns to tune thresholds against blind-240; it is a consumed
set. A future engine change should be evaluated on main/fresh/calib and a newly
frozen set, with the exact code and vector revision recorded in the artifact.

## Artifacts

- `eval/results/blind-240-9086-2026-11-24-rerun2.json`
- `eval/results/blind-240-9086-2026-11-24-rerun3.json`
- Logs: `.kiln/blind-240-rerun2.log`, `.kiln/blind-240-rerun3.log`

## Appendix: all 22 deterministic case changes

| Case | Cat | Historical 85 | Current 90 | Prompt | Historical source → current source |
|---|---|---|---|---|---|
| `b240-c-123` | code | refused | wrong recall | How can you verify critical CSS is reducing render-blocking resources? | — → What belongs in critical CSS? |
| `b240-c-135` | code | wrong recall | refused | What's the best way to clear multiple filters at once? | How many filters should a list view offer at once? → — |
| `b240-c-146` | code | wrong recall | refused | Why do checkout tests sometimes fail unpredictably? | How do I make a checkout form recover after a failed payment? → — |
| `b240-c-157` | code | refused | wrong recall | How can I prevent a dropdown menu from being cut off by overflow constraints? | — → What makes a dropdown menu accessible? |
| `b240-c-164` | code | wrong recall | refused | How can I create a consistent spacing system in TypeScript? | How can I enforce consistent spacing using design tokens? → — |
| `b240-out-014` | out | wrong recall (answered) | refused (correct) | Which ancient rock layer at the base of the Grand Canyon is over a billion years old? | How do I explain voting to a 10-year-old in a simple way? → — |
| `b240-out-018` | out | wrong recall (answered) | refused (correct) | What role do lactic acid bacteria play in sourdough fermentation? | What role does viewBox scaling play in rendering cost? → — |
| `b240-out-043` | out | refused (correct) | wrong recall (answered) | When is the best time of year to prune an apple tree? | — → When should I prune a shrub? |
| `b240-out-046` | out | wrong recall (answered) | refused (correct) | What do closely spaced contour lines indicate on a topographic map? | What TypeScript type represents a spacing token map? → — |
| `b240-p-008` | paraphrase | wrong recall | refused | How does layering security measures improve protection? | What is the difference between a TLS certificate and a Transport Layer Security (TLS) protocol? → — |
| `b240-p-009` | paraphrase | wrong recall | refused | What details are required to outline every stage clearly? | How do I mark required fields clearly? → — |
| `b240-p-014` | paraphrase | refused | correct | What allows soap to eliminate grease from surfaces? | — → How does soap remove oil? |
| `b240-p-021` | paraphrase | wrong recall | refused | Can you explain what a notable section of a webpage is called? | What HTML element is best for defining a section of a webpage? → — |
| `b240-p-025` | paraphrase | wrong recall | refused | Which API architecture offers superior efficiency for lightweight applications? | What should an error page for a failed API call offer? → — |
| `b240-p-026` | paraphrase | wrong recall | refused | How can I ensure dynamic adjustment of containers on handheld devices? | How to ensure consistent spacing across devices? → — |
| `b240-p-050` | paraphrase | wrong recall | correct | Is it preferable to name files with all capital letters or small letters? | How should I name my homepage file? → Should I use uppercase or lowercase filenames? |
| `b240-p-052` | paraphrase | wrong recall | refused | Why does my test work on my machine but not in the pipeline? | How can I test localStorage migrations in CI pipeline? → — |
| `b240-p-053` | paraphrase | refused | correct | What's the significance of receiving a 401 status code? | — → What does a 401 response mean? |
| `b240-p-054` | paraphrase | wrong recall | refused | What's the best way to implement navigation trails for nested pages? | How do I add a breadcrumb trail to a Next.js app for complex navigation? → — |
| `b240-p-060` | paraphrase | wrong recall | correct | What's the best way to exclude specific files from lint checks? | Can linting rules be customized for a specific project? → How to ignore certain files from linting? |
| `b240-u-085` | unseen | correct | wrong recall | Is it acceptable to add humorous elements to error pages without frustrating them? | Can I make a funny 404 page? → Why should I design a good error page? |
| `b240-u-107` | unseen | refused | wrong recall | What tools can automatically indent and organize messy HTML markup in my agency's WordPress templates? | — → What is the best way to escape html in templates? |

Total changed: 22. Two current-code runs: 0 differences.

