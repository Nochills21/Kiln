/**
 * Regression tests for two behaviour changes made together:
 *
 *   1. The refusal branch accepts a candidate the reranker clears at its own
 *      threshold with at least one real content hit. The lexical
 *      "under-specified" veto no longer overrules the calibrated model.
 *   2. Both engine builds go through the runtime factory, so
 *      the override that was measured on the dev sets is live in production.
 *
 * The threshold is controlled in these tests rather than the data: the shipped
 * reranker threshold is 0.91, and an in-domain paraphrase tops out well below it
 * without a query embedding, so a lowered threshold is what lets the test reach
 * the code path under test deterministically. The shipped threshold is still
 * exercised on the refusal side, which is the half that must not drift.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { createEngine } from '../worker/engine.js';
import { decodeMemoryVectors } from '../worker/embedding.js';
import rerankModel from '../model/rerank.js';
import weights from '../model/weights.js';
import memoryVectorsPayload from '../model/memory-vectors.js';

const memoryVectors = decodeMemoryVectors(memoryVectorsPayload);
// Low enough that every candidate in these cases clears it, which is what
// isolates the hit requirement from the threshold.
const REACHABLE = 0.1;

// Built once: engine construction over 20,120 memories is the expensive part.
const shipped = createEngine(weights, { memoryVectors, rerank: rerankModel });
const reachable = createEngine(weights, {
  memoryVectors,
  rerank: { ...rerankModel, threshold: REACHABLE },
});
const reachableWithOverride = createEngine(weights, {
  memoryVectors,
  rerank: { ...rerankModel, threshold: REACHABLE },
  rerankOverride: true,
});

const ask = (engine, prompt) =>
  engine.createReply({ messages: [{ role: 'user', content: prompt }], debugCandidates: true });
const topCandidate = (reply) => (reply.candidates || [])[0];

test('the shipped reranker threshold is the calibrated 0.91', () => {
  assert.equal(Number(rerankModel.threshold.toFixed(2)), 0.91);
});

test('a candidate that clears the threshold with content hits is accepted even when under-specified', () => {
  const prompt = 'Can I ship a model update on a Friday?';

  // The same question at the shipped threshold is refused, so the delta below is
  // attributable to the threshold and not to some other path.
  assert.equal(ask(shipped, prompt).mode, 'unknown');

  const reply = ask(reachable, prompt);
  const top = topCandidate(reply);
  assert.ok(top, 'the refusal path should still build a candidate union');

  // These are exactly the conditions the relaxed rule covers: the lexical
  // heuristic wanted to veto the candidate, the model had cleared its threshold,
  // and there was real lexical evidence.
  assert.equal(top.underSpecified, true, 'this case only proves something if the lexical veto fires');
  assert.ok((top.lexical?.hits || 0) >= 1, 'the accepted candidate needs a content hit');
  assert.ok(top.probability >= REACHABLE);

  assert.notEqual(reply.mode, 'unknown', 'a cleared, evidenced candidate must not be refused');
  assert.equal(reply.via, 'rerank');
  assert.ok(reply.score >= REACHABLE);
  assert.ok(reply.source, 'an accepted candidate carries the memory it came from');
});

test('acceptance still requires at least one content hit', () => {
  const noEvidence = ask(reachable, 'What is the capital of Portugal?');
  const noEvidenceTop = topCandidate(noEvidence);
  assert.ok(noEvidenceTop, 'a union should exist for a topical miss too');
  assert.equal(noEvidenceTop.lexical?.hits || 0, 0, 'this case only proves something with zero hits');
  assert.ok(noEvidenceTop.probability >= REACHABLE, 'threshold must not be what refuses it');
  assert.equal(noEvidence.mode, 'unknown', 'a candidate with no content hit must stay refused');

  // The contrast: one real hit at the same threshold is enough.
  assert.equal(ask(reachable, 'Give me a recipe for sourdough starter.').mode, 'recalled');
});

test('a low-probability out-of-domain question still refuses at the shipped threshold', () => {
  const outside = [
    'What is the best way to season a cast iron skillet?',
    'Who won the 1998 World Cup?',
    'What is the capital of Portugal?',
    'Write me a sonnet about a lighthouse.',
    'How do I install a ceiling fan safely?',
  ];
  for (const prompt of outside) {
    const reply = ask(shipped, prompt);
    const top = topCandidate(reply);
    assert.equal(reply.mode, 'unknown', `answered out of domain: ${prompt}`);
    assert.ok(
      !top || top.probability < rerankModel.threshold,
      `refused for the wrong reason, probability cleared the threshold: ${prompt}`,
    );
  }
});

test('the runtime factory enables rerankOverride on every engine build', () => {
  // The Worker builds the lexical and the semantic engine through the runtime
  // factory, so the policy the override measurement made live is pinned in
  // worker/runtime-engine.js and cannot drift back into ad-hoc calls.
  const source = fs.readFileSync(new URL('../worker/index.js', import.meta.url), 'utf8');
  const calls = source.split('createRuntimeEngine(').slice(1);
  assert.equal(calls.length, 2, 'the Worker builds the lexical engine and the semantic engine');

  const factorySource = fs.readFileSync(new URL('../worker/runtime-engine.js', import.meta.url), 'utf8');
  assert.match(factorySource, /memoryGate:\s*true/, 'the runtime factory must keep the memory gate on');
  assert.match(factorySource, /memoryVectors/, 'the runtime factory must pass the memory vectors through');
  assert.match(factorySource, /rerank:\s*rerankModel/, 'the runtime factory must pass the reranker');
  assert.match(
    factorySource,
    /rerankOverride:\s*true/,
    'the runtime factory must enable the rerank override',
  );
  assert.equal(
    (source.match(/createEngine\(/g) || []).length,
    0,
    'the Worker must not build engines ad hoc',
  );
});

test('enabling rerankOverride does not weaken the refusal guard', () => {
  // The override may replace an accepted memory, not invent evidence for a
  // question with none, so a zero-hit miss still refuses with it switched on.
  assert.equal(ask(reachableWithOverride, 'What is the capital of Portugal?').mode, 'unknown');
  assert.equal(ask(reachableWithOverride, 'Can I ship a model update on a Friday?').mode, 'recalled');
});

test('a strong lexical answer is unchanged by the override', () => {
  const before = ask(shipped, 'How do I center a div?');
  const after = ask(reachableWithOverride, 'How do I center a div?');
  assert.equal(before.mode, 'recalled');
  assert.equal(after.mode, 'recalled');
  assert.equal(before.source, after.source, 'the override displaced a decisive lexical answer');
});

test('quality-reporting questions do not recall a generic model-evaluation memory', () => {
  const reply = ask(shipped, 'How do I report model quality to a non-technical founder?');
  assert.notEqual(
    reply.source,
    'How do I evaluate whether my model is good?',
    'a broad model-evaluation memory is not a substitute for reporting metrics to a stakeholder',
  );
  if (reply.mode === 'recalled') {
    assert.match(
      reply.source.toLowerCase(),
      /metric|quality|regression|measure/,
      'a recalled source should actually concern measuring or reporting quality',
    );
  }
});
