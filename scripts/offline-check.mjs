// Load the deployed studio in a real browser, wait for the service worker to
// control the page, cut the network, and report what each page does.
import { chromium } from 'playwright';

const BASE = process.env.KILN_BASE || 'https://kiln.zaidthaersaadeh.workers.dev';
const ROUTES = ['/app', '/home', '/memories', '/settings'];

const browser = await chromium.launch();
const context = await browser.newContext();
const page = await context.newPage();

const errors = [];
const failed = [];
page.on('console', (message) => {
  if (message.type() === 'error') errors.push(message.text().slice(0, 200));
});
page.on('requestfailed', (request) => failed.push(`${request.url().replace(BASE, '')} ${request.failure()?.errorText}`));

console.log('— online load');
await page.goto(`${BASE}/app`, { waitUntil: 'load' });
await page.evaluate(() => navigator.serviceWorker.ready);
// A page is only controlled after a navigation that follows activation.
await page.reload({ waitUntil: 'load' });
const controlled = await page.evaluate(() => Boolean(navigator.serviceWorker.controller));
const cached = await page.evaluate(async () => {
  const names = await caches.keys();
  const entries = {};
  for (const name of names) {
    const cache = await caches.open(name);
    entries[name] = (await cache.keys()).map((request) => new URL(request.url).pathname);
  }
  return entries;
});
console.log('controlled:', controlled);
for (const [name, paths] of Object.entries(cached)) console.log(`  ${name}: ${paths.length} entries`);
const shellCache = Object.entries(cached).find(([name]) => name.includes('shell'))?.[1] || [];
const declared = await page.evaluate(async () => {
  const response = await fetch('/sw.js');
  const source = await response.text();
  return [...source.matchAll(/^\s+"([^"]+)",$/gm)].map((match) => match[1]);
});
const missing = declared.filter((entry) => !shellCache.includes(entry));
console.log(`  declared ${declared.length}, cached ${shellCache.length}, missing: ${missing.join(', ') || 'none'}`);

if (process.env.KILN_OFFLINE_CLEAR_SESSION) {
  // Signed out on this device: nothing is remembered for the offline shell.
  await page.evaluate(() => localStorage.removeItem('kiln.v2:auth-memory'));
}

await context.setOffline(true);
console.log('— offline');

for (const route of ROUTES) {
  errors.length = 0;
  failed.length = 0;
  const response = await page.goto(`${BASE}${route}`, { waitUntil: 'load' }).catch((error) => null);
  await page.waitForTimeout(1200);
  const state = await page.evaluate(() => ({
    url: location.pathname,
    title: document.title,
    text: (document.body?.innerText || '').replace(/\s+/g, ' ').slice(0, 120),
    hasShell: Boolean(document.querySelector('#main, .shell, .gate, form')),
    styles: document.styleSheets.length,
    engine: document.querySelector('#engineStatusText')?.textContent || '',
    banner: document.querySelector('#errorBanner:not([hidden])') ? document.querySelector('#errorText')?.textContent || '' : '',
    locked: document.body.classList.contains('locked'),
  }));
  console.log(`\n${route} → status=${response?.status() ?? 'n/a'} url=${state.url} sheets=${state.styles}`);
  console.log(`  title: ${state.title} | locked=${state.locked} | engine=${state.engine}`);
  console.log(`  banner: ${state.banner || 'none'}`);
  console.log(`  text: ${state.text}`);
  console.log(`  errors: ${errors.length ? errors.slice(0, 4).join(' | ') : 'none'}`);
  console.log(`  failed: ${failed.length ? [...new Set(failed)].slice(0, 6).join(' | ') : 'none'}`);
}

await browser.close();
