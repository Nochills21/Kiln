#!/usr/bin/env node
/**
 * v0.0.3 real-browser verification against the local Kiln Worker dev server.
 *
 * Run:
 *   npm run dev -- --port 8788 --ip 127.0.0.1      (terminal 1)
 *   npm run runtime:serve / llama-server on 18080    (terminal 2, for full phase)
 *   node scripts/verify-v0.0.3-browser.mjs
 *
 * Phases:
 *   - Offline phase always runs: local mode, first-run setup card, error banner
 *     when no runtime is reachable.
 *   - Full phase runs when /api/status reports the runtime reachable: real chat,
 *     multi-turn context, regenerate, edit/resend, modes, stop, new chat,
 *     history rename/delete, deterministic website build and revision,
 *     persistence after reload, and screenshots.
 *
 * Results are written to docs/evidence/v0.0.3/browser-report.json. Exit code 1
 * when a recorded check fails.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.KILN_APP_URL || 'http://127.0.0.1:8788';
const EVIDENCE = path.resolve(ROOT, process.env.KILN_EVIDENCE_DIR || 'docs/evidence/v0.0.3');
const CHAT_TIMEOUT = Number(process.env.KILN_BROWSER_CHAT_TIMEOUT_MS || 600000);

const LAUNCH_ARGS = [
  '--disable-dev-shm-usage',
  '--no-first-run',
  '--disable-background-networking',
  '--disable-site-isolation-trials',
];

async function launchBrowser() {
  const attempts = [];
  for (const channel of [...new Set([process.env.KILN_BROWSER_CHANNEL, 'chrome', 'msedge'].filter(Boolean))]) {
    try {
      return await chromium.launch({ channel, headless: true, timeout: 30_000, args: LAUNCH_ARGS });
    } catch (error) {
      attempts.push(`${channel}: ${String(error?.message || error).split('\n')[0]}`);
    }
  }
  try {
    return await chromium.launch({ headless: true, timeout: 30_000, args: LAUNCH_ARGS });
  } catch (error) {
    attempts.push(`bundled: ${String(error?.message || error).split('\n')[0]}`);
    throw new Error(`No browser available. ${attempts.join(' | ')}`);
  }
}

const report = {
  schema: 'kiln.v0.0.3-browser-report.v1',
  startedAt: new Date().toISOString(),
  baseUrl: BASE,
  phase: 'offline',
  status: null,
  checks: [],
  replies: {},
  screenshots: [],
  consoleErrors: [],
  consoleWarnings: [],
  failedRequests: [],
  notes: [],
};

function check(name, ok, detail = '') {
  report.checks.push({ name, ok: Boolean(ok), detail: String(detail).slice(0, 2000) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${String(detail).slice(0, 200)}` : ''}`);
}

async function main() {
  await fsp.mkdir(EVIDENCE, { recursive: true });
  const status = await fetch(`${BASE}/api/status`).then((r) => r.json());
  report.status = status;
  const runtimeUp = Boolean(status?.runtime?.ok);
  report.phase = runtimeUp ? 'full' : 'offline';
  console.log(`runtime reachable: ${runtimeUp} (${status?.runtime?.baseUrl || 'n/a'})`);

  const browser = await launchBrowser();
  const context = await browser.newContext({
    viewport: { width: 1440, height: 950 },
    permissions: ['microphone'],
  });
  const page = await context.newPage();
  let expectModelUnavailable = false;
  page.on('pageerror', (error) => report.consoleErrors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') {
      const text = message.text();
      if (expectModelUnavailable && /Failed to load resource.*503/.test(text)) {
        report.notes.push(`Expected 503 console line while the runtime was stopped: ${text}`);
        return;
      }
      report.consoleErrors.push(`console: ${text}`);
    } else if (message.type() === 'warning') report.consoleWarnings.push(message.text());
  });
  page.on('requestfailed', (request) => {
    const failure = request.failure()?.errorText || '';
    // A user stop or a page reload cancels in-flight requests by design.
    if (/ERR_ABORTED/.test(failure)) {
      report.notes.push(`Aborted request (navigation/stop): ${request.method()} ${request.url()}`);
      return;
    }
    report.failedRequests.push(`${request.method()} ${request.url()} (${failure})`);
  });

  async function shot(name) {
    const file = path.join(EVIDENCE, `${name}.png`);
    await page.screenshot({ path: file, fullPage: false });
    report.screenshots.push(path.relative(ROOT, file).replace(/\\/g, '/'));
  }

  async function assistantReplies() {
    return page.locator('.msg-assistant').evaluateAll((nodes) => nodes.map((node) => ({
      text: (node.querySelector('.prose')?.innerText || '').trim(),
      pending: Boolean(node.querySelector('.caret')),
      canRegenerate: Boolean(node.querySelector('[data-regenerate]')),
    })));
  }

  async function waitForReply(previousCount, timeoutMs = CHAT_TIMEOUT) {
    const started = Date.now();
    await page.waitForFunction(
      (expected) => {
        const nodes = [...document.querySelectorAll('.msg-assistant')];
        if (nodes.length < expected) return false;
        const last = nodes[nodes.length - 1];
        const done = Boolean(last.querySelector('[data-regenerate]')) && !last.querySelector('.caret');
        return done;
      },
      previousCount + 1,
      { timeout: timeoutMs, polling: 500 },
    );
    return { elapsedMs: Date.now() - started };
  }

  async function sendPrompt(text, { timeoutMs = CHAT_TIMEOUT } = {}) {
    const before = (await assistantReplies()).length;
    await page.fill('#input', text);
    await page.press('#input', 'Enter');
    const timing = await waitForReply(before, timeoutMs);
    const replies = await assistantReplies();
    const reply = replies[replies.length - 1];
    return { ...timing, text: reply.text };
  }

  async function bodyState() {
    return page.evaluate(() => ({
      bodyClass: document.body.className,
      authGateHidden: document.getElementById('authGate')?.hidden || getComputedStyle(document.getElementById('authGate')).display === 'none',
      accountLabel: document.getElementById('accountLabel')?.textContent?.trim(),
      setupHidden: document.getElementById('setupCard')?.hidden,
      engineStatus: document.getElementById('engineStatusText')?.textContent?.trim(),
      errorHidden: document.getElementById('errorBanner')?.hidden,
      errorText: document.getElementById('errorText')?.textContent?.trim(),
      sendLabel: document.getElementById('send')?.textContent?.trim(),
      historyCount: document.getElementById('historyCount')?.textContent?.trim(),
      messageCount: document.querySelectorAll('.msg').length,
    }));
  }

  try {
    await page.goto(`${BASE}/app`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await page.waitForSelector('.msg, #empty', { timeout: 30_000 });
    await page.waitForFunction(() => document.getElementById('engineStatusText')?.textContent?.trim() !== 'loading model', null, { timeout: 30_000 });
    await page.waitForTimeout(500);

    let state = await bodyState();
    check('local mode opens /app without sign-in gate', !state.bodyClass.includes('locked') && state.accountLabel === 'Local', JSON.stringify({ bodyClass: state.bodyClass, accountLabel: state.accountLabel }));
    check('runtime status shown in the studio', state.engineStatus && state.engineStatus !== 'loading model', state.engineStatus);

    if (!runtimeUp) {
      check('first-run setup card is visible when the runtime is unreachable', state.setupHidden === false, JSON.stringify({ setupHidden: state.setupHidden }));
      await shot('01-first-run-setup-card');
      expectModelUnavailable = true;
      await page.fill('#input', 'Hello Kiln, are you there?');
      await page.press('#input', 'Enter');
      await page.waitForFunction(() => {
        const banner = document.getElementById('errorBanner');
        return banner && !banner.hidden && (document.getElementById('errorText')?.textContent || '').trim().length > 0;
      }, null, { timeout: 30_000 });
      expectModelUnavailable = false;
      state = await bodyState();
      check('missing runtime produces a clear error instead of an answer', /local model runtime is not running|unavailable/i.test(state.errorText || ''), state.errorText);
      check('no assistant answer is invented while the runtime is down', (await assistantReplies()).every((reply) => !reply.text), JSON.stringify(await assistantReplies()));
      await shot('02-offline-error-state');
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1000);
      state = await bodyState();
      check('offline state stays honest after reload', state.setupHidden === false, JSON.stringify({ setupHidden: state.setupHidden, errorHidden: state.errorHidden }));
    } else {
      check('setup card is hidden while the runtime is healthy', state.setupHidden === true, JSON.stringify({ setupHidden: state.setupHidden }));
      await page.evaluate(() => localStorage.clear());
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#input', { timeout: 30_000 });
      await page.waitForTimeout(1000);
      await shot('01-first-run-ready');

      // 1. Real model chat, multi-turn context.
      const first = await sendPrompt('Hello. My name is Sam and I am testing this local assistant.');
      report.replies.first = first;
      check('real local model streams a reply in the chat UI', first.text.length > 0, `${first.text.length} chars in ${first.elapsedMs} ms: ${first.text.slice(0, 160)}`);
      await shot('02-real-chat-reply');

      const second = await sendPrompt('What is my name?');
      report.replies.multiturn = second;
      check('multi-turn conversation sends prior turns and gets a reply', second.text.length > 0, `${second.text.length} chars in ${second.elapsedMs} ms: ${second.text.slice(0, 160)}`);
      check('model recalls the name from the prior turn', /\bsam\b/i.test(second.text), second.text.slice(0, 200));
      await shot('03-multiturn');

      // 2. Regenerate last reply.
      const beforeRegenerate = (await assistantReplies()).length;
      await page.locator('.msg-assistant [data-regenerate]').last().click();
      await page.waitForTimeout(500);
      await waitForReply(beforeRegenerate - 1);
      const regenerated = (await assistantReplies()).slice(-1)[0];
      report.replies.regenerate = regenerated.text;
      check('regenerate produces another reply without duplicating the turn', regenerated.text.length > 0 && (await assistantReplies()).length === beforeRegenerate, `${regenerated.text.length} chars`);

      // 3. Edit and resend.
      await page.locator('.msg-user [data-edit-user]').first().click();
      await page.waitForFunction(() => !document.getElementById('editBanner')?.hidden, null, { timeout: 10_000 });
      const editing = await bodyState();
      const inputValue = await page.inputValue('#input');
      check('edit shows the banner and loads the original message', editing.errorHidden && inputValue.includes('Sam'), inputValue.slice(0, 80));
      const beforeEdit = (await assistantReplies()).length;
      await page.fill('#input', 'Hello again. My name is Lina.');
      await page.press('#input', 'Enter');
      await page.waitForFunction(() => document.getElementById('editBanner')?.hidden, null, { timeout: 10_000 });
      // After splicing, there is one assistant reply again (wait for it to finish).
      await page.waitForFunction(
        () => {
          const nodes = [...document.querySelectorAll('.msg-assistant')];
          const last = nodes[nodes.length - 1];
          return last && last.querySelector('[data-regenerate]') && !last.querySelector('.caret');
        },
        null,
        { timeout: CHAT_TIMEOUT, polling: 500 },
      );
      const edited = (await assistantReplies()).slice(-1)[0];
      const userTurns = await page.locator('.msg-user .bubble').allInnerTexts();
      report.replies.editResend = edited.text;
      check('edit and resend replaces the old user turn and streams a new reply', userTurns.length === 1 && userTurns[0].includes('Lina') && edited.text.length > 0, `${userTurns.length} user turn(s); reply ${edited.text.length} chars`);
      await shot('04-edit-resend');

      // 4. Mode selector.
      await page.selectOption('#modeSelect', 'code');
      const savedMode = await page.evaluate(() => localStorage.getItem('kiln.site.mode'));
      check('mode selector stores the chosen mode', savedMode === 'code', savedMode);
      const codeReply = await sendPrompt('Write a JavaScript function add(a, b) that returns the sum of two numbers.');
      report.replies.codeMode = codeReply.text;
      check('code mode receives a real model reply', codeReply.text.length > 0, `${codeReply.text.length} chars`);
      await shot('05-code-mode');

      // 5. Stop streaming.
      await page.selectOption('#modeSelect', 'chat');
      await page.fill('#input', 'Write a long detailed history of computing, one paragraph per decade.');
      await page.press('#input', 'Enter');
      await page.waitForFunction(() => {
        const send = document.getElementById('send');
        const last = [...document.querySelectorAll('.msg-assistant')].pop();
        return send?.textContent?.trim() === 'Stop' && last && (last.querySelector('.prose')?.innerText || '').trim().length > 0;
      }, null, { timeout: CHAT_TIMEOUT, polling: 250 });
      const partial = await page.locator('.msg-assistant .prose').last().innerText();
      await page.click('#send');
      await page.waitForFunction(() => document.getElementById('send')?.textContent?.trim() === 'Send', null, { timeout: 60_000 });
      const stoppedState = await bodyState();
      const afterStop = (await assistantReplies()).slice(-1)[0];
      report.replies.stop = { partialChars: partial.trim().length, finalChars: afterStop.text.length, pending: afterStop.pending };
      check('stop cancels streaming and leaves the partial reply', afterStop.pending === false && stoppedState.sendLabel === 'Send', JSON.stringify(report.replies.stop));
      await shot('06-stop-streaming');

      // 6. Website builder: generate and modify.
      await page.click('#newChatBtn');
      await page.waitForFunction(() => document.querySelectorAll('.msg').length === 0, null, { timeout: 10_000 });
      const historyAfterNew = (await bodyState()).historyCount;
      check('new chat archives the previous conversation in history', Number(historyAfterNew) >= 1, String(historyAfterNew));

      const build = await sendPrompt('Build a landing page for a coffee shop called Ember Roast, with sections for our menu, opening hours and location.');
      const preview = page.locator('.page-preview iframe').last();
      await preview.waitFor({ timeout: 30_000 });
      const html = await preview.getAttribute('srcdoc');
      const buildFrame = page.frameLocator('.page-preview iframe').last();
      const buildText = await buildFrame.locator('body').innerText();
      report.replies.websiteBuild = build.text;
      check('deterministic page builder renders a website preview', Boolean(html) && /Ember Roast/i.test(html) && /menu/i.test(html) && /(hours|location)/i.test(html), `${html?.length || 0} chars`);
      check('built website iframe renders its content', /Ember Roast/i.test(buildText), buildText.slice(0, 160));
      await fsp.writeFile(path.join(EVIDENCE, 'built-website.html'), html || '', 'utf8');
      await shot('07-website-built');

      const revise = await sendPrompt('Make it teal and add a Contact section.');
      await page.waitForFunction(() => document.querySelectorAll('.page-preview iframe').length >= 2, null, { timeout: 30_000 });
      const revisedHtml = await page.locator('.page-preview iframe').last().getAttribute('srcdoc');
      const revisedFrame = page.frameLocator('.page-preview iframe').last();
      const revisedText = await revisedFrame.locator('body').innerText();
      report.replies.websiteRevise = revise.text;
      check('follow-up edit rebuilds the website with the requested change', Boolean(revisedHtml) && /contact/i.test(revisedText) && revisedHtml !== html, `${revisedHtml?.length || 0} chars`);
      await fsp.writeFile(path.join(EVIDENCE, 'built-website-revised.html'), revisedHtml || '', 'utf8');
      await shot('08-website-revised');

      // 7. History: select, rename, delete.
      await page.locator('#historyList [data-history]').first().click();
      await page.waitForFunction(() => document.querySelectorAll('.msg').length > 0, null, { timeout: 10_000 });
      const restored = await bodyState();
      check('selecting a history entry restores its conversation', restored.messageCount >= 2, `${restored.messageCount} messages`);
      await page.locator('#historyList [data-rename-chat]').first().click();
      await page.waitForSelector('[data-rename-input]', { timeout: 10_000 });
      await page.fill('[data-rename-input]', 'Renamed verification chat');
      await page.click('[data-save-rename]');
      await page.waitForFunction(() => [...document.querySelectorAll('.history-title')].some((el) => el.textContent.includes('Renamed verification chat')), null, { timeout: 10_000 });
      check('rename chat persists the new title', true, 'Renamed verification chat');
      await shot('09-history-renamed');
      const historyBeforeDelete = await page.locator('#historyList .history-row').count();
      const deleteButtons = page.locator('#historyList [data-delete-chat]');
      const deleteCount = await deleteButtons.count();
      if (deleteCount > 0) {
        await deleteButtons.last().click();
        await page.waitForTimeout(500);
        const historyAfterDelete = await page.locator('#historyList .history-row').count();
        check('delete chat removes a history entry', historyAfterDelete < historyBeforeDelete, `${historyBeforeDelete} -> ${historyAfterDelete}`);
      } else {
        check('delete chat removes a history entry', false, 'no delete button available');
      }

      // 8. Persistence after reload.
      const beforeReload = await page.locator('.msg').count();
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('.msg', { timeout: 20_000 });
      const afterReload = await page.locator('.msg').count();
      const historyAfterReload = (await bodyState()).historyCount;
      check('conversation history persists after reloading the application', afterReload >= beforeReload && beforeReload > 0 && Number(historyAfterReload) >= 1, `${beforeReload} -> ${afterReload} messages; history ${historyAfterReload}`);
      await shot('10-after-reload');

      // 9. Offline error handling while the runtime is stopped is covered by
      // the separate offline phase (run with the runtime stopped).
    }

    check('no browser console errors', report.consoleErrors.length === 0, report.consoleErrors.join(' | '));
    check('no failed network requests', report.failedRequests.length === 0, report.failedRequests.join(' | '));
    if (report.consoleWarnings.length) {
      report.notes.push(`Console warnings: ${report.consoleWarnings.slice(0, 10).join(' | ')}`);
    }
  } catch (error) {
    report.error = String(error?.stack || error);
    check('browser verification completed without an unexpected error', false, String(error?.message || error));
    try { await shot('99-browser-error'); } catch { /* page may be closed */ }
  } finally {
    await context.close();
    await browser.close();
  }

  report.finishedAt = new Date().toISOString();
  report.ok = report.checks.every((entry) => entry.ok);
  await fsp.writeFile(path.join(EVIDENCE, `browser-report-${report.phase}.json`), JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(`\nBrowser verification (${report.phase}): ${report.checks.filter((c) => c.ok).length}/${report.checks.length} checks passed`);
  process.exit(report.ok ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
