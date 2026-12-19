import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import test from 'node:test';

import {
  CORPUS,
  MANIFEST,
  ORIGINS,
  STATUSES,
  buildManifest,
  classifyOrigin,
  normPairHash,
  pairHash,
  readJson,
  serializeManifest,
} from '../scripts/tag-corpus.mjs';
import weights from '../model/weights.js';

const ROOT = path.resolve(import.meta.dirname, '..');

test('the committed manifest is current with model/corpus.json', () => {
  const output = execFileSync(process.execPath, ['scripts/tag-corpus.mjs', '--check'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.match(output, /is current/);
});

test('every corpus pair has exactly one well-formed row', () => {
  const corpus = readJson(CORPUS);
  const manifest = readJson(MANIFEST);
  assert.equal(manifest.corpusPairs, corpus.length);
  assert.equal(manifest.pairs.length, corpus.length);
  manifest.pairs.forEach((row, index) => {
    assert.equal(row[0], index);
    assert.equal(row[1], pairHash(corpus[index].prompt, corpus[index].answer));
    assert.ok(ORIGINS.includes(row[3]), `origin ${row[3]}`);
    assert.ok(STATUSES.includes(row[5]), `status ${row[5]}`);
  });
});

test('no pair counts as verified or rejected without a review record', () => {
  const manifest = readJson(MANIFEST);
  for (const row of manifest.pairs) {
    if (row[5] !== 'unverified') assert.ok(manifest.reviews[row[1]], `row ${row[0]} has no review`);
  }
});

test('tagging leaves the released weights snapshot hash valid', () => {
  // The tags must not touch corpus.json: the weights record a SHA-256 of the
  // corpus prefix they were trained on.
  const corpus = readJson(CORPUS).filter((pair) => pair?.prompt?.trim() && pair?.answer?.trim());
  const prefix = corpus.slice(0, weights.snapshot.corpusPrefixPairs);
  const hash = crypto.createHash('sha256').update(JSON.stringify(prefix)).digest('hex');
  assert.equal(hash, weights.snapshot.corpusPrefixSha256);
});

test('origin labels: in-session is unknown, editor labels are human, teachers are model', () => {
  assert.equal(classifyOrigin({ teacher: 'Kiln editor', model: 'human authored' }), 'human');
  assert.equal(classifyOrigin({ teacher: 'seed', model: 'seed' }), 'human');
  assert.equal(classifyOrigin({ teacher: 'Kiln editor', model: 'in-session authored' }), 'unknown');
  assert.equal(
    classifyOrigin({ teacher: 'DeepSeek (local)', model: 'deepseek-style, authored in-session' }),
    'unknown',
  );
  assert.equal(classifyOrigin({ teacher: 'Google Gemini', model: 'gemini-3.1-flash-lite' }), 'model');
  // A teacher that claims a human label is still a model.
  assert.equal(classifyOrigin({ teacher: 'Google Gemini', model: 'human authored' }), 'model');
  assert.equal(classifyOrigin({}), 'unknown');
});

test('a review survives re-tagging, but not an edit to the pair or a missing review', () => {
  const corpus = [
    { prompt: 'Q1', answer: 'A1', teacher: 'seed', model: 'seed' },
    { prompt: 'Q2', answer: 'A2', teacher: 'Google Gemini', model: 'gemini' },
  ];
  const first = buildManifest(corpus);
  const reviewed = structuredClone(first);
  reviewed.pairs[0][5] = 'verified';
  reviewed.reviews[first.pairs[0][1]] = { by: 'owner', at: '2026-12-17' };
  reviewed.pairs[1][5] = 'verified'; // no review record: must not stick

  const again = buildManifest(corpus, reviewed);
  assert.equal(again.pairs[0][5], 'verified');
  assert.equal(again.pairs[1][5], 'unverified');
  assert.deepEqual(Object.keys(again.reviews), [first.pairs[0][1]]);

  const edited = buildManifest([{ ...corpus[0], answer: 'A1 changed' }, corpus[1]], reviewed);
  assert.equal(edited.pairs[0][5], 'unverified');
  assert.deepEqual(edited.reviews, {});
});

test('new corpus pairs start unverified and the manifest round-trips', () => {
  const manifest = buildManifest([{ prompt: 'Hi', answer: 'Hello', teacher: 'Workers AI', model: 'llama' }]);
  assert.equal(manifest.summary.byStatus.unverified, 1);
  assert.deepEqual(JSON.parse(serializeManifest(manifest)), manifest);
});

test('normalized hash ignores case and whitespace only', () => {
  assert.equal(normPairHash('How  do I\nship?', 'Run  tests.'), normPairHash('how do i ship?', 'run tests.'));
  assert.notEqual(normPairHash('How do I ship?', 'Run tests.'), normPairHash('How do I ship?', 'Skip tests.'));
});
