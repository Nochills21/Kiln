import test from 'node:test';
import assert from 'node:assert/strict';
import templatesPayload from '../worker/templates-data.js';
import { createTemplates, editIntent } from '../worker/templates.js';
import { gateBuild } from '../worker/build-skills.js';
import { builtReply } from '../worker/index.js';
import worker from './test-worker.mjs';

/**
 * Revision turns: a follow-up about the page just built rebuilds that page.
 * They are reconstructed from the user turns (no client HTML), so the same
 * conversation always produces the same page, and they run through the same
 * ledger as a first build.
 */

const pages = createTemplates(templatesPayload);
const BRIEF = 'Build a landing page for a coffee shop called Ember Roast, with sections for Menu, About and Contact.';
const history = (...turns) => turns.map((content) => ({ role: 'user', content }));
const headings = (html) => [...html.matchAll(/<h2[^>]*>([^<]*)<\/h2>/g)].map((match) => match[1]);
const navLinks = (html) => [...((html.match(/<nav[^>]*>([\s\S]*?)<\/nav>/i) || [])[1] || '').matchAll(/<a[^>]*>([^<]*)<\/a>/g)].map((match) => match[1]);

test('the base brief builds the three sections it names', () => {
  const page = pages.match(BRIEF);
  assert.ok(page, 'the base brief must build');
  assert.deepEqual(page.sections, ['Menu', 'About', 'Contact']);
});

test('an edit parser reads colours and section changes, and ignores questions', () => {
  assert.equal(editIntent('make the header teal').accent, '#0f766e');
  assert.equal(editIntent('change the heading to navy').accent, '#1e3a8a');
  assert.deepEqual(editIntent('drop the About section').remove, ['About']);
  assert.deepEqual(editIntent('remove the contact form').remove, ['Contact']);
  assert.deepEqual(editIntent('add a FAQ section').add, ['FAQ']);
  assert.equal(editIntent('How do I center a div?'), null);
  assert.equal(editIntent('can you make the header teal?'), null);
  assert.equal(editIntent('make the contact form wider'), null);
});

test('a colour follow-up rebuilds the page with that accent', () => {
  const page = pages.revise(history(BRIEF, 'make the header teal'));
  assert.ok(page, 'a colour edit must rebuild');
  assert.equal(page.revised, true);
  assert.equal(page.accent, '#0f766e');
  assert.match(page.html, /#0f766e/);
  assert.deepEqual(page.sections, ['Menu', 'About', 'Contact']);
  assert.match(page.html, /id="contact-form"/, 'the rest of the page is kept');
});

test('dropping a section removes it from the page and the nav', () => {
  const page = pages.revise(history(BRIEF, 'drop the About section'));
  assert.ok(page);
  assert.deepEqual(page.sections, ['Menu', 'Contact']);
  assert.deepEqual(headings(page.html), ['Menu', 'Contact']);
  assert.deepEqual(navLinks(page.html), ['Menu', 'Contact']);
  assert.match(page.html, /id="contact-form"/, 'removing About must not remove Contact');
});

test('adding a section appends it with real copy and a nav entry', () => {
  const page = pages.revise(history(BRIEF, 'add a FAQ section'));
  assert.ok(page);
  assert.deepEqual(page.sections, ['Menu', 'About', 'Contact', 'FAQ']);
  assert.deepEqual(navLinks(page.html), ['Menu', 'About', 'Contact', 'FAQ']);
  assert.match(page.html, /Common questions/);
});

test('edits accumulate across turns instead of resetting to the brief', () => {
  const page = pages.revise(history(BRIEF, 'make the header teal', 'add a FAQ section'));
  assert.ok(page);
  assert.equal(page.accent, '#0f766e');
  assert.deepEqual(page.sections, ['Menu', 'About', 'Contact', 'FAQ']);
});

test('a stray edit after the conversation moved on is not a rebuild', () => {
  assert.equal(
    pages.revise(history(BRIEF, 'What is a good header font?', 'make the header teal')),
    null,
    'an intervening non-edit turn ends the revision chain',
  );
});

test('no page in the conversation means no revision', () => {
  assert.equal(pages.revise(history('make the header teal')), null);
  assert.equal(
    pages.revise(history('Build a task app called TaskNest with add, complete and delete.', 'make the header teal')),
    null,
    'an app build is not revised by the page builder',
  );
});

test('a rebuild still passes every build gate', () => {
  for (const instruction of ['make the header teal', 'drop the About section', 'add a FAQ section']) {
    const page = pages.revise(history(BRIEF, instruction));
    assert.ok(page, `${instruction} must rebuild`);
    // gateBuild is the same last step a first build goes through: design pass,
    // repairs, then the ledger. A rebuild must not bypass it.
    const gated = gateBuild({ html: page.html, brief: instruction });
    assert.equal(gated.ok, true, `${instruction}: ${gated.failed.map((gate) => gate.id).join(', ')}`);
    assert.deepEqual(gated.failed, []);
    assert.ok(gated.html, 'a passing rebuild still ships HTML');
    assert.doesNotMatch(gated.html, /\{\{|\bTODO\b|lorem ipsum/i);
  }
});

const events = (text) =>
  text
    .split('\n\n')
    .filter(Boolean)
    .map((block) => JSON.parse(block.replace(/^data:\s*/, '')));

async function chat(messages) {
  const response = await worker.fetch(
    new Request('http://127.0.0.1:8787/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ messages }),
    }),
  );
  assert.equal(response.status, 200);
  const meta = events(await response.text()).find((event) => event.meta)?.meta;
  assert.ok(meta, 'the reply streams metadata');
  return meta;
}

test('the chat route rebuilds the page on a follow-up instead of answering from retrieval', async () => {
  const meta = await chat([
    { role: 'user', content: BRIEF },
    { role: 'assistant', content: 'Built a landing page for Ember Roast.' },
    { role: 'user', content: 'make the header teal' },
  ]);
  assert.equal(meta.mode, 'built');
  assert.equal(meta.via, 'template');
  assert.match(meta.page, /#0f766e/, 'the revision accent ships');
  assert.equal(meta.skills.unlazy.ok, true, 'the ledger still gated the rebuild');
  assert.deepEqual(meta.plan.sections, ['Menu', 'About', 'Contact']);
});

test('adding and removing a section through the route keeps the rest of the page', async () => {
  const added = await chat([
    { role: 'user', content: BRIEF },
    { role: 'assistant', content: 'Built a landing page for Ember Roast.' },
    { role: 'user', content: 'add a FAQ section' },
  ]);
  assert.equal(added.mode, 'built');
  assert.deepEqual(added.plan.sections, ['Menu', 'About', 'Contact', 'FAQ'], 'the add must not replace the page');

  const removed = await chat([
    { role: 'user', content: BRIEF },
    { role: 'assistant', content: 'Built a landing page for Ember Roast.' },
    { role: 'user', content: 'drop the About section' },
  ]);
  assert.equal(removed.mode, 'built');
  assert.deepEqual(removed.plan.sections, ['Menu', 'Contact']);
});

test('a follow-up that is not an edit goes to chat, which reports a missing runtime honestly', async () => {
  // No runtime is running in the unit suite. The chat path must not rebuild the
  // page and must not pretend to answer from a retrieval fallback.
  const response = await worker.fetch(
    new Request('http://127.0.0.1:8787/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        messages: [
          { role: 'user', content: BRIEF },
          { role: 'assistant', content: 'Built a landing page for Ember Roast.' },
          { role: 'user', content: 'How do I center a div?' },
        ],
      }),
    }),
  );
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.ok(['model_unavailable', 'runtime_unreachable'].includes(body.error), `unexpected error ${body.error}`);
  assert.equal(body.page, undefined);
  assert.equal(body.mode, undefined);
});

test('a rebuilt page goes through builtReply with the ledger applied', () => {
  const page = pages.revise(history(BRIEF, 'add a FAQ section'));
  const reply = builtReply({
    text: 'x',
    via: 'template',
    html: page.html,
    template: page.name,
    plan: page.plan,
    brief: 'add a FAQ section',
  });
  assert.equal(reply.mode, 'built');
  assert.equal(typeof reply.page, 'string');
  assert.match(reply.page, /<h2[^>]*>FAQ<\/h2>/, 'the rebuilt page is what ships');
  assert.ok(reply.page.length >= page.html.length, 'the design pass only adds repairs');
  assert.equal(reply.buildSkills.unlazy.ok, true);
  assert.equal(Boolean(reply.buildFailure), false);
});
