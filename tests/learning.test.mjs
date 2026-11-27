import test from 'node:test';
import assert from 'node:assert/strict';

import {
  MAX_LEARNED_PAIRS,
  clearLearned,
  forgetLearned,
  isTrainableExchange,
  learnFromExchange,
  looksLikeIdeaRequest,
  redactLearned,
  redactSecrets,
  stripCitationMarkers,
  suggestionPhrase,
} from '../public/learning.js';

const model = (examples = []) => ({ id: 'm1', name: 'Mine', examples });

test('a completed exchange becomes a trained example', () => {
  const next = learnFromExchange(model(), {
    user: 'How do I center a div?',
    assistant: 'Use place-items: center on a grid parent.',
    mode: 'recalled',
  });

  assert.equal(next.examples.length, 1);
  assert.deepEqual(next.examples[0], {
    user: 'How do I center a div?',
    assistant: 'Use place-items: center on a grid parent.',
    learned: true,
  });
  assert.equal(next.id, 'm1');
});

test('misses, greetings and empty replies are not lessons', () => {
  for (const mode of ['unknown', 'behavior']) {
    assert.equal(isTrainableExchange('hello', 'Hi there', mode), false);
    const current = model();
    assert.equal(learnFromExchange(current, { user: 'hello', assistant: 'Hi', mode }), current);
  }
  assert.equal(isTrainableExchange('hello', 'Hi there', ''), false);
  assert.equal(isTrainableExchange('  ', 'Hi there', 'recalled'), false);
  assert.equal(isTrainableExchange('hello', '   ', 'recalled'), false);
});

test('asking again replaces the old answer instead of duplicating it', () => {
  const once = learnFromExchange(model(), {
    user: 'What is Kiln?',
    assistant: 'A local model.',
    mode: 'recalled',
  });
  const twice = learnFromExchange(once, {
    user: 'what is kiln?',
    assistant: 'A local model that builds pages.',
    mode: 'composed',
  });

  assert.equal(twice.examples.length, 1);
  assert.equal(twice.examples[0].assistant, 'A local model that builds pages.');
  assert.equal(once.examples[0].assistant, 'A local model.', 'the input model is not mutated');
});

test('training keeps the newest pairs up to the cap', () => {
  let current = model();
  for (let index = 0; index < MAX_LEARNED_PAIRS + 5; index += 1) {
    current = learnFromExchange(current, {
      user: `Tell me about topic ${index}`,
      assistant: `answer ${index}`,
      mode: 'recalled',
    });
  }

  assert.equal(current.examples.length, MAX_LEARNED_PAIRS);
  assert.equal(current.examples.at(-1).user, `Tell me about topic ${MAX_LEARNED_PAIRS + 4}`);
  assert.equal(current.examples[0].user, 'Tell me about topic 5');
});

test('credentials are redacted before they are learned', () => {
  const next = learnFromExchange(model(), {
    user: 'Use sk-abcdefghijklmnop1234 for the API',
    assistant: 'Set the key sk-abcdefghijklmnop1234 and the token ghp_abcdefghijklmnopqrstuvwxyz0123',
    mode: 'recalled',
  });

  assert.doesNotMatch(next.examples[0].user, /sk-abcdefghijklmnop1234/);
  assert.doesNotMatch(next.examples[0].assistant, /ghp_/);
  assert.doesNotMatch(next.examples[0].assistant, /sk-abcdefghijklmnop1234/);
  assert.match(next.examples[0].user, /\[redacted\]/);
});

test('a prompt that leans on the previous turn is not learned', () => {
  for (const prompt of ['make it blue', 'do that again', 'and the other one', 'this one too']) {
    const current = model();
    assert.equal(
      learnFromExchange(current, {
        user: prompt,
        assistant: 'A complete answer that would otherwise be stored.',
        mode: 'recalled',
      }),
      current,
      prompt,
    );
  }
});

test('a short standalone question still learns', () => {
  assert.equal(isTrainableExchange('What is Kiln?', 'A local model.', 'recalled'), true);
  assert.equal(isTrainableExchange('make it blue', 'A local model.', 'recalled'), false);
});

test('clearing learned examples keeps the hand-written ones', () => {
  const manual = { user: 'What is Kiln?', assistant: 'A local model.' };
  const before = model([manual]);
  const withLearned = learnFromExchange(before, {
    user: 'How do I center a div?',
    assistant: 'Grid.',
    mode: 'recalled',
  });

  assert.equal(withLearned.examples.length, 2);
  const cleared = clearLearned(withLearned);
  assert.deepEqual(cleared.examples, [manual]);
  assert.equal(clearLearned(before), before, 'nothing learned means no new object');
});

test('key-shaped strings are redacted in more shapes', () => {
  for (const secret of [
    'sk_live_abcdefghijklmnop1234',
    'glpat-abcdefghijklmnopqrst',
    'ya29.a0AfH6SMBabcdefghijklmnop',
    'whsec_abcdefghijklmnopqrstuvwx',
    'npm_abcdefghijklmnopqrstuvwxyz0123456789',
  ]) {
    const out = redactSecrets(`key ${secret} end`);
    assert.equal(out.includes(secret), false, secret);
    assert.match(out, /\[redacted\]/);
  }
});

test('a password inside a connection string is redacted', () => {
  assert.equal(
    redactSecrets('postgres://ada:hunter2@db.example.com/kiln'),
    'postgres://ada:[redacted]@db.example.com/kiln',
  );
});

test('ordinary prose without secrets is untouched', () => {
  const text = 'Use a grid parent and place-items center.';
  assert.equal(redactSecrets(text), text);
});

test('forgetting removes one learned pair and refuses other entries', () => {
  const manual = { user: 'What is Kiln?', assistant: 'A local model.' };
  const withLearned = learnFromExchange(model([manual]), {
    user: 'How do I center a div?',
    assistant: 'Grid.',
    mode: 'recalled',
  });

  assert.equal(withLearned.examples.length, 2);
  assert.deepEqual(forgetLearned(withLearned, 1).examples, [manual]);
  assert.equal(forgetLearned(withLearned, 0), withLearned, 'hand-written pairs are not forgotten');
  assert.equal(forgetLearned(withLearned, 9), withLearned);
});

test('stored learned pairs are re-redacted on load', () => {
  const manual = { user: 'What is Kiln?', assistant: 'A local model.' };
  const stale = {
    user: 'Use sk_live_abcdefghijklmnop1234',
    assistant: 'ok sk-abcdefghijklmnop1234',
    learned: true,
  };

  const next = redactLearned(model([manual, stale]));
  assert.doesNotMatch(next.examples[1].user, /sk_live_/);
  assert.doesNotMatch(next.examples[1].assistant, /sk-/);
  assert.equal(next.examples[0], manual);

  const clean = model([manual]);
  assert.equal(redactLearned(clean), clean);
});

test('learned web answers drop citation markers but keep the prose', () => {
  assert.equal(
    stripCitationMarkers('Rustlings is the usual start [1]. Then build a CLI [4].'),
    'Rustlings is the usual start. Then build a CLI.',
  );
  // A bracketed index is not a citation and must survive.
  assert.equal(stripCitationMarkers('Read items[0] from the array.'), 'Read items[0] from the array.');
  assert.equal(stripCitationMarkers(''), '');
});

test('only prompts that ask for choices count as idea requests', () => {
  assert.equal(looksLikeIdeaRequest('I need ideas for something to work on'), true);
  assert.equal(looksLikeIdeaRequest('What should I build next?'), true);
  assert.equal(looksLikeIdeaRequest('recommend a book'), true);
  assert.equal(looksLikeIdeaRequest('How do I center a div?'), false);
  assert.equal(looksLikeIdeaRequest(''), false);
});

test('a clicked suggestion sends a short first clause, not the scraped sentence', () => {
  assert.equal(
    suggestionPhrase(
      '4 Combine Ideas — Generate multiple ideas and merge the best elements into something unique ✍️ Generate plot ideas, character concepts, story premises.',
    ),
    'Combine Ideas',
  );
  assert.equal(
    suggestionPhrase('Need project ideas that are simple to start and strong enough to impress? [1] →'),
    'project ideas that are simple to start',
  );
  assert.equal(
    suggestionPhrase(
      'Explore 23 creative ideas to unleash your creativity, relax, and develop new skills in your free time. [4] →',
    ),
    'Explore 23 creative ideas to unleash your creativity',
  );
  // A colon in a real phrase survives; a heading colon does not.
  assert.equal(suggestionPhrase('Use place-items: center in the grid container.'), 'Use place-items: center in the grid container');
  assert.equal(suggestionPhrase('Step 1: install the CLI and sign in.'), 'Step 1: install the CLI and sign in');
  assert.equal(suggestionPhrase('Build a landing page: hero, menu, hours.'), 'Build a landing page');
  assert.equal(suggestionPhrase(''), '');
  assert.equal(suggestionPhrase('1. A single clean idea.'), 'A single clean idea');
});

test('a model with no examples list still learns', () => {
  const next = learnFromExchange({ id: 'm2', name: 'Fresh' }, {
    user: 'Name a colour.',
    assistant: 'Kiln orange.',
    mode: 'recalled',
  });
  assert.equal(next.examples.length, 1);
});
