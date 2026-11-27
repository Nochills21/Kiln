import test from 'node:test';
import assert from 'node:assert/strict';

import {
  clearDeviceMemories,
  extractExplicitMemory,
  formatMemoryRecall,
  loadDeviceMemories,
  memoryDocs,
  memoryStorageKey,
  rememberMemory,
  rememberResearch,
  removeMemory,
  retrieveMemories,
} from '../public/device-memory.js';

class Storage {
  constructor() {
    this.data = new Map();
  }
  getItem(key) {
    return this.data.has(key) ? this.data.get(key) : null;
  }
  setItem(key, value) {
    this.data.set(key, String(value));
  }
  removeItem(key) {
    this.data.delete(key);
  }
}

const alice = { sub: 'alice-sub' };
const bob = { sub: 'bob-sub' };

test('memory keys are account-namespaced and use sub, not email', () => {
  assert.equal(memoryStorageKey(null), 'kiln.memory.v1:guest');
  assert.equal(memoryStorageKey(alice), 'kiln.memory.v1:acct:alice-sub');
  assert.equal(memoryStorageKey({ sub: 'x', email: 'a@example.com' }), 'kiln.memory.v1:acct:x');
});

test('a durable fact persists, dedupes, and stays in its account bucket', () => {
  const storage = new Storage();
  const first = rememberMemory(storage, alice, {
    kind: 'fact',
    text: 'my name is Zaid',
    prompt: 'What is my name?',
  });
  assert.equal(first.added, true);
  assert.equal(first.record.text, 'My name is Zaid.');

  const again = rememberMemory(storage, alice, {
    kind: 'fact',
    text: 'My name is Zaid.',
    prompt: 'What is my name?',
  });
  assert.equal(again.added, false);
  assert.equal(again.updated, false);
  assert.equal(loadDeviceMemories(storage, alice).length, 1);

  assert.equal(loadDeviceMemories(storage, bob).length, 0);
  assert.equal(loadDeviceMemories(storage, null).length, 0);
});

test('a research finding stores its prompt and sources and updates on repeat', () => {
  const storage = new Storage();
  const first = rememberResearch(storage, bob, {
    query: 'What did Node.js 24 change?',
    answer: 'Node 24 removed the experimental permission flag. [1]',
    references: ['https://nodejs.org/en/blog/release/v24.0.0', 'javascript:alert(1)'],
  });
  assert.equal(first.added, true);
  assert.equal(first.record.kind, 'research');
  assert.match(first.record.text, /permission flag/);
  assert.doesNotMatch(first.record.text, /\[1\]/);
  assert.deepEqual(first.record.sources, ['https://nodejs.org/en/blog/release/v24.0.0']);

  const second = rememberResearch(storage, bob, {
    query: 'What did Node.js 24 change?',
    answer: 'Node 24 removed the experimental permission flag and changed the release line.',
    sources: ['https://nodejs.org/en/blog/release/v24.0.0'],
  });
  assert.equal(second.added, false);
  assert.equal(second.updated, true);
  assert.equal(loadDeviceMemories(storage, bob).length, 1);
  assert.match(loadDeviceMemories(storage, bob)[0].text, /release line/);
});

test('explicit remember instructions and durable personal statements are captured', () => {
  assert.deepEqual(extractExplicitMemory('Remember that the deploy target is Fly.io.'), {
    text: 'The deploy target is Fly.io.',
    prompt: 'What should Kiln remember? The deploy target is Fly.io.',
    command: true,
  });
  const name = extractExplicitMemory('My name is Zaid and I build with Node.');
  assert.equal(name.command, false);
  assert.equal(name.text, 'My name is Zaid and I build with Node.');
  assert.equal(name.prompt, 'What is my name?');
  assert.equal(extractExplicitMemory('How do I center a div?'), null);
  assert.equal(extractExplicitMemory('Remember that?'), null);
});

test('retrieval finds a matching memory and ignores an unrelated question', () => {
  const storage = new Storage();
  const fact = rememberMemory(storage, alice, {
    kind: 'fact',
    text: 'The test codeword is firefly.',
    prompt: 'What is the test codeword?',
  }).record;
  const research = rememberResearch(storage, alice, {
    query: 'What did Node.js 24 change about permissions?',
    answer: 'Node 24 removed the experimental permission flag.',
    references: ['https://nodejs.org/en/blog/release/v24.0.0'],
  }).record;
  const memories = loadDeviceMemories(storage, alice);

  const exact = retrieveMemories(memories, 'What is the test codeword?');
  assert.equal(exact[0].id, fact.id);

  const related = retrieveMemories(memories, 'Tell me about Node 24 permissions');
  assert.equal(related[0].id, research.id);

  assert.deepEqual(retrieveMemories(memories, 'How do I center a div?'), []);
});

test('curated facts outrank same-query research and personal questions are not researched', () => {
  const storage = new Storage();
  const research = rememberMemory(storage, alice, {
    kind: 'research',
    text: 'A page with that name appears to exist on a people-search site.',
    prompt: "What's my name?",
    query: "What's my name?",
    sources: ['https://example.com/people'],
  }).record;
  const fact = rememberMemory(storage, alice, {
    kind: 'fact',
    text: 'My name is Zaid.',
    prompt: 'What is my name?',
  }).record;

  const picked = retrieveMemories(loadDeviceMemories(storage, alice), "What's my name?", 2);
  assert.equal(picked[0].id, fact.id);
  assert.equal(picked[1].id, research.id);

  const blocked = rememberResearch(storage, alice, {
    query: 'What is my name?',
    answer: 'A people-search page mentions that name.',
    references: ['https://example.com/people'],
  });
  assert.equal(blocked.record, null);
  assert.equal(loadDeviceMemories(storage, alice).length, 2);
});

test('memory docs preserve fact/research kind and include research sources', () => {
  const storage = new Storage();
  rememberResearch(storage, alice, {
    query: 'What is the permission model?',
    answer: 'The permission model restricts access.',
    references: ['https://nodejs.org/api/permissions.html'],
  });
  const [memory] = loadDeviceMemories(storage, alice);
  const [doc] = memoryDocs([memory]);
  assert.equal(doc.prompt, 'What is the permission model?');
  assert.equal(doc.kind, 'research');
  assert.match(doc.answer, /Sources: https:\/\/nodejs.org\/api\/permissions.html/);
  assert.match(formatMemoryRecall([memory]), /I remember 1 thing on this device/);

  const fact = rememberMemory(storage, alice, {
    kind: 'fact',
    text: 'Alice likes tea.',
  }).record;
  const [factDoc] = memoryDocs([fact]);
  assert.equal(factDoc.kind, 'fact');
});

test('remove and clear touch only the selected account bucket', () => {
  const storage = new Storage();
  const one = rememberMemory(storage, alice, { kind: 'fact', text: 'Alice likes tea.' }).record;
  rememberMemory(storage, alice, { kind: 'fact', text: 'Alice uses Node.' });
  rememberMemory(storage, bob, { kind: 'fact', text: 'Bob uses Bun.' });

  assert.equal(removeMemory(storage, alice, one.id), true);
  assert.equal(loadDeviceMemories(storage, alice).length, 1);
  assert.equal(clearDeviceMemories(storage, alice), true);
  assert.equal(loadDeviceMemories(storage, alice).length, 0);
  assert.equal(loadDeviceMemories(storage, bob).length, 1);
});
