import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { tokens, createIndex, groundingFor } = require('../desktop/retrieval.js');

const PASSAGES = [
  { title: 'useEffect — Cleaning up', source: 'React', licence: 'CC-BY-4.0', url: 'u1', text: 'Return a cleanup function from your Effect to unsubscribe and disconnect when the component unmounts.' },
  { title: 'Reactivity Fundamentals — ref()', source: 'Vue', licence: 'CC-BY-4.0', url: 'u2', text: 'ref() takes the inner value and returns a reactive and mutable ref object with a single .value property.' },
  { title: 'Generics — constraints', source: 'TypeScript', licence: 'CC-BY-4.0', url: 'u3', text: 'Use extends to constrain a type parameter, for example K extends keyof T, so the compiler checks property names.' },
  { title: 'The dialog element', source: 'HTML standard', licence: 'CC-BY-4.0', url: 'u4', text: 'The dialog element represents a transitory part of an application, such as a modal dialog box or an inspector window.' },
];

test('tokens split code identifiers and drop stop words', () => {
  assert.deepEqual(tokens('How do I use useEffect?'), ['use', 'useeffect', 'use', 'effect']);
});

test('the right passage ranks first for each framework', () => {
  const index = createIndex(PASSAGES);
  const top = (q) => index.search(q, { minScore: 0 })[0]?.passage.url;
  assert.equal(top('How do I clean up a subscription in useEffect when the component unmounts?'), 'u1');
  assert.equal(top('What does ref() return in Vue reactivity?'), 'u2');
  assert.equal(top('constrain a generic with keyof'), 'u3');
  assert.equal(top('what is the dialog element for'), 'u4');
});

test('unrelated questions find nothing instead of noise', () => {
  const index = createIndex(PASSAGES);
  assert.deepEqual(index.search('how do I bake sourdough bread'), []);
  assert.deepEqual(groundingFor(index, 'how do I bake sourdough bread'), { context: '', sources: [] });
  assert.deepEqual(groundingFor(null, 'anything'), { context: '', sources: [] });
});

test('grounding numbers the passages and returns citable sources', () => {
  const index = createIndex(PASSAGES);
  const { context, sources } = groundingFor(index, 'useEffect cleanup function unsubscribe disconnect unmounts', { limit: 2 });
  assert.match(context, /^Reference passages from the official docs/);
  assert.match(context, /\[1\] React: useEffect — Cleaning up/);
  assert.equal(sources[0].n, 1);
  assert.deepEqual(Object.keys(sources[0]).sort(), ['licence', 'n', 'source', 'title', 'url']);
});

test('the desktop sends passages in the exact format Kiln is trained on', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const root = path.resolve(import.meta.dirname, '..');
  const js = fs.readFileSync(path.join(root, 'desktop', 'retrieval.js'), 'utf8');
  const py = fs.readFileSync(path.join(root, 'training', 'kiln_sft', 'build_sft_data.py'), 'utf8');
  const strings = (text) => [...text.matchAll(/["']([^"']*)["']/g)].map((m) => m[1]).join('');
  const jsHeader = strings(js.slice(js.indexOf("'Reference passages"), js.indexOf('blocks.join')));
  const pyHeader = strings(py.slice(py.indexOf('GROUNDING_HEADER = ('), py.indexOf('\n)', py.indexOf('GROUNDING_HEADER = ('))));
  assert.ok(pyHeader.startsWith('Reference passages from the official docs'));
  assert.equal(jsHeader.replace(/\\n\\n$/, ''), pyHeader);
});
