# Blind-240 three-run comparison (2026-11-24)

Three saved runs, all on the same frozen `eval/blind-240.json`
(SHA-256 `0c6f4dcfd06c7d4143505edc054b16aa95f9956ec9771a49eeb6da5507834fc7`):

| Label | Artifact | Weights | In-domain | Out-of-domain | Overall |
|---|---|---|---:|---:|---:|
| A — one-shot | `eval/results/blind-240.json` | 3,919 | 37/180 (20.6%) | 54/60 (90.0%) | 91/240 (37.9%) |
| B — rescore | `eval/results/blind-240-9086-2026-11-23.json` | 9,086 | 31/180 (17.2%) | 53/60 (88.3%) | 84/240 (35.0%) |
| C — rerun | `eval/results/blind-240-9086-2026-11-23-rerun.json` | 9,086 | 32/180 (17.8%) | 53/60 (88.3%) | 85/240 (35.4%) |

Status buckets: **correct**, **refused** (`mode: unknown`), **wrong recall**
(any recalled memory that is not an accepted source). Out-of-domain cases are
correct only when refused.

## Refusals vs wrong recalls

| Run | In correct | In refused | In wrong recall | Out correct refusals | Out wrong recalls |
|---|---:|---:|---:|---:|---:|
| A | 37 | 69 | 74 | 54 | 6 |
| B | 31 | 70 | 79 | 53 | 7 |
| C | 32 | 69 | 79 | 53 | 7 |

The 9,086 model did **not** become more conservative overall. In-domain
refusals are unchanged from A to C (69), while correct answers fell by 5 and
wrong recalls rose by 5 (74 → 79). The errors were redistributed, not reduced.

Category totals:

| Category | A | B | C |
|---|---:|---:|---:|
| paraphrase | 14/60 | 12/60 | 13/60 |
| unseen | 10/60 | 7/60 | 7/60 |
| code | 13/60 | 12/60 | 12/60 |
| out | 54/60 | 53/60 | 53/60 |

## 84 → 85 is one case, not a model gain

B and C are identical on 239/240 cases. The only difference is
`b240-p-024` (“Could you describe the mechanism behind a fastener with
interlocking teeth?”): B refused; C recalled “How does a zipper work?” at
0.489 and scored it correct.

The timestamps explain it. B was written at **19:14 local**; the 9,086-pair
HuggingFace vector rebuild finished at **20:00 local**
(`.kiln/embed-9086-hf.log`), and the rebuilt vectors were backed up at 20:05.
C was written at **20:52 local**. Same weights, same engine label; C is the
first run with the rebuilt 9,086 vectors. The +1 is a vector-refresh artifact,
not a retrieval-logic or weights improvement. The fair comparison to the
one-shot 91 is C’s 85.

## 91 → 85: the actual shift

In-domain transition matrix:

| A → C | Count |
|---|---:|
| correct → correct | 32 |
| correct → refused | 2 |
| correct → wrong recall | 3 |
| refused → refused | 57 |
| refused → wrong recall | 12 |
| wrong recall → refused | 10 |
| wrong recall → wrong recall | 64 |

Out-of-domain transitions: 52 correct refusals stayed correct, 2 became wrong
recalls, 5 wrong recalls stayed wrong, and 1 wrong recall became a correct
refusal. Net: 54 → 53.

So there are three separate effects:

1. **Five in-domain correct answers lost** (2 refusals, 3 wrong recalls).
2. **A precision shuffle:** 10 wrong recalls became refusals, but 12 refusals
   became wrong recalls. Net wrong recalls +5.
3. **One OOD net loss:** two correct refusals became wrong recalls; one wrong
   recall became a correct refusal.

### The five in-domain losses

| Case | Category | A | C | A source | C result |
|---|---|---|---|---|---|
| `b240-p-035` | paraphrase | correct (0.839) | refused | How to disable throttling after a test run? | — |
| `b240-c-172` | code | correct (0.467) | refused | Which CSS property controls sidenote width on large screens? | — |
| `b240-u-111` | unseen | correct (0.794) | wrong recall | What is SEO impact of temporary redirects? | How do redirects affect search rankings? |
| `b240-u-112` | unseen | correct (0.579) | wrong recall | How to handle breadcrumbs in a single-page application? | How do you implement breadcrumbs with dynamic page content? |
| `b240-u-113` | unseen | correct (0.401) | wrong recall | How to handle PWA install prompt errors on slow connections? | What is the best practice for handling error summaries on long forms for users with slow internet connections? |

The three wrong recalls are the biggest retrieval regressions: all are
**unseen**, all replace a specific gold memory with a generic sibling, and all
are confident recalls rather than abstentions.

- **u-111:** the generic “redirects affect search rankings” candidate has
  4 hits, coverage 1.0, and a phrase match. The gold “temporary redirects”
  memory has 2 hits and coverage 0.55, so the current under-specified gate
  rejects the gold but exempts the generic candidate because it has more than
  two hits.
- **u-112:** both candidates are plausible; the generic “dynamic page content”
  memory wins by 0.019 (0.584 vs 0.565). The gold has higher coverage
  (0.841 vs 0.796) and a phrase match, so this is a tie-break failure.
- **u-113:** “error summaries on long forms” wins with 4 hits (score 0.490,
  coverage 0.397); the PWA install memory has 3 hits (0.419, coverage 0.439).
  The generic candidate is exempted by the same >2-hit rule.

### The two refusals are near misses

Current-engine probe with the 9,086 weights and matching 9,086 vectors:

- **p-035:** the gold memory has semantic similarity **0.844**, but the
  runner-up is 0.729, a margin of **0.115** — just under the 0.14 semantic
  margin. Lexical scoring fell to 0.300, so semantic was the only path.
- **c-172:** the gold lexical score is **0.39785** against a 0.400 threshold;
  semantic similarity is **0.804** with a 0.099 margin. The semantic path also
  refuses to promote the same source that `best` already points at.

These two are the cheapest recoveries: they are threshold/margin near misses,
not ranking failures.

### New wrong recalls and improved abstentions

The 12 refused → wrong cases are: `p-008`, `p-009`, `p-019`, `p-021`,
`p-025`, `u-067`, `u-096`, `u-118`, `u-120`, `c-135`, `c-165`, `c-178`.
They are mostly broad paraphrases that now clear the gate but land on a
related memory. They raise wrong recalls but do not directly remove a correct
answer.

The 10 wrong recall → refused cases are: `p-002`, `p-048`, `u-083`, `u-095`,
`u-100`, `u-109`, `c-122`, `c-130`, `c-151`, `c-156`. These are improved
abstentions, but still score zero because the gold answer is not recalled.

### Out-of-domain

- `out-014` (Grand Canyon rock layer) was a correct refusal in A, became a
  wrong “voting” recall in B/C. The current under-specified gate fixes this.
- `out-039` (roux ingredients) was a correct refusal in A, became a wrong
  “bill to law” recall in B/C. The current engine still recalls a cooking
  memory (“thicken soup”) through the semantic-only path with **0 lexical
  hits and 0 coverage**, at 0.626 similarity.
- `out-041` (stoic philosophy) moved the other way: wrong recall in A,
  correct refusal in B/C.

`out-039` is not a normal retrieval failure: the recalled soup answer actually
mentions a roux. It is a domain-boundary/label problem as much as a retrieval
problem. Do not add a case-specific rule for it.

## Current-engine probe of the eight disputed cases

Run with the 9,086 weights and 9,086 vectors, current `worker/engine-core.js`,
no retraining:

| Case | Current result | Evidence |
|---|---|---|
| p-024 | correct, zipper via meaning 0.499 | semantic recall restored by matching vectors |
| p-035 | refused | gold semantic 0.844, runner-up 0.729, margin 0.115 < 0.14 |
| c-172 | refused | gold lexical 0.39785 < 0.400; semantic 0.804, margin 0.099; same source |
| u-111 | wrong recall | generic 4 hits/coverage 1.0; gold 2 hits/coverage 0.55 |
| u-112 | wrong recall | generic 0.584 vs gold 0.565; gold coverage 0.841 vs 0.796 |
| u-113 | wrong recall | generic 4 hits/0.490; gold 3 hits/0.419/coverage 0.439 |
| out-014 | correct refusal | under-specified gate rejects the voting memory |
| out-039 | wrong recall | soup memory, 0 hits, 0 coverage, semantic 0.626 |

## Smallest fixes, no retraining

These are proposals. Do not tune constants on blind-240; it is a consumed set.
Validate on main/fresh/calib plus a new frozen set.

### Fix 1 — make vector freshness explicit (proven, +1)

The 84→85 difference is exactly the missing/rebuilt 9,086 vectors. Add a
startup/eval guard: if `memoryVectors.vectors.length !== weightSet.docs.length`,
fail loudly instead of silently disabling semantic retrieval. Record the
vector count/hash in eval artifacts and rebuild vectors whenever weights
change. This is the only fix already demonstrated by the artifacts; it also
prevents future 84-vs-85-style false comparisons.

### Fix 2 — allow a high-confidence semantic near-miss (+2 likely)

In the semantic gate, add a high-confidence path alongside the 0.14 margin:

- winner similarity **≥ 0.80**
- margin **≥ 0.09**
- at least **2 lexical hits** and **coverage ≥ 0.40**, so a pure embedding
  guess cannot pass
- allow promotion when the semantic winner is the same source as `best` but
  the lexical score is just below `RECALL_THRESHOLD` (c-172)

This targets p-035 (0.844 / 0.115) and c-172 (0.804 / 0.099). Calibrate the
exact cut on clean sets, not on blind-240.

### Fix 3 — add query-specificity to the gate (+2–3 likely, needs validation)

The current `underSpecified` rule exempts any candidate with more than two
hits, which is exactly how u-111/u-113 generic siblings survive. Replace that
exemption with an IDF-weighted **query coverage** check: a candidate that
misses rare query subject tokens (temporary, 302, PWA, installation) should
not be exempt just because it matched four generic words. For near-ties such as
u-112 (0.019 apart), prefer the candidate with the phrase match and higher
memory coverage.

This is the broadest fix and needs main/fresh regression checks; it should
reduce the 12 new wrong recalls as well as the three correct→wrong losses.

### Fix 4 — do not force an OOD fix for out-039

A semantic-only recall with zero lexical evidence is risky, but p-024 is also
a zero-lexical semantic recall and is correct. There is no clean threshold that
keeps p-024 and rejects the roux/soup pair. Treat out-039 as a scope/label
issue (the answer is substantively a roux answer) or add an explicit domain
scope, not a blind-set threshold hack.

## Bottom line

- 84→85 is **one case recovered by rebuilt vectors**, not a model improvement.
- The fair 9,086 comparison is **85 vs 91**: five in-domain correct answers
  lost, in-domain refusals unchanged, wrong recalls +5.
- The biggest retrieval regressions are the three **unseen** correct→wrong
  cases (u-111, u-112, u-113), all caused by generic 3–4-hit siblings
  displacing specific gold memories.
- The cheapest recoveries are the two semantic/lexical near misses
  (p-035, c-172); the broad fix is IDF-weighted query specificity plus a
  near-tie phrase/coverage tie-break.

## Appendix: every case that changed from the one-shot to the 85 rerun

A = 91/240 one-shot (3,919). B = 84/240 rescore (9,086). C = 85/240 rerun (9,086).

| Case | Cat | A | B | C | Prompt | A source → C source |
|---|---|---|---|---|---|---|
| `b240-c-172` | code | correct | refused | refused | Which CSS setting adjusts the width of sidenotes for desktop displays? | Which CSS property controls sidenote width on large screens? → — |
| `b240-p-035` | paraphrase | correct | refused | refused | How can I turn off performance throttling once testing is complete? | How to disable throttling after a test run? → — |
| `b240-u-111` | unseen | correct | wrong recall | wrong recall | How do temporary 302 redirects affect my website's search engine rankings over time? | What is SEO impact of temporary redirects? → How do redirects affect search rankings? |
| `b240-u-112` | unseen | correct | wrong recall | wrong recall | What's the best way to implement dynamic breadcrumbs in a React single-page application? | How to handle breadcrumbs in a single-page application? → How do you implement breadcrumbs with dynamic page content? |
| `b240-u-113` | unseen | correct | wrong recall | wrong recall | How can I prevent PWA installation errors when users have unstable internet connections? | How to handle PWA install prompt errors on slow connections? → What is the best practice for handling error summaries on long forms for users with slow internet connections? |
| `b240-c-122` | code | wrong recall | refused | refused | Why does an element with explicit dimensions still cause layout shifts? | Do iframes cause cumulative layout shift? → — |
| `b240-c-130` | code | wrong recall | refused | refused | Can focus styles be applied programmatically for better accessibility? | How do I style focus states in CSS? → — |
| `b240-c-151` | code | wrong recall | refused | refused | How are validation rules distributed across workflow stages? | How do I avoid duplicating validation rules between client and server? → — |
| `b240-c-156` | code | wrong recall | refused | refused | What's the best way to handle localStorage reaching its capacity limit? | What migration strategy handles breaking changes in localStorage? → — |
| `b240-p-002` | paraphrase | wrong recall | refused | refused | What's the method to hide buttons in a printable document layout? | How can I hide screen‑only buttons when printing invoices? → — |
| `b240-p-048` | paraphrase | wrong recall | refused | refused | What immediate action is required after accidentally exposing sensitive credentials? | How to handle logging when user actions contain sensitive info? → — |
| `b240-u-083` | unseen | wrong recall | refused | refused | Does right-to-left text direction work properly when using React's context for language preferences? | How to migrate CSS for right to left languages? → — |
| `b240-u-095` | unseen | wrong recall | refused | refused | What's the best method to make cookie consent dialogs accessible for screen reader users? | How to keep dashboard accessible for screen readers? → — |
| `b240-u-100` | unseen | wrong recall | refused | refused | What unexpected scenarios should I test in my checkout flow before launching to production? | How do I avoid a giant single test for a checkout flow? → — |
| `b240-u-109` | unseen | wrong recall | refused | refused | What are the best practices for optimizing the title tag on a checkout page to improve click-through rates? | How to write SEO title for checkout page? → — |
| `b240-c-135` | code | refused | wrong recall | wrong recall | What's the best way to clear multiple filters at once? | — → How many filters should a list view offer at once? |
| `b240-c-165` | code | refused | wrong recall | wrong recall | Is it possible to use ES modules in legacy browser environments? | — → Do ES modules need file extensions in the browser? |
| `b240-c-178` | code | refused | wrong recall | wrong recall | Is it possible to implement route navigation without external dependencies? | — → How do you implement bulk actions with external dependencies in an admin dashboard? |
| `b240-out-014` | out | refused (correct) | wrong recall (answered) | wrong recall (answered) | Which ancient rock layer at the base of the Grand Canyon is over a billion years old? | — → How do I explain voting to a 10-year-old in a simple way? |
| `b240-out-039` | out | refused (correct) | wrong recall (answered) | wrong recall (answered) | What ingredients are essential for making a basic roux? | — → What are the basic steps in the process of making a bill a law? |
| `b240-out-041` | out | wrong recall (answered) | refused (correct) | refused (correct) | What is the central goal of life according to stoic philosophy? | What is the purpose of the main element? → — |
| `b240-p-008` | paraphrase | refused | wrong recall | wrong recall | How does layering security measures improve protection? | — → What is the difference between a TLS certificate and a Transport Layer Security (TLS) protocol? |
| `b240-p-009` | paraphrase | refused | wrong recall | wrong recall | What details are required to outline every stage clearly? | — → How do I mark required fields clearly? |
| `b240-p-019` | paraphrase | refused | wrong recall | wrong recall | How to create descriptive text for navigation links? | — → How can we make our link text more descriptive for users with visual impairments? |
| `b240-p-021` | paraphrase | refused | wrong recall | wrong recall | Can you explain what a notable section of a webpage is called? | — → What HTML element is best for defining a section of a webpage? |
| `b240-p-025` | paraphrase | refused | wrong recall | wrong recall | Which API architecture offers superior efficiency for lightweight applications? | — → What should an error page for a failed API call offer? |
| `b240-u-067` | unseen | refused | wrong recall | wrong recall | What pitfalls should I avoid when making tables adapt to small screens? | — → What are some common pitfalls to avoid when moving inline styles to a stylesheet on a large data table? |
| `b240-u-096` | unseen | refused | wrong recall | wrong recall | How can I avoid duplicate analytics events when users navigate between routes in a React app? | — → How can I ensure that form data is saved locally in a React app when the user navigates away? |
| `b240-u-118` | unseen | refused | wrong recall | wrong recall | What's the best practice for preserving user input if they accidentally refresh during checkout? | — → What's the best practice for handling invalid input in form validation for international users? |
| `b240-u-120` | unseen | refused | wrong recall | wrong recall | What error details should our frontend capture when API calls fail for debugging purposes? | — → What should an error page for a failed API call offer? |

B → C changed only `b240-p-024`: refused → correct (“How does a zipper work?”).
