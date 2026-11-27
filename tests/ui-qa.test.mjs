import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JSDOM, VirtualConsole } from 'jsdom';
import {
  DESIGN_ARCHETYPES,
  contrastRatio,
  createDesignBrief,
  lintDesign,
  validateDesignBrief,
} from '../agent/brain/design.mjs';
import {
  createPreviewTelemetry,
  normalizeSelectedElement,
  readPreviewTelemetryFile,
  selectionFromTelemetry,
} from '../agent/brain/preview-telemetry.mjs';
import { createLoopGuard } from '../agent/brain/loop-guard.mjs';
import { gateUIDefects } from '../agent/brain/ui-defects.mjs';
import { createOrchestrator } from '../agent/orchestrator.mjs';
import { createUIVerificationGate } from '../agent/qa-client.mjs';

async function waitFor(predicate, label, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function waitUntil(timestamp) {
  while (Date.now() < timestamp) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function indexFor(root, files) {
  return {
    files: files.map((file) => ({ path: file, omitted: false })),
    read(file) {
      try {
        return fs.readFileSync(path.join(root, file), 'utf8');
      } catch {
        return null;
      }
    },
  };
}

test('DesignArchitect produces a validated, deterministic brief with AA tokens', () => {
  const bakery = createDesignBrief({ brief: 'Build a warm bakery site with a menu and booking', greenfield: true });
  assert.equal(bakery.archetype.id, 'tactile-consumer');
  assert.equal(validateDesignBrief(bakery).ok, true, validateDesignBrief(bakery).errors.join(', '));
  assert.ok(contrastRatio(bakery.tokens['text-primary'], bakery.tokens['bg-canvas']) >= 4.5);
  assert.ok(contrastRatio(bakery.tokens['accent-contrast'], bakery.tokens['accent-primary']) >= 4.5);
  assert.ok(bakery.layout.spacing.length >= 6);
  assert.match(bakery.components.states.join(' '), /focus-visible/);

  const second = createDesignBrief({ brief: 'Build a warm bakery site with a menu and booking', greenfield: true });
  assert.equal(second.archetype.id, bakery.archetype.id);
  assert.deepEqual(second.tokens, bakery.tokens);

  const dashboard = createDesignBrief({ brief: 'Create an admin analytics dashboard for inventory', greenfield: true });
  assert.equal(dashboard.archetype.id, 'utilitarian-tool');
  assert.equal(validateDesignBrief(dashboard).ok, true);

  for (const id of Object.keys(DESIGN_ARCHETYPES)) {
    const brief = createDesignBrief({
      brief: `Build a ${id.replaceAll('-', ' ')} interface`,
      archetype: id,
      greenfield: true,
    });
    const checked = validateDesignBrief(brief);
    assert.equal(checked.ok, true, `${id}: ${checked.errors.join(', ')}`);
    assert.ok(brief.contrast.every((pair) => pair.level !== 'FAIL'), `${id} contrast`);
  }
});

test('DesignLinter catches placeholder copy, dead links, unwired controls and missing page structure', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kiln-design-lint-'));
  try {
    const html = [
      '<html>',
      '<head><title>Fixture</title></head>',
      '<body>',
      '<button>Save</button>',
      '<a href="#">Broken link</a>',
      '<p>Lorem ipsum dolor sit amet.</p>',
      '<div onClick={() => go()}>Clickable div</div>',
      '<img src="https://example.com/image.png">',
      '</body>',
      '</html>',
    ].join('\n');
    const css = '.card { color: #111111; }\n';
    fs.writeFileSync(path.join(root, 'index.html'), html);
    fs.writeFileSync(path.join(root, 'styles.css'), css);
    const report = lintDesign({ root, index: indexFor(root, ['index.html', 'styles.css']) });
    const categories = new Set(report.defects.map((defect) => defect.category));
    for (const expected of [
      'PLACEHOLDER_CONTENT',
      'DEAD_LINK',
      'UNWIRED_BUTTON',
      'MISSING_VIEWPORT',
      'MISSING_MAIN_LANDMARK',
      'NON_SEMANTIC_CONTROL',
      'EXTERNAL_MEDIA',
      'STYLESHEET_NOT_IMPORTED',
    ]) {
      assert.ok(categories.has(expected), `${expected} missing from ${[...categories].join(', ')}`);
    }
    assert.ok(report.defects.some((defect) => defect.severity === 'MAJOR'));
    assert.ok(report.defects.some((defect) => defect.severity === 'BLOCKER'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('UI gate fails blockers and two majors but passes one major', () => {
  const major = {
    severity: 'MAJOR',
    category: 'contrast',
    selector: 'p',
    viewport: 'mobile',
    route: '/',
    evidence: 'contrast',
  };
  assert.equal(gateUIDefects([major], { maxMajor: 1 }).ok, true);
  assert.equal(gateUIDefects([major, { ...major, selector: 'h2' }], { maxMajor: 1 }).ok, false);
  assert.equal(
    gateUIDefects([{ ...major, severity: 'BLOCKER' }], { maxMajor: 1 }).ok,
    false,
  );
  assert.equal(gateUIDefects([], { status: 'UNAVAILABLE' }).ok, false);
  assert.equal(gateUIDefects([], { status: 'PASSED', score: 6.4, threshold: 7 }).ok, false);
});

test('the browser-service UI gate sends the design contract and degrades to UNAVAILABLE', async () => {
  let request = null;
  const gate = createUIVerificationGate({
    client: {
      async verifyUI(input) {
        request = input;
        return {
          ok: true,
          status: 'PASSED',
          defects: [],
          counts: { BLOCKER: 0, MAJOR: 0, MINOR: 0 },
          score: 8.2,
          visual: { status: 'PASSED', average: 8.2 },
          viewports: [{ id: 'desktop' }, { id: 'mobile' }],
          reasons: [],
        };
      },
    },
  });
  const report = await gate({
    previewUrl: 'http://127.0.0.1:4321/',
    policy: {
      headed: true,
      ui: {
        viewports: [{ id: 'desktop', width: 1440, height: 900 }],
        routes: ['/'],
        qualityThreshold: 7,
        maxMajor: 1,
        interactionLimit: 4,
      },
    },
    design: { archetype: { id: 'editorial-publication' }, tokens: { 'text-primary': '#111111' } },
    perception: { ui: { isUi: true } },
  });
  assert.equal(report.ok, true, JSON.stringify(report));
  assert.equal(report.score, 8.2);
  assert.equal(request.headed, true);
  assert.deepEqual(request.design, {
    archetype: { id: 'editorial-publication' },
    tokens: { 'text-primary': '#111111' },
  });
  assert.equal(request.routes[0], '/');

  const unavailable = createUIVerificationGate({
    client: {
      async verifyUI() {
        throw new Error('connect ECONNREFUSED 127.0.0.1:8790');
      },
    },
  });
  const down = await unavailable({ previewUrl: 'http://127.0.0.1:4321/', policy: { ui: {} } });
  assert.equal(down.status, 'UNAVAILABLE');
  assert.equal(down.ok, false);
  assert.equal(down.unavailable, true);
  assert.equal(down.defects.length, 0);
  assert.match(down.reasons[0], /ECONNREFUSED/);
});

test('repeated visual defects trigger VISUAL_STRATEGY_SHIFT instead of another class tweak', () => {
  const guard = createLoopGuard({ maxVisualRepeats: 2 });
  const defect = {
    severity: 'MAJOR',
    category: 'horizontal-overflow',
    selector: '.pricing-grid',
    viewport: 'mobile',
    route: '/pricing',
    evidence: 'scrollWidth 600 > 390',
  };
  const first = guard.observe({ actions: 'change padding', diagnostics: [], applied: 1, visualDefects: [defect] });
  assert.equal(first.stuck, false);
  const second = guard.observe({ actions: 'change width', diagnostics: [], applied: 1, visualDefects: [defect] });
  assert.equal(second.stuck, true, JSON.stringify(second));
  assert.ok(second.reasons.includes('same-visual-defect'), JSON.stringify(second.reasons));
  assert.match(second.directive, /VISUAL_STRATEGY_SHIFT/);
  assert.match(second.directive, /parent flex\/grid/);
});

test('PreviewTelemetryBridge deduplicates, caps, rate-limits and stays token-bounded', () => {
  let clock = 1_000_000;
  const telemetry = createPreviewTelemetry({
    maxEvents: 3,
    maxChars: 420,
    now: () => {
      clock += 10;
      return clock;
    },
  });
  for (let index = 0; index < 50; index += 1) {
    telemetry.record({
      type: 'CONSOLE_ERROR',
      route: '/dashboard',
      payload: { message: 'Cannot read properties of undefined (reading map)' },
    });
  }
  assert.equal(telemetry.size, 1);
  assert.equal(telemetry.events()[0].count, 50);
  assert.equal(telemetry.summary().status, 'error');

  for (let index = 0; index < 20; index += 1) {
    telemetry.record({
      type: 'CONSOLE_ERROR',
      route: '/dashboard',
      payload: { message: `Distinct failure ${index}` },
    });
  }
  assert.ok(telemetry.size <= 3, `size ${telemetry.size}`);
  assert.ok(telemetry.dropped > 0);
  const digest = telemetry.digest({ max: 300 });
  assert.ok(digest.length <= 300);
  assert.match(digest, /Preview status/);
});

test('selected-element context normalizes and feeds perception without DOM dumps', () => {
  const telemetry = createPreviewTelemetry();
  telemetry.record({
    type: 'ELEMENT_SELECTED',
    route: '/dashboard',
    payload: {
      tag: 'BUTTON',
      role: 'button',
      name: 'Save changes',
      text: 'Save changes',
      selector: 'main > form > button.primary',
      component: 'SaveButton',
      rect: { x: 20, y: 40, width: 120, height: 44 },
      styles: {
        display: 'inline-flex',
        position: 'static',
        color: 'rgb(255, 255, 255)',
        backgroundColor: 'rgb(31, 78, 140)',
        fontSize: '16px',
        padding: '12px 20px',
        margin: '0px',
        zIndex: 'auto',
      },
    },
  });
  const selection = selectionFromTelemetry(telemetry);
  assert.equal(selection.tag, 'button');
  assert.equal(selection.role, 'button');
  assert.equal(selection.name, 'Save changes');
  assert.equal(selection.component, 'SaveButton');
  assert.deepEqual(selection.box, { x: 20, y: 40, width: 120, height: 44 });
  assert.equal(selection.computed.display, 'inline-flex');
  assert.equal(telemetry.summary().counts.errors, 0);
  assert.match(telemetry.digest(), /Selected: <button>/);

  assert.equal(normalizeSelectedElement(null), null);
  assert.equal(normalizeSelectedElement({ tag: '' }), null);
});

test('orchestrator applies a design brief, static lint and the UI QA gate for a greenfield page', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kiln-ui-orchestrator-'));
  try {
    const page = [
      '<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1">',
      '<title>Marlow & Rye</title></head><body><header><nav><a href="#menu">Menu</a></nav></header>',
      '<main id="menu"><h1>Marlow & Rye</h1><p>Bread baked this morning in small batches.</p>',
      '<button onclick="this.textContent=\'Added to basket\'">Add sourdough</button></main></body></html>',
    ].join('');
    const blueprint = {
      goal: 'Build a warm bakery landing page',
      acceptance: ['the hero and primary action are visible'],
      files: [{ path: 'index.html', action: 'create', why: 'the landing page' }],
      contracts: [],
      dependencies: { add: [], remove: [] },
    };
    let uiqaArgs = null;
    const run = await createOrchestrator({
      root,
      planner: () => `<kiln_blueprint>${JSON.stringify(blueprint)}</kiln_blueprint>`,
      builder: () => `<file_write path="index.html">${page}</file_write>`,
      debugger: () => '<noop/>',
      verify: () => ({ ok: true, stages: [{ name: 'typecheck', ok: true, skipped: false, ms: 4 }] }),
      previewUrl: 'http://127.0.0.1:4321/',
      uiqa: async (context) => {
        uiqaArgs = context;
        return {
          ok: true,
          status: 'PASSED',
          defects: [],
          counts: { BLOCKER: 0, MAJOR: 0, MINOR: 0 },
          viewports: [{ id: 'desktop' }, { id: 'mobile' }],
          score: 8.4,
          visual: { status: 'PASSED', axes: {}, average: 8.4, findings: [] },
          artifacts: [{ id: 'shot:desktop', kind: 'screenshot', path: 'shot.png' }],
          reasons: [],
        };
      },
      onEvent: () => {},
    }).run('Build a warm bakery landing page from scratch');

    assert.equal(run.ok, true, run.synthesis?.text);
    assert.equal(run.policy.tier, 'deep');
    assert.equal(run.policy.ui.mode, 'full');
    assert.equal(run.design.archetype.id, 'tactile-consumer');
    assert.equal(run.ui.report.status, 'PASSED');
    assert.equal(run.synthesis.status, 'verified', run.synthesis.text);
    assert.match(run.synthesis.text, /design contract applied/);
    assert.match(run.synthesis.text, /browser QA passed/);
    assert.ok(uiqaArgs, 'the UI QA gate ran');
    assert.equal(uiqaArgs.design.tokens['bg-canvas'], run.design.tokens['bg-canvas']);
    assert.ok(fs.existsSync(path.join(root, '.kiln', 'brain', 'project-knowledge.json')));
    assert.ok(run.trace.events.some((event) => event.type === 'design'));
    assert.ok(run.trace.events.some((event) => event.type === 'ui-qa'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the injected preview bridge deduplicates console storms and emits a selected-element context', async () => {
  const source = fs.readFileSync(new URL('../public/__kiln_preview_bridge.js', import.meta.url), 'utf8');
  const dom = new JSDOM(
    '<!doctype html><html><head><title>Bridge</title></head><body><main><button id="save" aria-label="Save changes">Save changes</button><p>Telemetry fixture</p></main></body></html>',
    {
      runScripts: 'outside-only',
      pretendToBeVisual: true,
      url: 'http://127.0.0.1:4321/',
      virtualConsole: new VirtualConsole(),
    },
  );
  const { window } = dom;
  try {
    window.__events = [];
    window.postMessage = (event) => window.__events.push(event);
    window.eval(source);

    window.console.error('repeated failure');
    window.console.error('repeated failure');
    const consoleEvents = window.__events.filter((event) => event.type === 'CONSOLE_ERROR');
    assert.equal(consoleEvents.length, 1, 'the second identical error is suppressed');
    assert.equal(consoleEvents[0].payload.repeats, 1);
    await waitUntil(Date.now() + 2_050);
    window.console.error('repeated failure');
    const repeated = window.__events.filter((event) => event.type === 'CONSOLE_ERROR').at(-1);
    assert.equal(repeated.payload.repeats, 3, 'the next window carries the true repeat count');

    window.__kilnPreviewTelemetry.inspect(true);
    const button = window.document.getElementById('save');
    button.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
    const selected = window.__events.find((event) => event.type === 'ELEMENT_SELECTED');
    assert.ok(selected, JSON.stringify(window.__events));
    assert.equal(selected.payload.tag, 'button');
    assert.equal(selected.payload.role, 'button');
    assert.equal(selected.payload.name, 'Save changes');
    assert.equal(selected.payload.selector, '#save');
    assert.equal(typeof selected.payload.box.width, 'number');
    assert.equal(typeof selected.payload.computed.display, 'string');

    await waitFor(
      () => window.__events.some((event) => event.type === 'LAYOUT_HEALTH'),
      'the layout health event',
    );
    assert.ok(window.__kilnPreviewTelemetry.events.length <= 80);

    for (let index = 0; index < 50; index += 1) {
      window.console.error(`distinct bridge failure ${index}`);
    }
    assert.ok(window.__kilnPreviewTelemetry.events.length <= 80, 'the client ring stays bounded');
    await waitUntil(Date.now() + 1_100);
    window.console.error('post-storm status');
    await waitFor(
      () => window.__events.some((event) => event.payload && event.payload.droppedSinceLastPost > 0),
      'the dropped-event marker',
    );
  } finally {
    dom.window.close();
  }
});

test('telemetry JSONL loading tolerates a corrupt line and keeps the receiver bounded', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kiln-telemetry-'));
  try {
    const file = path.join(root, 'telemetry.jsonl');
    fs.writeFileSync(
      file,
      [
        JSON.stringify({ type: 'CONSOLE_ERROR', route: '/', payload: { message: 'first' } }),
        '{ this is not json',
        JSON.stringify({ type: 'NETWORK_ERROR', route: '/', payload: { message: 'GET /api/x returned 500' } }),
      ].join('\n'),
    );
    const receiver = readPreviewTelemetryFile(file);
    assert.ok(receiver.size >= 3);
    assert.ok(receiver.events().some((event) => event.message.includes('Unreadable telemetry line')));
    assert.ok(receiver.events().some((event) => event.type === 'NETWORK_ERROR'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
