/**
 * Canonical local answer-engine configuration shared by
 * production Worker and evaluation.
 */
import rerankModel from '../model/rerank.js';
import { createEngine } from './engine-core.js';

export function createRuntimeEngine(
  weightSet,
  { memoryVectors = null } = {},
) {
  return createEngine(weightSet, {
    memoryGate: true,
    memoryVectors,
    rerank: rerankModel,
    rerankOverride: true,
  });
}
