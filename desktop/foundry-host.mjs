import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import path from 'node:path';

const REQUEST_SCHEMA = 'kiln.host-request.v1';
const RESPONSE_SCHEMA = 'kiln.host-response.v1';
const MAX_REQUEST_BYTES = 256 * 1024;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_PENDING = 32;
const ALLOWED_METHODS = new Set([
  'protocol.describe', 'plan.validate', 'task.create', 'task.get',
  'task.events', 'task.run', 'task.cancel',
]);

export class FoundryHostError extends Error {
  constructor(code, message = code) {
    super(message);
    this.name = 'FoundryHostError';
    this.code = code;
  }
}

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function assertFiniteJson(value, depth = 0) {
  if (depth > 40) throw new FoundryHostError('request_nesting_too_deep');
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new FoundryHostError('request_must_be_finite_json');
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) assertFiniteJson(item, depth + 1);
    return;
  }
  if (!isPlainObject(value)) throw new FoundryHostError('request_must_be_plain_json');
  for (const item of Object.values(value)) assertFiniteJson(item, depth + 1);
}

function requiredText(value, name, max = 128) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) {
    throw new TypeError(`${name} must be a non-empty string of at most ${max} characters`);
  }
  return value;
}

/**
 * Owns a private Python Foundry process configured by trusted desktop code.
 * The public API only admits and runs bounded plans; model output never sets
 * workspace paths, session identity, policy or readable roots.
 */
export class FoundryHostClient {
  constructor({
    repositoryRoot,
    databasePath,
    workspacePath,
    auditPath,
    workspaceId,
    sessionId,
    policyId,
    readableRoots,
    pythonExecutable = process.env.KILN_PYTHON || (process.platform === 'win32' ? 'python' : 'python3'),
    requestTimeoutMs = 300_000,
    maxPending = MAX_PENDING,
    spawnProcess = spawn,
    env = process.env,
  } = {}) {
    for (const [value, name] of [
      [repositoryRoot, 'repositoryRoot'], [databasePath, 'databasePath'],
      [workspacePath, 'workspacePath'], [auditPath, 'auditPath'],
    ]) {
      if (typeof value !== 'string' || !path.isAbsolute(value)) {
        throw new TypeError(`${name} must be an absolute path`);
      }
    }
    requiredText(workspaceId, 'workspaceId');
    requiredText(sessionId, 'sessionId');
    requiredText(policyId, 'policyId', 120);
    if (!Array.isArray(readableRoots) || readableRoots.length === 0
        || readableRoots.some((root) => typeof root !== 'string' || !root.trim()
          || root.startsWith('/') || root.includes('\\') || root.split('/').includes('..'))) {
      throw new TypeError('readableRoots must be non-empty safe workspace-relative paths');
    }
    if (new Set(readableRoots).size !== readableRoots.length) {
      throw new TypeError('readableRoots must be unique');
    }
    if (typeof pythonExecutable !== 'string' || !pythonExecutable.trim()) {
      throw new TypeError('pythonExecutable must be a non-empty executable name');
    }
    if (!Number.isInteger(requestTimeoutMs) || requestTimeoutMs < 100 || requestTimeoutMs > 900_000) {
      throw new RangeError('requestTimeoutMs must be between 100 and 900000');
    }
    if (!Number.isInteger(maxPending) || maxPending < 1 || maxPending > MAX_PENDING) {
      throw new RangeError(`maxPending must be between 1 and ${MAX_PENDING}`);
    }

    this.repositoryRoot = path.resolve(repositoryRoot);
    this.databasePath = path.resolve(databasePath);
    this.workspacePath = path.resolve(workspacePath);
    this.auditPath = path.resolve(auditPath);
    this.workspaceId = workspaceId;
    this.sessionId = sessionId;
    this.policyId = policyId;
    this.readableRoots = [...readableRoots];
    this.requestTimeoutMs = requestTimeoutMs;
    this.maxPending = maxPending;
    this.pending = new Map();
    this.buffer = Buffer.alloc(0);
    this.closed = false;

    const childEnv = {
      ...env,
      PYTHONPATH: [this.repositoryRoot, env.PYTHONPATH].filter(Boolean).join(path.delimiter),
      PYTHONUNBUFFERED: '1',
      PYTHONUTF8: '1',
    };
    const args = [
      '-m', 'training.scratch.host_protocol',
      '--database', this.databasePath,
      '--workspace', this.workspacePath,
      '--audit', this.auditPath,
      '--workspace-id', workspaceId,
      '--session-id', sessionId,
      '--policy-id', policyId,
    ];
    for (const root of readableRoots) args.push('--readable-root', root);

    this.child = spawnProcess(pythonExecutable, args, {
      cwd: this.repositoryRoot, env: childEnv, shell: false,
      windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child.stdout.on('data', (chunk) => this.#onStdout(chunk));
    this.child.stderr.on('data', () => {
      // Diagnostics are intentionally not surfaced to model-visible responses.
    });
    this.child.on('error', () => this.#protocolFailure('host_process_error'));
    this.child.on('close', () => {
      this.closed = true;
      this.#failAll('host_process_closed');
    });
  }

  #failAll(code) {
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(new FoundryHostError(code));
      this.pending.delete(id);
    }
  }

  #protocolFailure(code) {
    this.closed = true;
    this.#failAll(code);
    try { this.child.kill(); } catch { /* process may already have exited */ }
  }

  #onStdout(chunk) {
    this.buffer = Buffer.concat([this.buffer, Buffer.from(chunk)]);
    let newline;
    while ((newline = this.buffer.indexOf(10)) !== -1) {
      const frame = this.buffer.subarray(0, newline);
      this.buffer = this.buffer.subarray(newline + 1);
      if (frame.length > MAX_RESPONSE_BYTES) {
        this.#protocolFailure('response_frame_too_large');
        return;
      }
      let response;
      try { response = JSON.parse(frame.toString('utf8')); }
      catch {
        this.#protocolFailure('invalid_host_response_json');
        return;
      }
      if (!isPlainObject(response) || response.schema !== RESPONSE_SCHEMA
          || typeof response.request_id !== 'string' || typeof response.ok !== 'boolean') {
        this.#protocolFailure('invalid_host_response_envelope');
        return;
      }
      const pending = this.pending.get(response.request_id);
      if (!pending) {
        this.#protocolFailure('unexpected_host_response_id');
        return;
      }
      clearTimeout(pending.timer);
      this.pending.delete(response.request_id);
      if (response.ok === true && Object.hasOwn(response, 'result')) {
        pending.resolve(response.result);
      } else if (response.ok === false && isPlainObject(response.error)
                 && typeof response.error.code === 'string') {
        pending.reject(new FoundryHostError(response.error.code));
      } else {
        this.#protocolFailure('invalid_host_response_shape');
        return;
      }
    }
    if (this.buffer.length > MAX_RESPONSE_BYTES) {
      this.#protocolFailure('response_frame_too_large');
    }
  }

  request(method, params = {}, { timeoutMs = this.requestTimeoutMs } = {}) {
    if (this.closed) return Promise.reject(new FoundryHostError('host_client_closed'));
    if (!ALLOWED_METHODS.has(method)) return Promise.reject(new FoundryHostError('method_not_supported'));
    if (!isPlainObject(params)) return Promise.reject(new FoundryHostError('params_must_be_object'));
    try { assertFiniteJson(params); }
    catch (error) { return Promise.reject(error); }
    if (this.pending.size >= this.maxPending) {
      return Promise.reject(new FoundryHostError('too_many_pending_requests'));
    }

    const requestId = randomUUID().replaceAll('-', '');
    const frame = Buffer.from(JSON.stringify({
      schema: REQUEST_SCHEMA, request_id: requestId, method, params,
    }) + '\n', 'utf8');
    if (frame.byteLength - 1 > MAX_REQUEST_BYTES) {
      return Promise.reject(new FoundryHostError('request_frame_too_large'));
    }

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.#protocolFailure('host_request_timeout'), timeoutMs);
      this.pending.set(requestId, { resolve, reject, timer });
      try {
        this.child.stdin.write(frame, (error) => {
          if (!error) return;
          const entry = this.pending.get(requestId);
          if (!entry) return;
          clearTimeout(entry.timer);
          this.pending.delete(requestId);
          entry.reject(new FoundryHostError('host_write_failed'));
        });
      } catch {
        clearTimeout(timer);
        this.pending.delete(requestId);
        reject(new FoundryHostError('host_write_failed'));
      }
    });
  }

  describe() { return this.request('protocol.describe'); }
  validatePlan(plan) { return this.request('plan.validate', { plan }); }

  createTask(plan, { taskId, idempotencyKey } = {}) {
    const params = { plan };
    if (taskId !== undefined) params.task_id = taskId;
    if (idempotencyKey !== undefined) params.idempotency_key = idempotencyKey;
    return this.request('task.create', params);
  }

  getTask(taskId) { return this.request('task.get', { task_id: taskId }); }
  getTaskEvents(taskId) { return this.request('task.events', { task_id: taskId }); }

  runTask(taskId, { timeoutMs = this.requestTimeoutMs } = {}) {
    return this.request('task.run', { task_id: taskId }, { timeoutMs });
  }

  cancelTask(taskId) { return this.request('task.cancel', { task_id: taskId }); }

  close({ force = false } = {}) {
    if (this.closed) return;
    this.closed = true;
    this.#failAll('host_client_closed');
    try { this.child.kill(force ? 'SIGKILL' : 'SIGTERM'); } catch { /* already exited */ }
  }
}
