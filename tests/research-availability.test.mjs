import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const read = (name) => fs.readFile(path.join(PUBLIC_DIR, name), 'utf8');

test('the landing page says research is off on a deployment without the service', async () => {
  const html = await read('landing.html');

  // The static page is what a visitor without JavaScript reads, so the shipped
  // sentence must be the true one for this deployment, not the optimistic one.
  assert.match(html, /data-research-availability/);
  assert.match(html, /Web research is off on this deployment/);
  assert.match(html, /reads the web when a\s+research service is connected/);
  assert.doesNotMatch(html, /reads the web when\s+you ask/);
  assert.match(html, /data-runtime="research">off on this deployment</);
  assert.match(html, /This deployment has no research service connected/);
  assert.match(html, /This deployment runs without the research service/);
});

test('site.js swaps the availability sentence when a service is connected', async () => {
  const site = await read('site.js');
  assert.match(site, /function paintResearchAvailability\(status\)/);
  assert.match(site, /const available = Boolean\(status && status\.research\);/);
  assert.match(site, /for \(const node of \$\$\("\[data-research-availability\]"\)\)/);
  assert.match(site, /paintResearchAvailability\(status\);/);
});

test('the studio disables the research toggle from the live status', async () => {
  const html = await read('index.html');
  assert.match(html, /id="researchBtn"/);
  assert.match(html, /data-title-off="Web research is not available on this deployment/);
  assert.match(html, /id="composerNote"/);
  // Static fallback is the unavailable note; data-available carries the other.
  assert.match(html, /Web research is not available on this deployment: no research service is connected, so the\s+toggle stays off/);
  assert.match(html, /data-available="Local replies come from Kiln-1's own weights\.[^"]*private service/);

  const app = await read('app.js');
  assert.match(app, /function researchAvailable\(\) \{\s*return state\.status \? Boolean\(state\.status\.research\) : true;\s*\}/);
  assert.match(app, /button\.setAttribute\('aria-disabled', String\(!available\)\)/);
  assert.match(app, /if \(!available\) state\.researchMode = false;/);
  assert.match(app, /Web research is not available on this deployment\./);
  // The status fetch must repaint the control once the truth is known.
  const statusBlock = app.slice(app.indexOf('async function checkStatus()'));
  assert.match(statusBlock, /renderResearchMode\(\);/);
});
