import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const local = require('../desktop/local-runtime.js');
const ROOT = path.resolve(import.meta.dirname, '..');
const FAKE = path.join(ROOT, 'tests', 'fixtures', 'fake-llama-server.mjs');

// A tiny launcher so start() can spawn "llama-server" as one executable path.
function fakeServer(dir, extra = '') {
  const file = path.join(dir, process.platform === 'win32' ? 'fake.cmd' : 'fake.sh');
  const body =
    process.platform === 'win32'
      ? `@"${process.execPath}" "${FAKE}" %* ${extra}\r\n`
      : `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@" ${extra}\n`;
  fs.writeFileSync(file, body, { mode: 0o755 });
  return file;
}

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'kiln-local-'));

test('finds a nested llama-server and the newest model', () => {
  const dir = tmp();
  const { runtimeDir, modelsDir } = local.paths(dir);
  const name = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server';
  fs.mkdirSync(path.join(runtimeDir, 'llama-b1', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(runtimeDir, 'llama-b1', 'bin', name), '');
  fs.mkdirSync(modelsDir, { recursive: true });
  fs.writeFileSync(path.join(modelsDir, 'old.gguf'), '');
  fs.writeFileSync(path.join(modelsDir, 'notes.txt'), '');
  const later = path.join(modelsDir, 'kiln-new.gguf');
  fs.writeFileSync(later, '');
  fs.utimesSync(later, new Date(), new Date(Date.now() + 60_000));
  assert.equal(local.findServer(runtimeDir), path.join(runtimeDir, 'llama-b1', 'bin', name));
  assert.equal(local.findModel(modelsDir), later);
  assert.equal(local.findModel(path.join(dir, 'missing')), null);
  assert.equal(local.findServer(path.join(dir, 'missing')), null);
});

test('starts the server on loopback with a key and streams a reply', async () => {
  const runtime = await local.start({ server: fakeServer(tmp()), model: 'kiln.gguf', timeoutMs: 15_000 });
  try {
    const pieces = [];
    const reply = await local.chat(runtime, [{ role: 'user', content: 'hello' }], { onToken: (p) => pieces.push(p) });
    assert.equal(reply, 'You said: hello');
    assert.deepEqual(pieces, ['You said: ', 'hello']);
    // Without the per-launch key the server refuses.
    const anonymous = await fetch(`http://127.0.0.1:${runtime.port}/health`);
    assert.equal(anonymous.status, 401);
  } finally {
    runtime.stop();
  }
});

test('reports a server that exits instead of hanging', async () => {
  await assert.rejects(
    local.start({ server: fakeServer(tmp(), '--fail'), model: 'kiln.gguf', timeoutMs: 15_000 }),
    /exited \(3\).*failed to load model/,
  );
});

test('the offline chat uses the same system prompt Kiln was trained with', () => {
  const page = fs.readFileSync(path.join(ROOT, 'desktop', 'local', 'local.js'), 'utf8');
  const trainer = fs.readFileSync(path.join(ROOT, 'training', 'kiln_sft', 'train_sft.py'), 'utf8');
  const join = (text) => [...text.matchAll(/"([^"]*)"/g)].map((m) => m[1]).join('');
  const pageSystem = join(page.slice(page.indexOf('const SYSTEM'), page.indexOf(';', page.indexOf('const SYSTEM'))));
  const trainerSystem = join(trainer.slice(trainer.indexOf('SYSTEM = ('), trainer.indexOf(')', trainer.indexOf('SYSTEM = ('))));
  assert.ok(pageSystem.length > 50);
  assert.equal(pageSystem, trainerSystem);
});

test('the hosted window keeps an empty preload; only the offline page gets the bridge', () => {
  const hosted = fs.readFileSync(path.join(ROOT, 'desktop', 'preload.js'), 'utf8');
  assert.doesNotMatch(hosted, /require\(|contextBridge/);
  const main = fs.readFileSync(path.join(ROOT, 'desktop', 'main.js'), 'utf8');
  assert.match(main, /preload-local\.js/);
  assert.match(main, /fromLocalPage\(event\)/);
  const html = fs.readFileSync(path.join(ROOT, 'desktop', 'local', 'index.html'), 'utf8');
  assert.match(html, /connect-src 'none'/);
});
