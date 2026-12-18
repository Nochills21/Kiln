import { spawn as nodeSpawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPOSITORY_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const DEFAULT_TIMEOUT_MS = 180_000;
const READY_TIMEOUT_MS = 120_000;

function pythonExecutable(env) {
  const configured = String(env.KILN_PYTHON || '').trim();
  if (configured) return configured;
  return process.platform === 'win32' ? 'python' : 'python3';
}

/**
 * Start one resident, same-machine KACF process and speak JSONL over stdio.
 * No network socket, HTTP endpoint, cloud fallback or shell command is used.
 */
export function createKacfRuntimeClient({
  root = process.cwd(),
  env = process.env,
  spawnImpl = nodeSpawn,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  readyTimeoutMs = READY_TIMEOUT_MS,
} = {}) {
  if (typeof spawnImpl !== 'function') throw new TypeError('spawnImpl must be a function');
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 600_000) {
    throw new RangeError('timeoutMs must be between 1000 and 600000');
  }
  if (!Number.isInteger(readyTimeoutMs) || readyTimeoutMs < 1_000 || readyTimeoutMs > 300_000) {
    throw new RangeError('readyTimeoutMs must be between 1000 and 300000');
  }

  const checkpointValue = String(env.KILN_KACF_CHECKPOINT || '').trim();
  if (!checkpointValue) {
    throw new Error(
      'Set KILN_KACF_CHECKPOINT to a trained local KACF .pt checkpoint before using --adapter kacf.',
    );
  }
  const checkpoint = path.resolve(root, checkpointValue);
  const device = String(env.KILN_KACF_DEVICE || 'auto').trim();
  if (!['auto', 'cpu', 'cuda'].includes(device)) {
    throw new Error('KILN_KACF_DEVICE must be auto, cpu or cuda');
  }
  const quantization = String(env.KILN_KACF_QUANTIZATION || 'none').trim();
  if (!['none', 'int8-dynamic', 'int4-groupwise'].includes(quantization)) {
    throw new Error('KILN_KACF_QUANTIZATION must be none, int8-dynamic or int4-groupwise');
  }
  if (quantization !== 'none' && device === 'cuda') {
    throw new Error('KILN_KACF_QUANTIZATION requires KILN_KACF_DEVICE=cpu or auto');
  }
  const int4TileGroups = env.KILN_KACF_INT4_TILE_GROUPS === undefined
    || env.KILN_KACF_INT4_TILE_GROUPS === ''
    ? 4
    : Number(env.KILN_KACF_INT4_TILE_GROUPS);
  if (!Number.isInteger(int4TileGroups) || int4TileGroups < 1 || int4TileGroups > 256) {
    throw new Error('KILN_KACF_INT4_TILE_GROUPS must be an integer from 1 to 256');
  }
  const int4Backend = String(env.KILN_KACF_INT4_BACKEND || 'pytorch').trim();
  if (!['pytorch', 'native'].includes(int4Backend)) {
    throw new Error('KILN_KACF_INT4_BACKEND must be pytorch or native');
  }
  if (int4Backend === 'native' && quantization !== 'int4-groupwise') {
    throw new Error('KILN_KACF_INT4_BACKEND=native requires KILN_KACF_QUANTIZATION=int4-groupwise');
  }
  const cachePrecision = String(env.KILN_KACF_KV_CACHE_PRECISION || 'fp32').trim();
  if (!['fp32', 'fp16', 'bf16', 'int8'].includes(cachePrecision)) {
    throw new Error('KILN_KACF_KV_CACHE_PRECISION must be fp32, fp16, bf16 or int8');
  }
  const rawMemoryBudget = env.KILN_KACF_MEMORY_BUDGET_MB;
  const memoryBudgetMb = rawMemoryBudget === undefined || rawMemoryBudget === ''
    ? null
    : Number(rawMemoryBudget);
  if (memoryBudgetMb !== null
    && (!Number.isInteger(memoryBudgetMb) || memoryBudgetMb < 1 || memoryBudgetMb > 1_048_576)) {
    throw new Error('KILN_KACF_MEMORY_BUDGET_MB must be an integer from 1 to 1048576');
  }
  const rawExpertResidency = env.KILN_KACF_EXPERT_RESIDENCY_MB;
  const expertResidencyMb = rawExpertResidency === undefined || rawExpertResidency === ''
    ? null
    : Number(rawExpertResidency);
  if (expertResidencyMb !== null
    && (!Number.isInteger(expertResidencyMb) || expertResidencyMb < 1 || expertResidencyMb > 1_048_576)) {
    throw new Error('KILN_KACF_EXPERT_RESIDENCY_MB must be an integer from 1 to 1048576');
  }
  if (expertResidencyMb !== null && device === 'cpu') {
    throw new Error('KILN_KACF_EXPERT_RESIDENCY_MB requires KILN_KACF_DEVICE=cuda or auto');
  }
  if (expertResidencyMb !== null && quantization !== 'none') {
    throw new Error('KILN_KACF_EXPERT_RESIDENCY_MB cannot be combined with CPU weight quantization');
  }
  const rawExpertPrefetch = env.KILN_KACF_EXPERT_PREFETCH_MB;
  const expertPrefetchMb = rawExpertPrefetch === undefined || rawExpertPrefetch === ''
    ? null
    : Number(rawExpertPrefetch);
  if (expertPrefetchMb !== null
    && (!Number.isInteger(expertPrefetchMb) || expertPrefetchMb < 1 || expertPrefetchMb > 1_048_576)) {
    throw new Error('KILN_KACF_EXPERT_PREFETCH_MB must be an integer from 1 to 1048576');
  }
  if (expertPrefetchMb !== null && expertResidencyMb === null) {
    throw new Error('KILN_KACF_EXPERT_PREFETCH_MB requires KILN_KACF_EXPERT_RESIDENCY_MB');
  }
  const rawExpertPinnedHost = env.KILN_KACF_EXPERT_PINNED_HOST_MB;
  const expertPinnedHostMb = rawExpertPinnedHost === undefined || rawExpertPinnedHost === ''
    ? null
    : Number(rawExpertPinnedHost);
  if (expertPinnedHostMb !== null
    && (!Number.isInteger(expertPinnedHostMb) || expertPinnedHostMb < 1 || expertPinnedHostMb > 1_048_576)) {
    throw new Error('KILN_KACF_EXPERT_PINNED_HOST_MB must be an integer from 1 to 1048576');
  }
  if (expertPinnedHostMb !== null && expertResidencyMb === null) {
    throw new Error('KILN_KACF_EXPERT_PINNED_HOST_MB requires KILN_KACF_EXPERT_RESIDENCY_MB');
  }
  const rawThreads = env.KILN_KACF_THREADS;
  const threads = rawThreads === undefined || rawThreads === ''
    ? null
    : Number(rawThreads);
  if (threads !== null && (!Number.isInteger(threads) || threads < 1 || threads > 256)) {
    throw new Error('KILN_KACF_THREADS must be an integer from 1 to 256');
  }

  let child = null;
  let lineReader = null;
  let startupPromise = null;
  let startupResolve = null;
  let startupReject = null;
  let startupTimer = null;
  let sequence = 0;
  let identity = null;
  let closed = false;
  let processError = null;
  let stderrTail = '';
  const pending = new Map();

  function processFailure(error) {
    const message = error instanceof Error ? error.message : String(error);
    clearTimeout(startupTimer);
    startupTimer = null;
    processError = new Error(
      'Kiln KACF runtime failed: ' + message
        + (stderrTail ? '\n' + stderrTail.slice(-4_000) : ''),
    );
    if (startupReject) {
      startupReject(processError);
      startupResolve = null;
      startupReject = null;
    }
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer);
      entry.reject(processError);
      pending.delete(id);
    }
  }

  function start() {
    if (closed) return Promise.reject(new Error('Kiln KACF runtime client is closed'));
    if (processError) return Promise.reject(processError);
    if (startupPromise) return startupPromise;

    startupPromise = new Promise((resolve, reject) => {
      startupResolve = resolve;
      startupReject = reject;
      const args = [
        '-m',
        'training.kacf.runtime',
        '--checkpoint',
        checkpoint,
        '--device',
        device,
      ];
      if (threads !== null) args.push('--threads', String(threads));
      args.push('--kv-cache-precision', cachePrecision);
      if (memoryBudgetMb !== null) args.push('--memory-budget-mb', String(memoryBudgetMb));
      if (expertResidencyMb !== null) args.push('--expert-residency-mb', String(expertResidencyMb));
      if (expertPrefetchMb !== null) args.push('--expert-prefetch-mb', String(expertPrefetchMb));
      if (expertPinnedHostMb !== null) args.push('--expert-pinned-host-mb', String(expertPinnedHostMb));
      if (quantization !== 'none') args.push('--quantization', quantization);
      if (quantization === 'int4-groupwise') {
        args.push('--int4-tile-groups', String(int4TileGroups));
        args.push('--int4-backend', int4Backend);
      }

      try {
        child = spawnImpl(pythonExecutable(env), args, {
          cwd: REPOSITORY_ROOT,
          env: {
            ...process.env,
            ...env,
            PYTHONUNBUFFERED: '1',
          },
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
          shell: false,
        });
      } catch (error) {
        processFailure(error);
        return;
      }

      startupTimer = setTimeout(() => {
        processFailure(new Error('startup timed out after ' + readyTimeoutMs + 'ms'));
        child?.kill();
      }, readyTimeoutMs);

      child.on('error', (error) => {
        processFailure(error);
      });
      child.stderr?.on('data', (chunk) => {
        stderrTail = (stderrTail + String(chunk)).slice(-8_000);
      });
      child.on('exit', (code, signal) => {
        const detail = 'process exited (code=' + code + ', signal=' + (signal || 'none') + ')';
        if (!closed && !processError) processFailure(new Error(detail));
      });

      lineReader = createInterface({ input: child.stdout });
      lineReader.on('line', (line) => {
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          processFailure(new Error('runtime wrote non-JSON stdout: ' + line.slice(0, 240)));
          child?.kill();
          return;
        }

        if (!identity) {
          if (message.type === 'ready' && message.model && typeof message.model.id === 'string') {
            identity = message.model;
            clearTimeout(startupTimer);
            startupTimer = null;
            const ready = startupResolve;
            startupResolve = null;
            startupReject = null;
            ready?.(identity);
            return;
          }
          if (message.type === 'startup_error') {
            processFailure(new Error(message.error || 'model startup failed'));
            child?.kill();
            return;
          }
          processFailure(new Error('runtime exited or sent an invalid startup message'));
          child?.kill();
          return;
        }

        const entry = pending.get(String(message.id));
        if (!entry) return;
        pending.delete(String(message.id));
        clearTimeout(entry.timer);
        if (message.type === 'result') {
          entry.resolve(message);
        } else {
          entry.reject(new Error(message.error || 'KACF generation failed'));
        }
      });
    });

    return startupPromise;
  }

  async function complete({ system, user, temperature = 0.1, maxTokens = 128 }) {
    if (closed) throw new Error('Kiln KACF runtime client is closed');
    await start();
    if (processError) throw processError;
    if (typeof system !== 'string' || typeof user !== 'string') {
      throw new TypeError('KACF completion requires string system and user prompts');
    }
    const id = String(++sequence);
    const request = {
      id,
      system,
      user,
      max_new_tokens: Math.max(1, Math.min(4096, Math.floor(Number(maxTokens) || 128))),
      temperature: Math.max(0, Math.min(2, Number(temperature) || 0)),
      top_p: 0.95,
      stop: ['\n<|user|>', '\n<|system|>'],
    };

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('Kiln KACF generation timed out after ' + timeoutMs + 'ms'));
        // A timeout means this single resident process may be stuck in a native
        // kernel. Kill it so the next call cannot hang behind the old request.
        processFailure(new Error('generation timeout; runtime process was stopped'));
        child?.kill();
      }, timeoutMs);
      pending.set(id, {
        timer,
        resolve: (message) => resolve(message.text || ''),
        reject,
      });
      child.stdin.write(JSON.stringify(request) + '\n', (error) => {
        if (error) {
          pending.delete(id);
          clearTimeout(timer);
          reject(error);
        }
      });
    });
  }

  complete.close = () => {
    if (closed) return;
    closed = true;
    clearTimeout(startupTimer);
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error('Kiln KACF runtime closed before the request completed'));
      pending.delete(id);
    }
    lineReader?.close();
    child?.kill();
    child = null;
  };
  complete.identity = () => identity;
  complete.checkpoint = checkpoint;
  return complete;
}
