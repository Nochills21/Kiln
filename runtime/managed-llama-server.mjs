import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';

const DEFAULT_STARTUP_TIMEOUT_MS = 120_000;
const MAX_LOG_CHARS = 12_000;

function boundedInteger(value, name, min, max, fallback) {
  const number = value === undefined || value === '' ? fallback : Number(value);
  if (!Number.isInteger(number) || number < min || number > max) {
    throw new RangeError(name + ' must be an integer from ' + min + ' to ' + max);
  }
  return number;
}

function pushLog(buffer, chunk) {
  const value = buffer + String(chunk || '');
  return value.length > MAX_LOG_CHARS ? value.slice(-MAX_LOG_CHARS) : value;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function collectStream(stream, get, set) {
  if (!stream || typeof stream.on !== 'function') return;
  stream.on('data', (chunk) => set(pushLog(get(), chunk)));
}

export function buildLlamaServerArgs({
  modelPath,
  host = '127.0.0.1',
  port = 18080,
  alias = 'kiln-local',
  apiKey,
  contextSize = 4096,
  threads = 4,
  gpuLayers = 0,
  parallel = 1,
} = {}) {
  if (host !== '127.0.0.1') throw new Error('managed llama-server must bind to 127.0.0.1');
  if (typeof modelPath !== 'string' || !path.isAbsolute(modelPath)) {
    throw new TypeError('modelPath must be an absolute file path');
  }
  if (typeof alias !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(alias)) {
    throw new TypeError('model alias must be 1-80 safe identifier characters');
  }
  if (typeof apiKey !== 'string' || apiKey.length < 32 || /[\s,]/.test(apiKey)) {
    throw new TypeError('managed API key must contain at least 32 characters and no spaces or commas');
  }
  const safePort = boundedInteger(port, 'port', 1024, 65535, 18080);
  const safeContext = boundedInteger(contextSize, 'contextSize', 256, 262144, 4096);
  const safeThreads = boundedInteger(threads, 'threads', 1, 128, 4);
  const safeGpuLayers = boundedInteger(gpuLayers, 'gpuLayers', 0, 999, 0);
  const safeParallel = boundedInteger(parallel, 'parallel', 1, 8, 1);

  return [
    '--model', modelPath,
    '--host', host,
    '--port', String(safePort),
    '--alias', alias,
    '--api-key', apiKey,
    '--ctx-size', String(safeContext),
    '--threads', String(safeThreads),
    '--n-gpu-layers', String(safeGpuLayers),
    '--parallel', String(safeParallel),
    '--no-webui',
  ];
}

export function resolveManagedRuntimeConfig(env = process.env, { cpuCount = os.cpus().length } = {}) {
  const binary = String(env.KILN_LLAMA_SERVER_PATH || '').trim();
  const model = String(env.KILN_MANAGED_MODEL_PATH || '').trim();
  if (!binary) throw new Error('Set KILN_LLAMA_SERVER_PATH to the llama-server executable');
  if (!model) throw new Error('Set KILN_MANAGED_MODEL_PATH to a local GGUF model file');

  const modelPath = path.resolve(model);
  if (!fs.existsSync(modelPath) || !fs.statSync(modelPath).isFile()) {
    throw new Error('KILN_MANAGED_MODEL_PATH must point to an existing model file');
  }
  if (path.extname(modelPath).toLowerCase() !== '.gguf') {
    throw new Error('KILN_MANAGED_MODEL_PATH must point to a .gguf file');
  }

  const hasPathSeparator = binary.includes('/') || binary.includes('\\');
  const binaryPath = hasPathSeparator ? path.resolve(binary) : binary;
  if (hasPathSeparator && (!fs.existsSync(binaryPath) || !fs.statSync(binaryPath).isFile())) {
    throw new Error('KILN_LLAMA_SERVER_PATH does not point to an existing executable file');
  }

  const alias = String(env.KILN_MANAGED_MODEL_ALIAS || 'kiln-local').trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(alias)) {
    throw new Error('KILN_MANAGED_MODEL_ALIAS must be a safe 1-80 character model id');
  }
  const port = boundedInteger(env.KILN_MANAGED_PORT, 'KILN_MANAGED_PORT', 1024, 65535, 18080);
  const contextSize = boundedInteger(env.KILN_MANAGED_CONTEXT, 'KILN_MANAGED_CONTEXT', 256, 262144, 4096);
  const threads = boundedInteger(
    env.KILN_MANAGED_THREADS,
    'KILN_MANAGED_THREADS',
    1,
    128,
    Math.max(1, Math.min(Number(cpuCount) || 4, 8)),
  );
  const gpuLayers = boundedInteger(env.KILN_MANAGED_GPU_LAYERS, 'KILN_MANAGED_GPU_LAYERS', 0, 999, 0);
  const parallel = boundedInteger(env.KILN_MANAGED_PARALLEL, 'KILN_MANAGED_PARALLEL', 1, 8, 1);
  const startupTimeoutMs = boundedInteger(
    env.KILN_MANAGED_STARTUP_TIMEOUT_MS,
    'KILN_MANAGED_STARTUP_TIMEOUT_MS',
    1_000,
    900_000,
    DEFAULT_STARTUP_TIMEOUT_MS,
  );

  return Object.freeze({
    binaryPath,
    modelPath,
    alias,
    host: '127.0.0.1',
    port,
    contextSize,
    threads,
    gpuLayers,
    parallel,
    startupTimeoutMs,
    baseUrl: 'http://127.0.0.1:' + port + '/v1',
    healthUrl: 'http://127.0.0.1:' + port + '/health',
  });
}

async function fetchProbe(fetchImpl, url, options, timeoutMs = 1_500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function checkReady({ fetchImpl, healthUrl, baseUrl, alias, apiKey }) {
  const health = await fetchProbe(fetchImpl, healthUrl, { method: 'GET', redirect: 'error' });
  if (health.status !== 200) return false;

  const response = await fetchProbe(fetchImpl, baseUrl + '/models', {
    method: 'GET',
    redirect: 'error',
    headers: { authorization: 'Bearer ' + apiKey },
  });
  if (!response.ok) return false;
  let payload;
  try {
    payload = await response.json();
  } catch {
    return false;
  }
  return Array.isArray(payload?.data)
    && payload.data.some((entry) => entry?.id === alias);
}

export async function startManagedLlamaServer({
  env = process.env,
  spawnImpl = spawn,
  fetchImpl = globalThis.fetch,
  processImpl = process,
  startupTimeoutMs,
} = {}) {
  if (typeof spawnImpl !== 'function') throw new TypeError('spawn implementation is required');
  if (typeof fetchImpl !== 'function') throw new TypeError('fetch implementation is required');

  const config = resolveManagedRuntimeConfig(env);
  const timeoutMs = startupTimeoutMs === undefined
    ? config.startupTimeoutMs
    : boundedInteger(startupTimeoutMs, 'startupTimeoutMs', 1_000, 900_000, config.startupTimeoutMs);
  const apiKey = crypto.randomBytes(32).toString('base64url');
  const args = buildLlamaServerArgs({ ...config, apiKey });

  let child;
  try {
    child = spawnImpl(config.binaryPath, args, {
      cwd: path.dirname(config.modelPath),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      shell: false,
    });
  } catch (error) {
    throw new Error('could not start llama-server: ' + (error instanceof Error ? error.message : String(error)));
  }

  let stdout = '';
  let stderr = '';
  let exitInfo = null;
  let childError = null;
  let stopPromise = null;
  let parentExitHandler;
  const closePromise = new Promise((resolve) => {
    child.once('close', (code, signal) => {
      exitInfo = { code, signal };
      resolve(exitInfo);
    });
  });
  child.once('error', (error) => {
    childError = error;
  });
  collectStream(child.stdout, () => stdout, (value) => { stdout = value; });
  collectStream(child.stderr, () => stderr, (value) => { stderr = value; });

  const terminate = async (graceMs = 3_000) => {
    if (exitInfo || child.exitCode != null) return;
    try { child.kill('SIGTERM'); } catch { /* process may have exited */ }
    await Promise.race([closePromise, delay(graceMs)]);
    if (!exitInfo && child.exitCode == null) {
      try { child.kill('SIGKILL'); } catch { /* process may have exited */ }
      await Promise.race([closePromise, delay(1_000)]);
    }
  };

  const stop = () => {
    if (!stopPromise) {
      stopPromise = (async () => {
        await terminate();
        if (parentExitHandler) processImpl.removeListener('exit', parentExitHandler);
      })();
    }
    return stopPromise;
  };

  parentExitHandler = () => {
    if (!exitInfo && child.exitCode == null) {
      try { child.kill('SIGTERM'); } catch { /* process may have exited */ }
    }
  };
  processImpl.once('exit', parentExitHandler);

  const deadline = Date.now() + timeoutMs;
  let ready = false;
  let lastProbeError = null;
  try {
    while (Date.now() < deadline) {
      if (childError) throw new Error('llama-server process error: ' + childError.message);
      if (exitInfo || child.exitCode != null) {
        throw new Error(
          'llama-server exited before loading the model (code '
          + String(exitInfo?.code ?? child.exitCode)
          + ', signal ' + String(exitInfo?.signal ?? 'none') + ').',
        );
      }
      try {
        ready = await checkReady({
          fetchImpl,
          healthUrl: config.healthUrl,
          baseUrl: config.baseUrl,
          alias: config.alias,
          apiKey,
        });
      } catch (error) {
        lastProbeError = error;
      }
      if (ready) break;
      await delay(200);
    }
    if (!ready) {
      const detail = [stderr.trim(), stdout.trim()].filter(Boolean).join('\n').slice(-4_000);
      throw new Error(
        'llama-server did not become ready within ' + timeoutMs + 'ms. '
        + (lastProbeError ? 'Last health probe: ' + lastProbeError.message + '. ' : '')
        + (detail ? 'Server output: ' + detail : 'Check the executable, model file and available memory.'),
      );
    }
  } catch (error) {
    await stop();
    throw error;
  }

  return Object.freeze({
    ...config,
    apiKey,
    pid: child.pid ?? null,
    stop,
    status() {
      return {
        ready: ready && !exitInfo && child.exitCode == null,
        pid: child.pid ?? null,
        exit: exitInfo,
        stdout,
        stderr,
      };
    },
  });
}

async function inspectLoopbackPort(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    server.once('error', (error) => {
      finish({ available: false, error: error.code || error.message });
    });
    server.listen(port, '127.0.0.1', () => {
      server.close((error) => {
        finish({ available: !error, error: error ? error.message : null });
      });
    });
  });
}

/** Local preflight. It does not start the model server or load model weights. */
export async function inspectManagedRuntime({
  env = process.env,
  spawnSyncImpl = spawnSync,
} = {}) {
  let config;
  try {
    config = resolveManagedRuntimeConfig(env);
  } catch (error) {
    return {
      format: 'kiln-managed-runtime-doctor-v1',
      ok: false,
      checks: [{
        name: 'configuration',
        ok: false,
        detail: error instanceof Error ? error.message : String(error),
      }],
    };
  }

  let modelBytes = 0;
  try {
    modelBytes = fs.statSync(config.modelPath).size;
  } catch {
    // resolveManagedRuntimeConfig already checks this; keep the report defensive.
  }

  let binaryProbe;
  try {
    binaryProbe = spawnSyncImpl(config.binaryPath, ['--help'], {
      cwd: path.dirname(config.modelPath),
      encoding: 'utf8',
      timeout: 5_000,
      maxBuffer: 512 * 1024,
      windowsHide: true,
      shell: false,
    });
  } catch (error) {
    binaryProbe = { error };
  }
  const helpText = String(binaryProbe?.stdout || '') + '\n' + String(binaryProbe?.stderr || '');
  const executableReady = !binaryProbe?.error
    && (binaryProbe?.status === 0 || binaryProbe?.status === 1)
    && helpText.includes('--model')
    && helpText.includes('--host')
    && helpText.includes('--port');

  const port = await inspectLoopbackPort(config.port);
  const freeRamGb = Number((os.freemem() / (1024 ** 3)).toFixed(2));
  const modelFileGb = Number((modelBytes / (1024 ** 3)).toFixed(3));
  const checks = [
    {
      name: 'model-file',
      ok: modelBytes > 0,
      detail: config.modelPath + ' (' + modelBytes + ' bytes)',
    },
    {
      name: 'llama-server',
      ok: executableReady,
      detail: executableReady
        ? config.binaryPath + ' exposes model/host/port options'
        : (binaryProbe?.error?.message || 'binary could not be verified as a compatible llama-server; run llama-server --help'),
    },
    {
      name: 'loopback-port',
      ok: port.available,
      detail: port.available
        ? '127.0.0.1:' + config.port + ' is available'
        : '127.0.0.1:' + config.port + ' is unavailable (' + String(port.error || 'bind failed') + ')',
    },
  ];

  return {
    format: 'kiln-managed-runtime-doctor-v1',
    ok: checks.every((check) => check.ok),
    checks,
    config: {
      executable: config.binaryPath,
      modelPath: config.modelPath,
      modelAlias: config.alias,
      host: config.host,
      port: config.port,
      contextSize: config.contextSize,
      threads: config.threads,
      gpuLayers: config.gpuLayers,
      parallel: config.parallel,
      startupTimeoutMs: config.startupTimeoutMs,
    },
    resources: {
      freeRamGb,
      modelFileGb,
      note: 'GGUF file size is not a complete RAM estimate. A successful preflight does not guarantee the model will load on this machine.',
    },
    sideEffects: 'No model server started; no weights loaded; no network requests made.',
  };
}

