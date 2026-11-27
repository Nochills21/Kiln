/**
 * Holdout hygiene, shared by the eval harness, the checker CLI and the tests.
 *
 * A held-out prompt has to be a genuinely new question. It must not repeat a
 * training prompt, and the fresh set must not repeat the original eval set —
 * otherwise "the model improved on a new holdout" is not a claim anyone can
 * check. Two prompts count as the same question when their normalised words
 * are identical or when their word sets overlap by at least NEAR_DUPLICATE.
 * The threshold is deliberately coarse: 70% shared vocabulary is the same
 * question asked a slightly different way, not a paraphrase to test with.
 */

export const NEAR_DUPLICATE = 0.7;

export const normalize = (value) =>
  String(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

export const wordSet = (value) => new Set(normalize(value).split(' ').filter(Boolean));

export function jaccard(left, right) {
  let shared = 0;
  for (const word of left) if (right.has(word)) shared += 1;
  const union = left.size + right.size - shared;
  return union ? shared / union : 0;
}

/**
 * The closest reference for every case, with what it collided with.
 * Reference shape: { kind: 'corpus' | 'eval', prompt: string }.
 */
export function closestMatches(cases, references, threshold = NEAR_DUPLICATE) {
  const refs = references.map((ref) => ({ ...ref, words: wordSet(ref.prompt) }));
  return cases.map((testCase) => {
    const words = wordSet(testCase.prompt);
    let best = { score: 0, prompt: '', kind: '' };
    for (const ref of refs) {
      const score = jaccard(words, ref.words);
      if (score > best.score) best = { score, prompt: ref.prompt, kind: ref.kind };
    }
    return {
      id: testCase.id,
      prompt: testCase.prompt,
      score: Number(best.score.toFixed(2)),
      match: best.prompt,
      kind: best.kind,
      duplicate: best.score >= threshold,
    };
  });
}

export function findDuplicates(cases, references, threshold = NEAR_DUPLICATE) {
  return closestMatches(cases, references, threshold).filter((entry) => entry.duplicate);
}
