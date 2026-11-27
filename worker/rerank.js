/**
 * Small candidate-union reranker.
 *
 * The engine supplies candidates from lexical memory scoring, teacher-written
 * phrasings, exact aliases, and the local semantic vector path. This module
 * turns each candidate into a tiny fixed feature vector and applies a
 * calibrated linear model. The model is deliberately small: a bias, one weight
 * per feature, and a refusal threshold.
 */

export const RERANK_FEATURES = [
  'hasLexical',
  'lexicalScore',
  'lexicalHits',
  'lexicalCoverage',
  'lexicalPhrase',
  'lexicalRare',
  'hasPhrasing',
  'phrasingScore',
  'phrasingHits',
  'phrasingCoverage',
  'phrasingExact',
  'hasSemantic',
  'semanticSimilarity',
  'semanticTop',
  'alias',
  'exact',
  'currentSelection',
];

const number = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);
const boundedHits = (value) => Math.min(1, Math.max(0, number(value) / 5));

export function candidateFeatures(candidate) {
  const lexical = candidate?.lexical || null;
  const phrasing = candidate?.phrasing || null;
  const semantic = candidate?.semantic || null;
  return [
    lexical ? 1 : 0,
    number(lexical?.score),
    boundedHits(lexical?.hits),
    number(lexical?.coverage),
    lexical?.phrase ? 1 : 0,
    lexical?.rare ? 1 : 0,
    phrasing ? 1 : 0,
    number(phrasing?.score),
    boundedHits(phrasing?.hits),
    number(phrasing?.coverage),
    phrasing?.exact ? 1 : 0,
    semantic ? 1 : 0,
    number(semantic?.similarity),
    semantic?.top ? 1 : 0,
    candidate?.alias ? 1 : 0,
    candidate?.exact ? 1 : 0,
    candidate?.current ? 1 : 0,
  ];
}

export function rerankProbability(candidate, model) {
  if (!model || !Array.isArray(model.weights)) return 0;
  const values = candidateFeatures(candidate);
  if (model.weights.length !== values.length) {
    throw new Error(
      `Reranker expects ${values.length} weights, got ${model.weights.length}.`,
    );
  }
  const mean = Array.isArray(model.mean) ? model.mean : [];
  const std = Array.isArray(model.std) ? model.std : [];
  let z = number(model.bias);
  for (let index = 0; index < values.length; index += 1) {
    const center = number(mean[index]);
    const scale = number(std[index]) || 1;
    z += number(model.weights[index]) * ((values[index] - center) / scale);
  }
  // Numerically stable enough for the small calibrated values we store.
  if (z > 40) return 1;
  if (z < -40) return 0;
  return 1 / (1 + Math.exp(-z));
}

export function rerankUnion(candidates, model) {
  const threshold = Number.isFinite(Number(model?.threshold)) ? Number(model.threshold) : 0.5;
  const rows = (Array.isArray(candidates) ? candidates : [])
    .map((candidate) => ({ candidate, probability: rerankProbability(candidate, model) }))
    .sort((left, right) => right.probability - left.probability);
  return { rows, threshold, best: rows[0] || null };
}
