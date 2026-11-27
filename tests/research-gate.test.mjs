import test from 'node:test';
import assert from 'node:assert/strict';

import { shouldResearch } from '../worker/index.js';

test('noun-phrase lookups and questions reach automatic research', () => {
  for (const prompt of [
    'capital of Iceland',
    'population of Iceland',
    'weather in Reykjavik',
    'history of the Roman Empire',
    'what is the capital of Iceland?',
    'Can you help me find the capital of Iceland?',
    'Can you help me find the capital of Iceland',
    'Can you help me with the capital of Iceland?',
    'Okay, can you find the capital of Iceland?',
    'Thanks, can you find the capital of Iceland?',
    'What can you do to find the capital of Iceland?',
    'no-code tools for teams',
    // A planning verb with a named subject is still a real question.
    'what can we build with Cloudflare Workers?',
    'what should we use for image uploads?',
  ]) {
    assert.equal(shouldResearch(prompt), true, prompt);
  }
});

test('greetings, acknowledgements and meta messages stay local', () => {
  for (const prompt of [
    'hi',
    'hello there',
    'hi there',
    'good morning',
    'thanks',
    'thanks for the help',
    'okay thanks',
    'okay',
    'sounds good',
    'got it',
    'no problem',
    'see you later',
    'nice to meet you',
    'good for you',
    'can you help me',
    'can you help me with this',
    'help me',
    'what should i do',
    'who are you?',
    'what can you do?',
    'I need to teach you something',
    'make this better',
    'what shall we build',
    'What shall we build?',
    'what should we build today',
    'what should we make next?',
    'what are we building again?',
    'what do you want to build?',
    'okay, what should we do now',
    'I have a purple umbrella',
  ]) {
    assert.equal(shouldResearch(prompt), false, prompt);
  }
});
