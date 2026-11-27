import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { corpusPrefixSha256 } from '../scripts/snapshot-provenance.mjs';
import {
  parseArtifact,
  serializeArtifact,
  stampArtifacts,
} from '../scripts/stamp-provenance.mjs';

const SCRIPT = fileURLToPath(new URL('../scripts/stamp-provenance.mjs', import.meta.url));

const corpus = [
  { prompt: 'How do I center a div?', answer: 'Use display grid and place-items center.' },
  { prompt: 'What is a closure?', answer: 'A function that keeps its lexical scope.' },
  { prompt: 'This pair is ineligible', answer: '' },
  { prompt: 'How do I test a reducer?', answer: 'Call it with an action and assert the next state.' },
];

const docs = corpus.slice(0, 2).map((pair) => ({
  p: pair.prompt,
  a: pair.answer,
  t: 'seed',
  m: 'seed',
  tokens: ['test'],
}));

const row = (byte = 1) => ({ v: Buffer.from([byte, byte]).toString('base64'), s: 0.5 });
const group = (size) => Array.from({ length: size }, (_, index) => row(index + 1));

function artifacts() {
  return {
    weights: {
      name: 'Kiln-1',
      version: '1',
      pairs: 99,
      vocab: 1,
      docs,
      rewrites: [{ i: 0, t: ['center'] }],
      snapshot: { trainedPairs: 99, extra: 'keep-me' },
    },
    vectors: {
      model: 'test-model',
      dim: 2,
      count: 99,
      variants: 99,
      vectors: [group(2), group(3)],
      snapshot: { memoryCount: 99, extra: 'keep-me-too' },
    },
  };
}

test('stamp recomputes provenance from docs and vector groups without changing payloads', () => {
  const { weights, vectors } = artifacts();
  const result = stampArtifacts({ corpus, weights, vectors });
  const hash = corpusPrefixSha256(corpus, 2);

  assert.equal(result.report.memories, 2);
  assert.equal(result.report.variants, 5);
  assert.equal(result.report.embeddingModel, 'test-model');
  assert.equal(result.report.embeddingDim, 2);
  assert.equal(result.report.corpusPrefixSha256, hash);

  assert.equal(result.weights.pairs, 2);
  assert.equal(result.weights.snapshot.trainedPairs, 2);
  assert.equal(result.weights.snapshot.corpusPrefixPairs, 2);
  assert.equal(result.weights.snapshot.corpusPrefixSha256, hash);
  assert.equal(result.weights.snapshot.embeddingModel, 'test-model');
  assert.equal(result.weights.snapshot.embeddingDim, 2);
  assert.equal(result.weights.snapshot.extra, 'keep-me');

  assert.equal(result.vectors.model, 'test-model');
  assert.equal(result.vectors.dim, 2);
  assert.equal(result.vectors.count, 2);
  assert.equal(result.vectors.variants, 5);
  assert.equal(result.vectors.snapshot.memoryCount, 2);
  assert.equal(result.vectors.snapshot.corpusPrefixPairs, 2);
  assert.equal(result.vectors.snapshot.corpusPrefixSha256, hash);
  assert.equal(result.vectors.snapshot.extra, 'keep-me-too');

  assert.deepEqual(result.weights.docs, weights.docs);
  assert.deepEqual(result.weights.rewrites, weights.rewrites);
  assert.deepEqual(result.vectors.vectors, vectors.vectors);
});

test('stamp can derive a missing dim from the decoded vector rows', () => {
  const { weights, vectors } = artifacts();
  delete vectors.dim;
  const result = stampArtifacts({ corpus, weights, vectors });
  assert.equal(result.vectors.dim, 2);
  assert.equal(result.vectors.snapshot.embeddingDim, 2);
});

test('stamp rejects a vectors/docs count mismatch instead of inventing provenance', () => {
  const { weights, vectors } = artifacts();
  assert.throws(
    () => stampArtifacts({ corpus, weights, vectors: { ...vectors, vectors: [group(2), group(3), group(1)] } }),
    /same slice/,
  );
});

test('stamp rejects docs that are not the eligible corpus prefix', () => {
  const { weights, vectors } = artifacts();
  weights.docs = [{ ...docs[0], p: 'A different prompt' }, docs[1]];
  assert.throws(() => stampArtifacts({ corpus, weights, vectors }), /corpus prefix/);

  weights.docs = [{ ...docs[0], a: 'A different answer' }, docs[1]];
  assert.throws(() => stampArtifacts({ corpus, weights, vectors }), /corpus prefix/);
});

test('stamp rejects a vector whose decoded width does not match the artifact dimension', () => {
  const { weights, vectors } = artifacts();
  assert.throws(
    () => stampArtifacts({ corpus, weights, vectors: { ...vectors, vectors: [group(2), [row(1), row(2), { v: 'AAAA', s: 0.5 }]] } }),
    /decodes to 3 bytes/,
  );
});

test('the CLI stamps stale artifacts, preserves payloads, and --check is idempotent', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'kiln-stamp-'));
  try {
    const weightsPath = path.join(directory, 'weights.js');
    const vectorsPath = path.join(directory, 'memory-vectors.js');
    const corpusPath = path.join(directory, 'corpus.json');
    const { weights, vectors } = artifacts();
    fs.writeFileSync(corpusPath, JSON.stringify(corpus));
    fs.writeFileSync(weightsPath, serializeArtifact('// weights\n', weights));
    fs.writeFileSync(vectorsPath, serializeArtifact('// vectors\n', vectors));

    assert.throws(
      () => execFileSync(process.execPath, [SCRIPT, '--check', '--weights', weightsPath, '--vectors', vectorsPath, '--corpus', corpusPath], { encoding: 'utf8' }),
      (error) => error.status === 1,
    );

    execFileSync(process.execPath, [SCRIPT, '--weights', weightsPath, '--vectors', vectorsPath, '--corpus', corpusPath], { encoding: 'utf8' });
    const stampedWeights = parseArtifact(fs.readFileSync(weightsPath, 'utf8'));
    const stampedVectors = parseArtifact(fs.readFileSync(vectorsPath, 'utf8'));
    assert.equal(stampedWeights.pairs, 2);
    assert.equal(stampedWeights.snapshot.corpusPrefixPairs, 2);
    assert.equal(stampedVectors.count, 2);
    assert.equal(stampedVectors.variants, 5);
    assert.deepEqual(stampedWeights.docs, weights.docs);
    assert.deepEqual(stampedVectors.vectors, vectors.vectors);

    const checked = execFileSync(
      process.execPath,
      [SCRIPT, '--check', '--weights', weightsPath, '--vectors', vectorsPath, '--corpus', corpusPath],
      { encoding: 'utf8' },
    );
    assert.match(checked, /provenance OK/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
