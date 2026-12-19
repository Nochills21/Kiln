/**
 * Canonical local answer-engine configuration shared by
 * production Worker and evaluation.
 */
import rerankModel from '../model/rerank.js';
import memoryCardManifest from '../model/memory-cards.js';
import { applyMemoryCardManifest } from './memory-cards.js';
import { createEngine } from './engine-core.js';

export function createRuntimeEngine(
  weightSet,
  { memoryVectors = null } = {},
) {
  return createEngine(applyMemoryCardManifest(weightSet, memoryCardManifest), {
    memoryGate: true,
    memoryVectors,
    rerank: rerankModel,
    rerankOverride: true,
  });
}
