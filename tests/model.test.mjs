import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { createEngine, createReply, modelInfo, knowledge } from '../worker/engine.js';
import { tokenize, stem, synonymsFor } from '../worker/tokens.js';
import { findDuplicates } from '../scripts/holdout.mjs';
import weights from '../model/weights.js';
import memoryCardManifest from '../model/memory-cards.js';
import rerankModel from '../model/rerank.js';
import memoryVectorsPayload from '../model/memory-vectors.js';
import { decodeMemoryVectors, packMemoryVectors } from '../worker/embedding.js';
import { preferMemory } from '../worker/engine-core.js';
import { createRuntimeEngine } from '../worker/runtime-engine.js';
import {
  RERANK_FEATURES,
  candidateFeatures,
  rerankProbability,
  rerankUnion,
} from '../worker/rerank.js';

const corpus = JSON.parse(fs.readFileSync(new URL('../model/corpus.json', import.meta.url), 'utf8'));
const phrasings = JSON.parse(fs.readFileSync(new URL('../model/phrasings.json', import.meta.url), 'utf8'));
const evalSet = JSON.parse(fs.readFileSync(new URL('../eval/set.json', import.meta.url), 'utf8'));
const freshSet = JSON.parse(fs.readFileSync(new URL('../eval/fresh.json', import.meta.url), 'utf8'));

const ask = (prompt) => createReply({ messages: [{ role: 'user', content: prompt }] });

test('recalls a trained prompt and keeps its grounded css answer', () => {
  const reply = ask('How do I center a div?');
  assert.equal(reply.mode, 'recalled');
  assert.match(reply.chunks.join(''), /place-items: center/);
});

test('reports the verbatim latest question while retrieving with a resolved follow-up', () => {
  const resolved = 'How do I center a div? What about with flexbox?';
  const reply = createReply({
    messages: [{ role: 'user', content: resolved }],
    question: 'What about with flexbox?',
  });
  assert.equal(reply.why.query, 'What about with flexbox?');
  assert.equal(reply.why.resolvedQuery, resolved);

  const plain = ask('How do I center a div?');
  assert.equal(plain.why.query, 'How do I center a div?');
  assert.equal(plain.why.resolvedQuery, undefined);
});

test('a resolved "other one" follow-up still recalls the alternate method', () => {
  const reply = createReply({
    messages: [
      {
        role: 'user',
        content: 'How do I center a div? What about with flexbox? and the other one?',
      },
    ],
    question: 'and the other one?',
  });
  assert.equal(reply.mode, 'recalled');
  assert.match(reply.chunks.join(' '), /flex|grid/i);
});

test('a new subject after an unrelated turn does not inherit the old subject', () => {
  const reply = createReply({
    messages: [
      { role: 'user', content: 'How do I center a div?' },
      { role: 'assistant', content: 'Use grid.' },
      { role: 'user', content: 'How do I write a cover letter?' },
    ],
    question: 'How do I write a cover letter?',
  });
  assert.equal(reply.mode, 'recalled');
  assert.match(reply.source, /cover letter/i);
  assert.doesNotMatch(reply.chunks.join(' '), /place-items/);
  assert.equal(reply.why.query, 'How do I write a cover letter?');
});

test('cheap, cheaper and cheapest share one retrieval group', () => {
  assert.deepEqual(new Set(synonymsFor('cheapest')), new Set(['cheap', 'cheaper']));
  assert.deepEqual(new Set(synonymsFor('cheaper')), new Set(['cheap', 'cheapest']));
  assert.deepEqual(new Set(synonymsFor('cheap')), new Set(['cheaper', 'cheapest']));

  // "cheaper" is the only bridge between the question and this memory. Without
  // the group it has one hit and is refused; with it, two hits and a recall.
  const doc = (prompt, answer) => ({
    p: prompt,
    a: answer,
    t: 'test',
    m: '',
    tokens: tokenize(prompt),
  });
  const engine = createEngine(
    {
      name: 'synonym-test',
      version: '1',
      pairs: 5,
      vocab: 20,
      docs: [
        doc('The cheaper production setup is a CPU.', 'Run it on a small CPU.'),
        doc('Alpha beta gamma delta.', 'Filler one.'),
        doc('Epsilon zeta eta theta.', 'Filler two.'),
        doc('Iota kappa lambda mu.', 'Filler three.'),
        doc('Nu xi omicron pi.', 'Filler four.'),
      ],
      aliases: [],
    },
    { memoryGate: true },
  );

  const reply = engine.createReply({
    messages: [{ role: 'user', content: 'What is the cheapest production option?' }],
  });
  assert.equal(reply.mode, 'recalled');
  assert.equal(reply.source, 'The cheaper production setup is a CPU.');
  assert.equal(reply.why.winner.hits, 2);
});

test('composes two memories instead of echoing one saved reply', () => {
  const reply = ask('How do I center a div?');
  const text = reply.chunks.join('');

  assert.equal(reply.mode, 'recalled');
  assert.equal(reply.source, 'How do I center a div?');
  assert.equal(reply.composed, true);
  assert.equal(reply.synthesis.sourceCount, 2);
  assert.match(text, /place-items: center/);
  assert.match(text, /justify-content center/);
  assert.match(text, /Another way I'd do it/);
  assert.notEqual(text.trim(), '```css\n.parent { display: grid; place-items: center; }\n```\nGrid handles both axes without magic numbers.');
});

test('a named method leads the composed answer and the other method is the alternative', () => {
  const reply = ask('How do I center a div with flexbox?');
  const text = reply.chunks.join('');

  assert.match(text, /^I checked what I've learned\. Here's how I'd do it:\n\nSet display flex on the parent/);
  assert.match(text, /Another way I'd do it/);
  assert.equal(reply.synthesis.lead, 'How do I center a div with flexbox?');
});

test('composition rejects a memory about a different constraint', () => {
  const reply = ask('Can I deploy a static site with AWS S3?');
  const text = reply.chunks.join('');

  assert.match(text, /S3 bucket/);
  assert.doesNotMatch(text, /GitHub Pages|Netlify|Vercel/);
  assert.equal(reply.composed, false);
});

test('a single how-to memory is analyzed into its grounded points', () => {
  const reply = ask('How can I stop prompt injection attacks?');
  const text = reply.chunks.join('');

  assert.equal(reply.synthesis.sourceCount, 1);
  assert.equal(reply.synthesis.structured, true);
  assert.match(text, /^- Validate and escape/m);
  assert.match(text, /^- Use a strict allowlist/m);
  assert.match(text, /^- Monitor/m);
});

test('a related memory cannot add an unrelated sentence to the answer', () => {
  const reply = ask('How do I stop the model from making things up?');
  const text = reply.chunks.join('');

  assert.match(text, /not been trained|invent/);
  assert.doesNotMatch(text, /sleeping on your side|nasal strips|five-minute start/);
});

test('an explicit one-sentence request removes the opener and merges the points', () => {
  const reply = ask('How do I keep the model fast while the corpus keeps growing? Answer in one sentence.');
  const text = reply.chunks.join('');

  assert.match(text, /index|cache/i);
  assert.doesNotMatch(text, /I checked what I've learned/);
  assert.ok((text.match(/[.!?](?:\s|$)/g) || []).length <= 1, text);
});

test('an explicit list request keeps every grounded point in list shape', () => {
  const reply = ask('How do I check whether the corpus repeats the same examples? Give me a list.');
  const text = reply.chunks.join('');

  assert.match(text, /^\s*[-*]\s+/m);
  assert.match(text, /dedupe|duplicate/i);
  assert.match(text, /weight/i);
});

test('a comparison table is rendered only from aligned stored facts', () => {
  const reply = ask('What’s the difference between Grid and Flexbox? Give me a table.');
  const text = reply.chunks.join('');

  assert.match(text, /^\| Grid \| Flexbox \|/m);
  assert.match(text, /two-dimensional/);
  assert.match(text, /rows and columns/);
  assert.doesNotMatch(text, /I checked what I've learned/);

  const source = weights.docs.find((doc) => doc.p === "What's the difference between Grid and Flexbox?");
  const cells = text
    .split('\n')
    .filter((line) => line.startsWith('|'))
    .slice(2)
    .flatMap((line) => line.split('|').slice(1, -1).map((cell) => cell.trim()));
  assert.equal(cells.length, 4);
  for (const cell of cells) assert.ok(source.a.includes(cell), `table cell is not in the source: ${cell}`);
});

test('a table request without aligned evidence gets an honest limitation', () => {
  const reply = ask('Compare HTTP and HTTPS in a table.');
  const text = reply.chunks.join('');

  assert.doesNotMatch(text, /^\|/m);
  assert.match(text, /could not build a grounded table/);
});

test('a worked-example request uses an existing grounded example', () => {
  const reply = ask('Show me a worked example of centering a div.');
  const text = reply.chunks.join('');

  assert.match(text, /Example from the evidence/i);
  assert.match(text, /display: grid/);
  assert.doesNotMatch(text, /I checked what I've learned/);

  const source = weights.docs.find((doc) => doc.p === 'How do I center a div?');
  const code = text.match(/```css\n([\s\S]*?)```/)?.[1]?.trim();
  assert.ok(code);
  assert.ok(source.a.includes(code), 'the worked example is not the stored code');
});

test('tables and examples are not emitted unless the user asks for them', () => {
  const comparison = ask('What’s the difference between Grid and Flexbox?').chunks.join('');
  const procedure = ask('How do I center a div?').chunks.join('');

  assert.doesNotMatch(comparison, /^\|/m);
  assert.doesNotMatch(procedure, /Example from the evidence/i);
});

test('one-sentence and word limits override requested tables', () => {
  const oneSentence = ask(
    'What’s the difference between Grid and Flexbox? Give me a table in one sentence.',
  ).chunks.join('');
  const short = ask(
    'What’s the difference between Grid and Flexbox? Give me a table in under 20 words.',
  ).chunks.join('');

  assert.doesNotMatch(oneSentence, /^\|/m);
  assert.doesNotMatch(short, /^\|/m);
  assert.ok(short.split(/\s+/).filter(Boolean).length <= 20, short);
  assert.ok((oneSentence.match(/[.!?](?:\s|$)/g) || []).length <= 1, oneSentence);
});

test('an exact teacher phrasing wins over a different lexical memory', () => {
  const prompt = 'What needs checking before I deliver a website to a client?';
  const source = 'What should I check on a page before giving it to a client?';
  const tokensOf = (text) => [
    ...new Set(tokenize(text).filter((token) => /^[a-z0-9']+$/.test(token)).map(stem)),
  ];
  const weights = {
    name: 'test',
    version: '1',
    pairs: 2,
    vocab: 0,
    docs: [
      { p: prompt, a: 'Accessibility only.', t: 'test', m: 'test', tokens: tokensOf(prompt) },
      { p: source, a: 'Full checklist.', t: 'test', m: 'test', tokens: tokensOf(source) },
    ],
    rewrites: [{ i: 1, t: tokensOf(prompt) }],
  };
  const reply = createEngine(weights).createReply({
    messages: [{ role: 'user', content: prompt }],
  });
  assert.equal(reply.mode, 'recalled');
  assert.equal(reply.source, source);
  assert.equal(reply.score, 1);
  assert.equal(reply.via, 'phrasing');
  assert.match(reply.chunks.join(''), /Full checklist/);
});

test('an exact domain alias wins before lexical ranking', () => {
  const tokensOf = (text) => [
    ...new Set(tokenize(text).filter((token) => /^[a-z0-9']+$/.test(token)).map(stem)),
  ];
  const weights = {
    name: 'test',
    version: '1',
    pairs: 2,
    vocab: 0,
    docs: [
      {
        p: 'How do I handle an invoice paid twice?',
        a: 'The lexical answer.',
        t: 'test',
        m: 'test',
        tokens: tokensOf('How do I handle an invoice paid twice?'),
      },
      {
        p: 'What should I do when a customer is double charged?',
        a: 'The alias answer.',
        t: 'test',
        m: 'test',
        tokens: tokensOf('What should I do when a customer is double charged?'),
      },
    ],
    aliases: [{ i: 1, a: ['double paid invoice'] }],
  };
  const reply = createEngine(weights).createReply({
    messages: [{ role: 'user', content: 'double paid invoice' }],
  });
  assert.equal(reply.mode, 'recalled');
  assert.equal(reply.source, 'What should I do when a customer is double charged?');
  assert.equal(reply.via, 'alias');
  assert.match(reply.chunks.join(''), /alias answer/);
});

test('a longer alias is not cancelled by a shorter alias at its end', () => {
  const tokensOf = (text) => [
    ...new Set(tokenize(text).filter((token) => /^[a-z0-9']+$/.test(token)).map(stem)),
  ];
  // "refund policy" is an alias of memory 1 and also the last two words of
  // memory 0's three-word alias. A shortened end slice used to be counted as a
  // three-word phrase, tie with memory 0's real alias, and drop both routes.
  const weights = {
    name: 'test',
    version: '1',
    pairs: 2,
    vocab: 0,
    docs: [
      {
        p: 'How fast is a refund?',
        a: 'The long alias answer.',
        t: 'test',
        m: 'test',
        tokens: tokensOf('How fast is a refund?'),
      },
      {
        p: 'What is the refund policy?',
        a: 'The short alias answer.',
        t: 'test',
        m: 'test',
        tokens: tokensOf('What is the refund policy?'),
      },
    ],
    aliases: [
      { i: 0, a: ['quick refund policy'] },
      { i: 1, a: ['refund policy'] },
    ],
  };
  const reply = createEngine(weights).createReply({
    messages: [{ role: 'user', content: 'quick refund policy' }],
  });
  assert.equal(reply.via, 'alias');
  assert.equal(reply.source, 'How fast is a refund?');
  assert.match(reply.chunks.join(''), /long alias answer/);
});

test('refuses an out-of-domain prompt instead of inventing an answer', () => {
  const reply = ask('What are the side effects of ibuprofen?');
  assert.equal(reply.mode, 'unknown');
  assert.match(reply.chunks.join(''), /not been trained/);
});

test('an exact short persona example is answered with the reranker enabled', () => {
  const engine = createEngine(weights, { rerank: rerankModel });
  const reply = engine.createReply({
    persona: { examples: [{ user: 'Howdy', assistant: 'Hello — what can I help with?' }] },
    messages: [{ role: 'user', content: 'Howdy' }],
  });
  assert.equal(reply.mode, 'recalled');
  assert.equal(reply.teacher, 'your examples');
  assert.match(reply.chunks.join(''), /what can I help with/i);
});

test('a hard-negative card rejects the support-ticket neighbor for unsupported language', () => {
  const reply = ask("What should I do if the prompt is in a language the model doesn't support?");
  assert.equal(reply.mode, 'recalled');
  assert.equal(reply.source, 'How do I handle a prompt in an unsupported language?');
  assert.equal(reply.via, 'rare-slot');
  assert.doesNotMatch(reply.chunks.join(''), /support tickets provide/);
});

test('a rare S3 slot rejects the website-content neighbor', () => {
  const reply = ask('Is it possible to host a website with no server on S3?');
  assert.equal(reply.mode, 'recalled');
  assert.equal(reply.source, 'Can I deploy a static site with AWS S3?');
  assert.equal(reply.via, 'rare-slot');
});

test('a hybrid support-ticket and unsupported-language prompt is refused', () => {
  const reply = ask('How do I support tickets in an unsupported language?');
  assert.equal(reply.mode, 'unknown');
});

test('a single rare word does not turn an unrelated question into a card answer', () => {
  const reply = ask('Can I use S3 to store my holiday photos?');
  assert.equal(reply.mode, 'unknown');
});

test('cross hard negatives reject a combined website-content and S3 question', () => {
  const reply = ask('How do I verify website content on S3?');
  assert.equal(reply.mode, 'unknown');
});

test('the generated memory-card module matches the reviewable source manifest', () => {
  const payload = JSON.parse(fs.readFileSync(
    new URL('../model/memory-cards.json', import.meta.url),
    'utf8',
  ));
  assert.deepEqual(memoryCardManifest, payload.cards);
  const trainer = fs.readFileSync(new URL('../scripts/train.mjs', import.meta.url), 'utf8');
  assert.ok(trainer.includes('Do not edit by hand.\\nexport default'));
  assert.ok(!trainer.includes('Do not edit by hand.\\\\nexport default'));
});

test('a model-release question cannot be captured by a Friday email-tone memory', () => {
  const engine = createRuntimeEngine(weights);
  const reply = engine.createReply({
    messages: [{ role: 'user', content: 'Can I ship a model update on a Friday?' }],
  });
  assert.ok(['recalled', 'unknown'].includes(reply.mode));
  assert.notEqual(reply.source, 'Make this warmer: "Send the file by Friday."');
  if (reply.mode === 'recalled') assert.match(reply.source, /model|release|deploy|rollout/i);
});

test('founder-facing model-quality reporting avoids the broad model-evaluation memory', () => {
  const engine = createRuntimeEngine(weights);
  const reply = engine.createReply({
    messages: [{ role: 'user', content: 'How do I report model quality to a non-technical founder?' }],
  });
  assert.ok(['recalled', 'unknown'].includes(reply.mode));
  assert.notEqual(reply.source, 'How do I evaluate whether my model is good?');
  if (reply.mode === 'recalled') {
    assert.ok([
      'What metrics track answer quality?',
      "What's a simple way to measure quality?",
      'What metrics should I use for regression checks on a small model?',
    ].includes(reply.source), `unexpected quality source: ${reply.source}`);
  }
});

test('a ceiling-fan installation question is not answered with standing-fan moving advice', () => {
  const engine = createRuntimeEngine(weights);
  const reply = engine.createReply({
    messages: [{ role: 'user', content: 'How do I install a ceiling fan safely?' }],
  });
  assert.equal(reply.mode, 'unknown');
  assert.equal(reply.source, null);
});

test('punctuation alone never counts as content', () => {
  assert.equal(ask('?!?! ...').mode, 'unknown');
});

test('every trained answer reports the teacher that produced it', () => {
  const reply = ask('How do I center a div?');
  assert.equal(reply.mode, 'recalled');
  assert.ok(reply.teacher, 'expected a teacher on a recalled reply');
});

test('every corpus pair carries teacher and model provenance', () => {
  for (const pair of corpus) {
    assert.equal(typeof pair.teacher, 'string');
    assert.ok(pair.teacher.trim().length > 0, `missing teacher for: ${pair.prompt}`);
    assert.equal(typeof pair.model, 'string');
    assert.ok(pair.model.trim().length > 0, `missing model for: ${pair.prompt}`);
  }
});

// model/corpus.json is an append-only growing corpus (the daily grower's target
// is 20k pairs); model/weights.js is a released snapshot trained from a prefix
// of it. Requiring exact equality made these tests permanently red while the
// corpus grew. The invariants that matter are: the weights describe exactly the
// documents they contain, their provenance accounts for every pair, and every
// trained prompt still exists in the corpus they were drawn from.
test('trained weights are internally consistent, including provenance', () => {
  const info = modelInfo();
  assert.equal(info.pairs, weights.docs.length);
  assert.deepEqual(info.snapshot, weights.snapshot);
  assert.equal(info.local, true);
  const total = Object.values(info.teachers || {}).reduce((sum, count) => sum + count, 0);
  assert.equal(total, info.pairs);
  const prompts = new Set(corpus.map((pair) => pair.prompt));
  const missing = weights.docs.filter((doc) => !prompts.has(doc.p));
  assert.deepEqual(missing.map((doc) => doc.p).slice(0, 5), [], 'trained prompts are missing from the corpus');
});

test('weights and memory vectors describe the same snapshot memories', () => {
  const snapshot = weights.snapshot;
  const vectorsSnapshot = memoryVectorsPayload.snapshot;

  assert.ok(snapshot, 'weights snapshot provenance is missing');
  assert.ok(vectorsSnapshot, 'memory-vector snapshot provenance is missing');
  const eligible = corpus.filter((pair) => pair?.prompt?.trim() && pair?.answer?.trim());
  const prefix = eligible.slice(0, snapshot.trainedPairs);

  assert.equal(snapshot.trainedPairs, weights.docs.length);
  assert.equal(vectorsSnapshot.memoryCount, weights.docs.length);
  assert.equal(memoryVectorsPayload.count, weights.docs.length);
  assert.equal(memoryVectorsPayload.vectors.length, weights.docs.length);
  assert.equal(snapshot.corpusPrefixPairs, weights.docs.length);
  assert.equal(vectorsSnapshot.corpusPrefixPairs, weights.docs.length);
  assert.equal(snapshot.corpusPrefixSha256, vectorsSnapshot.corpusPrefixSha256);
  assert.equal(
    snapshot.corpusPrefixSha256,
    crypto.createHash('sha256').update(JSON.stringify(prefix)).digest('hex'),
  );
  assert.equal(snapshot.embeddingModel, memoryVectorsPayload.model);
  assert.equal(vectorsSnapshot.embeddingModel, memoryVectorsPayload.model);
  assert.equal(snapshot.embeddingDim, memoryVectorsPayload.dim);
  assert.deepEqual(
    weights.docs.map((doc) => doc.p),
    prefix.map((pair) => pair.prompt),
    'weights and memory vectors do not describe the same corpus prefix',
  );

  // Group size is the number of embedded variants: the trained question, every
  // teacher-written phrasing for that exact prompt, and the answer. Matching the
  // arity per index catches a reordered, substituted, or partially rebuilt group
  // even when the aggregate count and corpus hash still look right.
  const variantCounts = new Map();
  for (const entry of phrasings.rewrites || []) {
    if (!entry?.of || !entry?.prompt) continue;
    if (!variantCounts.has(entry.of)) variantCounts.set(entry.of, 0);
    variantCounts.set(entry.of, variantCounts.get(entry.of) + 1);
  }
  const expectedGroupSizes = weights.docs.map(
    (doc) => 1 + (variantCounts.get(doc.p) || 0) + 1,
  );
  const actualGroupSizes = memoryVectorsPayload.vectors.map((group) => group.length);
  const mismatch = expectedGroupSizes.findIndex(
    (size, index) => actualGroupSizes[index] !== size,
  );
  assert.equal(
    mismatch,
    -1,
    mismatch === -1
      ? 'memory vector group sizes do not match their weights memories'
      : `vector group ${mismatch} does not match memory "${weights.docs[mismatch].p}": ` +
        `expected ${expectedGroupSizes[mismatch]} variants ` +
        `(question + phrasings + answer), got ${actualGroupSizes[mismatch]}`,
  );
  assert.equal(
    memoryVectorsPayload.variants,
    expectedGroupSizes.reduce((sum, size) => sum + size, 0),
    'memory vector variant total does not match the question/phrasing/answer groups',
  );
  assert.ok(
    memoryVectorsPayload.vectors.every(
      (group) =>
        Array.isArray(group) &&
        group.length > 0 &&
        group.every(
          (row) =>
            typeof row?.v === 'string' &&
            row.v.length > 0 &&
            Number.isFinite(row.s),
        ),
    ),
    'memory vector groups are malformed',
  );
});

test('the knowledge view lists every trained teacher', () => {
  const view = knowledge(5);
  const total = Object.values(view.teachers).reduce((sum, count) => sum + count, 0);
  assert.equal(total, modelInfo().pairs);
  assert.equal(view.recent.length, 5);
});

test('the fresh holdout copies no corpus pair and no original eval prompt', () => {
  const references = [
    ...corpus.map((pair) => ({ kind: 'corpus', prompt: pair.prompt })),
    ...evalSet.cases
      .filter((entry) => entry.domain === 'in')
      .map((entry) => ({ kind: 'eval', prompt: entry.prompt })),
  ];
  const duplicates = findDuplicates(freshSet.cases, references);
  assert.deepEqual(
    duplicates.map((entry) => entry.id),
    [],
    `fresh prompts duplicate existing ones: ${duplicates.map((entry) => entry.id).join(', ')}`,
  );
});

test('the fresh holdout is balanced and every in-domain case has gold labels or behaviour criteria', () => {
  const inDomain = freshSet.cases.filter((entry) => entry.domain === 'in');
  const outDomain = freshSet.cases.filter((entry) => entry.domain === 'out');
  assert.ok(inDomain.length >= 20, 'expected at least 20 in-domain fresh cases');
  assert.ok(outDomain.length >= 5, 'expected at least 5 out-of-domain fresh cases');
  for (const entry of inDomain) {
    const hasGold = Array.isArray(entry.accept);
    const hasBehavior =
      entry.behavior &&
      Array.isArray(entry.behavior.require) &&
      entry.behavior.require.length > 0 &&
      entry.behavior.require.every((group) => Array.isArray(group) && group.length > 0);
    assert.ok(
      hasGold || hasBehavior,
      `fresh case has neither gold labels nor behaviour criteria: ${entry.id}`,
    );
    assert.ok(!(hasGold && hasBehavior), `fresh case has both gold and behaviour criteria: ${entry.id}`);
    if (hasBehavior) {
      assert.ok(
        Array.isArray(entry.behavior.forbid),
        `behaviour case has no forbidden-phrase list: ${entry.id}`,
      );
    }
  }
});

test('the eval set is held out and balanced', () => {
  const normalize = (value) =>
    String(value)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  const corpusKeys = new Set(corpus.map((pair) => normalize(pair.prompt)));
  const inDomain = evalSet.cases.filter((entry) => entry.domain === 'in');
  const outDomain = evalSet.cases.filter((entry) => entry.domain === 'out');

  assert.ok(inDomain.length >= 20, 'expected at least 20 in-domain cases');
  assert.ok(outDomain.length >= 5, 'expected at least 5 out-of-domain cases');
  for (const entry of inDomain) {
    assert.ok(!corpusKeys.has(normalize(entry.prompt)), `eval prompt is in the corpus: ${entry.prompt}`);
  }
});

test('the reranker keeps a fixed, small feature contract', () => {
  assert.equal(RERANK_FEATURES.length, 17);
  const features = candidateFeatures({
    lexical: { score: 0.5, hits: 3, coverage: 0.4, phrase: true, rare: true },
    phrasing: { score: 0.8, hits: 2, coverage: 0.9, exact: true },
    semantic: { similarity: 0.7, top: true },
    alias: true,
    exact: true,
    current: true,
  });
  assert.deepEqual(features, [1, 0.5, 0.6, 0.4, 1, 1, 1, 0.8, 0.4, 0.9, 1, 1, 0.7, 1, 1, 1, 1]);
  assert.equal(features.length, RERANK_FEATURES.length);
});

test('the generated reranker model matches the feature contract', () => {
  assert.deepEqual(rerankModel.features, RERANK_FEATURES);
  assert.equal(rerankModel.weights.length, RERANK_FEATURES.length);
  assert.ok(rerankModel.threshold > 0 && rerankModel.threshold < 1);
  const probability = rerankProbability({}, rerankModel);
  assert.ok(probability >= 0 && probability <= 1);
  assert.throws(
    () => rerankProbability({}, { weights: [1] }),
    /expects 17 weights/,
  );
});

test('rerank union orders candidates by calibrated probability', () => {
  const model = {
    bias: 0,
    mean: new Array(RERANK_FEATURES.length).fill(0),
    std: new Array(RERANK_FEATURES.length).fill(1),
    weights: RERANK_FEATURES.map((feature) => (feature === 'hasLexical' ? 1 : 0)),
    threshold: 0.5,
  };
  const outcome = rerankUnion(
    [{ source: 'no evidence' }, { source: 'lexical', lexical: { score: 1, hits: 1, coverage: 1 } }],
    model,
  );
  assert.equal(outcome.best.candidate.source, 'lexical');
  assert.equal(outcome.threshold, 0.5);
  assert.ok(outcome.rows[0].probability > outcome.rows[1].probability);
});

test('the candidate union carries lexical, phrasing, and semantic evidence', () => {
  const memoryVectors = decodeMemoryVectors(memoryVectorsPayload);
  assert.ok(memoryVectors, 'expected decoded local memory vectors');
  const engine = createEngine(weights, { memoryVectors });
  const reply = engine.createReply({
    messages: [{ role: 'user', content: 'How do I center a div?' }],
    embedding: new Array(memoryVectors.dim).fill(0),
    debugCandidates: true,
  });
  const candidates = reply.candidates || [];
  assert.ok(candidates.some((candidate) => candidate.lexical), 'missing lexical candidate');
  assert.ok(candidates.some((candidate) => candidate.phrasing), 'missing phrasing candidate');
  assert.ok(candidates.some((candidate) => candidate.semantic), 'missing semantic candidate');
});

test('a broad generic match cannot answer when it misses the rarest subject', () => {
  const doc = (prompt, answer) => ({ p: prompt, a: answer, t: 'test', m: 'test', tokens: tokenize(prompt) });
  const weights = {
    name: 'specificity-test',
    version: '1',
    pairs: 7,
    vocab: 40,
    docs: [
      doc('How do redirects affect search rankings?', 'Generic redirect advice.'),
      doc('What is the SEO impact of temporary redirects on search rankings?', 'Temporary redirects pass ranking signals.'),
      // Enough filler that the shared words clear COMMON_IDF; the rule itself is
      // about relative document frequency, not corpus size.
      ...Array.from({ length: 18 }, (_, index) =>
        doc(`Filler ${index} affect token${index}alpha token${index}beta.`, `Filler answer ${index}.`),
      ),
    ],
    aliases: [],
  };
  const engine = createEngine(weights);
  const reply = engine.createReply({
    messages: [{ role: 'user', content: 'How do temporary redirects affect my search rankings?' }],
  });

  // The generic memory shares four words and covers all of its own text, but it
  // never mentions "temporary", which is what the question is about.
  assert.equal(reply.mode, 'recalled');
  assert.equal(reply.source, 'What is the SEO impact of temporary redirects on search rankings?');
});

test('a lexical near-tie prefers the memory with phrase and coverage evidence', () => {
  const generic = { score: 0.62, phrase: false, memoryCoverage: 0.81, hits: 4 };
  const specific = { score: 0.61, phrase: true, memoryCoverage: 0.86, hits: 3 };
  assert.equal(preferMemory(generic, specific), specific, 'a phrase match should break a 0.01 tie');
  assert.equal(
    preferMemory(
      { score: 0.61, phrase: true, memoryCoverage: 0.72, hits: 3 },
      { score: 0.6, phrase: true, memoryCoverage: 0.84, hits: 2 },
    ).memoryCoverage,
    0.84,
    'coverage should break a tie between equal phrase evidence',
  );
  assert.equal(
    preferMemory({ score: 0.9, phrase: false, memoryCoverage: 0.4, hits: 2 }, { score: 0.5, phrase: true, memoryCoverage: 0.9, hits: 4 }).score,
    0.9,
    'a clear score lead must not be overturned by the tie-break',
  );
  const tied = { score: 1, phrase: true, memoryCoverage: 0.37, hits: 3 };
  assert.equal(
    preferMemory(tied, { score: 1, phrase: true, memoryCoverage: 0.74, hits: 3 }),
    tied,
    'an exact score tie keeps corpus order; coverage only arbitrates a real gap',
  );
});

test('modelInfo reports semantic availability and refuses a mismatched vector file', () => {
  const doc = (prompt) => ({ p: prompt, a: 'answer', t: 'test', m: 'test', tokens: tokenize(prompt) });
  const weights = {
    name: 'semantic-info-test',
    version: '1',
    pairs: 2,
    vocab: 10,
    docs: [doc('Alpha beta gamma.'), doc('Delta epsilon zeta.')],
    aliases: [],
  };
  const matched = createEngine(weights, {
    memoryVectors: packMemoryVectors([[1, 0], [0, 1]], 2),
  });
  assert.equal(matched.modelInfo().semantic, true);
  assert.equal(matched.modelInfo().vectors, 2);

  const mismatched = createEngine(weights, {
    memoryVectors: packMemoryVectors([[1, 0]], 2),
  });
  assert.equal(mismatched.modelInfo().semantic, false, 'a partial vector file must not claim semantic search');
  assert.equal(mismatched.modelInfo().vectors, 1);
});

test('a semantic paraphrase can clear the under-specified gate through the reranker', () => {
  const doc = (prompt, answer) => ({ p: prompt, a: answer, t: 'test', m: 'test', tokens: tokenize(prompt) });
  const weights = {
    name: 'semantic-rerank-test',
    version: '1',
    pairs: 5,
    vocab: 20,
    docs: [
      doc('How does a zipper work?', 'A slider interleaves two rows of teeth.'),
      doc('Alpha beta gamma delta.', 'Filler one.'),
      doc('Epsilon zeta eta theta.', 'Filler two.'),
      doc('Iota kappa lambda mu.', 'Filler three.'),
      doc('Nu xi omicron pi.', 'Filler four.'),
    ],
    aliases: [],
  };
  const memoryVectors = {
    dim: 2,
    vectors: [
      new Float32Array([1, 0]),
      new Float32Array([0, 1]),
      new Float32Array([-1, 0]),
      new Float32Array([0, -1]),
      new Float32Array([0.7, 0.7]),
    ],
  };
  // The semantic path is the only evidence for this paraphrase: the prompt
  // shares no content words with the zipper memory. The reranker should still
  // be allowed to accept it instead of the under-specified gate rejecting it.
  const rerank = {
    bias: -5,
    mean: new Array(RERANK_FEATURES.length).fill(0),
    std: new Array(RERANK_FEATURES.length).fill(1),
    weights: RERANK_FEATURES.map((feature) =>
      feature === 'hasSemantic' ? 10 : feature === 'semanticSimilarity' ? 5 : feature === 'semanticTop' ? 2 : 0,
    ),
    threshold: 0.5,
  };
  // Disable the standalone semantic fallback so this test isolates the
  // reranker's under-specified exemption; the reranker still sees the
  // candidate's semantic feature.
  const engine = createEngine(weights, { memoryVectors, rerank, semanticMin: 2 });
  const reply = engine.createReply({
    messages: [
      { role: 'user', content: 'Could you describe the mechanism behind a fastener with interlocking teeth?' },
    ],
    embedding: new Float32Array([1, 0]),
  });

  assert.equal(reply.mode, 'recalled');
  assert.equal(reply.source, 'How does a zipper work?');
  assert.equal(reply.via, 'rerank');
});

test('reranking is opt-in and defers to an already-accepted current answer', () => {
  const prompt = 'How do I center a div?';
  const baseline = createEngine(weights).createReply({
    messages: [{ role: 'user', content: prompt }],
  });
  const reranked = createEngine(weights, { rerank: rerankModel }).createReply({
    messages: [{ role: 'user', content: prompt }],
  });
  assert.equal(reranked.mode, baseline.mode);
  assert.equal(reranked.source, baseline.source);
  assert.equal(reranked.via, baseline.via);
  assert.equal(reranked.why.thresholds.rerank, rerankModel.threshold);
});

test('the reranker override is opt-in and leaves a decisive lexical answer alone', () => {
  const prompt = 'How do I center a div?';
  const baseline = createEngine(weights, { rerank: rerankModel }).createReply({
    messages: [{ role: 'user', content: prompt }],
  });
  const overridden = createEngine(weights, {
    rerank: rerankModel,
    rerankOverride: true,
  }).createReply({ messages: [{ role: 'user', content: prompt }] });
  assert.equal(overridden.mode, baseline.mode);
  assert.equal(overridden.source, baseline.source);
});

test('production runtime factory matches Worker retrieval policy', () => {
  const memoryVectors = decodeMemoryVectors(memoryVectorsPayload);
  assert.ok(memoryVectors);

  const runtime = createRuntimeEngine(weights, { memoryVectors });

  const explicit = createEngine(weights, {
    memoryGate: true,
    memoryVectors,
    rerank: rerankModel,
    rerankOverride: true,
  });

  for (const prompt of [
    'How do I center a div?',
    'What is the best way to test a model before shipping it?',
    'How can I prevent prompt injection?',
  ]) {
    const messages = [{ role: 'user', content: prompt }];
    const input = {
      messages,
      embedding: new Float32Array(memoryVectors.dim).fill(0.001),
    };

    assert.deepEqual(
      runtime.createReply(input),
      explicit.createReply(input),
    );
  }
});
