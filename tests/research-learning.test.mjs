import test from 'node:test';
import assert from 'node:assert/strict';

import { learnFromExchange } from '../public/learning.js';
import { adaptResearchAnswer, researchLesson } from '../public/research-learning.js';

const citations = [
  { index: 1, title: 'Python 3.14 docs', url: 'https://docs.python.org/3.14/whatsnew/3.14.html' },
];

const docsAnswer = [
  "I read the top pages and checked the search results. Here's what they say:",
  "A look at Python 3.14's free-threaded build through the CPython 3.14 docs and source:",
  'installing and identifying it, what happens when it imports a C extension, and what it costs in speed and memory. [5]',
  'Building on the experimental work in version 3.13, Python 3.14 officially supports a "free-threaded" build,',
  'a version of the CPython interpreter compiled without the GIL. [3]',
  'Python 3.13 introduced an experimental free-threaded build. [2]',
  'While free-threaded Python is now officially supported, it is not yet the default build. [3]',
].join(' ');

test('research scaffold, article ledes and citation markers are removed', () => {
  const text = adaptResearchAnswer(docsAnswer);
  assert.doesNotMatch(text, /I read the top pages|Here's what they say|A look at/);
  assert.doesNotMatch(text, /\[\d+\]/);
  assert.match(text, /^Building on the experimental work/);
  assert.match(text, /free-threaded/);
});

test('a grounded, substantive docs answer becomes a lesson', () => {
  const lesson = researchLesson({
    query: "What's new in Python 3.14's free-threaded build?",
    answer: docsAnswer,
    citations,
  });

  assert.ok(lesson);
  assert.equal(lesson.user, "What's new in Python 3.14's free-threaded build?");
  assert.match(lesson.assistant, /Python 3.14 officially supports/);
  assert.doesNotMatch(lesson.assistant, /\[5\]/);
});

test('live-blog chrome is never learned', () => {
  const lesson = researchLesson({
    query: 'What happened at COP31 in November 2026?',
    answer: [
      'Key events - 10 Nov 2026 Day 2 of Cop31 - recapped.',
      "Opening summary: world's fever rapidly worsening. [1]",
      "From 10 Nov 2026 That's all for today, thanks for tuning in to our coverage of the second day. [1]",
    ].join(' '),
    citations,
  });

  assert.equal(lesson, null);
});

test('a flattened comparison table is never learned', () => {
  const lesson = researchLesson({
    query: 'Bun vs Node.js for a new TypeScript CLI in 2026',
    answer: [
      'Bun vs Node.js in 2026 — real-world benchmarks, native TypeScript, what actually works in production.',
      'Feature Bun Node.js Engine JavaScriptCore (WebKit) V8 (Chrome) First release 2022 2009',
      'Package manager Built-in (bun install) npm (separate) Bundler Built-in Requires webpack/vite/esbuild',
      'TypeScript Native (no compilation step) Requires ts-node or transpilation JSX [1]',
    ].join(' '),
    citations,
  });

  assert.equal(lesson, null);
});

test('a how-to with no command or steps is not learned', () => {
  const lesson = researchLesson({
    query: 'How do I configure a Cloudflare Worker cron trigger in wrangler.jsonc?',
    answer: [
      'Add a [triggers] block (or triggers object in wrangler.jsonc) to your Worker’s config:',
      'Deploy with wrangler deploy. [3]',
      'Define a cron trigger configuration in your Wrangler configuration file: wrangler.jsonc [4]',
      'If a Worker is managed with Wrangler, Cron Triggers should be exclusively managed through theWrangler configuration file. [1]',
      'Cron Triggers allow users to map a cron expression to a Worker using a scheduled() handlerthat enables Workers to be executed on a schedule. [1]',
    ].join(' '),
    citations,
  });

  assert.equal(lesson, null);
});

test('a complete how-to with code is learnable', () => {
  const lesson = researchLesson({
    query: 'How do I configure a Cloudflare Worker cron trigger in wrangler.jsonc?',
    answer: [
      'Add a triggers block to wrangler.jsonc and deploy it with `wrangler deploy`.',
      '```json',
      '{ "triggers": { "crons": ["*/5 * * * *"] } }',
      '```',
      'The Worker needs a `scheduled()` handler to receive the event.',
    ].join('\n'),
    citations,
  });

  assert.ok(lesson);
  assert.match(lesson.assistant, /"crons": \["\*\/5 \* \* \* \*"\]/);
  assert.match(lesson.assistant, /scheduled\(\)/);
});

test('personal questions, uncited answers and short fragments are rejected', () => {
  assert.equal(
    researchLesson({
      query: 'What is my email address?',
      answer: docsAnswer,
      citations,
    }),
    null,
  );
  assert.equal(
    researchLesson({
      query: 'What changed in Python 3.14?',
      answer: docsAnswer,
      citations: [],
    }),
    null,
  );
  assert.equal(
    researchLesson({
      query: 'What changed in Python 3.14?',
      answer: 'It is faster now. [1]',
      citations,
    }),
    null,
  );
});

test('a learned research lesson is stored with the local model', () => {
  const lesson = researchLesson({
    query: "What's new in Python 3.14's free-threaded build?",
    answer: docsAnswer,
    citations,
  });
  const next = learnFromExchange(
    { id: 'm1', name: 'Mine', examples: [] },
    { ...lesson, mode: 'researched' },
  );

  assert.equal(next.examples.length, 1);
  assert.equal(next.examples[0].learned, true);
  assert.match(next.examples[0].assistant, /^Building on/);
});
