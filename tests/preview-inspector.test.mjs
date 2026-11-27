import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { JSDOM, VirtualConsole } from 'jsdom';
import {
  kilnSourceTagPlugin,
  transformJsxSource,
} from '../src/core/preview/jsx-source-plugin.mjs';
import {
  buildElementSelection,
  installPreviewInspector,
  parseKilnSource,
} from '../src/core/preview/inspector-client.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');

async function waitFor(predicate, label, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test('the JSX source transform tags intrinsic elements only and keeps original positions', () => {
  const source = [
    'export function Card() {',
    '  return (',
    '    <section className="card">',
    '      <Card title="x" />',
    '      <motion.div />',
    '      <button data-kiln-source="manual">Save</button>',
    '      <>',
    '        <span>Text</span>',
    '      </>',
    '    </section>',
    '  );',
    '}',
  ].join('\n');
  const result = transformJsxSource(source, { filename: 'src/Card.tsx', root: ROOT });
  assert.ok(result);
  assert.equal(result.tagged, 2);
  assert.match(result.code, /<section data-kiln-source="src\/Card\.tsx:3:5"/);
  assert.match(result.code, /<span data-kiln-source="src\/Card\.tsx:8:9"/);
  assert.match(result.code, /<Card title="x" \/>/);
  assert.match(result.code, /<motion\.div \/>/);
  assert.match(result.code, /data-kiln-source="manual"/);
  assert.ok(result.map);
  assert.equal(result.map.sources[0], 'src/Card.tsx');

  const second = transformJsxSource(result.code, { filename: 'src/Card.tsx', root: ROOT });
  assert.equal(second.tagged, 0, 'the transform is idempotent');
});

test('the source plugin is dev-only and skips node_modules and non-JSX files', () => {
  const plugin = kilnSourceTagPlugin({ root: ROOT });
  assert.equal(plugin.enforce, 'pre');
  assert.equal(plugin.apply, 'serve');
  const previous = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = 'development';
    const tagged = plugin.transform('const x = <div />;', path.join(ROOT, 'src/App.tsx'));
    assert.match(tagged.code, /src\/App\.tsx/);
    assert.equal(plugin.transform('<div />', path.join(ROOT, 'node_modules/pkg/App.tsx')), null);
    assert.equal(plugin.transform('<div />', path.join(ROOT, 'src/App.css')), null);
    process.env.NODE_ENV = 'production';
    assert.equal(plugin.transform('const x = <div />;', path.join(ROOT, 'src/App.tsx')), null);
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  }
});

test('selection payload resolves the nearest source and captures layout context', () => {
  const dom = new JSDOM(
    '<!doctype html><html><body><main style="display:flex;gap:12px"><button id="save" class="primary"><span>Save</span></button></main></body></html>',
    { pretendToBeVisual: true, url: 'http://127.0.0.1:4321/' },
  );
  try {
    const { window } = dom;
    const button = window.document.getElementById('save');
    button.setAttribute('data-kiln-source', 'src/Save.tsx:12:7');
    const selected = buildElementSelection(button, { win: window });
    assert.deepEqual(selected.source, { file: 'src/Save.tsx', line: 12, col: 7 });
    assert.equal(selected.tagName, 'button');
    assert.equal(selected.id, 'save');
    assert.equal(selected.className, 'primary');
    assert.equal(selected.textPreview, 'Save');
    assert.equal(selected.textPreview.length <= 120, true);
    assert.equal(typeof selected.computedStyles.display, 'string');
    assert.match(selected.parentLayoutContext, /display: flex/);
    assert.match(selected.parentLayoutContext, /gap: 12px/);
    assert.match(selected.outerHtmlSnippet, /data-kiln-source/);
    assert.equal(selected.outerHtmlSnippet.length <= 500, true);

    const span = button.querySelector('span');
    assert.equal(buildElementSelection(span, { win: window }).source.file, 'src/Save.tsx');
    for (let index = 0; index < 5; index += 1) {
      const wrapper = window.document.createElement('div');
      span?.appendChild(wrapper);
    }
    assert.deepEqual(parseKilnSource('C:\\app\\src\\Card.tsx:3:4'), {
      file: 'C:/app/src/Card.tsx',
      line: 3,
      col: 4,
    });
  } finally {
    dom.window.close();
  }
});

test('the inspector overlay lives in a shadow root and capture-time click selects without bubbling', () => {
  const dom = new JSDOM(
    '<!doctype html><html><body><main><button id="save" data-kiln-source="src/Save.tsx:4:2">Save</button></main></body></html>',
    { pretendToBeVisual: true, url: 'http://127.0.0.1:4321/' },
  );
  try {
    const { window } = dom;
    const button = window.document.getElementById('save');
    let selected = null;
    let bubbled = false;
    button.addEventListener('click', () => {
      bubbled = true;
    });
    const controller = installPreviewInspector(window, {
      onSelect: (payload) => {
        selected = payload;
      },
    });
    controller.setEnabled(true);
    assert.equal(controller.enabled, true);
    const host = window.document.getElementById('kiln-inspector-overlay');
    assert.ok(host);
    assert.ok(host.shadowRoot);
    assert.equal(host.style.pointerEvents, 'none');
    assert.equal(host.style.zIndex, '2147483647');
    button.dispatchEvent(
      new window.MouseEvent('click', { bubbles: true, cancelable: true }),
    );
    assert.equal(bubbled, false, 'capture listener stops the app click');
    assert.equal(selected.source.file, 'src/Save.tsx');
    assert.equal(selected.tagName, 'button');
    assert.equal(controller.enabled, false);
    controller.destroy();
  } finally {
    dom.window.close();
  }
});

test('bridge v2 enforces the nonce, batches telemetry and reports hydration/network failures', async () => {
  const source = fs.readFileSync(new URL('../public/__kiln_preview_bridge.js', import.meta.url), 'utf8');
  const dom = new JSDOM(
    '<!doctype html><html><head><title>Bridge v2</title></head><body><main><button id="save" data-kiln-source="src/Save.tsx:2:3">Save</button></main></body></html>',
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
    window.fetch = async () => ({
      status: 503,
      url: 'http://127.0.0.1:4321/api/fail',
      clone() {
        return { text: async () => 'unavailable' };
      },
    });
    window.eval(source);

    const send = (data) =>
      window.dispatchEvent(
        new window.MessageEvent('message', { data, source: window }),
      );
    send({ source: 'kiln-preview-parent', type: 'KILN_BRIDGE_INIT', nonce: 'nonce-123456' });
    assert.equal(window.__kilnPreviewTelemetry.nonce, 'nonce-123456');
    send({
      source: 'kiln-preview-parent',
      type: 'KILN_INSPECTOR_TOGGLE',
      nonce: 'wrong-nonce',
      payload: { enabled: true },
    });
    assert.equal(window.__kilnPreviewTelemetry.inspectEnabled, undefined);
    assert.equal(window.document.documentElement.style.cursor, '');

    window.console.error('Hydration failed because the server rendered HTML did not match');
    await window.fetch('/api/fail', { method: 'GET' });
    await waitFor(
      () => window.__events.some((event) => event.type === 'NETWORK_ERROR'),
      'the network error event',
    );
    const hydration = window.__events.find((event) => event.type === 'HYDRATION_MISMATCH');
    const network = window.__events.find((event) => event.type === 'NETWORK_ERROR');
    assert.ok(hydration, 'hydration mismatch is forwarded');
    assert.equal(hydration.nonce, 'nonce-123456');
    assert.ok(network, 'a failed fetch is forwarded');
    assert.equal(network.payload.status, 503);
    assert.equal(typeof network.payload.durationMs, 'number');

    window.__kilnPreviewTelemetry.inspect(true);
    assert.equal(window.document.documentElement.style.cursor, 'crosshair');
    const button = window.document.getElementById('save');
    button.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
    const command = window.__events.find((event) => event.type === 'KILN_ELEMENT_SELECTED');
    assert.ok(command, JSON.stringify(window.__events.map((event) => event.type)));
    assert.equal(command.nonce, 'nonce-123456');
    assert.deepEqual({ ...command.payload.source }, { file: 'src/Save.tsx', line: 2, col: 3 });
    assert.equal(command.payload.tagName, 'button');
    assert.equal(command.payload.boundingBox.width >= 0, true);
    assert.equal(typeof command.payload.computedStyles.display, 'string');
    assert.equal(typeof command.payload.parentLayoutContext, 'string');
    assert.match(command.payload.outerHtmlSnippet, /button/);

    await waitFor(
      () => window.__events.some((event) => event.type === 'KILN_TELEMETRY_BATCH'),
      'the telemetry batch',
    );
    const batch = window.__events.find((event) => event.type === 'KILN_TELEMETRY_BATCH');
    assert.ok(batch, 'events leave in a batch');
    assert.equal(batch.nonce, 'nonce-123456');
    assert.ok(Array.isArray(batch.payload.events));
    assert.ok(batch.payload.events.some((event) => event.type === 'HYDRATION_MISMATCH'));
  } finally {
    dom.window.close();
  }
});
