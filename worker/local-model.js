/**
 * First-party local model bridge for Kiln's own kiln_model checkpoint.
 *
 * Opt-in with KILN_LOCAL_MODEL=1. The bridge spawns the local Python stack
 * (kiln_model.bridge) with an argument array (never a shell), writes one JSON
 * request on stdin, and reads one JSON reply from stdout. It makes no network
 * calls and sends no telemetry. Every failure returns a structured result
 * ({ ok: false, reason, message }) so the runtime can fall back to Kiln-1
 * retrieval and report why.
 *
 * This module must stay importable inside a hosted Worker bundle: it never
 * statically imports a Node built-in. `node:child_process` is loaded through a
 * computed dynamic import only after a runtime check proves a Node process
 * exists.
 */

export const LOCAL_MODEL_TIMEOUT_MS = 45000;
export const LOCAL_MODEL_MAX_TOKENS = 48;
export const LOCAL_MODEL_MAX_NEW_TOKENS = 128;
export const LOCAL_MODEL_MAX_PROMPT_CHARS = 2000;
export const LOCAL_MODEL_DEFAULT_PYTHON = 'python';
export const LOCAL_MODEL_DEFAULT_BRIDGE = 'kiln_model.bridge';
export const LOCAL_MODEL_TEMPERATURE = 0.4;
export const LOCAL_MODEL_TOP_K = 40;
export const LOCAL_MODEL_SEED = 7;

const MAX_STDOUT_CHARS = 512 * 1024;
const MAX_STDERR_CHARS = 16 * 1024;

const BRIDGE_REASONS = new Set([
  'bad_request',
  'empty_prompt',
  'prompt_too_long',
  'checkpoint_missing',
  'tokenizer_missing',
  'torch_missing',
  'generation_error',
  'empty_output',
]);

export function localModelEnabled(env) {
  const value = env?.KILN_LOCAL_MODEL;
  if (value === true) return true;
  return /^(?:1|true|yes|on)$/i.test(String(value ?? '').trim());
}

export function localModelSettings(env = {}) {
  const rawTimeout = Number(env?.KILN_LOCAL_MODEL_TIMEOUT_MS);
  const timeoutMs =
    Number.isFinite(rawTimeout) && rawTimeout > 0
      ? Math.max(1, Math.trunc(rawTimeout))
      : LOCAL_MODEL_TIMEOUT_MS;
  const rawTokens = Number(env?.KILN_LOCAL_MODEL_MAX_TOKENS);
  const maxTokens =
    Number.isFinite(rawTokens) && rawTokens > 0
      ? Math.min(LOCAL_MODEL_MAX_NEW_TOKENS, Math.max(1, Math.trunc(rawTokens)))
      : LOCAL_MODEL_MAX_TOKENS;
  const text = (value, fallback) => {
    const trimmed = typeof value === 'string' ? value.trim() : '';
    return trimmed || fallback;
  };
  return {
    timeoutMs,
    maxTokens,
    python: text(env?.KILN_MODEL_PYTHON, LOCAL_MODEL_DEFAULT_PYTHON),
    bridge: text(env?.KILN_MODEL_BRIDGE, LOCAL_MODEL_DEFAULT_BRIDGE),
    cwd: text(env?.KILN_MODEL_CWD, ''),
  };
}

/** True only on a Node-like runtime that can spawn a local process. */
export function platformCanSpawn() {
  try {
    return typeof process !== 'undefined' && Boolean(process?.versions?.node);
  } catch {
    return false;
  }
}

async function loadNodeChildProcess() {
  try {
    // Computed so a hosted Worker bundler does not try to resolve a built-in
    // that does not exist there.
    const specifier = ['node', 'child_process'].join(':');
    const module = await import(specifier);
    if (module && typeof module.spawn === 'function') return module;
    return null;
  } catch {
    return null;
  }
}

function failure(reason, message) {
  return { ok: false, reason, message };
}

function bridgeArgs(bridge) {
  const isScript = /\.(?:py|mjs|cjs|js)$/i.test(bridge) || /[\\/]/.test(bridge);
  return isScript ? ['-X', 'utf8', bridge] : ['-X', 'utf8', '-m', bridge];
}

function childEnvironment(env, settings) {
  const inherited =
    typeof process !== 'undefined' && process?.env ? { ...process.env } : {};
  const next = { ...inherited, PYTHONIOENCODING: 'utf-8' };
  for (const key of ['KILN_MODEL_CHECKPOINT', 'KILN_MODEL_TOKENIZER']) {
    const value = env?.[key];
    if (typeof value === 'string' && value.trim()) next[key] = value.trim();
  }
  if (settings.cwd) next.KILN_MODEL_CWD = settings.cwd;
  return next;
}

function workingDirectory(settings) {
  if (settings.cwd) return settings.cwd;
  try {
    if (typeof process !== 'undefined' && typeof process.cwd === 'function') {
      return process.cwd();
    }
  } catch {
    // fall through
  }
  return '.';
}

function parseBridgeOutput(stdout) {
  const trimmed = String(stdout || '').replace(/^\uFEFF/, '').trim();
  if (!trimmed) return null;
  const lines = trimmed.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  for (const candidate of [trimmed, ...lines.reverse()]) {
    try {
      const value = JSON.parse(candidate);
      if (value && typeof value === 'object' && !Array.isArray(value)) return value;
    } catch {
      // try the next candidate
    }
  }
  return null;
}

function spawnFailure(error, settings) {
  const code = error?.code || '';
  if (code === 'ENOENT' || code === 'EACCES') {
    return failure(
      'python_missing',
      `Python runtime "${settings.python}" could not be started (${code}). Install Python 3 with PyTorch or set KILN_MODEL_PYTHON.`,
    );
  }
  return failure(
    'spawn_failed',
    `The local model process could not start${code ? ` (${code})` : ''}: ${error?.message || error}`,
  );
}

function killChild(child) {
  try {
    child.kill('SIGKILL');
  } catch {
    try {
      child.kill();
    } catch {
      // already gone
    }
  }
}

/**
 * Generate text with the local kiln_model checkpoint.
 *
 * Resolves to { ok: true, text, model, parameters, step, stats, latencyMs }
 * or { ok: false, reason, message, latencyMs }. Never rejects and never uses
 * the network.
 */
export async function generateWithLocalModel(input = {}, env = {}, deps = {}) {
  const settings = localModelSettings(env);
  const prompt = typeof input?.prompt === 'string' ? input.prompt.trim() : '';
  if (!prompt) {
    return { ...failure('empty_prompt', 'No prompt text was supplied to the local model.'), latencyMs: 0 };
  }
  const canSpawn = typeof deps.canSpawn === 'function' ? deps.canSpawn : platformCanSpawn;
  if (!canSpawn()) {
    return {
      ...failure(
        'platform_unsupported',
        'This runtime cannot spawn local processes, so the local kiln_model path is unavailable here.',
      ),
      latencyMs: 0,
    };
  }
  const childProcess =
    typeof deps.childProcess === 'object' && deps.childProcess
      ? deps.childProcess
      : await loadNodeChildProcess();
  if (!childProcess || typeof childProcess.spawn !== 'function') {
    return {
      ...failure(
        'platform_unsupported',
        'The child process module is not available in this runtime.',
      ),
      latencyMs: 0,
    };
  }

  const requested = Number.isFinite(Number(input?.maxNewTokens))
    ? Math.trunc(Number(input.maxNewTokens))
    : settings.maxTokens;
  const maxNewTokens = Math.min(LOCAL_MODEL_MAX_NEW_TOKENS, Math.max(1, requested));
  const request = {
    prompt: prompt.slice(0, LOCAL_MODEL_MAX_PROMPT_CHARS),
    max_new_tokens: maxNewTokens,
    temperature: LOCAL_MODEL_TEMPERATURE,
    top_k: LOCAL_MODEL_TOP_K,
    seed: LOCAL_MODEL_SEED,
  };
  const args = bridgeArgs(settings.bridge);
  const startedAt = Date.now();

  return await new Promise((resolve) => {
    let settled = false;
    let timer = null;
    let child;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({ ...result, latencyMs: Date.now() - startedAt });
    };

    try {
      child = childProcess.spawn(settings.python, args, {
        cwd: workingDirectory(settings),
        env: childEnvironment(env, settings),
        shell: false,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (error) {
      finish(spawnFailure(error, settings));
      return;
    }

    let stdout = '';
    let stderr = '';
    let timedOut = false;

    timer = setTimeout(() => {
      timedOut = true;
      killChild(child);
      finish(
        failure(
          'timeout',
          `The local model did not answer within ${settings.timeoutMs} ms and was stopped.`,
        ),
      );
    }, settings.timeoutMs);

    child.on('error', (error) => {
      finish(spawnFailure(error, settings));
    });
    if (child.stdin) {
      child.stdin.on('error', () => {
        // EPIPE before the request was read; the close/error handler settles.
      });
    }
    if (child.stdout) {
      child.stdout.on('data', (chunk) => {
        stdout += chunk.toString('utf8');
        if (stdout.length > MAX_STDOUT_CHARS) {
          killChild(child);
          finish(failure('bridge_error', 'The local model bridge produced too much output.'));
        }
      });
    }
    if (child.stderr) {
      child.stderr.on('data', (chunk) => {
        if (stderr.length < MAX_STDERR_CHARS) stderr += chunk.toString('utf8');
      });
    }
    child.on('close', (code) => {
      if (settled || timedOut) return;
      const parsed = parseBridgeOutput(stdout);
      if (!parsed) {
        const detail = stderr.trim().replace(/\s+/g, ' ').slice(0, 200);
        finish(
          failure(
            'bridge_error',
            `The local model bridge ${code === 0 ? 'returned unreadable output' : `exited with code ${code}`}${detail ? `: ${detail}` : '.'}`,
          ),
        );
        return;
      }
      if (parsed.ok === true && code === 0) {
        const text = typeof parsed.text === 'string' ? parsed.text.trim() : '';
        if (!text) {
          finish(failure('empty_output', 'The local model returned no visible text.'));
          return;
        }
        finish({
          ok: true,
          text,
          model: typeof parsed.model === 'string' && parsed.model ? parsed.model : 'kiln-local',
          parameters: Number(parsed.parameters) || 0,
          step: Number(parsed.step) || 0,
          stats:
            parsed.stats && typeof parsed.stats === 'object' && !Array.isArray(parsed.stats)
              ? parsed.stats
              : null,
        });
        return;
      }
      if (parsed.ok === false) {
        const reason =
          typeof parsed.reason === 'string' && BRIDGE_REASONS.has(parsed.reason)
            ? parsed.reason
            : 'generation_error';
        const message =
          typeof parsed.message === 'string' && parsed.message
            ? parsed.message.slice(0, 300)
            : 'The local model bridge reported an error.';
        finish(failure(reason, message));
        return;
      }
      finish(
        failure(
          'bridge_error',
          `The local model bridge exited with code ${code} and an unexpected reply.`,
        ),
      );
    });

    try {
      child.stdin.write(JSON.stringify(request));
      child.stdin.end();
    } catch {
      // The error/close handler settles the promise.
    }
  });
}
