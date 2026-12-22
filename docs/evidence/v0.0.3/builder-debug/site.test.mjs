import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const html = fs.readFileSync(new URL('./index.html', import.meta.url), 'utf8');

test('every internal navigation link points to an existing section id', () => {
  const hrefs = [...html.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]);
  const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  assert.ok(hrefs.length >= 2, 'expected at least two internal links');
  for (const href of hrefs) assert.ok(ids.has(href), `missing target for #${href}`);
});

test('the watered button id matches the script handler', () => {
  const buttonIds = new Set([...html.matchAll(/<button[^>]*\bid="([^"]+)"/g)].map((m) => m[1]));
  const targets = new Set([...html.matchAll(/getElementById\("([^"]+)"\)/g)].map((m) => m[1]));
  for (const id of targets) assert.ok(buttonIds.has(id) || html.includes(`id="${id}"`), `script targets missing id ${id}`);
});

test('the document has its closing body and html tags', () => {
  assert.match(html, /<\/body>\s*<\/html>\s*$/i);
});
