import assert from 'node:assert/strict';
import test from 'node:test';
import { applyBuildSkills, unsuppliedClaims } from '../worker/build-skills.js';
import { createTemplates } from '../worker/templates.js';
import payload from '../worker/templates-data.js';

const pages = createTemplates(payload);

const HOURS_BRIEF =
  'Build a website for Crumb and Crust bakery open Monday to Saturday 8am to 6pm, with sections for Menu, Opening Hours and Contact.';
const PRICES_BRIEF =
  'Build a landing page for Ember Roast coffee shop serving espresso for £2.50 and flat white for £3.20, with sections for Menu, Prices and Contact.';

test('opening hours come from the brief, in its own words', () => {
  const page = pages.match(HOURS_BRIEF);
  assert.ok(page);
  assert.match(page.html, /Opening hours at Crumb and Crust: Monday to Saturday 8am to 6pm\./);
  assert.match(page.html, /Get in touch with Crumb and Crust/);
});

test('prices and dishes come from the brief, and the menu keeps the dish only', () => {
  const page = pages.match(PRICES_BRIEF);
  assert.ok(page);

  const menu = page.html.split('<section id="brief-section-1"')[1].split('</section>')[0];
  assert.match(menu, /Everything on the menu at Ember Roast: Espresso and Flat white\./);
  assert.doesNotMatch(menu, /[£$€]/, 'the price belongs to the prices section');

  assert.match(page.html, /Prices at Ember Roast: espresso £2\.50 and flat white £3\.20\./);
});

test('every amount on the page is an amount the brief stated', () => {
  const page = pages.match(PRICES_BRIEF);
  assert.ok(page);
  const amounts = [...page.html.matchAll(/[£$€]\s?\d[\d,]*(?:\.\d{1,2})?/g)].map((match) => match[0].replace(/\s/g, ''));
  assert.ok(amounts.length >= 2, 'expected the brief prices to ship');
  const stated = new Set(
    [...PRICES_BRIEF.matchAll(/[£$€]\s?\d[\d,]*(?:\.\d{1,2})?/g)].map((match) => match[0].replace(/\s/g, '')),
  );
  for (const amount of amounts) assert.ok(stated.has(amount), `invented amount: ${amount}`);
});

test('a brief with no facts keeps the neutral sentence', () => {
  const page = pages.match('Build a website for a florist with sections for Prices and Opening Hours.');
  assert.ok(page);
  assert.match(page.html, /Prices at the florist, so they can be compared\./);
  assert.match(page.html, /Opening hours at the florist\./);
  assert.doesNotMatch(page.html, /[£$€]\s?\d|\b\d{1,2}(?::\d{2})?\s*(?:am|pm)\b/);
});

test('the no-invented-claims rule still holds with supplied facts', () => {
  for (const brief of [HOURS_BRIEF, PRICES_BRIEF]) {
    const page = pages.match(brief);
    assert.ok(page);
    assert.deepEqual(unsuppliedClaims(page.html, brief), [], brief);
    const applied = applyBuildSkills({ html: page.html, brief });
    assert.equal(applied.skills.unlazy.ok, true, `${brief}: ${JSON.stringify(applied.failed)}`);
  }
});

test('a revision keeps the facts from the original brief', () => {
  const revised = pages.revise([
    { role: 'user', content: PRICES_BRIEF },
    { role: 'assistant', content: 'Built a landing page for Ember Roast.' },
    { role: 'user', content: 'add a FAQ section' },
  ]);
  assert.ok(revised);
  assert.match(revised.html, /Prices at Ember Roast: espresso £2\.50 and flat white £3\.20\./);
  assert.match(revised.html, /Common questions/);
});
