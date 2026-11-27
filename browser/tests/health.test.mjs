import test from 'node:test';
import assert from 'node:assert/strict';

import { healthPayload } from '../dist/health.js';

const base = { memory: 0, previewOrigins: [] };

test('research is available with a search provider and no teacher', () => {
  const health = healthPayload({
    ...base,
    env: { TAVILY_API_KEY: 'configured' },
  });

  assert.equal(health.search, true);
  assert.equal(health.teacher, false);
  assert.equal(health.researchAnswer, true, 'extractive fallback must not require a teacher');
});

test('a teacher without a search provider does not make research available', () => {
  const health = healthPayload({
    ...base,
    env: { NVIDIA_API_KEY: 'configured' },
  });

  assert.equal(health.search, false);
  assert.equal(health.teacher, true);
  assert.equal(health.researchAnswer, false, 'there is no evidence to summarize without search');
  assert.equal(health.fallback, false);
});

test('health stays unavailable when neither capability is configured', () => {
  const health = healthPayload({ ...base, env: {} });

  assert.equal(health.search, false);
  assert.equal(health.researchAnswer, false);
  assert.equal(health.fallback, false);
});

test('the private fallback is advertised only when configured', () => {
  const health = healthPayload({ ...base, env: { KILN_FALLBACK_URL: 'http://127.0.0.1:8791' } });
  assert.equal(health.fallback, true);
});
