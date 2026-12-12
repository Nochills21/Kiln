import test from 'node:test';
import assert from 'node:assert/strict';

import { combineReplies, createPlan, resolveFollowUp, splitPrompt } from '../worker/thinking.js';

test('splits independent questions without splitting ordinary prose', () => {
  assert.deepEqual(splitPrompt('How do I center a div? How do I disable CSS animations?'), [
    'How do I center a div?',
    'How do I disable CSS animations?',
  ]);
  assert.deepEqual(splitPrompt('How do I center a div and disable CSS animations?'), [
    'How do I center a div',
    'disable CSS animations?',
  ]);
  assert.deepEqual(splitPrompt('Build a small and friendly page with an About section.'), []);
  assert.deepEqual(splitPrompt('hello'), []);
});

test('resolves a short follow-up against the previous user turn', () => {
  const resolved = resolveFollowUp([
    { role: 'user', content: 'How do I center a div?' },
    { role: 'assistant', content: 'Use grid.' },
    { role: 'user', content: 'What about with flexbox?' },
  ]);
  assert.equal(resolved.query, 'How do I center a div? What about with flexbox?');
  assert.equal(resolved.previous, 'How do I center a div?');
  assert.equal(resolved.anchor, 'How do I center a div?');
  assert.equal(resolved.latest, 'What about with flexbox?');

  const chain = resolveFollowUp([
    { role: 'user', content: 'How do I center a div?' },
    { role: 'assistant', content: 'Use grid.' },
    { role: 'user', content: 'What about with flexbox?' },
    { role: 'assistant', content: 'Use display flex.' },
    { role: 'user', content: 'Does it need a height?' },
  ]);
  assert.equal(
    chain.query,
    'How do I center a div? What about with flexbox? Does it need a height?',
    'a follow-up chain must keep its original anchor',
  );
  assert.equal(chain.anchor, 'How do I center a div?');

  assert.equal(
    resolveFollowUp([{ role: 'user', content: 'What about with flexbox?' }]),
    null,
    'a first turn has nothing to resolve against',
  );
  assert.equal(
    resolveFollowUp([
      { role: 'user', content: 'How do I center a div?' },
      { role: 'user', content: 'How do I write a cover letter for a design role?' },
    ]),
    null,
    'a full question is not a follow-up',
  );
  assert.equal(
    resolveFollowUp([
      { role: 'user', content: 'How do I center a div?' },
      { role: 'assistant', content: 'Use grid.' },
      { role: 'user', content: 'So how do I write a cover letter?' },
    ]),
    null,
    'a conjunction in front of a full question is not a follow-up',
  );
  assert.equal(
    resolveFollowUp([
      { role: 'user', content: 'How do I center a div?' },
      { role: 'assistant', content: 'Use grid.' },
      { role: 'user', content: 'Show me how to center a div' },
    ]),
    null,
    'a complete request is not a follow-up',
  );
});

test('resolves fragments and pronoun references without merging full questions', () => {
  const withFragment = (latest) =>
    resolveFollowUp([
      { role: 'user', content: 'How do I center a div?' },
      { role: 'assistant', content: 'Use grid.' },
      { role: 'user', content: latest },
    ]);

  assert.equal(withFragment('What about with flexbox?').anchor, 'How do I center a div?');
  assert.equal(withFragment('And with grid?').anchor, 'How do I center a div?');
  assert.equal(withFragment('So what about flexbox?').anchor, 'How do I center a div?');
  assert.equal(withFragment('Does it need a height?').anchor, 'How do I center a div?');
  assert.equal(withFragment('and the other one?').anchor, 'How do I center a div?');
  assert.equal(withFragment('the other one?').anchor, 'How do I center a div?');
  assert.equal(withFragment('the second one?').anchor, 'How do I center a div?');
  assert.equal(withFragment('Then how do I center it?').anchor, 'How do I center a div?');
  assert.equal(
    withFragment('So how do I write a cover letter?'),
    null,
    'the conjunction must not swallow a full question',
  );
  assert.equal(
    withFragment('Show me how to center a div'),
    null,
    'an imperative request is not a fragment',
  );
});

test('anchors a follow-up to the current subject, not an older conversation', () => {
  const resolved = resolveFollowUp([
    { role: 'user', content: 'How do I center a div?' },
    { role: 'assistant', content: 'Use grid.' },
    { role: 'user', content: 'How do I write a cover letter?' },
    { role: 'assistant', content: 'Open with the role and one result.' },
    { role: 'user', content: 'and the other one?' },
  ]);
  assert.equal(resolved.anchor, 'How do I write a cover letter?');
  assert.doesNotMatch(resolved.query, /center a div/);
});

test('combines only when every part has a trained answer', () => {
  const combined = combineReplies([
    { mode: 'recalled', score: 1, chunks: ['First answer.'] },
    { mode: 'recalled', score: 0.9, chunks: ['Second answer.'] },
  ]);
  assert.equal(combined.mode, 'combined');
  assert.equal(combined.chunks.length, 2);
  assert.match(combined.chunks.join(' '), /1\. First answer/);
  assert.match(combined.chunks.join(' '), /2\. Second answer/);

  assert.equal(
    combineReplies([
      { mode: 'recalled', score: 1, chunks: ['First answer.'] },
      { mode: 'unknown', score: 0, chunks: ['No answer.'] },
    ]),
    null,
  );
});

test('a partial multi-part answer keeps the grounded part and names the miss', () => {
  const combined = combineReplies(
    [
      { mode: 'recalled', score: 1, chunks: ['First answer.'] },
      { mode: 'unknown', score: 0, chunks: ['No answer.'] },
    ],
    { allowPartial: true },
  );
  assert.equal(combined.mode, 'combined');
  assert.equal(combined.partial, true);
  assert.deepEqual(combined.missingParts, [2]);
  assert.match(combined.chunks.join(' '), /1\. First answer/);
  assert.match(combined.chunks.join(' '), /could not find a grounded local answer/);
  assert.doesNotMatch(combined.chunks.join(' '), /No answer/);
});

test('the plan describes the route without exposing hidden reasoning', () => {
  const local = createPlan({
    reply: { mode: 'recalled' },
    researchAvailable: true,
  });
  assert.equal(local.intent, 'local');
  assert.equal(local.route, 'local-memory');
  assert.ok(local.steps.length >= 2);

  const miss = createPlan({
    reply: { mode: 'unknown' },
    researchAvailable: true,
    researchAttempted: true,
  });
  assert.equal(miss.intent, 'knowledge-miss');
  assert.match(miss.steps.join(' '), /Tried live research/);

  const notAttempted = createPlan({ reply: { mode: 'unknown' }, researchAvailable: true });
  assert.match(notAttempted.steps.join(' '), /was not used/);

  const page = createPlan({ page: true, reply: { mode: 'built' } });
  assert.equal(page.route, 'page-builder');
  assert.equal(page.parts, 0);

  const app = createPlan({ app: true, reply: { mode: 'built' } });
  assert.equal(app.intent, 'build');
  assert.equal(app.route, 'app-builder');
  assert.match(app.steps.join(' '), /working app shape/i);

  const computed = createPlan({ reply: { mode: 'computed', via: 'tool' } });
  assert.equal(computed.intent, 'computed');
  assert.equal(computed.route, 'local-tool');
  assert.match(computed.steps.join(' '), /local tool/i);
});
