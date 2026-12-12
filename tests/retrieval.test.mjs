import test from 'node:test';
import assert from 'node:assert/strict';
import { createEngine } from '../worker/engine-core.js';
import { createRuntimeEngine } from '../worker/runtime-engine.js';
import { packMemoryVectors } from '../worker/embedding.js';
import { expansionsFor, expansionMapFor, expansionInfo } from '../worker/expansion.js';
import {
  contradiction,
  fuseScores,
  nearDuplicate,
  rankEntries,
  selectEvidence,
} from '../worker/retrieval.js';
import { tokenize } from '../worker/tokens.js';
import weights from '../model/weights.js';

const doc = (prompt, answer, tokens = tokenize(prompt)) => ({
  p: prompt,
  a: answer,
  t: 'test',
  m: '',
  tokens,
});

const weightSet = (docs, extra = {}) => ({
  name: 'retrieval-test',
  version: '1',
  pairs: docs.length,
  vocab: 128,
  docs,
  aliases: [],
  ...extra,
});

// The engine's content-word floor is relative to the corpus (IDF >= 2). A
// three-document fixture would exclude every term as too common, so small
// fixtures carry unique filler documents the same way the real corpus carries
// unrelated knowledge.
const FILLER_WORDS = ['zeta', 'kappa', 'lambda', 'sigma', 'omega', 'delta', 'epsilon', 'iota'];
const corpusOf = (docs, fillers = 8) =>
  weightSet([
    ...docs,
    ...Array.from({ length: fillers }, (_, index) =>
      doc(`Filler ${FILLER_WORDS[index % FILLER_WORDS.length]}${index} omicron.`, 'Nothing related.'),
    ),
  ]);

test('fusion keeps an exact wording match first and prefers semantic agreement otherwise', () => {
  const rows = [
    {
      key: 'doc:0',
      source: 'alpha beta',
      lexical: { score: 1 },
      semantic: { similarity: 0.35 },
    },
    {
      key: 'doc:1',
      source: 'gamma delta',
      lexical: { score: 0.2 },
      semantic: { similarity: 0.8 },
    },
    {
      key: 'doc:2',
      source: 'exact query',
      lexical: { score: 0.1 },
      semantic: { similarity: 0.2 },
    },
  ];

  const guarded = fuseScores(rows, { query: 'exact query' });
  assert.equal(guarded[0].key, 'doc:2');
  assert.equal(guarded[0].exact, true);
  assert.ok(guarded[0].fused <= 1);

  const semanticFirst = fuseScores(rows.slice(0, 2), { query: 'nothing here' });
  assert.equal(semanticFirst[0].key, 'doc:1');
  assert.deepEqual(semanticFirst[0].ranks.semantic, 1);

  // A weak nearest neighbour is not a confident semantic lead: lexical wins.
  const weak = fuseScores(
    [
      { key: 'doc:0', source: 'weak embedding', lexical: { score: 1 }, semantic: { similarity: 0.5 } },
      { key: 'doc:1', source: 'other text', lexical: { score: 0.4 }, semantic: { similarity: 0.2 } },
    ],
    { query: 'nothing here' },
  );
  assert.equal(weak[0].key, 'doc:0');

  assert.deepEqual(fuseScores(rows, { query: 'q' }), fuseScores(rows, { query: 'q' }));
});

test('a semantic winner outside the lexical top two cannot bury the lexical runner-up', () => {
  const rows = [
    { key: 'doc:0', source: 'alpha', lexical: { score: 0.9 }, semantic: { similarity: 0.2 } },
    { key: 'doc:1', source: 'bravo', lexical: { score: 0.8 }, semantic: { similarity: 0.1 } },
    { key: 'doc:2', source: 'charlie', lexical: { score: 0.3 }, semantic: { similarity: 0.9 } },
    { key: 'doc:3', source: 'delta', lexical: { score: 0.2 }, semantic: { similarity: 0.8 } },
  ];
  const fused = fuseScores(rows, { query: 'nothing here' });
  assert.equal(fused[0].key, 'doc:2');
  assert.equal(fused[1].key, 'doc:1');
  assert.equal(fused[1].ranks.lexical, 2);
  assert.equal(typeof fused[1].fused, 'number');

  // An exact prompt keeps the top slot and is not reordered by the floor.
  const exact = fuseScores(
    [...rows, { key: 'doc:4', source: 'exact query', lexical: { score: 0.05 }, semantic: { similarity: 0.05 } }],
    { query: 'exact query' },
  );
  assert.equal(exact[0].key, 'doc:4');
  assert.equal(exact[1].key, 'doc:2');
});

test('fusion falls back to lexical order when there is no semantic path', () => {
  const rows = [
    { key: 'doc:0', source: 'one', lexical: { score: 0.5 } },
    { key: 'doc:1', source: 'two', lexical: { score: 0.9 } },
    { key: 'doc:2', source: 'three', lexical: { score: 0.9 } },
  ];
  const fused = fuseScores(rows, { query: 'nothing' });
  assert.equal(fused[0].key, 'doc:1');
  assert.equal(fused[1].key, 'doc:2');
  // Equal lexical scores keep input (corpus) order rather than comparing keys
  // as strings, which would put doc:10 before doc:2.
  assert.deepEqual(
    fused.filter((row) => row.lexical.score === 0.9).map((row) => row.key),
    ['doc:1', 'doc:2'],
  );
});

test('rankEntries keeps document order on a tie', () => {
  const rows = [
    { key: 'doc:10', score: 1 },
    { key: 'doc:2', score: 1 },
    { key: 'doc:3', score: 2 },
  ];
  assert.deepEqual(
    rankEntries(rows, (row) => row.score, (row) => row.key).map((row) => row.key),
    ['doc:3', 'doc:10', 'doc:2'],
  );
});

test('evidence selection drops duplicates and contradictions without mutating its input', () => {
  const primary = {
    key: 'doc:0',
    source: 'How do I set the request timeout?',
    answer: 'Use a 50 ms timeout for requests.',
    lexical: { score: 1 },
  };
  const duplicate = {
    key: 'doc:1',
    source: 'What timeout should I use for requests?',
    answer: 'Use a 50 ms timeout for requests.',
    lexical: { score: 0.9 },
  };
  const numericClash = {
    key: 'doc:2',
    source: 'What request timeout does the gateway use?',
    answer: 'Use a 200 ms timeout for requests.',
    lexical: { score: 0.8 },
  };
  const distinct = {
    key: 'doc:3',
    source: 'How do I retry a failed request?',
    answer: 'Retry twice, then surface the error.',
    lexical: { score: 0.7 },
  };
  const rows = [primary, duplicate, numericClash, distinct];
  const snapshot = JSON.parse(JSON.stringify(rows));
  const selected = selectEvidence(rows, { primary, limit: 5, threshold: 0 });

  assert.deepEqual(selected.kept.map((row) => row.key), ['doc:3']);
  assert.ok(selected.duplicates.some((entry) => entry.key === 'doc:1'));
  assert.ok(selected.conflicts.some((entry) => entry.key === 'doc:2'));
  assert.deepEqual(rows, snapshot);

  assert.equal(nearDuplicate(primary, duplicate), true);
  assert.equal(nearDuplicate(primary, distinct), false);
  assert.equal(contradiction(primary, numericClash)?.reason, 'numbers disagree');
});

test('a negation is reported as a conflict only when both passages share the claim', () => {
  const positive = {
    source: 'How do I enable debug mode?',
    answer: 'Enable debug mode in production.',
  };
  const negative = {
    source: 'Should debug mode be on in production?',
    answer: 'Never enable debug mode in production.',
  };
  const unrelated = {
    source: 'How do I write a cover letter?',
    answer: 'Use a short opening paragraph.',
  };
  assert.equal(contradiction(positive, negative)?.reason, 'one source negates the other');
  assert.equal(contradiction(positive, unrelated), null);
});

test('expansion is a narrow, one-way vocabulary and keeps the original word', () => {
  const docs = expansionsFor('doc');
  assert.ok(docs.some((entry) => entry.stem === 'documentation'));
  const auth = expansionsFor('auth');
  assert.ok(auth.some((entry) => entry.stem === 'authentication' || entry.stem === 'login'));
  // A full word does not acquire the abbreviation as an alternative.
  assert.equal(
    expansionsFor('documentation').some((entry) => entry.stem === 'doc'),
    false,
  );
  const map = expansionMapFor(['doc']);
  assert.deepEqual([...map.keys()], ['doc']);
  assert.ok(expansionInfo().pairs > 100);
});

test('retrieve keeps exact keyword matching at rank one and caches a repeat', () => {
  const engine = createEngine(
    corpusOf([
      doc('How do I center a div?', 'Use grid with place-items center.'),
      doc('How do I center a div with flexbox?', 'Use align-items and justify-content.'),
      doc('How do I boil pasta?', 'Salt the water and boil.'),
    ]),
    { memoryGate: true },
  );

  const first = engine.retrieve('How do I center a div?', { limit: 3 });
  assert.equal(first.rows[0].source, 'How do I center a div?');
  assert.equal(first.rows[0].exact, true);
  assert.equal(first.rows[0].fused, 1);
  assert.equal(first.cached, false);

  const second = engine.retrieve('How do I center a div?', { limit: 3 });
  assert.equal(second.cached, true);
  assert.deepEqual(
    second.rows.map((row) => row.source),
    first.rows.map((row) => row.source),
  );

  // A different limit is a different question for the cache.
  assert.equal(engine.retrieve('How do I center a div?', { limit: 2 }).cached, false);
  assert.ok(engine.retrieve('How do I center a div?', { limit: 2 }).rows.length <= 2);
});

test('retrieve returns an empty list for a question with no corpus vocabulary', () => {
  const engine = createEngine(
    corpusOf([doc('How do I center a div?', 'Use grid.')]),
    { memoryGate: true },
  );
  const result = engine.retrieve('zxqv blorf', { limit: 5 });
  assert.deepEqual(result.rows, []);
  assert.equal(result.cached, false);
  // Caching an empty result must not turn a later different query into a hit.
  assert.equal(engine.retrieve('How do I center a div?').rows.length, 1);
});

test('semantic retrieval ranks the closest packed vector first', () => {
  const docs = [
    doc('Alpha passage about grid layout.', 'Grid answer.'),
    doc('Beta passage about cooking pasta.', 'Pasta answer.'),
    doc('Gamma passage about bicycle repair.', 'Bicycle answer.'),
  ];
  const vectors = [
    [1, 0, 0, 0],
    [0, 1, 0, 0],
    [0, 0, 1, 0],
  ];
  const engine = createEngine(weightSet(docs), {
    memoryGate: true,
    memoryVectors: packMemoryVectors(vectors, 4),
  });
  const result = engine.retrieve('unrelated wording', {
    mode: 'semantic',
    embedding: [1, 0, 0, 0],
    limit: 2,
  });
  assert.equal(result.rows[0].index, 0);
  assert.equal(result.rows.length, 2);
  // A different embedding is a different cache entry.
  assert.equal(
    engine.retrieve('unrelated wording', {
      mode: 'semantic',
      embedding: [0, 1, 0, 0],
      limit: 2,
    }).cached,
    false,
  );
});

test('expansion only retries an abbreviation the corpus never spells out', () => {
  const engine = createEngine(
    corpusOf([
      doc('How do I write documentation for a library?', 'Write a short reference page.'),
      doc('How do I boil pasta?', 'Salt the water and boil.'),
    ]),
    { memoryGate: true },
  );

  const without = engine.retrieve('docs', { mode: 'lexical', expand: false });
  assert.deepEqual(without.rows, []);
  assert.equal(without.expanded, false);

  const withExpansion = engine.retrieve('docs', { mode: 'lexical', expand: true });
  assert.equal(withExpansion.expanded, true);
  // The result reports stemmed keys, matching the engine's token key.
  assert.ok(withExpansion.expansions.includes('doc'));
  assert.equal(withExpansion.rows[0].source, 'How do I write documentation for a library?');
  assert.ok(withExpansion.rows[0].lexical.expansionHits >= 1);
  assert.equal(withExpansion.vocabularyGap, 1);
});

test('the real corpus expands technical abbreviations with a measured gain', () => {
  const engine = createRuntimeEngine(weights);
  const gold = 'Should retries be triggered by application logic or queue infrastructure?';
  const without = engine.retrieve('infra retry logic', {
    mode: 'lexical',
    expand: false,
    limit: 5,
  });
  const withExpansion = engine.retrieve('infra retry logic', {
    mode: 'lexical',
    expand: true,
    limit: 5,
  });
  const rank = (rows) => rows.findIndex((row) => row.source === gold) + 1;
  assert.equal(rank(without.rows), 0);
  assert.ok(rank(withExpansion.rows) >= 1);
  assert.ok(rank(withExpansion.rows) <= rank(without.rows) || rank(without.rows) === 0);
});

test('a reply reports the evidence it selected and keeps sources unique', () => {
  const engine = createEngine(
    corpusOf([
      doc('How do I set the request timeout?', 'Use a 50 ms timeout for requests.'),
      doc('What timeout should I use for requests?', 'Use a 50 ms timeout for requests.'),
      doc('How do I set the request timeout for the gateway?', 'Use a 200 ms timeout for requests.'),
      doc('How do I retry a failed request?', 'Retry twice, then surface the error.'),
    ]),
    { memoryGate: true },
  );
  const reply = engine.createReply({
    messages: [{ role: 'user', content: 'How do I set the request timeout?' }],
  });
  assert.equal(reply.mode, 'recalled');
  assert.ok(reply.why.evidence);
  assert.equal(typeof reply.why.evidence.kept, 'number');
  assert.ok(reply.why.evidence.duplicates >= 1);
  assert.ok(reply.why.evidence.conflicts >= 1);
  assert.equal(reply.why.reasoning.contradicted, reply.why.evidence.conflicts);
  assert.equal(reply.why.reasoning.uncertainty, 'sources disagree');
  assert.match(reply.chunks.join(' '), /disagrees/i);
  assert.ok(reply.why.reasoning.claims >= 0);
  assert.equal(typeof reply.why.reasoning.direct, 'number');
  const sources = reply.synthesis?.sources || [];
  assert.equal(new Set(sources).size, sources.length);
  assert.ok((reply.chunks.join(' ').match(/\S+/g) || []).length > 0);
});

test('retrieval does not mutate the corpus it ranks', () => {
  const docs = [
    doc('How do I center a div?', 'Use grid.'),
    doc('How do I boil pasta?', 'Salt the water.'),
  ];
  const snapshot = JSON.parse(JSON.stringify(docs));
  const engine = createEngine(weightSet(docs), { memoryGate: true });
  engine.createReply({ messages: [{ role: 'user', content: 'How do I center a div?' }] });
  engine.retrieve('How do I boil pasta?');
  assert.deepEqual(docs, snapshot);
});

test('a larger collection stays deterministic and bounded', () => {
  const docs = [];
  for (let index = 0; index < 800; index += 1) {
    docs.push(doc(`How do I configure widget ${index}?`, `Set widget ${index} to on.`));
  }
  const engine = createEngine(weightSet(docs), { memoryGate: true });
  const started = process.hrtime.bigint();
  const result = engine.retrieve('How do I configure widget 512?', { limit: 5 });
  const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;

  assert.ok(elapsedMs < 8_000, `retrieve took ${elapsedMs.toFixed(0)} ms on 800 documents`);
  assert.ok(result.rows.length <= 5);
  assert.match(result.rows[0].source, /widget 512/);
  assert.equal(result.rows.filter((row) => row.key === 'doc:512').length <= 1, true);
  assert.deepEqual(
    engine.retrieve('How do I configure widget 512?', { limit: 5 }).rows.map((row) => row.key),
    result.rows.map((row) => row.key),
  );
});

test('reranker cannot turn a one-word date overlap into a new recall', () => {
  const engine = createEngine(
    corpusOf([
      doc('Make this warmer: "Send the file by Friday."', 'Could you send the file over by Friday?'),
    ]),
    {
      memoryGate: true,
      // Deliberately overconfident synthetic model: the evidence gate, not
      // calibration luck, must prevent a shallow candidate from being used.
      rerank: { bias: 10, weights: Array(17).fill(0), threshold: 0.5 },
    },
  );
  const reply = engine.createReply({
    messages: [{ role: 'user', content: 'Can I ship a model update on a Friday?' }],
  });
  assert.equal(reply.mode, 'unknown');
  assert.equal(reply.why.winner, null);
});
