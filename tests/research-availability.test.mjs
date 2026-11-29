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

test('the studio names the scholarly index when that is all the deployment has', async () => {
  const html = await read('index.html');
  assert.match(html, /data-label-web="Web research"/);
  assert.match(html, /data-label-papers="Scholarly search"/);
  assert.match(html, /data-title-papers="Search the scholarly index[^"]*general web search needs a search key/);
  // The composer note tells the reader which questions leave the device and
  // which stay local, instead of promising the public web.
  assert.match(
    html,
    /data-papers="Local replies come from Kiln-1's own weights\.[^"]*no web search[^"]*stays local/,
  );

  const app = await read('app.js');
  // The toggle only sends what the deployment can answer.
  assert.match(app, /if \(state\.researchMode && researchAppliesTo\(value, state\.status\)\)/);
  assert.match(app, /scope === 'papers'\s*\? button\.dataset\.labelPapers/);
  assert.match(app, /scope === 'papers'\s*\?\s*note\.dataset\.papers/);
  assert.match(app, /Scholarly search is on: evidence questions use the paper index, other questions stay local\./);

  const settings = await read('settings.html');
  assert.match(settings, /data-papers="Research is opt-in\.[^"]*no web search key/);
  const site = await read('site.js');
  assert.match(site, /const papersOnly = available && !status\.researchWeb;/);
  assert.match(site, /node\.dataset\.papers \|\| node\.dataset\.on/);
  assert.match(site, /status\.researchWeb\s*\?\s*"ready"\s*:\s*"papers only"/);
});

test('the dashboard and settings runtime rows say research is off on this deployment', async () => {
  for (const page of ['home.html', 'settings.html']) {
    const html = await read(page);
    assert.match(html, /data-runtime="research">off on this deployment</, `${page}: runtime row`);
    assert.doesNotMatch(html, /data-runtime="research">ready</, `${page}: must not promise research`);
  }

  const site = await read('site.js');
  // A literature-only deployment says "papers only" rather than "ready".
  assert.match(site, /research: !status\.research[\s\S]*?"off on this deployment"[\s\S]*?"ready"[\s\S]*?"papers only"/);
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
