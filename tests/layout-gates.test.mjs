import assert from 'node:assert/strict';
import test from 'node:test';
import { applyBuildSkills, buildGates, gateBuild, layoutDefects } from '../worker/build-skills.js';
import { createTemplates } from '../worker/templates.js';
import payload from '../worker/templates-data.js';

const pages = createTemplates(payload);
const page = (style, body) =>
  `<!doctype html><html lang="en"><head><title>T</title><meta name="viewport" content="width=device-width"><style>${style}</style></head><body>${body}</body></html>`;
const gate = (html, id) => buildGates(html).find((entry) => entry.id === id);

test('a full-width form field without border-box is a layout defect', () => {
  const html = page(
    'input, textarea { width: 100%; padding: 0.5rem; border: 1px solid #ccc; }',
    '<form><label for="a">A</label><input id="a" type="text"></form>',
  );

  const field = gate(html, 'form-fields-fit');
  assert.equal(field.ok, false);
  assert.match(field.detail, /100% wide with \d+px of horizontal padding or border/);

  const box = gate(html, 'box-model-fit');
  assert.equal(box.ok, true, 'a form control belongs to the form-field gate, not both');
});

test('the design pass repairs the defect with border-box and the page then passes', () => {
  const html = page(
    'input { width: 100%; padding: 0.75rem; border: 1px solid #ccc; }',
    '<form><label for="a">A</label><input id="a" type="text"></form>',
  );

  const built = gateBuild({ html, brief: 'Build a contact page' });
  assert.equal(built.ok, true, JSON.stringify(built.failed));
  assert.match(built.html, /box-sizing: border-box/);
  assert.ok(built.skills['frontend-design'].repairs.some((repair) => /border-box/.test(repair)));
  assert.equal(gate(built.html, 'form-fields-fit').ok, true);
});

test('inline-styled fields are caught too', () => {
  const html = page(
    '',
    '<form><label for="a">A</label><input id="a" type="text" style="width:100%;padding:.65rem .8rem;border:1px solid #ccc"></form>',
  );
  const field = gate(html, 'form-fields-fit');
  assert.equal(field.ok, false);
  assert.match(field.detail, /inline-styled <input>/);
});

test('a page that already sets a universal border-box passes untouched', () => {
  const html = page('* { box-sizing: border-box; } input { width: 100%; padding: 1rem; }', '<form><input aria-label="a" type="text"></form>');
  assert.deepEqual(layoutDefects(html), []);
  assert.equal(gate(html, 'form-fields-fit').ok, true);
});

test('a padded full-width element that is not a form field is its own gate', () => {
  const html = page('.card { width: 100%; padding: 2rem; }', '<div class="card">Copy.</div>');
  assert.equal(gate(html, 'form-fields-fit').ok, true);
  const box = gate(html, 'box-model-fit');
  assert.equal(box.ok, false);
  assert.match(box.detail, /\.card/);
});

test('an explicit content-box override is refused, not silently patched', () => {
  const html = page(
    'input { width: 100%; padding: 1rem; box-sizing: content-box; }',
    '<form><label for="a">A</label><input id="a" type="text"></form>',
  );

  const built = gateBuild({ html, brief: 'Build a contact page' });
  assert.equal(built.ok, false);
  assert.equal(built.html, null);
  assert.ok(built.failed.some((entry) => entry.id === 'form-fields-fit'));
});

test('the composed contact form now ships inside its box', () => {
  const brief = 'Build a landing page for a coffee shop called Ember Roast with Contact, Menu, Prices and FAQ sections.';
  const built = pages.match(brief);
  assert.ok(built);

  const applied = applyBuildSkills({ html: built.html, brief });
  assert.equal(applied.skills.unlazy.ok, true, JSON.stringify(applied.failed));
  assert.match(applied.html, /box-sizing: border-box/);
  assert.equal(gate(applied.html, 'form-fields-fit').ok, true);
  assert.equal(gate(applied.html, 'box-model-fit').ok, true);
});

test('the gates are static: no DOM or stylesheet computation is needed', () => {
  const html = page('input { width: 100%; padding: 0.5rem; }', '<form><input aria-label="a" type="text"></form>');
  assert.equal(layoutDefects(html).length, 1);
  assert.equal(layoutDefects(html.replace('width: 100%', 'width: 60%')).length, 0);
});
