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
  assert.match(html, /data-available="Local replies come from Kiln-1's own weights\.[^"]*runs in this deployment/);

  const app = await read('app.js');
  assert.match(app, /function researchAvailable\(\) \{\s*return state\.status \? Boolean\(state\.status\.research\) : true;\s*\}/);
  assert.match(app, /button\.setAttribute\('aria-disabled', String\(!available\)\)/);
  assert.match(app, /if \(!available\) state\.researchMode = false;/);
  // Before the status fetch lands, the control must not promise research either.
  assert.match(html, /title="Web research is off on this deployment: no research service is connected"/);
  assert.match(app, /Web research is not available on this deployment\./);
  // The status fetch must repaint the control once the truth is known.
  const statusBlock = app.slice(app.indexOf('async function checkStatus()'));
  assert.match(statusBlock, /renderResearchMode\(\);/);
});

test('the dashboard and settings runtime rows say research is off on this deployment', async () => {
  for (const page of ['home.html', 'settings.html']) {
    const html = await read(page);
    assert.match(html, /data-runtime="research">off on this deployment</, `${page}: runtime row`);
    assert.doesNotMatch(html, /data-runtime="research">ready</, `${page}: must not promise research`);
  }

  const site = await read('site.js');
  assert.match(site, /research: status\.research \? "ready" : "off on this deployment"/);
});

test('settings does not offer a research switch this deployment cannot honour', async () => {
  const html = await read('settings.html');
  assert.match(html, /data-off="Web research is off on this deployment/);
  // The switch ships inert and says why, rather than storing an unusable preference.
  assert.match(html, /aria-disabled="true"[\s\S]{0,200}data-research-toggle/);
  assert.match(html, /data-on="On" data-off="Off">Off</);

  const site = await read('site.js');
  assert.match(site, /const researchConnected = Boolean\(status && status\.research\);/);
  assert.match(site, /if \(!researchConnected\) \{/);
});

test('the memory page does not imply research findings arrive without a research service', async () => {
  const html = await read('memories.html');
  assert.match(html, /web research is off on this deployment/);
  assert.doesNotMatch(html, /Research findings are saved automatically\s+when a web answer comes back\./);
});
