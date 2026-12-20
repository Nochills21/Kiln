import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { once } from 'node:events';
import { chromium } from 'playwright';
import { LEGACY_CLEARED_KEY, LEGACY_STORAGE_KEY, accountStorageKey } from '../public/account-storage.js';

/**
 * These are real-page checks, not markup snapshots: the Memory page and studio
 * run in Chromium against the actual public modules, with a small API stub.
 * The fixture is the same account-scoped shape the studio writes.
 */

const PUBLIC_DIR = path.join(import.meta.dirname, '..', 'public');
const MEMORY_KEY = 'kiln.memory.v1:acct:alice-sub';
const USER = {
  sub: 'alice-sub',
  name: 'Alice Maker',
  email: 'alice@example.com',
  picture: '',
};
const ALICE_KEY = accountStorageKey(USER);
const BOB_KEY = accountStorageKey({ sub: 'bob-sub' });
const GUEST_KEY = accountStorageKey(null);
const BASE_TIME = Date.UTC(2026, 10, 21, 12, 0, 0);

const FACT = {
  id: 'fact-deploy',
  kind: 'fact',
  text: 'The deploy target is Fly.io.',
  prompt: 'What is the deploy target?',
  query: '',
  sources: [],
  createdAt: BASE_TIME,
  updatedAt: BASE_TIME,
};

const RESEARCH = {
  id: 'research-node',
  kind: 'research',
  text: 'Node 24 removed the experimental permission flag.',
  prompt: 'What changed in Node 24?',
  query: 'What changed in Node 24?',
  sources: ['https://nodejs.org/en/blog/release/v24.0.0'],
  createdAt: BASE_TIME - 1000,
  updatedAt: BASE_TIME - 1000,
};

const fixture = () => [FACT, RESEARCH];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
};

const LAUNCH_ARGS = ['--disable-dev-shm-usage', '--no-first-run', '--disable-background-networking'];

function firstLine(error) {
  return (error instanceof Error ? error.message : String(error)).split('\n')[0];
}

async function launchBrowser() {
  const attempts = [];
  const channels = [...new Set([process.env.KILN_BROWSER_CHANNEL, 'chrome', 'msedge'].filter(Boolean))];

  for (const channel of channels) {
    try {
      return await chromium.launch({ channel, headless: true, timeout: 20_000, args: LAUNCH_ARGS });
    } catch (error) {
      attempts.push(`${channel}: ${firstLine(error)}`);
    }
  }

  try {
    return await chromium.launch({ headless: true, timeout: 20_000, args: LAUNCH_ARGS });
  } catch (error) {
    attempts.push(`bundled Chromium: ${firstLine(error)}`);
    throw new Error(
      `No browser is available for the Memory page checks. Set KILN_BROWSER_CHANNEL or install Chromium. ${attempts.join(' | ')}`,
    );
  }
}

function sendJson(response, value, status = 200) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  response.end(JSON.stringify(value));
}

function sendEvents(response, events) {
  response.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-store',
  });
  response.end(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''));
}

async function requestBody(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

async function startServer({ user = USER } = {}) {
  const calls = { chat: 0, lastChat: null };
  const server = http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://127.0.0.1');

      if (url.pathname === '/api/auth/me') {
        return sendJson(response, {
          configured: true,
          missing: [],
          user,
          owner: true,
          ownerConfigured: true,
          claimConfigured: false,
        });
      }
      if (url.pathname === '/api/status') {
        return sendJson(response, {
          local: true,
          configured: true,
          semantic: false,
          research: false,
          templates: 1,
          apps: 1,
          model: { name: 'Kiln-1', version: '1.0.0', pairs: 1, vocab: 1, local: true },
        });
      }
      if (url.pathname === '/api/knowledge') {
        return sendJson(response, { teachers: { seed: 1 }, recent: [] });
      }
      if (url.pathname === '/api/learning/me') {
        return sendJson(response, { available: false, optedIn: false });
      }
      if (url.pathname === '/api/audio/status') {
        return sendJson(response, {
          available: false,
          localOnly: true,
          stt: { ok: false },
          tts: { ok: false },
          message: 'Local speech service is not running. Text chat keeps working.',
        });
      }
      if (url.pathname === '/api/memories') {
        return sendJson(response, { total: 0, memories: [] });
      }
      if (url.pathname === '/api/chat') {
        calls.chat += 1;
        calls.lastChat = JSON.parse((await requestBody(request)) || '{}');
        return sendEvents(response, [
          {
            meta: {
              mode: 'recalled',
              score: 1,
              via: null,
              teacher: 'this device',
              teacherModel: '',
              deviceMemory: 1,
              why: null,
              thinking: null,
              citations: [],
              references: [],
            },
          },
          { text: 'The deploy target is Fly.io.' },
          { done: true },
        ]);
      }
      if (url.pathname === '/favicon.ico') {
        response.writeHead(204);
        response.end();
        return;
      }

      const aliases = {
        '/app': '/index.html',
        '/memories': '/memories.html',
        '/settings': '/settings.html',
        '/': '/landing.html',
      };
      const relative = decodeURIComponent(aliases[url.pathname] || url.pathname).replace(/^\/+/, '');
      const file = path.resolve(PUBLIC_DIR, relative);
      if (file !== PUBLIC_DIR && !file.startsWith(`${PUBLIC_DIR}${path.sep}`)) {
        response.writeHead(404);
        response.end('not found');
        return;
      }

      const body = await fs.readFile(file);
      response.writeHead(200, {
        'content-type': MIME[path.extname(file)] || 'application/octet-stream',
        'cache-control': 'no-store',
      });
      response.end(body);
    } catch {
      response.writeHead(404);
      response.end('not found');
    }
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  return {
    origin: `http://127.0.0.1:${address.port}`,
    calls,
    close: async () => {
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

async function openPage(origin, route, memories = fixture(), storage = {}) {
  const context = await browser.newContext({
    acceptDownloads: true,
    viewport: { width: 1280, height: 900 },
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console: ${message.text()}`);
  });
  await page.addInitScript(
    ({ key, records, entries }) => {
      localStorage.setItem(key, JSON.stringify({ version: 1, memories: records }));
      // Account buckets are seeded once so a reload can verify what the page
      // actually kept. Memory fixtures still reset on each navigation.
      if (!sessionStorage.getItem('kiln.test.storage-seeded')) {
        for (const [entryKey, value] of Object.entries(entries)) {
          localStorage.setItem(entryKey, value);
        }
        sessionStorage.setItem('kiln.test.storage-seeded', '1');
      }
    },
    { key: MEMORY_KEY, records: memories, entries: storage },
  );
  await page.goto(`${origin}${route}`, { waitUntil: 'load' });
  return { context, page, errors };
}

function storedBucket(label) {
  const id = `${label}-model`;
  return {
    version: 2,
    account: label,
    models: [{ id, name: `${label} model`, instructions: '', examples: [] }],
    convos: { [id]: { messages: [] } },
    history: [],
    activeId: id,
  };
}

async function waitText(page, selector, value, timeout = 5_000) {
  await page.waitForFunction(
    ({ selector: target, value: expected }) =>
      document.querySelector(target)?.textContent.trim() === expected,
    { selector, value },
    { timeout },
  );
}

async function waitItems(page, count, timeout = 5_000) {
  await page.waitForFunction(
    ({ count: expected }) =>
      document.querySelectorAll('[data-memory-list] .memory-item').length === expected,
    { count },
    { timeout },
  );
}

let browser;

test.before(async () => {
  browser = await launchBrowser();
});

test.after(async () => {
  await browser?.close();
});

test('Memory page adds, searches, forgets, and clears device memory', async () => {
  const server = await startServer();
  const { context, page, errors } = await openPage(server.origin, '/memories');
  try {
    await waitText(page, '[data-memory-stat="total"]', '2');
    assert.equal(await page.locator('[data-memory-list] .memory-item').count(), 2);

    await page.fill('[data-memory-input]', 'The billing service uses PostgreSQL.');
    await page.click('[data-memory-form] button[type="submit"]');
    await waitText(page, '[data-memory-stat="total"]', '3');
    await waitItems(page, 3);
    assert.match(await page.locator('[data-memory-list]').textContent(), /billing service uses PostgreSQL/i);

    await page.fill('[data-memory-search]', 'Node 24');
    await page.waitForFunction(
      () => document.querySelectorAll('[data-memory-list] .memory-item').length === 1,
    );
    assert.match(await page.locator('[data-memory-list] .memory-item').textContent(), /Node 24/);

    await page.fill('[data-memory-search]', 'not-a-real-memory');
    await page.waitForFunction(() =>
      /No memories match that search/.test(
        document.querySelector('[data-memory-list]')?.textContent || '',
      ),
    );

    await page.fill('[data-memory-search]', '');
    await waitItems(page, 3);

    const billing = page.locator('[data-memory-list] .memory-item', {
      hasText: 'billing service',
    });
    await billing.locator('[data-forget-memory]').click();
    await waitText(page, '[data-memory-stat="total"]', '2');
    assert.equal(
      await page.locator('[data-memory-list] .memory-item', { hasText: 'billing service' }).count(),
      0,
    );

    page.on('dialog', (dialog) => dialog.accept());
    await page.click('[data-memory-clear]');
    await waitText(page, '[data-memory-stat="total"]', '0');
    assert.match(await page.locator('[data-memory-list]').textContent(), /Nothing remembered yet/);

    assert.deepEqual(errors, [], 'browser errors');
  } finally {
    await context.close();
    await server.close();
  }
});

test('Settings export includes device memories for the active account', async () => {
  const server = await startServer();
  const { context, page, errors } = await openPage(server.origin, '/settings');
  try {
    // initSettings paints the account and attaches the export listener in the
    // same task after auth resolves. Seeing the account name means the real
    // control is wired, without a timing sleep.
    await page.waitForFunction(
      () => document.querySelector('[data-user-name]')?.textContent.trim() === 'Alice Maker',
    );

    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 5_000 }),
      page.click('[data-export]'),
    ]);
    assert.equal(download.suggestedFilename(), 'kiln-local-data.json');
    const downloadPath = await download.path();
    assert.ok(downloadPath, 'the export should produce a readable download');
    const payload = JSON.parse(await fs.readFile(downloadPath, 'utf8'));

    assert.equal(payload.account, USER.email);
    assert.equal(payload.memory.length, 2);
    assert.ok(
      payload.memory.some((memory) => memory.kind === 'fact' && /Fly\.io/.test(memory.text)),
      'the curated fact is missing from the export',
    );
    assert.ok(
      payload.memory.some(
        (memory) =>
          memory.kind === 'research' &&
          memory.sources.includes('https://nodejs.org/en/blog/release/v24.0.0'),
      ),
      'the research finding and its source are missing from the export',
    );

    assert.deepEqual(errors, [], 'browser errors');
  } finally {
    await context.close();
    await server.close();
  }
});

test('Settings exports and clears only the active account bucket', async () => {
  const server = await startServer();
  const alice = storedBucket('alice');
  const bob = storedBucket('bob');
  const guest = storedBucket('guest');
  const legacy = storedBucket('legacy');
  const { context, page, errors } = await openPage(server.origin, '/settings', fixture(), {
    [ALICE_KEY]: JSON.stringify(alice),
    [BOB_KEY]: JSON.stringify(bob),
    [GUEST_KEY]: JSON.stringify(guest),
    [LEGACY_STORAGE_KEY]: JSON.stringify(legacy),
  });
  try {
    await page.waitForFunction(
      () => document.querySelector('[data-user-name]')?.textContent.trim() === 'Alice Maker',
    );

    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 5_000 }),
      page.click('[data-export]'),
    ]);
    const downloadPath = await download.path();
    assert.ok(downloadPath, 'the export should produce a readable download');
    const payload = JSON.parse(await fs.readFile(downloadPath, 'utf8'));
    assert.equal(payload.account, USER.email);
    assert.equal(payload.data.account, 'alice');
    assert.equal(payload.data.models[0].id, 'alice-model');
    assert.ok(
      !JSON.stringify(payload.data).includes('guest model'),
      'the export must not include the guest bucket',
    );
    assert.ok(
      !JSON.stringify(payload.data).includes('legacy model'),
      'the export must not include the legacy backup',
    );

    page.on('dialog', (dialog) => dialog.accept());
    await page.click('[data-clear]');
    await page.waitForFunction(
      (key) => localStorage.getItem(key) === null,
      ALICE_KEY,
    );
    assert.equal(await page.evaluate((key) => localStorage.getItem(key), BOB_KEY), JSON.stringify(bob));
    assert.equal(await page.evaluate((key) => localStorage.getItem(key), GUEST_KEY), JSON.stringify(guest));
    assert.equal(
      await page.evaluate((key) => localStorage.getItem(key), LEGACY_STORAGE_KEY),
      JSON.stringify(legacy),
    );
    assert.equal(
      await page.evaluate((key) => localStorage.getItem(key), LEGACY_CLEARED_KEY),
      null,
      'clearing an account must not suppress the guest legacy fallback',
    );

    assert.deepEqual(errors, [], 'browser errors');
  } finally {
    await context.close();
    await server.close();
  }
});

test('clearing a guest session does not resurrect legacy kiln.v1 data', async () => {
  const server = await startServer({ user: null });
  const guest = storedBucket('guest');
  const legacy = storedBucket('legacy');
  const { context, page, errors } = await openPage(server.origin, '/settings', fixture(), {
    [GUEST_KEY]: JSON.stringify(guest),
    [LEGACY_STORAGE_KEY]: JSON.stringify(legacy),
  });
  try {
    await page.waitForFunction(
      () => document.querySelector('[data-user-name]')?.textContent.trim() === 'Signed out',
    );

    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 5_000 }),
      page.click('[data-export]'),
    ]);
    const downloadPath = await download.path();
    assert.ok(downloadPath, 'the guest export should produce a readable download');
    const payload = JSON.parse(await fs.readFile(downloadPath, 'utf8'));
    assert.equal(payload.account, 'guest');
    assert.equal(payload.data.account, 'guest');
    assert.equal(payload.data.models[0].id, 'guest-model');

    page.on('dialog', (dialog) => dialog.accept());
    await page.click('[data-clear]');
    await page.waitForFunction((key) => localStorage.getItem(key) === null, GUEST_KEY);
    assert.equal(
      await page.evaluate((key) => localStorage.getItem(key), LEGACY_STORAGE_KEY),
      JSON.stringify(legacy),
      'the legacy backup itself must stay in place',
    );
    assert.equal(await page.evaluate((key) => localStorage.getItem(key), LEGACY_CLEARED_KEY), '1');

    await page.goto(`${server.origin}/app`, { waitUntil: 'load' });
    await page.waitForFunction((key) => localStorage.getItem(key) !== null, GUEST_KEY);
    const afterReload = JSON.parse(
      await page.evaluate((key) => localStorage.getItem(key), GUEST_KEY),
    );
    assert.ok(
      !afterReload.models.some((model) => model.id === 'legacy-model'),
      'the legacy model must not be copied back into the cleared guest bucket',
    );
    assert.ok(
      !JSON.stringify(afterReload).includes('legacy model'),
      'the cleared guest bucket must start fresh instead of restoring the backup',
    );
    assert.equal(
      await page.evaluate((key) => localStorage.getItem(key), LEGACY_STORAGE_KEY),
      JSON.stringify(legacy),
    );

    assert.deepEqual(errors, [], 'browser errors');
  } finally {
    await context.close();
    await server.close();
  }
});

test('studio recalls device memory locally and through the chat route', async () => {
  const server = await startServer();
  const { context, page, errors } = await openPage(server.origin, '/app');
  try {
    await page.waitForFunction(() => !document.body.classList.contains('locked'));
    await waitText(page, '#deviceMemoryCount', '2');

    await page.fill('#input', 'what do you remember?');
    await page.click('#send');
    await page.waitForFunction(() =>
      (document.querySelector('#transcript')?.textContent || '').includes('Fly.io'),
    );

    const transcript = await page.locator('#transcript').textContent();
    assert.match(transcript, /The deploy target is Fly\.io/);
    assert.match(transcript, /Node 24/);
    assert.equal(server.calls.chat, 0, 'the memory summary must stay local');

    const before = await page.locator('.msg-assistant').count();
    await page.fill('#input', 'What is the deploy target?');
    await page.click('#send');
    // Wait for the answer itself, not just a new bubble: the reply is appended
    // before the streamed text lands, which made this assertion flaky.
    await page.waitForFunction(
      (count) => {
        const bubbles = document.querySelectorAll('.msg-assistant');
        const last = bubbles[bubbles.length - 1];
        return bubbles.length === count + 1 && /Fly\.io/.test(last?.textContent || '');
      },
      before,
    );

    const recalled = await page.locator('.msg-assistant').last().textContent();
    assert.match(recalled, /The deploy target is Fly\.io/);
    assert.match(await page.locator('.msg-model').last().textContent(), /device memory/);
    assert.equal(server.calls.chat, 1, 'a memory question should use the chat route');
    assert.ok(Array.isArray(server.calls.lastChat?.deviceMemory));
    assert.ok(
      server.calls.lastChat.deviceMemory.some(
        (memory) => memory.kind === 'fact' && /Fly\.io/.test(memory.answer),
      ),
      'the studio must send the curated fact to the chat route',
    );

    assert.deepEqual(errors, [], 'browser errors');
  } finally {
    await context.close();
    await server.close();
  }
});

test('Studio reports web research off when the deployment has no research service', async () => {
  const server = await startServer();
  const { context, page, errors } = await openPage(server.origin, '/app');
  try {
    await page.waitForFunction(
      () => document.querySelector('#researchBtn')?.getAttribute('aria-disabled') === 'true',
    );
    const button = page.locator('#researchBtn');
    assert.equal(await button.getAttribute('aria-pressed'), 'false');
    assert.match(await button.getAttribute('title'), /not available on this deployment/);
    assert.match(
      await page.locator('#composerNote').textContent(),
      /Web research is not available on this deployment/,
    );

    // The control stays focusable so the reason is reachable, and pressing it
    // explains itself instead of turning on a feature that would 503. aria-disabled
    // keeps it in the tab order, so the click is forced past Playwright's check.
    await button.click({ force: true });
    await page.waitForFunction(() =>
      document.querySelector('#toast')?.classList.contains('is-shown'),
    );
    assert.match(await page.locator('#toast').textContent(), /not available on this deployment/);
    assert.equal(await button.getAttribute('aria-pressed'), 'false', 'the toggle must stay off');

    assert.deepEqual(errors, [], 'browser errors');
  } finally {
    await context.close();
    await server.close();
  }
});
