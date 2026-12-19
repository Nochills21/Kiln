import test from 'node:test';
import assert from 'node:assert/strict';

import { describeAnswer } from '../public/answer-details.js';

test('no provenance metadata produces no disclosure', () => {
  assert.equal(describeAnswer({ mode: 'recalled', content: 'Answer' }), null);
});

test('semantic retrieval is explained without exposing an uncalibrated score', () => {
  const details = describeAnswer({
    mode: 'recalled',
    via: 'meaning',
    why: {
      winner: { prompt: 'How does semantic search work?', score: 0.91, via: 'meaning' },
      reasoning: { direct: 2, unsupported: 0, contradicted: 0 },
    },
  });

  assert.equal(details.method, 'Semantic match');
  assert.equal(details.sources[0], 'How does semantic search work?');
  assert.match(details.evidence, /2 answer claims matched/i);
  assert.equal('score' in details, false);
  assert.equal('confidence' in details, false);
});

test('an unknown answer never exposes the closest rejected memory as a source', () => {
  const details = describeAnswer({
    mode: 'unknown',
    why: {
      closest: { prompt: 'A tempting but irrelevant memory', answer: 'Wrong' },
    },
  });

  assert.equal(details.method, 'No accepted knowledge match');
  assert.match(details.explanation, /abstained/i);
  assert.deepEqual(details.sources, []);
});

test('deterministic calculations are distinguished from retrieved answers', () => {
  const details = describeAnswer({
    mode: 'computed',
    via: 'tool',
    why: { reasoning: { kind: 'deterministic', tool: 'quantity-chain', verified: true, steps: 3 } },
  });

  assert.equal(details.method, 'Deterministic local tool');
  assert.match(details.explanation, /multi-step calculation/i);
  assert.match(details.evidence, /deterministic local tool/i);
});

test('conflicting records are reported without selecting a winner', () => {
  const details = describeAnswer({
    mode: 'recalled',
    via: 'lexical',
    why: {
      winner: { prompt: 'A stored policy' },
      evidence: { conflicts: 1 },
      reasoning: { direct: 1, contradicted: 1, uncertainty: 'sources disagree' },
    },
  });

  assert.match(details.evidence, /conflicting local records/i);
  assert.match(details.evidence, /kept the disagreement visible/i);
  assert.match(details.evidence, /rather than presenting the result as settled/i);
});

test('web research and device memory have distinct provenance labels', () => {
  assert.equal(
    describeAnswer({ via: 'research', why: {} }).method,
    'Web research',
  );
  assert.equal(
    describeAnswer({ via: 'device-memory', why: {} }).method,
    'Your device memory',
  );
});

test('unsupported composed claims disclose the primary-answer fallback', () => {
  const details = describeAnswer({
    mode: 'recalled',
    via: 'meaning',
    why: {
      winner: { prompt: 'Primary record' },
      reasoning: { direct: 1, unsupported: 1, contradicted: 0 },
    },
  });

  assert.match(details.evidence, /fell back to the accepted primary record/i);
});
