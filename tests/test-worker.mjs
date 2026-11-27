/**
 * Worker test harness: supplies the model assets binding the deployed Worker
 * loads from env.ASSETS. Tests keep using worker.fetch(request, env) with the
 * same env objects; this wrapper adds only ASSETS.
 */
import worker from '../worker/index.js';
import weights from '../model/weights.js';
import memoryVectors from '../model/memory-vectors.js';

const payloads = new Map([
  ['/model/weights.json', JSON.stringify(weights)],
  ['/model/memory-vectors.json', JSON.stringify(memoryVectors)],
]);

export const ASSETS = {
  async fetch(request) {
    const body = payloads.get(new URL(request.url).pathname);
    if (body === undefined) return new Response('not found', { status: 404 });
    return new Response(body, { headers: { 'content-type': 'application/json' } });
  },
};

export function envWithModel(env = {}) {
  // Routing tests supply their own ASSETS mock; keep it. Chat tests do not.
  return { ASSETS, ...env };
}

export { worker };
export { shouldResearch } from '../worker/index.js';

export default {
  fetch: (request, env = {}) => worker.fetch(request, envWithModel(env)),
};
