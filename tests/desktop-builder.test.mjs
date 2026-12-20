import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const builder = require('../desktop/builder.js');

const GOOD = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Riyadh Bakery</title>
<style>body{font-family:system-ui}</style></head>
<body><header><h1>Riyadh Bakery</h1></header><main><section><p>Fresh bread every morning.</p>
<img src="data:image/svg+xml,%3Csvg/%3E" alt="Loaf"></section></main><footer>Open 7am-9pm</footer></body>
</html>`;

const BAD = `<html><head><script src="https://cdn.example.com/x.js"></script></head>
<body><div><img src="a.png"><p>Lorem ipsum</p></body></html>`;

test('tells build requests, edits and questions apart', () => {
  assert.ok(builder.isBuildRequest('Build a landing page for my bakery'));
  assert.ok(builder.isBuildRequest('can you make me a portfolio website'));
  assert.ok(!builder.isBuildRequest('What does useEffect do?'));
  assert.ok(builder.isEditRequest('make the header darker'));
  assert.ok(builder.isEditRequest('add a contact form at the bottom'));
  assert.ok(!builder.isEditRequest('why is the header dark?'));
});

test('extracts the page from a fenced reply', () => {
  assert.equal(builder.extractHtml(`Here you go:\n\`\`\`html\n${GOOD}\n\`\`\`\nEnjoy.`), GOOD);
  assert.equal(builder.extractHtml('Sorry, I cannot.'), null);
});

test('a good page passes; a bad one gets specific, fixable problems', () => {
  assert.deepEqual(builder.checkPage(GOOD), []);
  const issues = builder.checkPage(BAD).join(' ');
  for (const expected of ['doctype', 'lang', 'charset', 'viewport', '<title>', 'internet', 'alt', 'lorem ipsum', 'container']) {
    assert.match(issues, new RegExp(expected, 'i'));
  }
});

test('the build loop sends problems back and keeps the best page', async () => {
  const seen = [];
  const replies = ['```html\n' + BAD + '\n```', 'no page here', '```html\n' + GOOD + '\n```\nA bakery page.'];
  const result = await builder.buildPage({
    request: 'a bakery page',
    maxRepairs: 2,
    complete: async (messages) => {
      seen.push(messages.map((m) => m.content).join('\n'));
      return replies[seen.length - 1];
    },
  });
  assert.equal(result.html, GOOD);
  assert.deepEqual(result.issues, []);
  assert.equal(result.attempts, 3);
  assert.equal(result.note, 'A bakery page.');
  assert.match(seen[1], /Fix these problems/);
  assert.match(seen[2], /one ```html code block/);
});

test('edits send the current page and keep the previous version on disk', async () => {
  let prompt = '';
  const result = await builder.buildPage({
    request: 'make the header darker',
    currentHtml: GOOD,
    complete: async (messages) => {
      prompt = messages[1].content;
      return '```html\n' + GOOD.replace('<header>', '<header style="background:#222">') + '\n```';
    },
  });
  assert.match(prompt, /Here is the current page/);
  assert.match(prompt, /make the header darker/);
  const projects = fs.mkdtempSync(path.join(os.tmpdir(), 'kiln-projects-'));
  const first = builder.savePage(projects, GOOD);
  assert.match(path.basename(first.dir), /^riyadh-bakery-/);
  const second = builder.savePage(projects, result.html, { dir: first.dir });
  assert.equal(second.file, first.file);
  assert.equal(fs.readFileSync(path.join(first.dir, 'index.previous.html'), 'utf8'), GOOD);
  assert.match(fs.readFileSync(first.file, 'utf8'), /background:#222/);
});

test('the system prompt and the checker ask for the same things', () => {
  for (const rule of ['<!doctype html>', 'viewport', '<title>', 'Load nothing from the internet', 'alt', 'lorem ipsum']) {
    assert.ok(builder.BUILD_SYSTEM.toLowerCase().includes(rule.toLowerCase()), rule);
  }
});

test('the builder uses the same Kiln system prompt as training and the chat page', () => {
  const root = path.resolve(import.meta.dirname, '..');
  const page = fs.readFileSync(path.join(root, 'desktop', 'local', 'local.js'), 'utf8');
  const quoted = (text) => [...text.matchAll(/"([^"]*)"/g)].map((m) => m[1]).join('');
  const pageSystem = quoted(page.slice(page.indexOf('const SYSTEM'), page.indexOf(';', page.indexOf('const SYSTEM'))));
  assert.equal(builder.KILN_SYSTEM, pageSystem);
});
