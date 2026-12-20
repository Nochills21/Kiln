import assert from 'node:assert/strict';
import test from 'node:test';
import { CLAIM_WORDS, buildGates, gateBuild, unsuppliedClaims } from '../worker/build-skills.js';
import { createTemplates, sectionCopy } from '../worker/templates.js';
import payload from '../worker/templates-data.js';

const pages = createTemplates(payload);
const BRIEF = 'Build a landing page for a coffee shop called Ember Roast, with sections for Menu, About, Contact and Prices.';
const NEUTRAL_BRIEF = 'Build a landing page for a coffee shop called Ember Roast.';

const LABELS = [
  'Menu',
  'Opening Hours',
  'Reservations',
  'Schedule',
  'Features',
  'Contact',
  'Location',
  'Services',
  'Prices',
  'Delivery',
  'Work',
  'About',
  'Team',
  'Reviews',
  'FAQ',
  'Newsletter',
  'Blog',
  'Something Else',
];

const section = (copy) => `<section id="brief-section-1"><h2>Section</h2><p>${copy}</p></section>`;

test('the copy library cannot write an operational claim', () => {
  for (const label of LABELS) {
    for (const [subject, kind, name] of [
      ['Ember Roast', 'coffee shop', 'Ember Roast'],
      [undefined, undefined, undefined],
    ]) {
      const copy = sectionCopy(label, subject, kind, name);
      assert.ok(copy.length > 0, `${label} produced no copy`);
      assert.deepEqual(unsuppliedClaims(section(copy), NEUTRAL_BRIEF), [], `${label}: ${copy}`);
      for (const claim of CLAIM_WORDS) {
        assert.ok(!copy.toLowerCase().includes(claim), `${label} says "${claim}": ${copy}`);
      }
    }
  }
});

test('a composed page ships no operational claims of its own', () => {
  const page = pages.match(BRIEF);
  assert.ok(page);
  assert.doesNotMatch(page.html, /made to order|read in the order|walk you through|quoted before|award|guarantee/i);
  assert.deepEqual(unsuppliedClaims(page.html, BRIEF), []);
});

test('the ledger refuses a composed page that claims more than the brief', () => {
  const page = pages.match(BRIEF);
  assert.ok(page);
  const claims = page.html.replace(
    /(<section id="brief-section-1"[^>]*>[\s\S]*?<p\b[^>]*>)/,
    '$1Everything on the menu is made to order. ',
  );
  assert.match(claims, /made to order/);

  const gate = buildGates(claims, BRIEF).find((entry) => entry.id === 'no-invented-claims');
  assert.equal(gate.ok, false);
  assert.match(gate.detail, /made to order/);

  const built = gateBuild({ html: claims, brief: BRIEF });
  assert.equal(built.ok, false, 'an invented claim must stop the hand-off');
  assert.equal(built.html, null, 'a page that claims more than the brief must not ship');
  assert.ok(built.failed.some((entry) => entry.id === 'no-invented-claims'));
  assert.equal(built.skills.unlazy.ok, false);
});

test('a claim the brief itself makes is allowed through', () => {
  const brief = 'Build a landing page for a coffee shop called Ember Roast, offering made to order sandwiches.';
  const page = pages.match(brief);
  assert.ok(page);
  const claims = page.html.replace(
    /(<section id="brief-section-1"[^>]*>[\s\S]*?<p\b[^>]*>)/,
    '$1Everything on the menu is made to order. ',
  );
  assert.match(claims, /made to order/);

  const gate = buildGates(claims, brief).find((entry) => entry.id === 'no-invented-claims');
  assert.equal(gate.ok, true, 'the brief said it, so the page may say it');
});

test('a taught template body is not judged against an unrelated brief', () => {
  const brief = 'Build a website for a florist called Wild Stem.';
  const page = pages.match(brief);
  assert.ok(page);
  const gate = buildGates(page.html, brief).find((entry) => entry.id === 'no-invented-claims');
  assert.equal(gate.ok, true);
});
