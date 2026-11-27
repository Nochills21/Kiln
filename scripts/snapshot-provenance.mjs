/**
 * Provenance for the paired model snapshot: model/weights.js and
 * model/memory-vectors.js are generated from a prefix of model/corpus.json.
 *
 * The hash is over the eligible corpus prefix as compact JSON (the same order
 * and fields the generators see), so the two artifacts can prove they describe
 * the same memories without storing prompts in the vector file.
 */

import crypto from 'node:crypto';

export const DEFAULT_EMBEDDING_MODEL = 'Xenova/bge-small-en-v1.5';
export const DEFAULT_EMBEDDING_DIM = 384;
export const SOURCE_CORPUS = 'model/corpus.json';

export function eligibleCorpus(corpus) {
  return corpus.filter((pair) => pair?.prompt?.trim() && pair?.answer?.trim());
}

export function corpusPrefixSha256(corpus, pairs) {
  const eligible = eligibleCorpus(corpus);
  if (!Number.isInteger(pairs) || pairs < 1 || pairs > eligible.length) {
    throw new Error(`invalid corpus prefix ${pairs}; eligible corpus has ${eligible.length} pairs`);
  }
  return crypto.createHash('sha256').update(JSON.stringify(eligible.slice(0, pairs))).digest('hex');
}

export function snapshotProvenance({ corpus, pairs, embeddingModel, embeddingDim }) {
  return {
    sourceCorpus: SOURCE_CORPUS,
    corpusPrefixPairs: pairs,
    corpusPrefixSha256: corpusPrefixSha256(corpus, pairs),
    embeddingModel: embeddingModel || DEFAULT_EMBEDDING_MODEL,
    embeddingDim: embeddingDim || DEFAULT_EMBEDDING_DIM,
  };
}
