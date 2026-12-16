import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assessEvidence,
  causalAnswer,
  chainAnswer,
  logicAnswer,
  looksLikeMathQuestion,
  quantityAnswer,
  reasoningReply,
} from '../worker/reasoning.js';
import { createEngine, guardComposedAnswer } from '../worker/engine-core.js';
import { tokenize } from '../worker/tokens.js';

const ask = (prompt) => reasoningReply(prompt);

test('multi-step quantity chains compute every stated step in order', () => {
  assert.equal(ask('A jacket costs $80. It is 25% off, then 8% tax is added. What is the total?').answer, 'The result is $64.8.');
  assert.equal(ask('Start with 120, decrease it by 15%, then add 30. What is the result?').answer, 'The result is 132.');
  assert.equal(ask('A bill is 60. Add a 15% tip, then split it 3 ways. How much per person?').result, 23);
  assert.equal(ask('What is 20% of 80 plus 5?').result, 21);
  assert.equal(ask('You have 3 boxes with 12 items each. You remove 5 items. How many remain?').result, 31);
});

test('rates, unit prices and compatible units use explicit arithmetic', () => {
  assert.equal(ask('A server handles 200 requests per second. How many requests in 5 minutes?').result, 60000);
  assert.equal(ask('A 2 kg bag costs $12. What is the price per kg?').result, 6);
  assert.equal(ask('A 2 kg bag costs $12. What is the price per g?').answer, '$0.006 per g.');
  assert.equal(ask('A train travels 180 km in 3 hours. What is its average speed in km/h?').result, 60);
  assert.equal(ask('What is 5 km + 300 m in metres?').result, 5300);
});

test('a one-step word problem is not captured by the reasoning tools', () => {
  assert.equal(ask('A jacket costs $80. It is 25% off. What is the total?'), null);
});

test('a math question is recognised even when no solver applies', () => {
  assert.equal(looksLikeMathQuestion('A jacket costs $80. It is 25% off. What is the total?'), true);
  assert.equal(looksLikeMathQuestion('A box has 12 items. Some are removed. How many remain?'), true);
  assert.equal(looksLikeMathQuestion('How do I set the request timeout?'), false);
  assert.equal(looksLikeMathQuestion('Build me a page with 3 pricing tiers'), false);
});

test('a missing quantity or unhandled condition is not guessed', () => {
  assert.equal(ask('A box has 12 items. Some are removed. How many remain?'), null);
  assert.equal(ask('A jacket costs $80. It is 25% off.'), null);
  assert.equal(chainAnswer('Start with 100. Add 10. If 3 extra items arrive, add 5.'), null);
  assert.equal(quantityAnswer('A box has 12 items.'), null);
  assert.equal(ask('A 0 kg bag costs $12. What is the price per kg?'), null);
});

test('explicit premise logic follows modus ponens and modus tollens only', () => {
  assert.equal(
    ask('Premises: If it rains then the ground is wet. It rains. Question: Is the ground wet?').result,
    'yes',
  );
  assert.equal(
    ask('Premises: If the build is green then the app deploys. The app does not deploy. Question: Is the build green?').result,
    'no',
  );
  assert.equal(
    ask('Premises: If A then B. If B then C. A. Question: Is C true?').result,
    'yes',
  );
  assert.equal(
    ask('Premises: If the cache is cold then requests are slow. Question: Is the cache cold?').result,
    'undetermined',
  );
  assert.equal(
    ask('Premises: If it rains then the ground is wet. The ground is wet. Question: Is it raining?').result,
    'undetermined',
  );
  assert.equal(
    ask('Premises: If the cache is cold then requests are slow. The cache is not cold. Question: Are requests slow?').result,
    'undetermined',
  );
});

test('signed implications preserve negation and propagate to a fixpoint', () => {
  assert.equal(
    ask('Premises: If A then not B. A. Question: Is B true?').result,
    'no',
  );
  assert.equal(
    ask('Premises: If A is not ready then B is ready. B is not ready. Question: Is A ready?').result,
    'yes',
  );
  assert.equal(
    ask('Premises: If B then C. If A then B. A. Question: Is C true?').result,
    'yes',
  );
  assert.equal(
    ask('Premises: If A then not B. A. B. Question: Is B true?').result,
    'inconsistent',
  );
});

test('universals apply to stated categories without inventing facts', () => {
  assert.equal(
    ask('Premises: All mammals are warm-blooded. A whale is a mammal. Question: Is a whale warm-blooded?').result,
    'yes',
  );
  assert.equal(
    ask('Premises: No reptiles are warm-blooded. A snake is a reptile. Question: Is a snake warm-blooded?').result,
    'no',
  );
  assert.equal(
    ask('Premises: All birds are fish. A robin is a bird. Question: Is a robin a fish?').result,
    'yes',
  );
  assert.equal(
    ask('Premises: All cats are animals. A dog is not a cat. Question: Is a dog an animal?').result,
    'undetermined',
  );
});

test('contradictory premises are reported, not resolved by picking one', () => {
  const result = ask('Premises: The ground is wet. The ground is not wet. Question: Is the ground wet?');
  assert.equal(result.result, 'inconsistent');
  assert.match(result.answer, /contradict/i);

  // A single negation is a fact, not a contradiction.
  const negative = ask('Premises: The report is not late. Question: Is the report late?');
  assert.equal(negative.result, 'no');
  assert.doesNotMatch(negative.answer, /contradict/i);
});

test('a premise cycle is detected without invalidating an independent fact', () => {
  const cyclic = ask('Premises: If A then B. If B then A. A. Question: Is B true?');
  assert.equal(cyclic.result, 'yes');
  assert.equal(cyclic.circular, true);
  const linear = ask('Premises: If A then B. If B then C. A. Question: Is C true?');
  assert.equal(linear.circular, false);
});

test('ordinary chat is not treated as a logic puzzle', () => {
  assert.equal(logicAnswer('If it rains then the ground is wet. It rains. Is the ground wet?'), null);
  assert.equal(
    logicAnswer('If you use flexbox then the item centers. You use flexbox. Does it center?'),
    null,
  );
});

test('causal caution is limited to a causal question about a sequence', () => {
  const result = ask('The cache was cleared, then latency rose. Did clearing the cache cause latency to rise?');
  assert.match(result.answer, /does not establish/i);
  assert.match(result.answer, /causation/i);
  assert.equal(causalAnswer('Clearing the cache caused latency to rise.'), null);
  assert.equal(causalAnswer('The cache was cleared, then latency rose.'), null);
});

test('evidence assessment distinguishes direct claims from unsupported ones', () => {
  const assessment = assessEvidence({
    primary: { source: 'timeouts', answer: 'Use a 50 ms timeout. Retry twice.' },
    related: [{ source: 'retries', answer: 'Retry twice, then surface the error.' }],
    claims: [
      { text: 'Use a 50 ms timeout.', source: 'timeouts' },
      { text: 'Disable retries.', source: 'timeouts' },
      { text: 'Retry twice, then surface the error.', source: 'retries' },
    ],
  });
  assert.equal(assessment.claimCount, 3);
  assert.equal(assessment.direct, 2);
  assert.deepEqual(assessment.unsupported, ['Disable retries.']);
  assert.equal(assessment.inferred, 0);
  assert.equal(assessment.uncertainty, 'none');
  assert.deepEqual(assessment.provenance, [
    { source: 'timeouts', status: 'direct' },
    { source: 'timeouts', status: 'unsupported' },
    { source: 'retries', status: 'direct' },
  ]);
});

test('a tampered composed claim is rejected in favour of the primary answer', () => {
  const primaryAnswer = 'Use a 50 ms timeout.';
  const synthesis = {
    answer: 'Use a 500 ms timeout.',
    composed: true,
    claims: [{ text: 'Use a 500 ms timeout.', source: 'the accepted memory' }],
  };
  const assessment = assessEvidence({
    primary: { source: 'the accepted memory', answer: primaryAnswer },
    claims: synthesis.claims,
  });
  const guarded = guardComposedAnswer({
    synthesis,
    primaryAnswer,
    assessment,
  });
  assert.equal(assessment.unsupported.length, 1);
  assert.equal(guarded.unsupported, true);
  assert.equal(guarded.usedSynthesis, false);
  assert.equal(guarded.answer, primaryAnswer);
});

test('createReply rejects a tampered composer and keeps the primary answer', () => {
  const prompt = 'How do I set the request timeout?';
  const primaryAnswer = 'Use a 50 ms timeout for requests.';
  const doc = (p, a) => ({ p, a, t: 'test', m: 'test', tokens: tokenize(p) });
  const weights = {
    name: 'tamper-test',
    version: '1',
    pairs: 10,
    vocab: 128,
    docs: [
      doc(prompt, primaryAnswer),
      doc('How do I retry a failed request?', 'Retry twice.'),
      doc('How do I close a socket?', 'Close it cleanly.'),
      doc('Zeta filler omicron.', 'Nothing related.'),
      doc('Kappa filler omicron.', 'Nothing related.'),
      doc('Lambda filler omicron.', 'Nothing related.'),
      doc('Sigma filler omicron.', 'Nothing related.'),
      doc('Omega filler omicron.', 'Nothing related.'),
      doc('Delta filler omicron.', 'Nothing related.'),
      doc('Epsilon filler omicron.', 'Nothing related.'),
    ],
    aliases: [],
  };
  const engine = createEngine(weights, {
    compose: () => ({
      answer: 'Use a 500 ms timeout for requests.',
      composed: true,
      claims: [{ text: 'Use a 500 ms timeout for requests.', source: prompt }],
    }),
  });
  const reply = engine.createReply({ messages: [{ role: 'user', content: prompt }] });
  assert.equal(reply.mode, 'recalled');
  assert.ok(reply.chunks.join('').replace(/\s+/g, ' ').trim().includes(primaryAnswer));
  assert.equal(reply.why.reasoning.unsupported, 1);
  assert.equal(reply.why.reasoning.fallback, 'unsupported synthesized claim');
  assert.equal(reply.composed, undefined);
});

test('conflicting sources preserve disagreement and provenance', () => {
  const assessment = assessEvidence({
    primary: { source: 'gateway', answer: 'Use a 50 ms timeout.' },
    related: [{ source: 'edge', answer: 'Use a 200 ms timeout.' }],
    claims: [{ text: 'Use a 50 ms timeout.', source: 'gateway' }],
    conflicts: [{ source: 'edge', reason: 'numbers disagree' }],
  });
  assert.equal(assessment.contradicted, 1);
  assert.equal(assessment.uncertainty, 'sources disagree');
  assert.deepEqual(assessment.conflicts, [{ source: 'edge', reason: 'numbers disagree' }]);
  assert.equal(assessment.direct, 1);
});

test('deterministic word-problem solvers refuse prompts with ignored numeric operands', () => {
  assert.equal(quantityAnswer('You have 3 boxes with 12 items each. Remove 5, then add 2 more. How many remain?'), null);
  assert.equal(ask('A server handles 200 requests per second. How many in 5 minutes after adding 100 extra requests?'), null);
  assert.equal(ask('A train travels 180 km in 3 hours. What is its average speed after another 20 km?'), null);
  assert.equal(ask('A 2 kg bag costs $12, plus a $3 delivery fee. What is the price per kg?'), null);
  assert.equal(ask('What is 5 km + 300 m + 20 m in metres?'), null);
  assert.equal(ask('What is 20% of 80 plus 5, then multiplied by 2?'), null);
});
