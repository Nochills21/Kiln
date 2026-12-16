import { randomBytes } from 'node:crypto';

const OUTCOMES = Object.freeze([
  'verified-success',
  'verified-repair',
  'verified-failure',
  'regression',
]);
const EPSILON = 1;
const L1_SENSITIVITY = 2;
const MAX_RELEASE_ID = /^[A-Za-z0-9._-]{1,64}$/;

function uniformOpen(randomBytesFn) {
  const bytes = randomBytesFn(4);
  if (!bytes || bytes.length !== 4) throw new TypeError('random source must return four bytes');
  return (bytes.readUInt32BE(0) + 0.5) / 0x1_0000_0000;
}

function laplaceNoise(scale, randomBytesFn) {
  const centered = uniformOpen(randomBytesFn) - 0.5;
  return -scale * Math.sign(centered) * Math.log(1 - 2 * Math.abs(centered));
}

/**
 * Create a single, privacy-protected, content-free contribution draft.
 *
 * This function performs no network access and writes no files. The caller
 * must obtain explicit opt-in and enforce one contribution per user/release.
 * A server must aggregate a sufficiently large cohort before publication.
 */
export function createCollectiveContribution({
  enabled = false,
  releaseId,
  outcome,
  randomBytesFn = randomBytes,
} = {}) {
  if (enabled !== true) return null;
  if (typeof releaseId !== 'string' || !MAX_RELEASE_ID.test(releaseId)) {
    throw new TypeError('releaseId must be a short public release identifier');
  }
  if (!OUTCOMES.includes(outcome)) {
    throw new TypeError('outcome must be an approved aggregate outcome category');
  }
  if (typeof randomBytesFn !== 'function') throw new TypeError('randomBytesFn must be a function');

  const scale = L1_SENSITIVITY / EPSILON;
  const counts = Object.fromEntries(OUTCOMES.map((category) => [
    category,
    Math.max(0, Number(((category === outcome ? 1 : 0) + laplaceNoise(scale, randomBytesFn)).toFixed(4))),
  ]));

  return Object.freeze({
    schemaVersion: 1,
    kind: 'kiln-collective-contribution',
    releaseId,
    privacy: Object.freeze({
      mechanism: 'laplace',
      epsilon: EPSILON,
      delta: 0,
      adjacency: 'one-outcome-replacement',
      l1Sensitivity: L1_SENSITIVITY,
    }),
    counts: Object.freeze(counts),
  });
}

export const COLLECTIVE_OUTCOME_CATEGORIES = OUTCOMES;
