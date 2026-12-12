import test from 'node:test';
import assert from 'node:assert/strict';

import worker from './test-worker.mjs';
import { memoryDocs } from '../public/device-memory.js';
import { AUTH_ENV, sessionCookie, withSession } from './test-auth.mjs';

const originalFetch = globalThis.fetch;
const anonymousFetch = worker.fetch.bind(worker);
const SESSION = sessionCookie();

/** Every normal route test runs as a real signed-in account. */
function signedIn(request, env = {}) {
  return anonymousFetch(withSession(request, SESSION), { ...AUTH_ENV, ...env });
}

function chatRequest(body) {
  return new Request('https://kiln.test/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

// The local owner door is opt-in, so every owner test has to enable it.
const LOCAL_OWNER = { KILN_LOCAL_OWNER: '1' };

function ownerChatRequest(body) {
  return new Request('http://127.0.0.1:8787/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('a direct loopback chat needs no session while a deployed host still does', async () => {
  const local = await anonymousFetch(
    ownerChatRequest({ messages: [{ role: 'user', content: 'What is Kiln?' }] }),
    {},
  );
  assert.equal(local.status, 200);
  assert.match(local.headers.get('content-type'), /text\/event-stream/);
  const meta = events(await local.text()).find((event) => event.meta)?.meta;
  assert.ok(meta, 'local mode still streams reply metadata');

  const remote = await anonymousFetch(
    chatRequest({ messages: [{ role: 'user', content: 'hello' }] }),
    {},
  );
  assert.equal(remote.status, 401);
  assert.equal((await remote.json()).error, 'sign_in_required');
});

test('anonymous access to the studio APIs is refused even without OAuth configured', async () => {
  const chat = await anonymousFetch(
    chatRequest({ messages: [{ role: 'user', content: 'hello' }] }),
    {},
  );
  assert.equal(chat.status, 401);
  assert.equal((await chat.json()).error, 'sign_in_required');

  for (const path of ['/api/fix', '/api/research/answer']) {
    const response = await anonymousFetch(
      new Request(`https://kiln.test${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query: 'test', error: { message: 'test' } }),
      }),
      { BROWSER_SERVICE_URL: 'https://sidecar.kiln.test' },
    );
    assert.equal(response.status, 401, path);
    assert.equal((await response.json()).error, 'sign_in_required', path);
  }
});

function events(text) {
  return text
    .split('\n\n')
    .filter(Boolean)
    .map((block) => JSON.parse(block.replace(/^data:\s*/, '')));
}

test.afterEach(() => {
  globalThis.fetch = originalFetch;
});

test('a prompt is answered by Kiln with no outbound model call', async () => {
  let called = 0;
  globalThis.fetch = async () => {
    called += 1;
    throw new Error('the answer path must not reach another model');
  };

  const response = await signedIn(
    chatRequest({ messages: [{ role: 'user', content: 'What is Kiln?' }] }),
    {},
  );
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/event-stream/);

  const streamed = events(await response.text());
  const meta = streamed.find((event) => event.meta)?.meta;
  const text = streamed
    .filter((event) => event.text)
    .map((event) => event.text)
    .join('');

  assert.ok(text.trim().length > 0, 'the local model must answer');
  assert.equal(streamed.at(-1).done, true);
  assert.ok(
    ['recalled', 'unknown', 'combined', 'built', 'explained', 'clarify'].includes(meta.mode),
    `unexpected mode ${meta.mode}`,
  );
  assert.equal(called, 0, 'no request may leave the server for an answer');
});

test('a device memory can answer a later question locally', async () => {
  let called = 0;
  globalThis.fetch = async () => {
    called += 1;
    throw new Error('device memory must stay on the local path');
  };

  const response = await signedIn(
    ownerChatRequest({
      deviceMemory: [
        {
          prompt: 'What is the test codeword?',
          answer: 'The test codeword is firefly.',
        },
      ],
      messages: [{ role: 'user', content: 'What is the test codeword?' }],
    }),
    LOCAL_OWNER,
  );
  assert.equal(response.status, 200);

  const streamed = events(await response.text());
  const meta = streamed.find((event) => event.meta)?.meta;
  const text = streamed
    .filter((event) => event.text)
    .map((event) => event.text)
    .join('');

  assert.match(text, /firefly/i);
  assert.equal(meta.deviceMemory, 1);
  assert.equal(called, 0);
});

test('a device fact answers a contraction when a research finding asks the same question', async () => {
  let called = 0;
  globalThis.fetch = async () => {
    called += 1;
    throw new Error('device memory must stay on the local path');
  };

  const response = await signedIn(
    ownerChatRequest({
      deviceMemory: [
        { prompt: 'What is my name?', answer: 'My name is Zaid.' },
        {
          prompt: "What's my name?",
          answer: 'I read the page. A public page with that name appears to exist.',
        },
      ],
      messages: [{ role: 'user', content: "What's my name?" }],
    }),
    LOCAL_OWNER,
  );
  assert.equal(response.status, 200);

  const streamed = events(await response.text());
  const meta = streamed.find((event) => event.meta)?.meta;
  const text = streamed
    .filter((event) => event.text)
    .map((event) => event.text)
    .join('');

  assert.match(text, /Zaid/);
  assert.doesNotMatch(text, /I read the page/);
  assert.equal(meta.deviceMemory, 2);
  assert.equal(called, 0);
});

test('a non-exact curated fact outranks a same-query research finding', async () => {
  let called = 0;
  globalThis.fetch = async () => {
    called += 1;
    throw new Error('a curated fact must stay on the local path');
  };

  const research = {
    id: 'research-pipeline',
    kind: 'research',
    text: 'A public page says an external vendor maintains the deployment pipeline.',
    prompt: 'Who maintains the deployment pipeline?',
    query: 'Who maintains the deployment pipeline?',
    sources: ['https://example.test/pipeline'],
  };
  const fact = {
    id: 'fact-pipeline',
    kind: 'fact',
    text: 'The platform team maintains the release pipeline.',
    prompt: 'Which team maintains the release pipeline?',
    sources: [],
  };

  const response = await signedIn(
    ownerChatRequest({
      deviceMemory: memoryDocs([research, fact]),
      messages: [{ role: 'user', content: 'Who maintains the deployment pipeline?' }],
    }),
    LOCAL_OWNER,
  );
  assert.equal(response.status, 200);

  const streamed = events(await response.text());
  const meta = streamed.find((event) => event.meta)?.meta;
  const text = streamed
    .filter((event) => event.text)
    .map((event) => event.text)
    .join('');

  assert.match(text, /platform team/i);
  assert.doesNotMatch(text, /public page|external vendor/i);
  assert.equal(meta.why.winner.kind, 'fact');
  assert.equal(meta.why.winner.prompt, 'Which team maintains the release pipeline?');
  assert.equal(meta.why.runnerUp.prompt, 'Who maintains the deployment pipeline?');
  assert.equal(meta.deviceMemory, 2);
  assert.equal(called, 0);
});

test('a brief still builds its deterministic page locally', async () => {
  let called = 0;
  globalThis.fetch = async () => {
    called += 1;
    throw new Error('the page path must not reach another model');
  };

  const response = await signedIn(
    chatRequest({
      messages: [
        {
          role: 'user',
          content: 'Build a website for a bakery called Crumb and Crust with About and Menu sections.',
        },
      ],
    }),
    {},
  );
  assert.equal(response.status, 200);

  const streamed = events(await response.text());
  const meta = streamed.find((event) => event.meta)?.meta;
  assert.equal(meta.mode, 'built');
  assert.match(meta.page, /^<!doctype html>/i);
  assert.match(meta.page, /Crumb and Crust/);
  assert.equal(meta.plan.name, 'Crumb and Crust');
  assert.equal(meta.plan.kind, 'bakery');
  assert.deepEqual(meta.plan.sections, ['About', 'Menu']);
  assert.equal(meta.plan.steps.length, 5);
  const text = streamed
    .filter((event) => event.text)
    .map((event) => event.text)
    .join('');
  assert.match(text, /Here is how I read the brief/);
  assert.match(text, /1\. Read the brief/);
  assert.equal(called, 0);
});

test('an app brief streams a working app and its plan locally', async () => {
  let called = 0;
  globalThis.fetch = async () => {
    called += 1;
    throw new Error('the app path must not reach another model');
  };

  const response = await signedIn(
    chatRequest({
      messages: [
        { role: 'user', content: 'Build a task app called TaskNest with add, complete and delete.' },
      ],
    }),
    {},
  );
  assert.equal(response.status, 200);

  const streamed = events(await response.text());
  const meta = streamed.find((event) => event.meta)?.meta;
  const text = streamed
    .filter((event) => event.text)
    .map((event) => event.text)
    .join('');

  assert.equal(meta.mode, 'built');
  assert.equal(meta.app, true);
  assert.equal(meta.template, 'Task app');
  assert.equal(meta.thinking.route, 'app-builder');
  assert.match(meta.page, /^<!doctype html>/i);
  assert.match(meta.page, /TaskNest/);
  assert.match(meta.page, /<script>/);
  assert.equal(meta.plan.name, 'TaskNest');
  assert.equal(meta.plan.steps.length, 5);
  assert.match(text, /Here is how I read the brief/);
  assert.match(text, /Built a working task app called TaskNest/);
  assert.match(text, /runs in the preview/);
  assert.equal(called, 0);
});

test('an arbitrary content page is built instead of refused', async () => {
  let called = 0;
  globalThis.fetch = async () => {
    called += 1;
    throw new Error('the custom page path must not reach another model');
  };

  const response = await signedIn(
    chatRequest({ messages: [{ role: 'user', content: 'Build a team page for our company.' }] }),
    {},
  );
  assert.equal(response.status, 200);
  const streamed = events(await response.text());
  const meta = streamed.find((event) => event.meta)?.meta;
  assert.equal(meta.mode, 'built');
  assert.equal(meta.template, 'Custom page');
  assert.equal(meta.plan.pageType, 'Team page');
  assert.deepEqual(meta.plan.sections, ['Team']);
  assert.match(meta.page, /<h1>Team page<\/h1>/);
  assert.match(meta.page, /<h2[^>]*>Team<\/h2>/);
  assert.equal(called, 0);
});

test('a collection app is built from an arbitrary app brief', async () => {
  let called = 0;
  globalThis.fetch = async () => {
    called += 1;
    throw new Error('the data app path must not reach another model');
  };

  const response = await signedIn(
    chatRequest({
      messages: [
        { role: 'user', content: 'Build an inventory tracker with item, quantity and price.' },
      ],
    }),
    {},
  );
  assert.equal(response.status, 200);
  const streamed = events(await response.text());
  const meta = streamed.find((event) => event.meta)?.meta;
  assert.equal(meta.mode, 'built');
  assert.equal(meta.app, true);
  assert.equal(meta.template, 'Inventory tracker');
  assert.equal(meta.plan.templateId, 'inventory');
  assert.match(meta.page, /id="entry-form"/);
  assert.match(meta.page, /Item/);
  assert.match(meta.page, /Quantity/);
  assert.match(meta.page, /Price/);
  assert.equal(called, 0);
});

test('a calculation gets an exact local tool answer without research', async () => {
  let called = 0;
  globalThis.fetch = async () => {
    called += 1;
    throw new Error('the tool path must not reach another model');
  };

  const response = await signedIn(
    chatRequest({ messages: [{ role: 'user', content: 'What is 15% of 240?' }] }),
    {},
  );
  assert.equal(response.status, 200);
  const streamed = events(await response.text());
  const meta = streamed.find((event) => event.meta)?.meta;
  const text = streamed
    .filter((event) => event.text)
    .map((event) => event.text)
    .join('');
  assert.equal(meta.mode, 'computed');
  assert.equal(meta.tool, 'percentage');
  assert.equal(meta.thinking.route, 'local-tool');
  assert.match(text, /15% of 240 is 36/);
  assert.equal(called, 0);
});

test('a multi-step reasoning question reaches the local reasoning tool through /api/chat', async () => {
  let called = 0;
  globalThis.fetch = async () => {
    called += 1;
    throw new Error('the reasoning path must not reach another model');
  };

  const response = await signedIn(
    chatRequest({
      messages: [
        {
          role: 'user',
          content: 'A jacket costs $80. It is 25% off, then 8% tax is added. What is the total?',
        },
      ],
    }),
    {},
  );
  assert.equal(response.status, 200);
  const streamed = events(await response.text());
  const meta = streamed.find((event) => event.meta)?.meta;
  const text = streamed
    .filter((event) => event.text)
    .map((event) => event.text)
    .join('');
  assert.equal(meta.mode, 'computed');
  assert.equal(meta.tool, 'quantity-chain');
  assert.equal(meta.thinking.route, 'local-tool');
  assert.match(text, /64\.8/);
  assert.doesNotMatch(text, /parser|intermediate|why\.reasoning|unsupported claim/i);
  assert.equal(meta.why.reasoning.kind, 'deterministic');
  assert.equal(meta.why.reasoning.tool, 'quantity-chain');
  assert.equal(meta.why.reasoning.verified, true);
  assert.equal(meta.why.reasoning.result, 64.8);
  assert.equal(called, 0);
});

test('explicit-premise logic and causal caution reach /api/chat', async () => {
  const logic = await signedIn(
    chatRequest({
      messages: [
        {
          role: 'user',
          content: 'Premises: If it rains then the ground is wet. It rains. Question: Is the ground wet?',
        },
      ],
    }),
    {},
  );
  const logicEvents = events(await logic.text());
  const logicMeta = logicEvents.find((event) => event.meta)?.meta;
  const logicText = logicEvents
    .filter((event) => event.text)
    .map((event) => event.text)
    .join('');
  assert.equal(logicMeta.mode, 'computed');
  assert.equal(logicMeta.tool, 'logic');
  assert.equal(logicMeta.why.reasoning.tool, 'logic');
  assert.equal(logicMeta.why.reasoning.result, 'yes');
  assert.equal(logicMeta.why.reasoning.circular, false);
  assert.match(logicText, /yes/i);

  const causal = await signedIn(
    chatRequest({
      messages: [
        {
          role: 'user',
          content: 'The cache was cleared, then latency rose. Did clearing the cache cause latency to rise?',
        },
      ],
    }),
    {},
  );
  const causalEvents = events(await causal.text());
  const causalMeta = causalEvents.find((event) => event.meta)?.meta;
  const causalText = causalEvents
    .filter((event) => event.text)
    .map((event) => event.text)
    .join('');
  assert.equal(causalMeta.mode, 'computed');
  assert.equal(causalMeta.tool, 'causal-caution');
  assert.equal(causalMeta.why.reasoning.tool, 'causal-caution');
  assert.equal(causalMeta.why.reasoning.result, 'undetermined');
  assert.match(causalText, /does not establish/i);
});

test('a simple word problem and ordinary chat are not hijacked', async () => {
  const simple = await signedIn(
    chatRequest({
      messages: [{ role: 'user', content: 'A jacket costs $80. It is 25% off. What is the total?' }],
    }),
    {},
  );
  const simpleMeta = events(await simple.text()).find((event) => event.meta)?.meta;
  // A one-step word problem is neither decomposed into multiple questions nor
  // handed to the new reasoning tools or the page builder.
  assert.notEqual(simpleMeta.mode, 'computed');
  assert.notEqual(simpleMeta.mode, 'built');
  assert.equal(simpleMeta.tool, null);

  const ordinary = await signedIn(
    chatRequest({ messages: [{ role: 'user', content: 'How do I set the request timeout?' }] }),
    {},
  );
  const ordinaryMeta = events(await ordinary.text()).find((event) => event.meta)?.meta;
  assert.notEqual(ordinaryMeta.mode, 'computed');
  assert.equal(ordinaryMeta.tool, null);

  const page = await signedIn(
    chatRequest({
      messages: [
        {
          role: 'user',
          content: 'Create a product page for a jacket that costs $80 with 25% off.',
        },
      ],
    }),
    {},
  );
  const pageMeta = events(await page.text()).find((event) => event.meta)?.meta;
  assert.equal(pageMeta.mode, 'built');
  assert.equal(pageMeta.tool, null);
});

test('an insufficient word problem is not turned into a page or a guessed answer', async () => {
  const response = await signedIn(
    chatRequest({
      messages: [{ role: 'user', content: 'A box has 12 items. Some are removed. How many remain?' }],
    }),
    {},
  );
  assert.equal(response.status, 200);
  const streamed = events(await response.text());
  const meta = streamed.find((event) => event.meta)?.meta;
  const text = streamed
    .filter((event) => event.text)
    .map((event) => event.text)
    .join('');
  assert.equal(meta.mode, 'unknown');
  assert.notEqual(meta.page, true);
  assert.equal(meta.why.reasoning.kind, 'insufficient-evidence');
  assert.equal(meta.why.reasoning.insufficient, true);
  assert.doesNotMatch(text, /\$|result is|stated premises/i);
});

test('an unseen natural bike-shop brief streams its plan and sections from /api/chat', async () => {
  let called = 0;
  globalThis.fetch = async () => {
    called += 1;
    throw new Error('the page path must not reach another model');
  };

  const brief =
    'I run a bike shop called Chain and Cog. I need a homepage that shows repairs, prices and how to find us.';
  const response = await signedIn(
    chatRequest({ messages: [{ role: 'user', content: brief }] }),
    {},
  );
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/event-stream/);

  const streamed = events(await response.text());
  const meta = streamed.find((event) => event.meta)?.meta;
  const text = streamed
    .filter((event) => event.text)
    .map((event) => event.text)
    .join('');

  assert.equal(meta.mode, 'built');
  assert.equal(meta.plan.name, 'Chain and Cog');
  assert.equal(meta.plan.kind, 'bike shop');
  assert.equal(meta.plan.pageType, 'Landing page');
  assert.deepEqual(meta.plan.sections, ['Repairs', 'Prices', 'Location']);
  assert.equal(meta.plan.steps.length, 5);
  assert.match(meta.plan.summary, /Chain and Cog/);
  assert.match(meta.plan.summary, /Repairs, Prices and Location/);
  assert.match(meta.plan.steps[1], /Chain and Cog/);
  assert.match(meta.plan.steps[2], /Repairs, Prices and Location/);

  assert.match(text, /Here is how I read the brief/);
  assert.ok(text.includes(meta.plan.summary), 'the streamed reply omits the plan summary');
  for (const [index, step] of meta.plan.steps.entries()) {
    assert.ok(text.includes(`${index + 1}. ${step}`), `the streamed reply omits plan step ${index + 1}`);
  }

  const headings = [
    ...meta.page.matchAll(/<h2[^>]*id="brief-heading-\d+"[^>]*>([^<]*)<\/h2>/g),
  ].map((match) => match[1]);
  assert.deepEqual(headings, ['Repairs', 'Prices', 'Location']);
  const nav = (meta.page.match(/<nav[^>]*>([\s\S]*?)<\/nav>/i) || [])[1] || '';
  const links = [...nav.matchAll(/<a[^>]*>([^<]*)<\/a>/g)].map((match) => match[1]);
  assert.deepEqual(links, ['Repairs', 'Prices', 'Location']);
  assert.match(text, /Built a .* for Chain and Cog/);
  assert.equal(called, 0);
});

test('a model-switch question is explained locally', async () => {
  let called = 0;
  globalThis.fetch = async () => {
    called += 1;
    throw new Error('the behaviour path must not reach another model');
  };

  const response = await signedIn(
    chatRequest({ messages: [{ role: 'user', content: 'What happens to a chat when I switch models?' }] }),
    {},
  );
  assert.equal(response.status, 200);
  const streamed = events(await response.text());
  const meta = streamed.find((event) => event.meta)?.meta;
  const text = streamed.filter((event) => event.text).map((event) => event.text).join('');

  assert.equal(meta.mode, 'explained');
  assert.match(text, /chat stays/i);
  assert.match(text, /next reply/i);
  assert.match(text, /never called/i);
  assert.equal(called, 0);
});

test('the assistant states its AI identity rather than pretending', async () => {
  let called = 0;
  globalThis.fetch = async () => {
    called += 1;
    throw new Error('the behaviour path must not reach another model');
  };

  const response = await signedIn(
    chatRequest({ messages: [{ role: 'user', content: 'Should the model ever say it is an AI?' }] }),
    {},
  );
  assert.equal(response.status, 200);
  const streamed = events(await response.text());
  const meta = streamed.find((event) => event.meta)?.meta;
  const text = streamed.filter((event) => event.text).map((event) => event.text).join('');

  assert.equal(meta.mode, 'explained');
  assert.match(text, /AI model/i);
  assert.match(text, /never claim to be human/i);
  assert.equal(called, 0);
});

test('a vague request gets a clarifying question instead of a guess', async () => {
  let called = 0;
  globalThis.fetch = async () => {
    called += 1;
    throw new Error('the behaviour path must not reach another model');
  };

  const response = await signedIn(
    chatRequest({ messages: [{ role: 'user', content: 'Make it better.' }] }),
    {},
  );
  assert.equal(response.status, 200);
  const streamed = events(await response.text());
  const meta = streamed.find((event) => event.meta)?.meta;
  const text = streamed.filter((event) => event.text).map((event) => event.text).join('');

  assert.equal(meta.mode, 'clarify');
  assert.match(text, /\?/);
  assert.match(text, /tell me the product/i);
  assert.equal(called, 0);
});

test('fix requests proxy to the private browser service', async () => {
  let seen = null;
  globalThis.fetch = async (url, init) => {
    seen = { url: String(url), init };
    return new Response(JSON.stringify({ queued: true, id: 'q1' }), {
      status: 202,
      headers: { 'content-type': 'application/json' },
    });
  };

  const response = await signedIn(
    new Request('https://kiln.test/api/fix', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://kiln.test' },
      body: JSON.stringify({
        error: { type: 'RUNTIME_EXCEPTION', message: 'boom', route: '/' },
        route: '/',
      }),
    }),
    { BROWSER_SERVICE_URL: 'https://sidecar.kiln.test', BROWSER_SERVICE_TOKEN: 'service-token' },
  );

  assert.equal(response.status, 202);
  assert.equal(seen.url, 'https://sidecar.kiln.test/api/fix');
  assert.equal(seen.init.headers.authorization, 'Bearer service-token');
  assert.equal(JSON.parse(seen.init.body).route, '/');
  assert.deepEqual(await response.json(), { queued: true, id: 'q1' });
});

test('fix requests fail clearly when the browser service is not configured', async () => {
  const response = await signedIn(
    new Request('https://kiln.test/api/fix', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://kiln.test' },
      body: JSON.stringify({ error: { type: 'RUNTIME_EXCEPTION', message: 'boom' }, route: '/' }),
    }),
    {},
  );
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, 'browser_service_unavailable');
});

test('conversational openings get local behaviour replies, not a training miss', async () => {
  const greeting = await signedIn(
    chatRequest({ messages: [{ role: 'user', content: 'hello' }] }),
    {},
  );
  const greetingMeta = events(await greeting.text()).find((event) => event.meta)?.meta;
  assert.equal(greetingMeta.mode, 'recalled');
  assert.equal(greetingMeta.via, 'behaviour');

  const capability = await signedIn(
    chatRequest({ messages: [{ role: 'user', content: 'what can you do?' }] }),
    {},
  );
  const streamed = events(await capability.text());
  const capabilityMeta = streamed.find((event) => event.meta)?.meta;
  const text = streamed
    .filter((event) => event.text)
    .map((event) => event.text)
    .join('');
  assert.equal(capabilityMeta.mode, 'explained');
  assert.match(text, /local model/i);
  assert.match(text, /look up the web/i);
  assert.match(text, /Web research toggle/i);
});

test('small talk, acknowledgements and meta messages never trigger automatic research', async () => {
  let called = 0;
  globalThis.fetch = async () => {
    called += 1;
    throw new Error('a conversational turn must not become a web query');
  };

  for (const [prompt, mode, textPattern] of [
    ['hi', 'recalled', /Kiln/],
    ['thanks', 'recalled', /You're welcome/],
    ['bye', 'recalled', /See you/],
    ['who are you', 'explained', /Kiln-1/],
    ['what can you do', 'explained', /local model/],
    ['can you help me', 'clarify', /What are we making/],
    ['I need to teach you something', 'clarify', /what should I learn/i],
  ]) {
    const response = await signedIn(
      chatRequest({ messages: [{ role: 'user', content: prompt }] }),
      { BROWSER_SERVICE_URL: 'https://sidecar.kiln.test' },
    );
    assert.equal(response.status, 200);
    const streamed = events(await response.text());
    const meta = streamed.find((event) => event.meta)?.meta;
    const text = streamed
      .filter((event) => event.text)
      .map((event) => event.text)
      .join('');

    assert.equal(meta.mode, mode, prompt);
    assert.equal(meta.via, 'behaviour', prompt);
    assert.match(text, textPattern, prompt);
    assert.equal(meta.via, 'behaviour', `${prompt} must stay local`);
  }
  assert.equal(called, 0, 'no web request may be made for small talk');
});

test('a non-question acknowledgement or meta request does not become a web query', async () => {
  let called = 0;
  globalThis.fetch = async () => {
    called += 1;
    throw new Error('a conversational turn must not become a web query');
  };

  for (const prompt of [
    'okay',
    'sounds good',
    'got it',
    'thanks for the help',
    'can you help me with this',
    'what should i do',
    'make this better',
  ]) {
    const response = await signedIn(
      chatRequest({ messages: [{ role: 'user', content: prompt }] }),
      { BROWSER_SERVICE_URL: 'https://sidecar.kiln.test' },
    );
    assert.equal(response.status, 200, prompt);
    const meta = events(await response.text()).find((event) => event.meta)?.meta;

    assert.notEqual(meta.mode, 'researched', prompt);
  }
  assert.equal(called, 0, 'no web request may be made for acknowledgements or meta requests');
});

test('a non-question local miss does not become a web query', async () => {
  let called = 0;
  globalThis.fetch = async () => {
    called += 1;
    throw new Error('a statement without a research intent must stay local');
  };

  const response = await signedIn(
    chatRequest({ messages: [{ role: 'user', content: 'I have a purple umbrella' }] }),
    { BROWSER_SERVICE_URL: 'https://sidecar.kiln.test' },
  );
  assert.equal(response.status, 200);
  const meta = events(await response.text()).find((event) => event.meta)?.meta;

  assert.notEqual(meta.mode, 'researched');
  assert.equal(called, 0);
});

test('an exact persona example outranks the built-in greeting and thanks replies', async () => {
  let called = 0;
  globalThis.fetch = async () => {
    called += 1;
    throw new Error('a persona answer must not reach another model');
  };

  for (const [prompt, answer] of [
    ['hello', 'Custom hello — what are you building?'],
    ['thanks', 'Custom thanks — glad it helped.'],
  ]) {
    const response = await signedIn(
      ownerChatRequest({
        persona: { examples: [{ user: prompt, assistant: answer }] },
        messages: [{ role: 'user', content: prompt }],
      }),
      LOCAL_OWNER,
    );
    assert.equal(response.status, 200);
    const streamed = events(await response.text());
    const meta = streamed.find((event) => event.meta)?.meta;
    const text = streamed
      .filter((event) => event.text)
      .map((event) => event.text)
      .join('');

    assert.equal(meta.mode, 'recalled');
    assert.equal(meta.via, null);
    assert.ok(text.includes(answer), `expected the taught answer, got: ${text}`);
    assert.doesNotMatch(text, prompt === 'hello' ? /what are you working on/i : /you're welcome/i);
  }
  assert.equal(called, 0);
});

test('research answers proxy to the private service, never a teacher', async () => {
  let seen = null;
  globalThis.fetch = async (url, init) => {
    seen = { url: String(url), init };
    return new Response(
      JSON.stringify({
        answer: 'A heat pump moves heat [1].',
        citations: [{ index: 1, title: 'Heat pump basics', url: 'https://docs.example.test/heat-pumps' }],
        mode: 'extractive',
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };

  const response = await signedIn(
    new Request('https://kiln.test/api/research/answer', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'How does a heat pump work?' }),
    }),
    { BROWSER_SERVICE_URL: 'https://sidecar.kiln.test', BROWSER_SERVICE_TOKEN: 'service-token' },
  );

  assert.equal(response.status, 200);
  assert.equal(seen.url, 'https://sidecar.kiln.test/api/research/answer');
  assert.equal(seen.init.headers.authorization, 'Bearer service-token');
  assert.equal(JSON.parse(await response.text()).mode, 'extractive');
});

test('a short follow-up uses the previous question as context', async () => {
  let called = 0;
  globalThis.fetch = async () => {
    called += 1;
    throw new Error('the follow-up must stay local');
  };

  const response = await signedIn(
    chatRequest({
      messages: [
        { role: 'user', content: 'How do I center a div?' },
        { role: 'assistant', content: 'Use grid.' },
        { role: 'user', content: 'What about with flexbox?' },
      ],
    }),
    {},
  );
  assert.equal(response.status, 200);
  const streamed = events(await response.text());
  const meta = streamed.find((event) => event.meta)?.meta;
  const text = streamed
    .filter((event) => event.text)
    .map((event) => event.text)
    .join('');

  assert.equal(meta.mode, 'recalled');
  assert.equal(meta.context.previous, 'How do I center a div?');
  assert.ok(meta.thinking.steps.some((step) => /follow-up/i.test(step)));
  assert.equal(meta.why.query, 'What about with flexbox?');
  assert.equal(meta.why.resolvedQuery, 'How do I center a div? What about with flexbox?');
  assert.match(text, /justify-content center/);
  assert.equal(called, 0);
});

test('a full question opening with a conjunction is not merged with the previous turn', async () => {
  let called = 0;
  globalThis.fetch = async () => {
    called += 1;
    throw new Error('a standalone question must not be rewritten into a follow-up');
  };

  const prompt = 'So how do I write a cover letter?';
  const response = await signedIn(
    chatRequest({
      messages: [
        { role: 'user', content: 'How do I center a div?' },
        { role: 'assistant', content: 'Use grid.' },
        { role: 'user', content: prompt },
      ],
    }),
    {},
  );
  assert.equal(response.status, 200);
  const meta = events(await response.text()).find((event) => event.meta)?.meta;

  assert.equal(meta.context, null, 'a full question must not inherit the previous topic');
  assert.ok(
    !meta.thinking.steps.some((step) => /follow-up/i.test(step)),
    'the plan must not claim a resolved follow-up',
  );
  if (meta.why) assert.equal(meta.why.query, prompt);
  assert.equal(called, 0);
});

test('a complete imperative request is not merged with the previous turn', async () => {
  let called = 0;
  globalThis.fetch = async () => {
    called += 1;
    throw new Error('a standalone request must not be rewritten into a follow-up');
  };

  const prompt = 'Show me how to center a div';
  const response = await signedIn(
    chatRequest({
      messages: [
        { role: 'user', content: 'How do I center a div?' },
        { role: 'assistant', content: 'Use grid.' },
        { role: 'user', content: prompt },
      ],
    }),
    {},
  );
  assert.equal(response.status, 200);
  const meta = events(await response.text()).find((event) => event.meta)?.meta;

  assert.equal(meta.context, null, 'an imperative request must not inherit the previous topic');
  assert.ok(
    !meta.thinking.steps.some((step) => /follow-up/i.test(step)),
    'the plan must not claim a resolved follow-up',
  );
  if (meta.why) assert.equal(meta.why.query, prompt);
  assert.equal(called, 0);
});

test('a noun-phrase local miss can use cited web research', async () => {
  let seen = null;
  globalThis.fetch = async (url, init) => {
    seen = { url: String(url), init };
    return new Response(
      JSON.stringify({
        answer: 'Reykjavík is the capital of Iceland [1].',
        citations: [
          { index: 1, title: 'Iceland', url: 'https://example.test/iceland' },
        ],
        mode: 'extractive',
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };

  const response = await signedIn(
    chatRequest({ messages: [{ role: 'user', content: 'capital of Iceland' }] }),
    { BROWSER_SERVICE_URL: 'https://sidecar.kiln.test', BROWSER_SERVICE_TOKEN: 'service-token' },
  );
  assert.equal(response.status, 200);
  const streamed = events(await response.text());
  const meta = streamed.find((event) => event.meta)?.meta;
  const text = streamed
    .filter((event) => event.text)
    .map((event) => event.text)
    .join('');

  assert.equal(meta.mode, 'researched');
  assert.equal(meta.via, 'research');
  assert.match(text, /Reykjavík is the capital/);
  assert.equal(seen.url, 'https://sidecar.kiln.test/api/research/answer');
  assert.equal(JSON.parse(seen.init.body).query, 'capital of Iceland');
});

test('a polite research question beginning with a meta phrase can use cited web research', async () => {
  let seen = null;
  globalThis.fetch = async (url, init) => {
    seen = { url: String(url), init };
    return new Response(
      JSON.stringify({
        answer: 'Reykjavík is the capital of Iceland [1].',
        citations: [
          { index: 1, title: 'Iceland', url: 'https://example.test/iceland' },
        ],
        mode: 'extractive',
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };

  const prompt = 'Can you help me find the capital of Iceland?';
  const response = await signedIn(
    chatRequest({ messages: [{ role: 'user', content: prompt }] }),
    { BROWSER_SERVICE_URL: 'https://sidecar.kiln.test', BROWSER_SERVICE_TOKEN: 'service-token' },
  );
  assert.equal(response.status, 200);
  const streamed = events(await response.text());
  const meta = streamed.find((event) => event.meta)?.meta;

  assert.equal(meta.mode, 'researched');
  assert.equal(meta.via, 'research');
  assert.equal(seen.url, 'https://sidecar.kiln.test/api/research/answer');
  assert.equal(JSON.parse(seen.init.body).query, prompt);
});

test('a local miss can use cited web research without a teacher', async () => {
  let seen = null;
  globalThis.fetch = async (url, init) => {
    seen = { url: String(url), init };
    return new Response(
      JSON.stringify({
        answer: 'Reykjavík is the capital of Iceland [1].',
        citations: [
          { index: 1, title: 'Iceland', url: 'https://example.test/iceland' },
        ],
        references: ['Doe, J. (2024). Field study. Journal.'],
        mode: 'extractive',
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };

  const response = await signedIn(
    chatRequest({ messages: [{ role: 'user', content: 'What is the capital of Iceland?' }] }),
    { BROWSER_SERVICE_URL: 'https://sidecar.kiln.test', BROWSER_SERVICE_TOKEN: 'service-token' },
  );
  assert.equal(response.status, 200);
  const streamed = events(await response.text());
  const meta = streamed.find((event) => event.meta)?.meta;
  const text = streamed
    .filter((event) => event.text)
    .map((event) => event.text)
    .join('');

  assert.equal(meta.mode, 'researched');
  assert.equal(meta.via, 'research');
  assert.equal(meta.teacher, null);
  assert.equal(meta.thinking.intent, 'research');
  assert.equal(meta.citations.length, 1);
  assert.deepEqual(meta.references, ['Doe, J. (2024). Field study. Journal.']);
  assert.match(text, /Reykjavík is the capital/);
  assert.equal(seen.url, 'https://sidecar.kiln.test/api/research/answer');
  assert.equal(seen.init.headers.authorization, 'Bearer service-token');
  const payload = JSON.parse(seen.init.body);
  assert.equal(payload.query, 'What is the capital of Iceland?');
  assert.equal(payload.allowTeacher, false, 'automatic chat research must not call a teacher');
});

test('an eligible local miss uses the private CPU fallback before research', async () => {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response(
      JSON.stringify({
        answer: 'Walk your dog early or late, never leave them in a parked car, and keep fresh water available.',
        mode: 'fallback',
        model: 'Qwen3-0.6B local',
        latencyMs: 42,
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };

  const response = await signedIn(
    chatRequest({ messages: [{ role: 'user', content: 'How to protect my dog in summer heat' }] }),
    {
      BROWSER_SERVICE_URL: 'https://sidecar.kiln.test',
      BROWSER_SERVICE_TOKEN: 'service-token',
      FALLBACK_ENABLED: '1',
    },
  );
  assert.equal(response.status, 200);
  const streamed = events(await response.text());
  const meta = streamed.find((event) => event.meta)?.meta;
  const text = streamed
    .filter((event) => event.text)
    .map((event) => event.text)
    .join('');

  assert.equal(calls.length, 1, 'the fallback must replace the research call');
  assert.equal(calls[0].url, 'https://sidecar.kiln.test/api/fallback/answer');
  assert.equal(calls[0].init.headers.authorization, 'Bearer service-token');
  const payload = JSON.parse(calls[0].init.body);
  assert.equal(payload.query, 'How to protect my dog in summer heat');
  assert.equal(payload.evidence.length >= 1, true);
  assert.equal(meta.mode, 'fallback');
  assert.equal(meta.via, 'fallback');
  assert.equal(meta.teacher, null);
  assert.equal(meta.teacherModel, 'local CPU fallback');
  assert.equal(meta.fallback.model, 'Qwen3-0.6B local');
  assert.equal(meta.fallback.latencyMs, 42);
  assert.equal(meta.thinking.intent, 'fallback');
  assert.match(text, /parked car/);
});

test('a fallback refusal falls through to the existing research path', async () => {
  const calls = [];
  globalThis.fetch = async (url) => {
    const target = String(url);
    calls.push(target);
    if (target.endsWith('/api/fallback/answer')) {
      return new Response(
        JSON.stringify({ answer: null, mode: 'insufficient', reason: 'model_declined' }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response(
      JSON.stringify({ answer: 'Walk your dog early or late, never leave them in a parked car, and keep fresh water available [1].', citations: [], mode: 'extractive' }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };

  const response = await signedIn(
    chatRequest({ messages: [{ role: 'user', content: 'How to protect my dog in summer heat' }] }),
    { BROWSER_SERVICE_URL: 'https://sidecar.kiln.test', FALLBACK_ENABLED: '1' },
  );
  assert.equal(response.status, 200);
  const meta = events(await response.text()).find((event) => event.meta)?.meta;

  assert.deepEqual(calls, [
    'https://sidecar.kiln.test/api/fallback/answer',
    'https://sidecar.kiln.test/api/research/answer',
  ]);
  assert.equal(meta.mode, 'researched');
  assert.equal(meta.thinking.intent, 'research');
});

test('a failed fallback falls through to the existing research path', async () => {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const target = String(url);
    calls.push(target);
    if (target.endsWith('/api/fallback/answer')) {
      return new Response(JSON.stringify({ error: 'fallback_unavailable' }), {
        status: 503,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(
      JSON.stringify({
        answer: 'Walk your dog early or late, never leave them in a parked car, and keep fresh water available [1].',
        citations: [{ index: 1, title: 'Dog heat safety', url: 'https://example.test/dog-heat' }],
        mode: 'extractive',
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };

  const response = await signedIn(
    chatRequest({ messages: [{ role: 'user', content: 'How to protect my dog in summer heat' }] }),
    { BROWSER_SERVICE_URL: 'https://sidecar.kiln.test', FALLBACK_ENABLED: '1' },
  );
  assert.equal(response.status, 200);
  const streamed = events(await response.text());
  const meta = streamed.find((event) => event.meta)?.meta;

  assert.deepEqual(calls, [
    'https://sidecar.kiln.test/api/fallback/answer',
    'https://sidecar.kiln.test/api/research/answer',
  ]);
  assert.equal(meta.mode, 'researched');
  assert.equal(meta.thinking.intent, 'research');
});

test('the fallback flag off preserves the local-first research path', async () => {
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return new Response(
      JSON.stringify({ answer: 'Walk your dog early or late, never leave them in a parked car, and keep fresh water available [1].', citations: [], mode: 'extractive' }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };

  const response = await signedIn(
    chatRequest({ messages: [{ role: 'user', content: 'How to protect my dog in summer heat' }] }),
    { BROWSER_SERVICE_URL: 'https://sidecar.kiln.test', FALLBACK_ENABLED: '0' },
  );
  assert.equal(response.status, 200);
  const meta = events(await response.text()).find((event) => event.meta)?.meta;
  assert.deepEqual(calls, ['https://sidecar.kiln.test/api/research/answer']);
  assert.equal(meta.mode, 'researched');
});

test('an out-of-domain near miss is not sent to the fallback', async () => {
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return new Response(
      JSON.stringify({ answer: 'Patch the tube and check the tire for the glass or thorn that caused the flat [1].', citations: [], mode: 'extractive' }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };

  const response = await signedIn(
    chatRequest({ messages: [{ role: 'user', content: 'How do I fix a flat tire on a bicycle?' }] }),
    { BROWSER_SERVICE_URL: 'https://sidecar.kiln.test', FALLBACK_ENABLED: '1' },
  );
  assert.equal(response.status, 200);
  const meta = events(await response.text()).find((event) => event.meta)?.meta;
  assert.deepEqual(calls, ['https://sidecar.kiln.test/api/research/answer']);
  assert.equal(meta.mode, 'researched');
});

test('a failed automatic research call falls back to the local miss', async () => {
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ error: 'research_unavailable' }), {
      status: 503,
      headers: { 'content-type': 'application/json' },
    });

  const response = await signedIn(
    chatRequest({ messages: [{ role: 'user', content: 'What is the capital of Iceland?' }] }),
    { BROWSER_SERVICE_URL: 'https://sidecar.kiln.test' },
  );
  assert.equal(response.status, 200);
  const streamed = events(await response.text());
  const meta = streamed.find((event) => event.meta)?.meta;
  const text = streamed
    .filter((event) => event.text)
    .map((event) => event.text)
    .join('');

  assert.equal(meta.mode, 'unknown');
  assert.match(text, /not been trained/);
  assert.ok(meta.thinking.steps.some((step) => /Tried live research/.test(step)));
});

test('a hung research proxy returns a clear timeout instead of staying pending', async () => {
  globalThis.fetch = (_url, init) =>
    new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(new Error('proxy timeout')), { once: true });
    });

  const response = await signedIn(
    new Request('https://kiln.test/api/research/answer', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'How does a heat pump work?' }),
    }),
    {
      BROWSER_SERVICE_URL: 'https://sidecar.kiln.test',
      RESEARCH_PROXY_TIMEOUT_MS: '10',
    },
  );

  assert.equal(response.status, 504);
  assert.equal((await response.json()).error, 'research_timeout');
});

test('research fails clearly when the private service is not configured', async () => {
  const response = await signedIn(
    new Request('https://kiln.test/api/research/answer', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'What is a heat pump?' }),
    }),
    {},
  );
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, 'research_unavailable');
});

test('two independent questions use two local memories and a visible plan', async () => {
  let called = 0;
  globalThis.fetch = async () => {
    called += 1;
    throw new Error('the combined path must stay local');
  };
  const response = await signedIn(
    chatRequest({
      messages: [
        {
          role: 'user',
          content: 'How do I center a div? How do I disable CSS animations for reduced motion?',
        },
      ],
    }),
    {},
  );
  assert.equal(response.status, 200);
  const streamed = events(await response.text());
  const meta = streamed.find((event) => event.meta)?.meta;
  const text = streamed
    .filter((event) => event.text)
    .map((event) => event.text)
    .join('');

  assert.equal(meta.mode, 'combined');
  assert.equal(meta.thinking.intent, 'combined');
  assert.equal(meta.thinking.parts, 2);
  assert.match(text, /place-items/);
  assert.match(text, /prefers-reduced-motion/);
  assert.equal(called, 0);
});

test('a multi-part turn keeps its grounded part and names the missing one', async () => {
  const response = await signedIn(
    chatRequest({
      messages: [
        {
          role: 'user',
          content:
            'How do I test a model before shipping it, and what is the airspeed velocity of an unladen swallow?',
        },
      ],
    }),
    {},
  );
  assert.equal(response.status, 200);
  const streamed = events(await response.text());
  const meta = streamed.find((event) => event.meta)?.meta;
  const text = streamed
    .filter((event) => event.text)
    .map((event) => event.text)
    .join('');

  assert.equal(meta.mode, 'combined');
  assert.equal(meta.partial, true);
  assert.deepEqual(meta.missingParts, [2]);
  assert.match(text, /held-out|test before/);
  assert.match(text, /could not find a grounded local answer/);
  assert.match(meta.thinking.steps.join(' '), /Named part 2/);
});

test('status reports the local model and its page templates', async () => {
  const response = await signedIn(new Request('https://kiln.test/api/status'), {});
  const status = await response.json();
  assert.equal(status.local, true);
  assert.equal(status.configured, true);
  assert.ok(status.templates > 0);
  assert.ok(status.model.name);
  assert.equal(status.model.name, 'Kiln-1');
  assert.equal('personality' in status, false, 'the trained voice is not public metadata');
  assert.equal('teachers' in status.model, false, 'teacher provenance is owner-only');
  assert.ok(status.model.pairs > 0, 'aggregate corpus size stays public');

  const owned = await (
    await signedIn(new Request('http://127.0.0.1:8787/api/status'), LOCAL_OWNER)
  ).json();
  assert.equal(typeof owned.personality, 'object');
  assert.ok(owned.personality && Object.keys(owned.personality).length > 0);
  assert.ok(owned.model.teachers && Object.keys(owned.model.teachers).length > 0);
});

test('chat metadata does not broadcast the corpus provenance', async () => {
  const response = await signedIn(
    chatRequest({ messages: [{ role: 'user', content: 'How do I center a div?' }] }),
    {},
  );
  const meta = events(await response.text()).find((event) => event.meta)?.meta;
  assert.equal('teachers' in meta, false);
  assert.equal(meta.name, 'Kiln-1', 'the model name stays in the reply metadata');
});

test('chat metadata carries the winning and runner-up memories', async () => {
  const response = await signedIn(
    chatRequest({ messages: [{ role: 'user', content: 'How do I center a div?' }] }),
    {},
  );
  assert.equal(response.status, 200);
  const meta = events(await response.text()).find((event) => event.meta)?.meta;

  assert.equal(meta.mode, 'recalled');
  assert.equal(meta.why.winner.prompt, 'How do I center a div?');
  assert.ok(meta.why.runnerUp, 'the inspector needs a runner-up memory');
  assert.notEqual(meta.why.runnerUp.prompt, meta.why.winner.prompt);
  assert.equal(typeof meta.why.winner.answer, 'string');
  assert.equal(typeof meta.why.winner.coverage, 'number');
  assert.equal(meta.why.closest, null);
});

test('an unknown answer explains the closest memory instead of a winner', async () => {
  const response = await signedIn(
    chatRequest({ messages: [{ role: 'user', content: 'What are the side effects of ibuprofen?' }] }),
    {},
  );
  assert.equal(response.status, 200);
  const meta = events(await response.text()).find((event) => event.meta)?.meta;

  assert.equal(meta.mode, 'unknown');
  assert.equal(meta.why.winner, null);
  assert.ok(meta.why.closest?.prompt, 'the miss should still show its nearest memory');
});

test('the trained corpus is closed to anonymous visitors', async () => {
  for (const path of ['/api/knowledge', '/api/memories?q=center%20div']) {
    const response = await anonymousFetch(new Request(`https://kiln.test${path}`), {});
    assert.equal(response.status, 403, `${path} must not serve the corpus`);
    const data = await response.json();
    assert.equal(data.error, 'forbidden');
    assert.equal(data.memories, undefined);
    assert.equal(data.knowledge, undefined);
  }
});

test('the opt-in local owner can still read the corpus', async () => {
  const knowledge = await signedIn(
    new Request('http://127.0.0.1:8787/api/knowledge'),
    LOCAL_OWNER,
  );
  assert.equal(knowledge.status, 200);
  const memories = await signedIn(
    new Request('http://127.0.0.1:8787/api/memories?q=center%20div'),
    LOCAL_OWNER,
  );
  assert.equal(memories.status, 200);
});

test('an anonymous visitor cannot train through the persona field', async () => {
  const response = await anonymousFetch(
    chatRequest({
      persona: { examples: [{ user: 'hello', assistant: 'Custom hello — what are you building?' }] },
      messages: [{ role: 'user', content: 'hello' }],
    }),
    {},
  );
  assert.equal(response.status, 401);
  assert.equal((await response.json()).error, 'sign_in_required');
});

test('a deployment with sign-in configured refuses anonymous chat', async () => {
  const configured = {
    GOOGLE_CLIENT_ID: 'test-client.apps.googleusercontent.com',
    GOOGLE_CLIENT_SECRET: 'test-client-secret',
    AUTH_SECRET: 'test-auth-secret-0123456789',
  };
  const response = await anonymousFetch(
    new Request('https://kiln.test/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'hello' }] }),
    }),
    configured,
  );
  assert.equal(response.status, 401);
  assert.equal((await response.json()).error, 'sign_in_required');
});

test('chat refuses a cross-site origin', async () => {
  const body = JSON.stringify({ messages: [{ role: 'user', content: 'hello' }] });
  const request = (origin) =>
    new Request('https://kiln.test/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin },
      body,
    });

  const foreign = await signedIn(request('https://evil.test'), {});
  assert.equal(foreign.status, 403);

  const same = await signedIn(request('https://kiln.test'), {});
  assert.equal(same.status, 200);
});

test('every state-changing API route refuses a foreign origin', async () => {
  for (const path of ['/api/fix', '/api/research/answer', '/api/auth/logout', '/api/chat']) {
    const response = await signedIn(
      new Request(`https://kiln.test${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'https://evil.test' },
        body: '{}',
      }),
      {},
    );
    assert.equal(response.status, 403, path);
  }

  const same = await signedIn(
    new Request('https://kiln.test/api/fix', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://kiln.test' },
      body: '{}',
    }),
    {},
  );
  assert.notEqual(same.status, 403, 'a same-origin mutation reaches its handler');

  const safe = await signedIn(
    new Request('https://kiln.test/api/status', { headers: { origin: 'https://evil.test' } }),
    {},
  );
  assert.equal(safe.status, 200, 'safe methods are exempt');
});

test('the owner of this machine may still chat once sign-in is configured', async () => {
  const configured = {
    GOOGLE_CLIENT_ID: 'test-client.apps.googleusercontent.com',
    GOOGLE_CLIENT_SECRET: 'test-client-secret',
    AUTH_SECRET: 'test-auth-secret-0123456789',
  };
  const response = await signedIn(
    ownerChatRequest({ messages: [{ role: 'user', content: 'hello' }] }),
    { ...configured, KILN_LOCAL_OWNER: '1' },
  );
  assert.equal(response.status, 200);
});

test('auth reports local mode without a session and still refuses remote guests', async () => {
  const remote = await (
    await anonymousFetch(new Request('https://kiln.test/api/auth/me'), {})
  ).json();
  assert.equal(remote.user, null);
  assert.equal(remote.owner, false);

  const local = await (
    await anonymousFetch(new Request('http://127.0.0.1:8787/api/auth/me'), LOCAL_OWNER)
  ).json();
  assert.equal(local.user?.local, true);
  assert.equal(local.owner, true, 'direct loopback opens local mode');

  const localNoOptIn = await (
    await anonymousFetch(new Request('http://127.0.0.1:8787/api/auth/me'), {})
  ).json();
  assert.equal(localNoOptIn.owner, true, 'local mode does not need KILN_LOCAL_OWNER');

  const forwarded = await (
    await anonymousFetch(
      new Request('http://127.0.0.1:8787/api/auth/me', {
        headers: { 'cf-ray': 'edge' },
      }),
      {},
    )
  ).json();
  assert.equal(forwarded.user, null);
  assert.equal(forwarded.owner, false, 'an edge request is not local');

  const signedOwner = await (
    await signedIn(new Request('https://kiln.test/api/auth/me'), {
      KILN_OWNER_EMAILS: 'tester@example.com',
    })
  ).json();
  assert.equal(signedOwner.owner, true, 'a signed-in allowlisted account is the owner');
});

test('a spoofed public Host cannot read the corpus', async () => {
  // Shape 1: a proxy rewrites the Host header but the URL is still public.
  const spoofedHeader = await signedIn(
    new Request('https://kiln.example/api/knowledge', {
      headers: { host: 'localhost' },
    }),
    LOCAL_OWNER,
  );
  assert.equal(spoofedHeader.status, 403);

  // Shape 2: the tunnel forwards the request to 127.0.0.1 and the URL looks
  // local, but Cloudflare's edge headers came along for the hop.
  for (const header of ['cf-ray', 'cf-visitor']) {
    const forwarded = await signedIn(
      new Request('http://127.0.0.1:8787/api/knowledge', { headers: { [header]: 'x' } }),
      LOCAL_OWNER,
    );
    assert.equal(forwarded.status, 403, `${header} must defeat the local door`);
  }
});

test('the memory inspector endpoint searches the trained corpus locally', async () => {
  let called = 0;
  globalThis.fetch = async () => {
    called += 1;
    throw new Error('memory search must stay local');
  };
  const response = await signedIn(
    new Request('http://127.0.0.1:8787/api/memories?q=center%20div'),
    LOCAL_OWNER,
  );
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.ok(data.total > 0);
  const match = data.memories.find((memory) => memory.prompt === 'How do I center a div?');
  assert.ok(match, 'the searched memory is missing');
  assert.match(match.answer, /place-items/);
  assert.equal(match.teacher, 'seed');
  assert.equal(called, 0);
});

test('the marketing site, dashboard and settings are routed around the gated app', async () => {
  const requested = [];
  const env = {
    ASSETS: {
      fetch: async (request) => {
        const path = new URL(request.url).pathname;
        requested.push(path);
        return new Response(`asset:${path}`, { status: 200 });
      },
    },
  };

  const home = await signedIn(new Request('https://kiln.test/'), env);
  assert.equal(await home.text(), 'asset:/landing.html');

  const app = await signedIn(new Request('https://kiln.test/app'), env);
  assert.equal(await app.text(), 'asset:/index.html');

  const dashboard = await signedIn(new Request('https://kiln.test/home'), env);
  assert.equal(await dashboard.text(), 'asset:/home.html');

  const settings = await signedIn(new Request('https://kiln.test/settings'), env);
  assert.equal(await settings.text(), 'asset:/settings.html');

  const memories = await signedIn(new Request('https://kiln.test/memories'), env);
  assert.equal(await memories.text(), 'asset:/memories.html');

  const alias = await signedIn(new Request('https://kiln.test/dashboard'), env);
  assert.equal(await alias.text(), 'asset:/home.html');

  assert.deepEqual(requested, [
    '/landing.html',
    '/index.html',
    '/home.html',
    '/settings.html',
    '/memories.html',
    '/home.html',
  ]);
});

test('signed-out visitors cannot open app pages directly', async () => {
  const env = {
    ASSETS: {
      fetch: async (request) => new Response(`asset:${new URL(request.url).pathname}`, { status: 200 }),
    },
  };

  for (const path of ['/home', '/home.html', '/settings', '/settings.html', '/memories', '/memories.html']) {
    const response = await anonymousFetch(new Request(`https://kiln.test${path}`), env);
    assert.equal(response.status, 302, path);
    assert.equal(response.headers.get('location'), '/app', path);
  }

  const localHome = await anonymousFetch(new Request('http://127.0.0.1:8787/home'), env);
  assert.equal(localHome.status, 200);
  assert.equal(await localHome.text(), 'asset:/home.html');

  const localKnowledge = await anonymousFetch(
    new Request('http://127.0.0.1:8787/api/knowledge'),
    env,
  );
  assert.equal(localKnowledge.status, 200);

  const forwardedHome = await anonymousFetch(
    new Request('http://127.0.0.1:8787/home', { headers: { 'cf-ray': 'edge' } }),
    env,
  );
  assert.equal(forwardedHome.status, 302, 'forwarded requests still need a session');

  const app = await anonymousFetch(new Request('https://kiln.test/app'), env);
  assert.equal(await app.text(), 'asset:/index.html');

  const landing = await anonymousFetch(new Request('https://kiln.test/'), env);
  assert.equal(await landing.text(), 'asset:/landing.html');
});
