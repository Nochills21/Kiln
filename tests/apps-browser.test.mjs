import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

import { createApps } from '../worker/apps.js';

/**
 * Exercise every generated app inside the same opaque sandbox the preview
 * uses. These are not markup assertions: each control is clicked, typed or
 * ticked, and the resulting DOM is checked.
 */

const SANDBOX = 'allow-scripts allow-forms allow-modals allow-popups';
const LAUNCH_ARGS = [
  '--disable-dev-shm-usage',
  '--no-first-run',
  '--disable-background-networking',
  // Recent Chrome and Edge builds abort with `Check failed: has_site_` when a
  // sandboxed srcdoc frame is created in headless mode. The frame keeps its
  // sandbox without site isolation, which is what these checks exercise.
  '--disable-site-isolation-trials',
];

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
      `No browser is available for the generated-app checks. Set KILN_BROWSER_CHANNEL or install Chromium. ${attempts.join(' | ')}`,
    );
  }
}

let browser;
let context;
test.before(async () => {
  browser = await launchBrowser();
  context = await browser.newContext({ viewport: { width: 1100, height: 900 } });
});
test.after(async () => {
  await context?.close();
  await browser?.close();
});

async function withApp(brief, run) {
  const app = createApps().match(brief);
  assert.ok(app, `app builder refused: ${brief}`);

  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console: ${message.text()}`);
  });

  await page.setContent(
    `<!doctype html><html><body style="margin:0"><iframe id="preview" sandbox="${SANDBOX}" style="width:100%;height:900px;border:0"></iframe></body></html>`,
  );
  await page.evaluate((html) => {
    document.getElementById('preview').srcdoc = html;
  }, app.html);

  const view = page.frameLocator('#preview');
  const frame = {
    locator: (...args) => view.locator(...args),
    getByRole: (...args) => view.getByRole(...args),
    fill: (selector, value) => view.locator(selector).fill(value),
    click: (selector) => view.locator(selector).click(),
  };
  await frame.locator('h1').waitFor({ timeout: 10_000 });

  try {
    await run({ page, frame });
    assert.deepEqual(errors, [], 'browser errors');
  } finally {
    await page.close();
  }
}

test('every generated app works in a sandboxed browser DOM', async (t) => {
  await t.test('task list adds, completes, filters and deletes', () =>
    withApp('Build a task app called TaskNest with add, complete and delete.', async ({ frame }) => {
      assert.equal(await frame.locator('#list .item').count(), 0);
      assert.equal(await frame.locator('#empty').isVisible(), true);

      await frame.fill('#task', 'Buy milk');
      await frame.click('#add-form button[type="submit"]');
      await frame.fill('#task', 'Write tests');
      await frame.click('#add-form button[type="submit"]');
      assert.equal(await frame.locator('#list .item').count(), 2);
      assert.equal(await frame.locator('#count').textContent(), '2 open / 2 total');

      await frame.locator('#list .item', { hasText: 'Buy milk' }).locator('input[type="checkbox"]').check();
      assert.match(await frame.locator('#list .item', { hasText: 'Buy milk' }).getAttribute('class'), /is-done/);
      assert.equal(await frame.locator('#count').textContent(), '1 open / 2 total');

      await frame.click('[data-filter="open"]');
      assert.equal(await frame.locator('#list .item').count(), 1);
      assert.equal(await frame.locator('#list .item .text').textContent(), 'Write tests');

      await frame.click('[data-filter="done"]');
      assert.equal(await frame.locator('#list .item').count(), 1);
      assert.equal(await frame.locator('#list .item .text').textContent(), 'Buy milk');

      await frame.click('[data-filter="all"]');
      await frame.getByRole('button', { name: 'Delete Write tests' }).click();
      assert.equal(await frame.locator('#count').textContent(), '0 open / 1 total');
      await frame.getByRole('button', { name: 'Delete Buy milk' }).click();
      assert.equal(await frame.locator('#list .item').count(), 0);
      assert.equal(await frame.locator('#empty').isVisible(), true);
    }));

  await t.test('notes reads back long single-line text and deletes notes', () =>
    withApp('Make a notes app called Quicknote.', async ({ frame }) => {
      // Regression: a long single-line note used to be truncated at 60 chars
      // with no body, so the rest of the note could not be read.
      const longNote =
        'This is a long single-line note that should still be fully readable after it is saved.';
      await frame.fill('#note', 'First note');
      await frame.click('#add-form button[type="submit"]');
      await frame.fill('#note', longNote);
      await frame.click('#add-form button[type="submit"]');
      await frame.fill('#note', 'Heading\nBody text');
      await frame.click('#add-form button[type="submit"]');

      assert.equal(await frame.locator('#list .item').count(), 3);
      const longItem = frame.locator('#list .item').nth(1);
      assert.equal(await longItem.locator('strong').textContent(), longNote.slice(0, 60));
      assert.equal(await longItem.locator('p').textContent(), longNote);
      assert.equal(await frame.locator('#list .item').nth(2).locator('p').textContent(), 'Heading\nBody text');
      assert.equal(await frame.locator('#empty').isVisible(), false);

      while (await frame.locator('#list .item').count()) {
        await frame.locator('#list .item button').first().click();
      }
      assert.equal(await frame.locator('#empty').isVisible(), true);
    }));

  await t.test('calculator keypad and keyboard do arithmetic', () =>
    withApp('Create a calculator.', async ({ page, frame }) => {
      const keys = async (...values) => {
        for (const value of values) await frame.locator(`[data-key="${value}"]`).click();
      };

      await keys('7', '+', '8', '=');
      assert.equal(await frame.locator('#display').textContent(), '15');
      await keys('clear', '9', '*', '6', '=');
      assert.equal(await frame.locator('#display').textContent(), '54');
      await keys('clear', '8', '/', '4', '=');
      assert.equal(await frame.locator('#display').textContent(), '2');
      await keys('clear', '5', '-', '3', '=');
      assert.equal(await frame.locator('#display').textContent(), '2');
      await keys('clear', '1', '.', '5', '+', '2', '.', '2', '5', '=');
      assert.equal(await frame.locator('#display').textContent(), '3.75');
      await keys('clear', '1', '2', '3', 'back');
      assert.equal(await frame.locator('#display').textContent(), '12');
      await keys('clear', '1', '/', '0', '=');
      assert.equal(await frame.locator('#display').textContent(), 'Error');

      await keys('clear');
      await page.keyboard.press('4');
      await page.keyboard.press('+');
      await page.keyboard.press('2');
      await page.keyboard.press('Enter');
      assert.equal(await frame.locator('#display').textContent(), '6');
    }));

  await t.test('timer starts, ticks, pauses and resets', () =>
    withApp('Build a pomodoro timer called Deep Work.', async ({ page, frame }) => {
      assert.equal(await frame.locator('#clock').textContent(), '05:00');
      await frame.fill('#minutes', '2');
      await frame.locator('#minutes').dispatchEvent('change');
      assert.equal(await frame.locator('#clock').textContent(), '02:00');

      await frame.click('#start');
      assert.equal(await frame.locator('#status').textContent(), 'Counting down.');
      assert.equal(await frame.locator('#start').textContent(), 'Pause');
      await page.waitForTimeout(1200);
      assert.match(await frame.locator('#clock').textContent(), /^01:5[0-9]$/);

      await frame.click('#start');
      assert.equal(await frame.locator('#status').textContent(), 'Paused.');
      assert.equal(await frame.locator('#start').textContent(), 'Start');
      const paused = await frame.locator('#clock').textContent();
      await page.waitForTimeout(1100);
      assert.equal(await frame.locator('#clock').textContent(), paused);

      await frame.click('#reset');
      assert.equal(await frame.locator('#status').textContent(), 'Ready when you are.');
      assert.equal(await frame.locator('#clock').textContent(), '02:00');
    }));

  await t.test('expense tracker totals and removes entries', () =>
    withApp('Build an expense tracker called Ledger.', async ({ frame }) => {
      const add = async (what, amount) => {
        await frame.fill('#what', what);
        await frame.fill('#amount', String(amount));
        await frame.click('#add-form button[type="submit"]');
      };

      assert.equal(await frame.locator('#total').textContent(), 'Total 0.00');
      await add('Coffee', '3.50');
      await add('Bagel', '2.25');
      assert.equal(await frame.locator('#list .item').count(), 2);
      assert.equal(await frame.locator('#total').textContent(), 'Total 5.75');

      await frame.getByRole('button', { name: 'Delete Coffee' }).click();
      assert.equal(await frame.locator('#total').textContent(), 'Total 2.25');
      await add('Lunch', '10');
      assert.equal(await frame.locator('#total').textContent(), 'Total 12.25');
      await frame.getByRole('button', { name: 'Delete Bagel' }).click();
      await frame.getByRole('button', { name: 'Delete Lunch' }).click();
      assert.equal(await frame.locator('#empty').isVisible(), true);
      assert.equal(await frame.locator('#total').textContent(), 'Total 0.00');
    }));

  await t.test('habit tracker toggles days and updates its count', () =>
    withApp('Make a habit tracker called Streaks.', async ({ frame }) => {
      await frame.fill('#habit', 'Walk');
      await frame.click('#add-form button[type="submit"]');
      const item = frame.locator('#list .item', { hasText: 'Walk' });
      assert.equal(await item.locator('button[aria-pressed]').count(), 7);
      assert.equal(await item.locator('.count').textContent(), '0/7');

      await item.locator('button[aria-pressed]').nth(0).click();
      assert.equal(await item.locator('.count').textContent(), '1/7');
      assert.equal(await item.locator('button[aria-pressed]').nth(0).getAttribute('aria-pressed'), 'true');
      await item.locator('button[aria-pressed]').nth(2).click();
      assert.equal(await item.locator('.count').textContent(), '2/7');
      await item.locator('button[aria-pressed]').nth(0).click();
      assert.equal(await item.locator('.count').textContent(), '1/7');

      await frame.getByRole('button', { name: 'Delete Walk' }).click();
      assert.equal(await frame.locator('#list .item').count(), 0);
      assert.equal(await frame.locator('#empty').isVisible(), true);
    }));

  await t.test('generic inventory app adds, totals and deletes records', () =>
    withApp('Build an inventory tracker with item, quantity and price.', async ({ frame }) => {
      const add = async (item, quantity, price) => {
        await frame.fill('#entry-0', item);
        await frame.fill('#entry-1', String(quantity));
        await frame.fill('#entry-2', String(price));
        await frame.click('#entry-form button[type="submit"]');
      };

      assert.equal(await frame.locator('#list .item').count(), 0);
      await add('Mug', '4', '12.50');
      await add('Bowl', '1', '8');
      assert.equal(await frame.locator('#list .item').count(), 2);
      assert.match(await frame.locator('#summary').textContent(), /2 entries/);
      assert.match(await frame.locator('#summary').textContent(), /Quantity 5/);
      assert.match(await frame.locator('#summary').textContent(), /Price 20\.50/);
      assert.match(await frame.locator('#list .item').first().textContent(), /Mug/);
      assert.match(await frame.locator('#list .item').first().textContent(), /12\.50/);

      await frame.locator('#list .item button').first().click();
      assert.equal(await frame.locator('#list .item').count(), 1);
      assert.match(await frame.locator('#summary').textContent(), /1 entry/);
      assert.match(await frame.locator('#summary').textContent(), /Quantity 1/);
      await frame.locator('#list .item button').first().click();
      assert.equal(await frame.locator('#list .item').count(), 0);
      assert.equal(await frame.locator('#empty').isVisible(), true);
    }));

  await t.test('chat sends a message and keeps it per conversation', () =>
    withApp('Build a chat UI.', async ({ frame }) => {
      assert.equal(await frame.locator('#thread-title').textContent(), 'Maya Chen');
      assert.equal(await frame.locator('#thread .bubble').count(), 2);
      assert.match(await frame.locator('#thread .bubble').first().textContent(), /before three/);

      await frame.fill('#compose', 'Deck is on its way.');
      await frame.click('#compose-form button[type="submit"]');

      assert.equal(await frame.locator('#thread .bubble').count(), 3);
      const sent = frame.locator('#thread .bubble').last();
      assert.equal(await sent.getAttribute('data-from'), 'me');
      assert.match(await sent.textContent(), /Deck is on its way\./);
      assert.equal(await frame.locator('#compose').inputValue(), '');
      assert.match(await frame.locator('#preview-maya').textContent(), /You: Deck is on its way\./);

      // Enter sends too, and an empty message is not sent at all.
      await frame.fill('#compose', 'Two minutes.');
      await frame.locator('#compose').press('Enter');
      assert.equal(await frame.locator('#thread .bubble').count(), 4);
      await frame.click('#compose-form button[type="submit"]');
      assert.equal(await frame.locator('#thread .bubble').count(), 4);

      await frame.click('[data-thread="rafael"]');
      assert.equal(await frame.locator('#thread-title').textContent(), 'Rafael Ortiz');
      assert.equal(await frame.locator('#thread .bubble').count(), 2);
      assert.equal(await frame.locator('[data-thread="rafael"]').getAttribute('aria-pressed'), 'true');
      assert.equal(await frame.locator('[data-thread="maya"]').getAttribute('aria-pressed'), 'false');

      await frame.click('[data-thread="maya"]');
      assert.equal(await frame.locator('#thread .bubble').count(), 4);
      assert.match(await frame.locator('#thread').textContent(), /Deck is on its way\./);
    }));
});
