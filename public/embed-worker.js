/*
 * Local meaning model, kept off the main thread.
 *
 * The page asks for a vector; this worker loads the small sentence model (from
 * the public model hub, cached by the browser afterwards) and returns one.
 * Loading and compiling the model is heavy, so it happens here: the chat stays
 * responsive even on the first question. If anything fails, the page is told
 * and simply asks the server without a vector.
 */

import { pipeline, env } from '/vendor/transformers.min.js';

env.allowLocalModels = false;
env.useBrowserCache = true;

// The model hub answers 404 without CORS headers to model requests that carry
// a Referer (hotlink protection), and a page-started worker always sends one,
// so every download failed with an opaque "Failed to fetch". Transformers.js
// routes model requests through env.fetch, so drop the referrer there.
env.fetch = (input, init) => fetch(input, { ...init, referrerPolicy: 'no-referrer' });

const MODEL = 'Xenova/bge-small-en-v1.5';
let loading = null;

function embedder() {
  if (!loading) {
    loading = pipeline('feature-extraction', MODEL, { dtype: 'q8' }).catch(async (error) => {
      // A badly cached file would poison every later attempt.
      try {
        await caches?.delete('transformers-cache');
      } catch {
        /* nothing to clear */
      }
      return pipeline('feature-extraction', MODEL, { dtype: 'q8' });
    });
  }
  return loading;
}

self.onmessage = async (event) => {
  const { id, text } = event.data || {};
  // Id 0 is the warm-up, so presence is checked by type, not by truthiness.
  if (!Number.isInteger(id) || typeof text !== 'string') return;
  try {
    const model = await embedder();
    const output = await model(text, { pooling: 'mean', normalize: true });
    self.postMessage({ id, vector: Array.from(output.data) });
  } catch (error) {
    self.postMessage({ id, error: String(error?.message || error) });
  }
};
