import test from 'node:test';
import assert from 'node:assert/strict';

import { createApps } from '../worker/apps.js';

const apps = createApps();

const CASES = [
  ['Build a task app called TaskNest with add, complete and delete.', 'todo', 'TaskNest'],
  ['Make a notes app called Quicknote.', 'notes', 'Quicknote'],
  ['Create a calculator.', 'calculator', 'Calculator'],
  ['Build a pomodoro timer called Deep Work.', 'timer', 'Deep Work'],
  ['Build an expense tracker called Ledger.', 'expenses', 'Ledger'],
  ['Make a habit tracker called Streaks.', 'habits', 'Streaks'],
  ['Build a chat UI.', 'chat', 'Messages'],
];

test('every taught app shape builds a complete, self-contained, runnable app', () => {
  for (const [brief, id, title] of CASES) {
    const app = apps.match(brief);
    assert.ok(app, `refused: ${brief}`);
    assert.equal(app.appId, id, `${brief}: app id`);
    assert.equal(app.business, title, `${brief}: title`);
    assert.equal(app.plan.templateId, id, `${brief}: plan id`);
    assert.equal(app.plan.steps.length, 5, `${brief}: plan steps`);
    assert.match(app.plan.summary, new RegExp(title, 'i'), `${brief}: summary omits the title`);

    assert.match(app.html, /^<!doctype html>/i, `${brief}: no doctype`);
    assert.match(app.html, /<\/html>\s*$/i, `${brief}: unfinished html`);
    assert.match(app.html, /<script>/, `${brief}: no behavior`);
    assert.match(app.html, /@media/, `${brief}: not responsive`);
    assert.doesNotMatch(app.html, /<link\b|src\s*=\s*["']https?:|@import\s+url\(\s*["']?https?:/i, `${brief}: loads an outside file`);
    assert.doesNotMatch(app.html, /\{\{/, `${brief}: unfilled slot`);
    assert.ok(app.html.includes(title), `${brief}: title missing from the app`);
    assert.doesNotMatch(app.html, /not been trained|I can build a task list/i, `${brief}: refusal leaked into markup`);
  }
});

test('a named app carries its name and a plan step about the app itself', () => {
  const app = apps.match('Build a task app called TaskNest with add, complete and delete.');
  assert.ok(app);
  assert.equal(app.named, true);
  assert.match(app.plan.steps[1], /TaskNest/);
  assert.match(app.plan.steps[1], /add, complete, filter and delete tasks/);
  assert.match(app.html, /<h1>TaskNest<\/h1>/);
});

test('an unnamed app still gets a real title and a working shell', () => {
  const app = apps.match('Make a simple notes app.');
  assert.ok(app);
  assert.equal(app.named, false);
  assert.equal(app.business, 'Notes');
  assert.match(app.html, /<h1>Notes<\/h1>/);
});

test('pages, questions and unsupported apps are not built as apps', () => {
  assert.equal(apps.match('Build a website for a bakery called Crumb and Crust.'), null);
  assert.equal(apps.match('Build a landing page for a coffee shop called Ember Roast.'), null);
  assert.equal(apps.match('Build a task app landing page.'), null);
  assert.equal(apps.match('How do I build a todo app?'), null);
  assert.equal(apps.match('What should a good task app include?'), null);
  assert.equal(apps.match('Build me a mobile app onboarding flow for a banking app.'), null);
  assert.equal(apps.match('Build a multiplayer card game where players trade cards.'), null);
  assert.equal(apps.match('Make a PDF invoice generator for my accounting.'), null);
});

test('a build request for a collection-shaped app gets a working data app', () => {
  const cases = [
    ['Build a dashboard for warehouse inventory.', 'inventory', ['Item', 'Quantity', 'Unit price']],
    ['Build an inventory tracker with item, quantity and price.', 'inventory', ['Item', 'Quantity', 'Price']],
    ['Build a CRM for customers.', 'crm', ['Name', 'Email', 'Status']],
    ['Build a booking app for appointments.', 'bookings', ['Name', 'Date', 'Time', 'Notes']],
    ['Build a reading list app.', 'reading', ['Title', 'Author', 'Status']],
    ['Build a job application tracker called Pipeline.', 'jobs', ['Company', 'Role', 'Status']],
    ['Build a recipe box called Weeknight.', 'recipes', ['Recipe', 'Ingredients', 'Notes']],
    ['Build a workout log.', 'workouts', ['Exercise', 'Sets', 'Reps']],
    ['Build a project tracker.', 'projects', ['Project', 'Owner', 'Status']],
    ['Build a dashboard.', 'collection', ['Name', 'Status', 'Notes']],
  ];

  for (const [brief, id, fields] of cases) {
    const app = apps.match(brief);
    assert.ok(app, `refused: ${brief}`);
    assert.equal(app.appId, id, `${brief}: app id`);
    assert.equal(app.plan.templateId, id, `${brief}: plan id`);
    assert.equal(app.plan.steps.length, 5, `${brief}: plan steps`);
    assert.match(app.plan.summary, /working/i, `${brief}: summary`);
    assert.match(app.html, /<script>/, `${brief}: no behavior`);
    assert.match(app.html, /id="entry-form"/, `${brief}: no form`);
    assert.match(app.html, /id="list"/, `${brief}: no collection`);
    assert.match(app.html, /@media/, `${brief}: not responsive`);
    assert.doesNotMatch(app.html, /\{\{|not been trained/i, `${brief}: unfinished or refused`);
    for (const label of fields) {
      assert.match(app.html, new RegExp(`>${label}<`), `${brief}: missing field ${label}`);
    }
  }
});

test('a generic data app still needs a real job', () => {
  assert.equal(apps.match('Build me an app.'), null);
  assert.equal(apps.match('Build a dashboard for warehouse inventory.').appId, 'inventory');
});
