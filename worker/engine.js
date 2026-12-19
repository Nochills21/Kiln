/**
 * Node-facing engine entry point.
 *
 * The Worker imports `engine-core.js` directly and passes the weight payload
 * it loads from static assets, so the model never enters the Worker bundle.
 * Scripts and tests keep the convenient default below.
 */
import defaultWeights from '../model/weights.js';
import memoryCardManifest from '../model/memory-cards.js';
import { applyMemoryCardManifest } from './memory-cards.js';
import {
  createEngine as createEngineWithWeights,
  hasExactPersonaExample,
  tokenize,
} from './engine-core.js';

export { hasExactPersonaExample, tokenize };

export function createEngine(weightSet = defaultWeights, options) {
  return createEngineWithWeights(applyMemoryCardManifest(weightSet, memoryCardManifest), options);
}

const engine = createEngine();

export const createReply = engine.createReply;
export const modelInfo = engine.modelInfo;
export const knowledge = engine.knowledge;
export const searchMemories = engine.searchMemories;
