import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

import templatesPayload from '../worker/templates-data.js';
import { createTemplates } from '../worker/templates.js';

/**
 * The composed landing page is checked in a browser for the one thing markup
 * cannot prove: what a visitor sees after pressing Send. A dead form that
 * posts to the page URL is worse than no form, so the click is made for real.
 */

const pages = createTemplates(templatesPayload);

const SANDBOX = 'allow-scripts allow-forms allow-modals allow-popups';
const LAUNCH_ARGS = [
  '--disable-dev-shm-usage',
  '--no-first-run',
  '--disable-background-networking',
  // Recent Chrome and Edge builds abort with `Check failed: has_site_` when a
  // sandboxed srcdoc frame is created in headless mode.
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
      `No browser is available for the page checks. Set KILN_BROWSER_CHANNEL or install Chromium. ${attempts.join(' | ')}`,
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

async function withPage(brief, run) {
  const page = pages.match(brief);
  assert.ok(page, `page builder refused: ${brief}`);

  const tab = await context.newPage();
  const errors = [];
  tab.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  tab.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console: ${message.text()}`);
  });

  await tab.setContent(
    `<!doctype html><html><body style="margin:0"><iframe id="preview" sandbox="${SANDBOX}" style="width:100%;height:900px;border:0"></iframe></body></html>`,
  );
  await tab.evaluate((html) => {
    document.getElementById('preview').srcdoc = html;
  }, page.html);

  const view = tab.frameLocator('#preview');
  await view.locator('h1').waitFor({ timeout: 10_000 });

  const frame = {
    locator: (...args) => view.locator(...args),
    getByRole: (...args) => view.getByRole(...args),
    fill: (selector, value) => view.locator(selector).fill(value),
    click: (selector) => view.locator(selector).click(),
  };

  try {
    await run({ tab, frame, page });
    assert.deepEqual(errors, [], 'browser errors');
  } finally {
    await tab.close();
  }
}

test('the contact form confirms and explains instead of posting to the page', async (t) => {
  await t.test('a valid message shows the wiring notice and nothing is sent', () =>
    withPage('Build a website for a florist called Wild Stem.', async ({ tab, frame }) => {
      assert.equal(await frame.locator('#contact-status').isVisible(), false, 'the notice starts hidden');

      await frame.fill('#contact-name', 'Sam Okafor');
      await frame.fill('#contact-email', 'sam@example.com');
      await frame.fill('#contact-message', 'Do you deliver on Saturdays?');

      await frame.click('#contact-form button[type="submit"]');

      const status = frame.locator('#contact-status');
      assert.equal(await status.isVisible(), true, 'the visitor needs an answer after pressing Send');
      assert.match(await status.textContent(), /not connected to an inbox/i);
      assert.match(await status.textContent(), /nothing was sent/i);

      const button = frame.locator('#contact-form button[type="submit"]');
      assert.equal(await button.isDisabled(), true, 'a second press must not repeat a failed send');
      assert.equal(await button.textContent(), 'Not connected yet');

      // The typed message is still there to copy, and the page did not navigate
      // to the 405 that a native form post produces.
      assert.equal(await frame.locator('#contact-message').inputValue(), 'Do you deliver on Saturdays?');
      assert.equal(await frame.locator('#contact-form').count(), 1);
      assert.equal(new URL(tab.url()).protocol, 'about:', 'the page navigated instead of confirming');
    }));

  await t.test('an empty form is still held back by validation', () =>
    withPage('Build a website for a bakery called Crumb and Crust.', async ({ frame }) => {
      await frame.click('#contact-form button[type="submit"]');
      assert.equal(await frame.locator('#contact-status').isVisible(), false);
      assert.equal(
        await frame.locator('#contact-form button[type="submit"]').isDisabled(),
        false,
        'an invalid attempt should leave the button usable',
      );
      assert.equal(await frame.locator('#contact-name').evaluate((node) => node.validationMessage.length > 0), true);
    }));

  await t.test('the features call to action reaches the contact form', () =>
    withPage('Build me a website.', async ({ frame }) => {
      assert.equal(await frame.locator('#contact-form').isVisible(), true);
      await frame.getByRole('button', { name: 'Start a conversation' }).click();
      // The page is still here rather than navigated away, and the form is the
      // thing the button was for.
      assert.equal(await frame.locator('#contact-form').count(), 1);
      assert.equal(
        await frame.locator('#contact-name').evaluate((node) => document.activeElement === node),
        true,
        'the button should land the caret in the first field',
      );
    }));
});
