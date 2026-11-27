import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PERSONALITY,
  aiIdentityLine,
  appClarifyLine,
  appDone,
  capabilityLine,
  clarifyLine,
  greetingLine,
  identityLine,
  missLine,
  pageDone,
  switchModelsLine,
} from '../worker/personality.js';
import { behaviorReply } from '../worker/behavior.js';

test('the personality is small, explicit and maker-shaped', () => {
  assert.equal(PERSONALITY.name, 'Kiln-1');
  assert.match(PERSONALITY.role, /chats.*builds/i);
  assert.ok(PERSONALITY.traits.length >= 3);
  assert.ok(PERSONALITY.voice.length >= 3);
  assert.match(PERSONALITY.tagline, /honest/i);
});

test('the voice introduces itself without hype', () => {
  assert.match(greetingLine(), /Kiln/);
  assert.doesNotMatch(greetingLine(), /!/);
  assert.match(identityLine(), /local model/i);
  assert.doesNotMatch(identityLine(), /!/);
});

test('capability names chat, websites and working apps, and its limits', () => {
  const line = capabilityLine();
  assert.match(line, /local model/i);
  assert.match(line, /chats and builds/i);
  assert.match(line, /websites/i);
  assert.match(line, /small working apps/i);
  assert.match(line, /look up the web/i);
  assert.match(line, /Web research toggle/i);
  assert.match(line, /plan it before I build/i);
});

test('identity is honest and never claims to be human', () => {
  const line = aiIdentityLine();
  assert.match(line, /AI model/i);
  assert.match(line, /never claim to be human/i);
});

test('a miss stays plain and keeps the training path open', () => {
  const line = missLine();
  assert.match(line, /not been trained/i);
  assert.match(line, /Training/i);
  assert.match(line, /small app/i);
});

test('handoffs name what was built and where it runs', () => {
  assert.match(pageDone({ name: 'Landing page', business: 'Ember Roast', named: true }), /Built a landing page for Ember Roast/);
  assert.match(pageDone({ name: 'Landing page', named: false }), /preview/);
  assert.doesNotMatch(pageDone({ name: 'Landing page', named: false }), /contact form/i);
  assert.match(
    pageDone({ name: 'Landing page', business: 'Wild Stem', named: true, contactForm: true }),
    /contact form is markup only/i,
  );
  assert.match(appDone({ name: 'Task app', business: 'TaskNest', named: true }), /Built a working task app called TaskNest/);
  assert.match(appDone({ name: 'Calculator', named: false }), /runs in the preview/);
});

test('switch and clarify lines keep the product promises', () => {
  const swap = switchModelsLine();
  assert.match(swap, /chat stays/i);
  assert.match(swap, /next reply/i);
  assert.match(swap, /never called/i);
  assert.match(clarifyLine(), /tell me the product/i);
  assert.match(appClarifyLine(), /task list/i);
  assert.match(appClarifyLine(), /calculator/i);
});

test('behavior replies use the personality for openings, identity and app requests', () => {
  const hello = behaviorReply('hello');
  assert.equal(hello.mode, 'recalled');
  assert.equal(hello.via, 'behaviour');
  assert.match(hello.chunks.join(''), /Kiln/);

  const yo = behaviorReply('yo!');
  assert.equal(yo.mode, 'recalled');
  assert.equal(yo.via, 'behaviour');
  assert.match(yo.chunks.join(''), /Kiln/);

  const teaching = behaviorReply('I need to teach you something');
  assert.equal(teaching.mode, 'clarify');
  assert.equal(teaching.via, 'behaviour');
  assert.match(teaching.chunks.join(''), /what should I learn/i);

  const capabilities = behaviorReply('what can you do?');
  assert.equal(capabilities.mode, 'explained');
  assert.match(capabilities.chunks.join(''), /small working apps/i);

  const identity = behaviorReply('who are you?');
  assert.equal(identity.mode, 'explained');
  assert.match(identity.chunks.join(''), /local model/i);

  const bareApp = behaviorReply('Build me an app.');
  assert.equal(bareApp.mode, 'clarify');
  assert.match(bareApp.chunks.join(''), /What should the app do/i);
});
