import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import net from 'node:net';

import {
  buildLlamaServerArgs,
  inspectManagedRuntime,
  resolveManagedRuntimeConfig,
  startManagedLlamaServer,
} from '../agent/runtime/managed-llama-server.mjs';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'kiln-managed-runtime-'));
const MODEL = path.join(TMP, 'kiln-test.gguf');
const BINARY = path.join(TMP, process.platform === 'win32' ? 'llama-server.exe' : 'llama-server');
fs.writeFileSync(MODEL, 'test fixture; not a real model');
fs.writeFileSync(BINARY, 'test fixture; not an executable');

test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));

function validEnv(overrides = {}) {
  return {
    KILN_LLAMA_SERVER_PATH: BINARY,
    KILN_MANAGED_MODEL_PATH: MODEL,
    KILN_MANAGED_MODEL_ALIAS: 'kiln-test-model',
    KILN_MANAGED_PORT: '18123',
    KILN_MANAGED_CONTEXT: '2048',
    KILN_MANAGED_THREADS: '3',
    KILN_MANAGED_GPU_LAYERS: '0',
    KILN_MANAGED_PARALLEL: '1',
    ...overrides,
  };
}

function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.pid = 43210;
  child.exitCode = null;
  child.kills = [];
  child.kill = (signal) => {
    child.kills.push(signal);
    child.exitCode = 0;
    setImmediate(() => child.emit('close', 0, signal));
    return true;
  };
  return child;
}

function fakeProcess() {
  const emitter = new EventEmitter();
  return emitter;
}

test('managed runtime config requires a local GGUF and bounded runtime settings', () => {
  const config = resolveManagedRuntimeConfig(validEnv(), { cpuCount: 12 });
  assert.equal(config.host, '127.0.0.1');
  assert.equal(config.port, 18123);
  assert.equal(config.contextSize, 2048);
  assert.equal(config.threads, 3);
  assert.equal(config.baseUrl, 'http://127.0.0.1:18123/v1');
  assert.equal(config.healthUrl, 'http://127.0.0.1:18123/health');

  assert.throws(() => resolveManagedRuntimeConfig({}), /KILN_LLAMA_SERVER_PATH/);
  assert.throws(
    () => resolveManagedRuntimeConfig(validEnv({ KILN_MANAGED_MODEL_PATH: path.join(TMP, 'missing.gguf') })),
    /existing model file/,
  );
  assert.throws(
    () => resolveManagedRuntimeConfig(validEnv({ KILN_MANAGED_MODEL_PATH: BINARY })),
    /\.gguf file/,
  );
  assert.throws(
    () => resolveManagedRuntimeConfig(validEnv({ KILN_MANAGED_PORT: '80' })),
    /KILN_MANAGED_PORT/,
  );
});

test('llama-server arguments are loopback-only, bounded and API-key protected', () => {
  const args = buildLlamaServerArgs({
    modelPath: MODEL,
    host: '127.0.0.1',
    port: 18123,
    alias: 'kiln-test-model',
    apiKey: 'a'.repeat(48),
    contextSize: 2048,
    threads: 3,
    gpuLayers: 0,
    parallel: 1,
  });
  assert.ok(args.includes('--host'));
  assert.equal(args[args.indexOf('--host') + 1], '127.0.0.1');
  assert.equal(args[args.indexOf('--api-key') + 1], 'a'.repeat(48));
  assert.ok(args.includes('--no-webui'));
  assert.throws(() => buildLlamaServerArgs({
    modelPath: MODEL,
    host: '0.0.0.0',
    apiKey: 'a'.repeat(48),
  }), /127.0.0.1/);
  assert.throws(() => buildLlamaServerArgs({
    modelPath: MODEL,
    apiKey: 'short',
  }), /at least 32 characters/);
});

test('managed server starts without a shell, waits for authenticated model readiness, and stops', async () => {
  const child = fakeChild();
  const processStub = fakeProcess();
  let spawnRecord;
  const fetchCalls = [];
  const runtime = await startManagedLlamaServer({
    env: validEnv(),
    processImpl: processStub,
    spawnImpl: (command, args, options) => {
      spawnRecord = { command, args, options };
      return child;
    },
    fetchImpl: async (url, options) => {
      fetchCalls.push({ url, options });
      if (url.endsWith('/health')) return new Response('', { status: 200 });
      return new Response(JSON.stringify({
        data: [{ id: 'kiln-test-model', object: 'model' }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });

  assert.equal(spawnRecord.command, BINARY);
  assert.equal(spawnRecord.options.shell, false);
  assert.equal(spawnRecord.options.windowsHide, true);
  assert.deepEqual(spawnRecord.options.stdio, ['ignore', 'pipe', 'pipe']);
  assert.equal(spawnRecord.args[spawnRecord.args.indexOf('--host') + 1], '127.0.0.1');
  assert.equal(runtime.baseUrl, 'http://127.0.0.1:18123/v1');
  assert.equal(runtime.pid, 43210);
  assert.equal(runtime.status().ready, true);
  assert.equal(runtime.apiKey.length >= 32, true);
  assert.equal(Object.hasOwn(runtime, 'args'), false, 'do not expose command args containing the API key');
  assert.equal(fetchCalls[1].options.headers.authorization, 'Bearer ' + runtime.apiKey);

  await runtime.stop();
  assert.deepEqual(child.kills, ['SIGTERM']);
  assert.equal(runtime.status().ready, false);
  assert.equal(processStub.listenerCount('exit'), 0);
});

test('managed server rejects early process exit and reports startup failure', async () => {
  const child = fakeChild();
  const processStub = fakeProcess();
  const spawnImpl = () => {
    setImmediate(() => {
      child.exitCode = 2;
      child.emit('close', 2, null);
    });
    return child;
  };
  await assert.rejects(
    startManagedLlamaServer({
      env: validEnv(),
      processImpl: processStub,
      spawnImpl,
      fetchImpl: async () => new Response('', { status: 503 }),
    }),
    /exited before loading the model/,
  );
  assert.equal(processStub.listenerCount('exit'), 0);
});

test('managed runtime startup timeout terminates a server that never becomes healthy', async () => {
  const child = fakeChild();
  const processStub = fakeProcess();
  await assert.rejects(
    startManagedLlamaServer({
      env: validEnv(),
      processImpl: processStub,
      spawnImpl: () => child,
      fetchImpl: async () => new Response('', { status: 503 }),
      startupTimeoutMs: 1000,
    }),
    /did not become ready within 1000ms/,
  );
  assert.deepEqual(child.kills, ['SIGTERM']);
  assert.equal(processStub.listenerCount('exit'), 0);
});



async function allocateFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close((error) => error ? reject(error) : resolve(port));
    });
  });
}

test('runtime doctor validates model, llama-server options and loopback port without starting inference', async () => {
  const port = await allocateFreePort();
  const calls = [];
  const report = await inspectManagedRuntime({
    env: validEnv({ KILN_MANAGED_PORT: String(port) }),
    spawnSyncImpl: (command, args, options) => {
      calls.push({ command, args, options });
      return {
        status: 0,
        stdout: 'llama-server options: --model FNAME --host HOST --port PORT',
        stderr: '',
      };
    },
  });

  assert.equal(report.ok, true);
  assert.deepEqual(report.checks.map((entry) => entry.ok), [true, true, true]);
  assert.equal(report.config.host, '127.0.0.1');
  assert.equal(report.config.port, port);
  assert.equal(report.resources.modelFileGb >= 0, true);
  assert.match(report.sideEffects, /No model server started/);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args, ['--help']);
  assert.equal(calls[0].options.shell, false);
  assert.equal(calls[0].options.timeout, 5_000);
});

test('runtime doctor returns a failed report when managed configuration is absent', async () => {
  let spawnCalls = 0;
  const report = await inspectManagedRuntime({
    env: {},
    spawnSyncImpl: () => { spawnCalls += 1; return { status: 0, stdout: '--model --host --port' }; },
  });
  assert.equal(report.ok, false);
  assert.equal(report.checks[0].name, 'configuration');
  assert.match(report.checks[0].detail, /KILN_LLAMA_SERVER_PATH/);
  assert.equal(spawnCalls, 0);
});
