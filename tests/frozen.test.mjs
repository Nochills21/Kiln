import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  FROZEN_SETS,
  assertBlindScoreAvailable,
  scoreArtifactMatchesSet,
  scoreBreakdown,
  verifyFrozenSet,
} from '../scripts/frozen.mjs';

test('every registered frozen set matches its freeze manifest', () => {
  for (const entry of FROZEN_SETS) {
    const verified = verifyFrozenSet(entry);
    assert.match(verified.hash, /^[a-f0-9]{64}$/);
    assert.equal(verified.inDomain, verified.manifest.composition.inDomain);
    assert.equal(verified.outOfDomain, verified.manifest.composition.outOfDomain);
  }
});

test('saved blind scores belong to the frozen questions they report', () => {
  for (const entry of FROZEN_SETS) {
    const verified = verifyFrozenSet(entry);
    const report = JSON.parse(fs.readFileSync(entry.score, 'utf8'));
    assert.equal(scoreArtifactMatchesSet(report, verified.set), true);
  }
});

test('the blind guard refuses a set that already has a one-shot score', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'kiln-frozen-'));
  const score = path.join(directory, 'score.json');
  fs.writeFileSync(score, '{}');
  try {
    assert.throws(
      () => assertBlindScoreAvailable({ ...FROZEN_SETS[0], score }),
      /already been scored/,
    );
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('report breakdown separates refusals from wrong recall', () => {
  const breakdown = scoreBreakdown({
    cases: [
      { domain: 'in', mode: 'recalled', correct: true },
      { domain: 'in', mode: 'unknown', correct: false },
      { domain: 'in', mode: 'recalled', correct: false },
      { domain: 'in', mode: 'explained', correct: false },
      { domain: 'out', mode: 'unknown', correct: true },
      { domain: 'out', mode: 'recalled', correct: false },
    ],
  });
  assert.deepEqual(breakdown.inDomain, {
    total: 4,
    correct: 1,
    refused: 1,
    wrongRecall: 1,
    other: 1,
  });
  assert.deepEqual(breakdown.outOfDomain, {
    total: 2,
    correct: 1,
    refused: 1,
    wrongRecall: 1,
    other: 0,
  });
});

test('the broad blind set has four balanced 60-case categories', () => {
  const entry = FROZEN_SETS.find((candidate) => candidate.id === 'blind-240');
  assert.ok(entry, 'blind-240 must be registered');
  const { set } = verifyFrozenSet(entry);
  const counts = {};
  for (const testCase of set.cases) counts[testCase.category] = (counts[testCase.category] || 0) + 1;
  assert.deepEqual(counts, { paraphrase: 60, unseen: 60, code: 60, out: 60 });
});
