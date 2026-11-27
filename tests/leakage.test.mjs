import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { wordSet, jaccard, NEAR_DUPLICATE } from '../scripts/holdout.mjs';

/**
 * The eval and holdout prompts have to measure answering, not memorisation.
 * A corpus prompt that repeats one of them at the repo's near-duplicate
 * threshold is a leak, so this fails the suite if one is reintroduced.
 */

const root = path.join(import.meta.dirname, '..');
const read = (file) => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));

const corpus = read('model/corpus.json');
const references = [
  ...read('eval/set.json').cases.map((entry) => ({ kind: 'eval', id: entry.id, prompt: entry.prompt })),
  ...read('eval/fresh.json').cases.map((entry) => ({ kind: 'fresh', id: entry.id, prompt: entry.prompt })),
];

test('no training pair is a near-duplicate of an eval or holdout prompt', () => {
  const offenders = [];
  for (const reference of references) {
    const referenceWords = wordSet(reference.prompt);
    for (const pair of corpus) {
      const score = jaccard(referenceWords, wordSet(pair.prompt));
      if (score >= NEAR_DUPLICATE) {
        offenders.push({
          reference: `${reference.kind} ${reference.id}`,
          score: Number(score.toFixed(2)),
          corpus: pair.prompt,
          prompt: reference.prompt,
        });
      }
    }
  }

  assert.deepEqual(
    offenders,
    [],
    `corpus pairs at or above ${NEAR_DUPLICATE} similarity to a held-out prompt: ${JSON.stringify(
      offenders,
      null,
      2,
    )}`,
  );
});
