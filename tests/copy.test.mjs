import test from 'node:test';
import assert from 'node:assert/strict';

import { recallOpener, recallTransition } from '../worker/personality.js';
import { composeGroundedReply } from '../worker/synthesis.js';

test('recalled openers are intent-specific and keep the first-person provenance', () => {
  const expected = new Map([
    ['how', "I checked what I've learned. Here's how I'd do it:"],
    ['why', "I checked what I've learned. Here's how it works:"],
    ['compare', "I checked what I've learned. Here's the trade-off:"],
    ['list', "I checked what I've learned. Here's what I'd keep in mind:"],
    ['yesno', "I checked what I've learned. Here's the answer:"],
    ['what', "I checked what I've learned. Here's what I know:"],
  ]);

  for (const [intent, copy] of expected) assert.equal(recallOpener(intent), copy);
  assert.equal(recallOpener('unexpected'), expected.get('what'));
});

test('recalled transitions keep the same first-person voice', () => {
  assert.equal(recallTransition('alternative'), "Another way I'd do it: ");
  assert.equal(recallTransition('caveat'), "One caveat I'd flag: ");
  assert.equal(recallTransition('comparison'), "For comparison, I'd also look at: ");
  assert.equal(recallTransition('related'), "I'd also keep this in mind: ");
  assert.equal(recallTransition('unexpected'), recallTransition('related'));
});

test('voice copy stays direct and avoids stock assistant phrasing', () => {
  const lines = [
    recallOpener('how'),
    recallOpener('why'),
    recallOpener('compare'),
    recallOpener('list'),
    recallOpener('yesno'),
    recallOpener('what'),
    recallTransition('alternative'),
    recallTransition('caveat'),
    recallTransition('comparison'),
    recallTransition('related'),
  ];

  for (const line of lines) {
    assert.doesNotMatch(line, /!/);
    assert.doesNotMatch(
      line,
      /\b(?:as an ai|great question|certainly|happy to help|i hope this helps)\b/i,
    );
    assert.match(line, /\bI(?:'d|'ve)?\b/);
  }
});

test('a composed answer opens in Kiln voice and keeps every trained fact verbatim', () => {
  const primary = {
    source: 'How do I center a div?',
    answer:
      '```css\n.parent { display: grid; place-items: center; }\n```\nGrid handles both axes without magic numbers.',
    score: 1,
  };
  const related = {
    source: 'How do I center a div with flexbox?',
    answer:
      'Set display flex on the parent, then justify-content center and align-items center. The child needs a size or content to be visibly centered.',
    score: 0.9,
  };

  const composed = composeGroundedReply({
    prompt: 'How do I center a div?',
    primary,
    related: [related],
  });

  assert.equal(composed.composed, true);
  assert.ok(composed.answer.startsWith("I checked what I've learned. Here's how I'd do it:\n\n"));
  for (const fact of [
    '```css\n.parent { display: grid; place-items: center; }\n```',
    'Grid handles both axes without magic numbers.',
    'Set display flex on the parent, then justify-content center and align-items center.',
    'The child needs a size or content to be visibly centered.',
  ]) {
    assert.ok(composed.answer.includes(fact), `missing trained fact: ${fact}`);
  }
  assert.match(composed.answer, /Another way I'd do it: Set display flex/);
});

test('a structured answer keeps each trained point verbatim under the voice opener', () => {
  const primary = {
    source: 'How can I stop prompt injection attacks?',
    answer:
      'Validate and escape all input before it reaches the model. Use a strict allowlist of tokens. Monitor for unusual instruction patterns.',
    score: 1,
  };

  const composed = composeGroundedReply({
    prompt: 'How can I stop prompt injection attacks?',
    primary,
  });

  assert.equal(composed.structured, true);
  assert.ok(composed.answer.startsWith("I checked what I've learned. Here's how I'd do it:\n\n"));
  for (const fact of [
    'Validate and escape all input before it reaches the model.',
    'Use a strict allowlist of tokens.',
    'Monitor for unusual instruction patterns.',
  ]) {
    assert.ok(composed.answer.includes(`- ${fact}`), `missing trained point: ${fact}`);
  }
});

test('a single plain recall is not wrapped in composition copy', () => {
  const primary = {
    source: 'Can I deploy a static site with AWS S3?',
    answer: 'Yes. Upload your static files to an S3 bucket. Enable static website hosting in the bucket properties.',
    score: 1,
  };

  const composed = composeGroundedReply({
    prompt: 'Can I deploy a static site with AWS S3?',
    primary,
  });

  assert.equal(composed.composed, false);
  assert.equal(composed.answer, primary.answer);
  assert.doesNotMatch(composed.answer, /I checked what I've learned/);
});
