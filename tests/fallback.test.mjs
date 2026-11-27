import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ambiguousQuery,
  eligibleFallback,
  fallbackEnabled,
  fallbackEvidence,
  fallbackGuard,
  fallbackReply,
} from '../worker/fallback.js';

const strong = {
  mode: 'unknown',
  candidates: [
    {
      source: 'How do warranties work?',
      answer: 'They cover specified defects for a set period.',
      memoryCoverage: 0.634,
      phrasing: { coverage: 0.387 },
      semantic: { similarity: 0.691 },
    },
  ],
  why: {
    closest: {
      prompt: 'How do warranties work?',
      answer: 'They cover specified defects for a set period.',
      coverage: 0.634,
    },
  },
};

test('the fallback flag is off unless explicitly enabled', () => {
  assert.equal(fallbackEnabled({}), false);
  assert.equal(fallbackEnabled({ FALLBACK_ENABLED: 'false' }), false);
  for (const value of ['1', 'true', 'yes', 'on']) {
    assert.equal(fallbackEnabled({ FALLBACK_ENABLED: value }), true, value);
  }
});

test('a strong phrase or semantic match is eligible fallback evidence', () => {
  assert.equal(eligibleFallback(strong), true);
  assert.equal(
    eligibleFallback({
      ...strong,
      candidates: [{ ...strong.candidates[0], phrasing: { coverage: 0 }, semantic: { similarity: 0.6 } }],
    }),
    true,
    'high semantic similarity can substitute for phrase coverage',
  );
});

test('weak overlap and out-of-domain near misses stay in the normal research path', () => {
  const weak = {
    ...strong,
    candidates: [
      {
        source: 'How do I check my tire pressure?',
        answer: 'Use the sticker in the door jamb.',
        memoryCoverage: 0.386,
        phrasing: { coverage: 0.204 },
        semantic: { similarity: 0.449 },
      },
    ],
    why: { closest: { coverage: 0.386, hits: 1 } },
  };
  assert.equal(eligibleFallback(weak), false);
  assert.equal(eligibleFallback({ ...strong, mode: 'recalled' }), false);
  assert.equal(eligibleFallback({ ...strong, candidates: [], why: { closest: { coverage: 0.1 } } }), false);
});

test('fallback evidence is de-duplicated and bounded', () => {
  const reply = {
    ...strong,
    candidates: [
      strong.candidates[0],
      { source: 'Second', answer: 'Second answer' },
      { source: 'Third', answer: 'Third answer' },
      { source: 'Fourth', answer: 'Fourth answer' },
    ],
  };
  const evidence = fallbackEvidence(reply);
  assert.equal(evidence.length, 3);
  assert.deepEqual(evidence[0], {
    prompt: 'How do warranties work?',
    answer: 'They cover specified defects for a set period.',
  });
});

test('the guard blocks unresolved references before the model runs', () => {
  assert.equal(ambiguousQuery('How does it work?'), true);
  assert.equal(ambiguousQuery('What about this?'), true);
  assert.equal(ambiguousQuery('Can you explain that?'), true);
  assert.equal(ambiguousQuery('What is this API?'), false);
  assert.equal(ambiguousQuery('How do warranties work?'), false);
  assert.deepEqual(fallbackGuard(strong, 'How does it work?'), {
    allowed: false,
    reason: 'ambiguous_reference',
  });
  assert.equal(fallbackGuard(strong, 'How do warranties work?').allowed, true);
});

test('the guard refuses close, strong evidence that answers differently', () => {
  const conflicting = {
    ...strong,
    candidates: [
      {
        ...strong.candidates[0],
        probability: 0.58,
      },
      {
        prompt: 'What does a warranty exclude?',
        source: 'What does a warranty exclude?',
        answer: 'It excludes accidental damage and normal wear.',
        memoryCoverage: 0.56,
        probability: 0.56,
        phrasing: { coverage: 0.36 },
        semantic: { similarity: 0.61 },
      },
    ],
  };
  assert.deepEqual(fallbackGuard(conflicting, 'How do warranties work?'), {
    allowed: false,
    reason: 'conflicting_evidence',
  });

  const same = {
    ...conflicting,
    candidates: [
      conflicting.candidates[0],
      {
        ...conflicting.candidates[1],
        answer: 'They cover specified defects for a set period.',
      },
    ],
  };
  assert.equal(fallbackGuard(same, 'How do warranties work?').allowed, true);

  const decisive = {
    ...conflicting,
    candidates: [
      { ...conflicting.candidates[0], probability: 0.9 },
      { ...conflicting.candidates[1], probability: 0.4 },
    ],
  };
  assert.equal(fallbackGuard(decisive, 'How do warranties work?').allowed, true);
});

test('a fallback reply has no teacher and is labelled separately', () => {
  const reply = fallbackReply({ answer: 'They cover specified defects.', model: 'Qwen3-0.6B local', latencyMs: 42 }, strong);
  assert.equal(reply.mode, 'fallback');
  assert.equal(reply.via, 'fallback');
  assert.equal(reply.teacher, null);
  assert.equal(reply.model, 'Qwen3-0.6B local');
  assert.equal(reply.fallbackLatencyMs, 42);
  assert.equal(reply.why, strong.why);
  assert.equal(fallbackReply({ answer: '' }, strong), null);
});
