import test from 'node:test';
import assert from 'node:assert/strict';

import { toolReply } from '../worker/tools.js';

test('arithmetic is parsed locally and exactly', () => {
  assert.deepEqual(toolReply('What is 2+2?'), { tool: 'arithmetic', answer: '2+2 is 4.' });
  assert.deepEqual(toolReply('Calculate (12 + 3) / 5'), {
    tool: 'arithmetic',
    answer: '(12+3)/5 is 3.',
  });
  assert.equal(toolReply('What is 2^10?').answer, '2^10 is 1024.');
  assert.equal(toolReply('What is -2^2?').answer, '-2^2 is -4.');
  assert.equal(toolReply('What is (-2)^2?').answer, '(-2)^2 is 4.');
  assert.equal(toolReply('What is 2^3^2?').answer, '2^3^2 is 512.');
  assert.equal(toolReply('What is 2^-2?').answer, '2^-2 is 0.25.');
  assert.equal(toolReply('What is 10 / 0?'), null);
  assert.equal(toolReply('What is 2 +'), null);
  assert.equal(toolReply('What is process.exit()?'), null);
});

test('percentages and common unit conversions are local answers', () => {
  assert.deepEqual(toolReply('What is 15% of 240?'), {
    tool: 'percentage',
    answer: '15% of 240 is 36.',
  });
  assert.deepEqual(toolReply('What is 20 percent off 80?'), {
    tool: 'percentage',
    answer: '20% off 80 is 64.',
  });
  assert.equal(toolReply('Convert 10 km to miles').answer, '10 kilometres is 6.213712 miles.');
  assert.equal(toolReply('72 f to c').answer, '72 °F is 22.222222 °C.');
  assert.equal(toolReply('5 kg in lb').answer, '5 kilograms is 11.023113 pounds.');
  assert.equal(toolReply('1 hour in minutes').answer, '1 hour is 60 minutes.');
  assert.equal(toolReply('10 km to kg'), null);
  assert.equal(toolReply('10 km in miles').answer, '10 kilometres is 6.213712 miles.');
});

test('word counts and non-tool prompts are separated', () => {
  assert.deepEqual(toolReply('Count the words in "one two three"'), {
    tool: 'word-count',
    answer: '3 words, 11 characters and 1 sentence.',
  });
  assert.equal(toolReply('What is Kiln?'), null);
  assert.equal(toolReply('How do I center a div?'), null);
  assert.equal(toolReply('What is 10 km in miles?').answer, '10 kilometres is 6.213712 miles.');
});
