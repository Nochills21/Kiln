/**
 * Worker test harness. The Worker no longer loads retrieval model assets; it
 * streams from the loopback Kiln runtime. Tests inject a fake fetch/runtime as
 * needed and keep using worker.fetch(request, env).
 */
import worker from '../worker/index.js';

export function envWithModel(env = {}) {
  return { ...env };
}

export { worker };

export default {
  fetch: (request, env = {}) => worker.fetch(request, envWithModel(env)),
};
