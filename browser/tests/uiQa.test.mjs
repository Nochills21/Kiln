import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runUIVerification, shutdownUIBrowser } from '../dist/uiRunner.js';

function listen(handler) {
  const server = http.createServer(handler);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, origin: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

const artifactDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiln-ui-qa-'));

const pages = {
  '/crash': `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Crash</title><style>body{font-family:system-ui;background:#fff;color:#111}main{padding:32px}</style></head><body><main><h1>Crash fixture</h1><p>The page content mounted before the runtime error.</p></main><script>throw new Error('fixture runtime boom')</script></body></html>`,
  '/overflow': `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Overflow</title><style>body{margin:0;font-family:system-ui;background:#fff;color:#111}main{padding:24px}.wide{width:600px;height:50px;background:#dde5ee}</style></head><body><main><h1>Overflow fixture</h1><div class="wide">This fixed-width element is wider than a mobile viewport.</div></main></body></html>`,
  '/contrast': `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Contrast</title><style>body{margin:0;background:#fff;font-family:system-ui}main{padding:32px}h1{color:#111}p{color:#cccccc;font-size:16px;font-weight:400}</style></head><body><main><h1>Contrast fixture</h1><p>This paragraph uses very light grey text on a white background.</p></main></body></html>`,
  '/overlap': `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Overlap</title><style>body{margin:0;background:#fff;color:#111;font-family:system-ui}main{padding:32px}.stage{position:relative;height:100px}.one,.two{position:absolute;padding:12px 22px;border:1px solid #222;background:#eee}.one{left:20px;top:20px}.two{left:45px;top:28px}</style></head><body><main><h1>Overlap fixture</h1><div class="stage"><button class="one" type="button">Save draft</button><button class="two" type="button">Publish now</button></div></main></body></html>`,
  '/geometry': `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Geometry</title><style>body{margin:0;background:#fff;color:#111;font-family:system-ui}main{padding:32px}.clip{width:90px;height:20px;overflow:hidden;background:#eee}</style></head><body><main><h1>Geometry fixture</h1><svg style="width:0;height:0" aria-hidden="true"></svg><div class="clip">This sentence is intentionally taller than its clipped box.</div></main></body></html>`,
  '/tall': `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Tall</title><style>body{margin:0;background:#fff;color:#111;font-family:system-ui}main{padding:32px;height:6000px;background:linear-gradient(#fff,#eee)}</style></head><body><main><h1>Tall fixture</h1><p>This page is intentionally taller than the full-page screenshot cap.</p></main></body></html>`,
  '/assets': `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Assets</title><style>body{margin:0;background:#fff;color:#111;font-family:system-ui}main{padding:32px}img{width:120px;height:80px;background:#eee}</style></head><body><main><h1>Asset fixture</h1><p>The image and API request below are intentionally missing.</p><img src="/missing-image.png" alt="Missing product image"><script>fetch('/api/missing').catch(function(){})</script></main></body></html>`,
  '/dead': `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Dead control</title><style>body{margin:0;background:#fff;color:#111;font-family:system-ui}main{padding:32px}button{padding:12px 20px;background:#1f4e8c;color:#fff;border:0;border-radius:8px}</style></head><body><main><h1>Account settings</h1><p>This primary action is visible but not wired.</p><button type="button" data-testid="dead-cta">Save changes</button></main></body></html>`,
  '/pricing': `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Pricing</title><style>body{margin:0;background:#fff;color:#111;font-family:system-ui}main{max-width:900px;margin:0 auto;padding:48px 24px}h1{font-size:2.5rem;line-height:1.1;margin:0 0 16px}p{max-width:60ch;color:#514b44;font-size:18px}</style></head><body><main><h1>Simple pricing</h1><p>One clear plan with the terms stated up front, no hidden fees, and a readable page at every viewport.</p></main></body></html>`,
  '/clean': `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Field Notes Journal</title><style>
    :root{--bg-canvas:#fbf8f1;--bg-surface:#fffdf8;--text-primary:#1c1917;--text-secondary:#514b44;--text-muted:#6c655d;--accent:#8f3b1d;--accent-ink:#fffaf3;--border:#ddd4c4}
    *{box-sizing:border-box}body{margin:0;background:var(--bg-canvas);color:var(--text-primary);font-family:Georgia,"Times New Roman",serif;line-height:1.6}
    header{border-bottom:1px solid var(--border);padding:18px 24px}nav{max-width:980px;margin:0 auto;display:flex;gap:24px;align-items:center;flex-wrap:wrap}
    nav strong{font-size:18px;margin-right:auto}a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}
    main{max-width:980px;margin:0 auto;padding:48px 24px 72px}h1{font-size:clamp(2rem,5vw,3.6rem);line-height:1.1;letter-spacing:-0.035em;margin:0 0 18px;max-width:18ch}
    p{max-width:68ch;color:var(--text-secondary);font-size:18px}.meta{color:var(--text-muted);font-size:14px}
    .lede{font-size:22px;color:var(--text-primary)}button{font:inherit;background:var(--accent);color:var(--accent-ink);border:1px solid var(--accent);border-radius:3px;padding:12px 18px;cursor:pointer}
    button:hover{filter:brightness(1.08)}button:focus-visible{outline:3px solid var(--accent);outline-offset:3px}
    dialog{max-width:440px;padding:28px;border:1px solid var(--border);background:var(--bg-surface);color:var(--text-primary)}
    @media (max-width:640px){main{padding:32px 18px 56px}p{font-size:17px}}
  </style></head><body>
    <header><nav aria-label="Primary"><strong>Field Notes</strong><a href="#main">Journal</a></nav></header>
    <main id="main"><p class="meta">Issue 14 · Design systems</p><h1>Notes from the workshop floor</h1>
      <p class="lede">A working journal about building calm software interfaces from real constraints, not decoration.</p>
      <p>Every surface uses a measured type scale, one accent, and content that names the thing it describes. The layout is intentionally quiet so the writing carries the hierarchy.</p>
      <button id="open-notes" type="button">Read the full note</button>
      <dialog id="notes-dialog" aria-label="Full note"><h2>Full note</h2><p>This dialog is a real interactive state, opened by the primary control.</p><button id="close-notes" type="button">Close</button></dialog>
    </main>
    <script>document.getElementById('open-notes').addEventListener('click',function(){document.getElementById('notes-dialog').showModal()});document.getElementById('close-notes').addEventListener('click',function(){document.getElementById('notes-dialog').close()});</script>
  </body></html>`,
};

const fixtureServer = await listen((request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1');
  const body = pages[url.pathname];
  if (!body) {
    response.writeHead(404, { 'content-type': 'text/plain' });
    response.end('not found');
    return;
  }
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  response.end(body);
});

after(async () => {
  await shutdownUIBrowser();
  await new Promise((resolve) => fixtureServer.server.close(resolve));
  fs.rmSync(artifactDir, { recursive: true, force: true });
});

test('fixture 1: uncaught runtime crash is a BLOCKER', { timeout: 120_000 }, async () => {
  const report = await runUIVerification({
    previewUrl: `${fixtureServer.origin}/crash`,
    viewports: ['desktop'],
    interactionLimit: 0,
    artifactsDir: artifactDir,
  });
  assert.equal(report.status, 'FAILED');
  const defect = report.defects.find((entry) => entry.category === 'runtime-crash');
  assert.ok(defect, JSON.stringify(report.defects));
  assert.equal(defect.severity, 'BLOCKER');
  assert.match(defect.evidence, /fixture runtime boom/);
});

test('fixture 2: mobile horizontal overflow identifies the offending element', { timeout: 120_000 }, async () => {
  const report = await runUIVerification({
    previewUrl: `${fixtureServer.origin}/overflow`,
    viewports: ['mobile'],
    interactionLimit: 0,
    artifactsDir: artifactDir,
  });
  const defect = report.defects.find((entry) => entry.category === 'horizontal-overflow');
  assert.ok(defect, JSON.stringify(report.defects));
  assert.equal(defect.viewport, 'mobile');
  assert.ok(defect.selector.length > 0);
  assert.match(defect.evidence, /600/);
  const facts = report.facts.find((entry) => entry.viewport === 'mobile');
  assert.equal(facts.overflow, true);
});

test('fixture 3: computed WCAG contrast catches light grey on white', { timeout: 120_000 }, async () => {
  const report = await runUIVerification({
    previewUrl: `${fixtureServer.origin}/contrast`,
    viewports: ['desktop'],
    interactionLimit: 0,
    artifactsDir: artifactDir,
  });
  const defect = report.defects.find((entry) => entry.category === 'contrast');
  assert.ok(defect, JSON.stringify(report.defects));
  assert.match(defect.evidence, /below 4\.5:1/);
});

test('fixture 4: absolutely positioned controls are caught as overlapping', { timeout: 120_000 }, async () => {
  const report = await runUIVerification({
    previewUrl: `${fixtureServer.origin}/overlap`,
    viewports: ['desktop'],
    interactionLimit: 0,
    artifactsDir: artifactDir,
  });
  const defect = report.defects.find((entry) => entry.category === 'element-overlap');
  assert.ok(defect, JSON.stringify(report.defects));
  assert.match(defect.evidence, /overlap/);
});

test('fixture 5: broken image and 404 request are both reported', { timeout: 120_000 }, async () => {
  const report = await runUIVerification({
    previewUrl: `${fixtureServer.origin}/assets`,
    viewports: ['desktop'],
    interactionLimit: 0,
    artifactsDir: artifactDir,
  });
  const broken = report.defects.find((entry) => entry.category === 'broken-asset');
  const network = report.defects.find((entry) => entry.category === 'network-failure');
  assert.ok(broken, JSON.stringify(report.defects));
  assert.ok(network, JSON.stringify(report.defects));
  assert.match(`${broken.evidence} ${network.evidence}`, /missing-image|missing/);
});

test('fixture 6: a visible but unwired CTA is a dead-control defect', { timeout: 120_000 }, async () => {
  const report = await runUIVerification({
    previewUrl: `${fixtureServer.origin}/dead`,
    viewports: ['desktop'],
    interactionLimit: 1,
    artifactsDir: artifactDir,
  });
  const dead = report.interactions.find((entry) => entry.outcome === 'dead');
  assert.ok(dead, JSON.stringify(report.interactions));
  assert.equal(dead.label, 'Save changes');
  assert.ok(report.defects.some((entry) => entry.category === 'dead-control'), JSON.stringify(report.defects));
});

test('fixture 7: empty 0x0 SVG and clipped text are deterministic geometry defects', { timeout: 120_000 }, async () => {
  const report = await runUIVerification({
    previewUrl: `${fixtureServer.origin}/geometry`,
    viewports: ['desktop'],
    interactionLimit: 0,
    artifactsDir: artifactDir,
  });
  const emptySvg = report.defects.find(
    (defect) => defect.category === 'broken-asset' && /degenerate/.test(defect.evidence),
  );
  const clipped = report.defects.find((defect) => defect.category === 'text-clipping');
  assert.ok(emptySvg, JSON.stringify(report.defects));
  assert.ok(clipped, JSON.stringify(report.defects));
  assert.match(clipped.evidence, /scrollHeight/);
});

test('fixture 8: full-page screenshots are WebP, capped at 4000px', { timeout: 120_000 }, async () => {
  const report = await runUIVerification({
    previewUrl: `${fixtureServer.origin}/tall`,
    viewports: ['mobile'],
    interactionLimit: 0,
    artifactsDir: artifactDir,
  });
  const full = report.artifacts.find((artifact) => artifact.fullPage);
  assert.ok(full, JSON.stringify(report.artifacts));
  assert.equal(full.height, 4000);
  assert.equal(full.width, 390);
  assert.match(full.path, /\.webp$/);
  assert.ok(full.bytes > 0);
});

test('fixture 10: a multi-route vision pass keeps each defect on its route', { timeout: 180_000 }, async () => {
  const previousModel = process.env.KILN_VISION_MODEL;
  const previousKey = process.env.KILN_VISION_API_KEY;
  const previousFetch = globalThis.fetch;
  process.env.KILN_VISION_MODEL = 'vision-fixture';
  process.env.KILN_VISION_API_KEY = 'test-key';
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    const parts = body.messages[1].content;
    const text = parts.find((part) => part.type === 'text')?.text || '';
    const route = /Route under review: ([^\n]+)/.exec(text)?.[1];
    calls.push(route);
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                visualScore: route === '/pricing' ? 60 : 92,
                defects:
                  route === '/pricing'
                    ? [
                        {
                          severity: 'major',
                          viewport: 'desktop',
                          area: 'Pricing headline',
                          issue: 'The pricing headline collides with the intro copy.',
                          suggestedFix: 'Increase the headline margin and constrain its width.',
                        },
                      ]
                    : [],
              }),
            },
          },
        ],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };
  try {
    const report = await runUIVerification({
      previewUrl: `${fixtureServer.origin}/clean`,
      routes: ['/clean', '/pricing'],
      viewports: ['desktop'],
      interactionLimit: 0,
      artifactsDir: artifactDir,
      design: { archetype: { id: 'journal' }, palette: ['#fbf8f1', '#1c1917'] },
    });

    assert.deepEqual(calls, ['/clean', '/pricing'], 'each route gets its own vision review');
    assert.equal(report.status, 'FAILED');
    assert.equal(report.vision?.defects.length, 1);
    assert.equal(report.vision.defects[0].route, '/pricing');
    const visual = report.defects.find((defect) => defect.source === 'visual-critique');
    assert.ok(visual, JSON.stringify(report.defects));
    assert.equal(visual.route, '/pricing');
    assert.equal(visual.viewport, 'desktop');
  } finally {
    globalThis.fetch = previousFetch;
    if (previousModel === undefined) delete process.env.KILN_VISION_MODEL;
    else process.env.KILN_VISION_MODEL = previousModel;
    if (previousKey === undefined) delete process.env.KILN_VISION_API_KEY;
    else process.env.KILN_VISION_API_KEY = previousKey;
  }
});

test('fixture 9: a configured vision auditor reports its strict score and defects', { timeout: 180_000 }, async () => {
  const previousModel = process.env.KILN_VISION_MODEL;
  const previousKey = process.env.KILN_VISION_API_KEY;
  const previousFetch = globalThis.fetch;
  process.env.KILN_VISION_MODEL = 'vision-fixture';
  process.env.KILN_VISION_API_KEY = 'test-key';
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({ visualScore: 88, defects: [] }),
            },
          },
        ],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  try {
    const report = await runUIVerification({
      previewUrl: `${fixtureServer.origin}/clean`,
      viewports: ['desktop'],
      interactionLimit: 0,
      artifactsDir: artifactDir,
      design: { archetype: { id: 'journal' }, palette: ['#fbf8f1', '#1c1917'] },
    });
    assert.equal(report.status, 'PASSED', JSON.stringify(report.defects));
    assert.ok(report.vision, JSON.stringify(report));
    assert.equal(report.vision.pass, true);
    assert.equal(report.vision.visualScore, 88);
    assert.equal(report.visual.status, 'PASSED');
    assert.equal(report.visual.model, 'vision-fixture');
    assert.deepEqual(report.vision.defects, []);
  } finally {
    globalThis.fetch = previousFetch;
    if (previousModel === undefined) delete process.env.KILN_VISION_MODEL;
    else process.env.KILN_VISION_MODEL = previousModel;
    if (previousKey === undefined) delete process.env.KILN_VISION_API_KEY;
    else process.env.KILN_VISION_API_KEY = previousKey;
  }
});

test('fixture 10: a clean page passes with no blocker or major defects', { timeout: 180_000 }, async () => {
  const report = await runUIVerification({
    previewUrl: `${fixtureServer.origin}/clean`,
    viewports: ['desktop', 'mobile'],
    interactionLimit: 2,
    artifactsDir: artifactDir,
  });
  assert.equal(report.status, 'PASSED', JSON.stringify(report.defects));
  assert.equal(report.counts.BLOCKER, 0);
  assert.equal(report.counts.MAJOR, 0);
  assert.equal(report.facts.length, 2);
  assert.ok(Object.keys(report.snapshots).length >= 2);
  assert.ok(report.artifacts.some((artifact) => artifact.viewport === 'desktop'));
  assert.ok(report.interactions.some((entry) => entry.outcome === 'responded'));
});
