/**
 * Dependency-aware task executor.
 *
 * Tasks are grouped into topological waves. Every task in a wave has all of
 * its dependencies completed, so the wave can run concurrently. A failed task
 * marks its transitive dependents as skipped while independent work continues.
 * The executor owns ordering, concurrency and failure propagation; the
 * injected task function owns the actual build.
 */

const DEFAULT_MAX_CONCURRENCY = 4;

const DEPENDENCY_FIELDS = [
  'dependsOn',
  'dependencies',
  'deps',
  'blockedBy',
  'after',
  'needs',
  'requires',
  'depends_on',
];

export class DAGError extends Error {
  constructor(message, { code = 'DAG_INVALID', errors = [], tasks = [], waves = [] } = {}) {
    super(message);
    this.name = 'DAGError';
    this.code = code;
    this.errors = errors;
    this.tasks = tasks;
    this.waves = waves;
  }
}

function asArray(value) {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

function dependenciesOf(task) {
  for (const field of DEPENDENCY_FIELDS) {
    if (task && task[field] != null) return asArray(task[field]);
  }
  return [];
}

function filesOf(task) {
  const raw =
    task?.targetFiles ??
    task?.files ??
    task?.writes ??
    task?.paths ??
    task?.affectedFiles ??
    task?.file ??
    [];
  const values = asArray(raw)
    .map((entry) => (typeof entry === 'string' ? entry : entry?.path))
    .filter((entry) => typeof entry === 'string' && entry.trim())
    .map((entry) => entry.replace(/\\/g, '/').replace(/^\.\//, ''));
  return [...new Set(values)];
}

/** Files claimed by more than one task, in input order. */
export function findFileConflicts(input) {
  const owners = new Map();
  for (const { task, index } of normalizeTaskList(input)) {
    const id = String(task?.id ?? task?.taskId ?? task?.name ?? task?.key ?? `#${index}`);
    for (const file of filesOf(task)) {
      if (!owners.has(file)) owners.set(file, []);
      owners.get(file).push(id);
    }
  }
  return [...owners.entries()]
    .filter(([, ids]) => ids.length > 1)
    .map(([file, ids]) => ({ file, ids }));
}

function normalizeTaskList(input) {
  if (Array.isArray(input)) {
    return input.map((task, index) => ({ task, index }));
  }
  if (input && typeof input === 'object') {
    if (Array.isArray(input.nodes)) return normalizeTaskList(input.nodes);
    if (Array.isArray(input.tasks)) return normalizeTaskList(input.tasks);
    if (Array.isArray(input.dag?.nodes)) return normalizeTaskList(input.dag.nodes);
    return Object.entries(input).map(([id, task], index) => ({
      task:
        task && typeof task === 'object' && !Array.isArray(task)
          ? { ...task, id: task.id ?? id }
          : { run: task, id },
      index,
    }));
  }
  return [];
}

function makeError(errors, code, message, extra = {}) {
  errors.push({ code, message, ...extra });
}

function isBuildDAG(input) {
  return (
    Boolean(input) &&
    !Array.isArray(input) &&
    typeof input === 'object' &&
    Array.isArray(input.nodes)
  );
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

const BUILD_NODE_TEXT_FIELDS = [
  ['title', 'DAG_NODE_TITLE_MISSING'],
  ['contractSummary', 'DAG_NODE_CONTRACT_SUMMARY_MISSING'],
  ['instructions', 'DAG_NODE_INSTRUCTIONS_MISSING'],
];

/**
 * Validate a planner BuildDAG before execution. Task lists and task maps are
 * not BuildDAGs and always pass; `validateTaskGraph` covers their shape.
 * This does not throw; callers choose how to surface the errors.
 */
export function validateBuildDAG(input) {
  if (!isBuildDAG(input)) return { ok: true, errors: [] };
  const errors = [];
  if (!isNonEmptyString(input.goal)) {
    makeError(errors, 'DAG_GOAL_MISSING', 'build DAG has no goal');
  }
  input.nodes.forEach((node, index) => {
    if (!node || typeof node !== 'object' || Array.isArray(node)) {
      makeError(errors, 'DAG_NODE_INVALID', `node at index ${index} must be an object`, { index });
      return;
    }
    const rawId = node.id;
    const id = typeof rawId === 'string' || typeof rawId === 'number' ? String(rawId).trim() : '';
    if (!id) {
      makeError(errors, 'DAG_NODE_ID_MISSING', `node at index ${index} has no id`, { index });
    }
    const where = id ? `node "${id}"` : `node at index ${index}`;
    const location = id ? { id } : { index };
    for (const [field, code] of BUILD_NODE_TEXT_FIELDS) {
      if (!isNonEmptyString(node[field])) {
        makeError(errors, code, `${where} has no ${field}`, location);
      }
    }
    if (!Array.isArray(node.targetFiles) || node.targetFiles.length === 0) {
      makeError(errors, 'DAG_NODE_TARGET_FILES_MISSING', `${where} has no targetFiles`, location);
    }
    if (!Array.isArray(node.dependsOn)) {
      makeError(errors, 'DAG_NODE_DEPENDS_ON_MISSING', `${where} has no dependsOn`, location);
    }
  });
  return { ok: errors.length === 0, errors };
}

/**
 * Waves stay plain string arrays for easy comparison, with non-enumerable
 * aliases for callers that want task objects or a rendered plan.
 */
function annotateWaves(waves, tasks) {
  const byId = new Map((tasks || []).map((entry) => [entry.id, entry]));
  const waveTasks = waves.map((ids) => ids.map((id) => byId.get(id)?.task).filter(Boolean));
  const order = waves.flat();
  Object.defineProperties(waves, {
    waves: { value: waves, enumerable: false },
    order: { value: order, enumerable: false },
    levels: { value: waves.length, enumerable: false },
    waveTasks: { value: waveTasks, enumerable: false },
    taskWaves: { value: waveTasks, enumerable: false },
  });
  return waves;
}

/**
 * Validate id/dependency shape and return normalized tasks in input order.
 * This does not throw; callers choose how to surface the errors.
 */
export function validateTaskGraph(input, options = {}) {
  const errors = [];
  const entries = normalizeTaskList(input);
  if (!entries.length) {
    return { ok: true, tasks: [], waves: annotateWaves([], []), errors: [] };
  }
  const seen = new Set();
  const tasks = [];
  for (const { task, index } of entries) {
    if (!task || typeof task !== 'object' || Array.isArray(task)) {
      makeError(errors, 'DAG_TASK_INVALID', `task at index ${index} must be an object`, { index });
      continue;
    }
    const rawId = task.id ?? task.taskId ?? task.name ?? task.key;
    const id = typeof rawId === 'string' || typeof rawId === 'number' ? String(rawId).trim() : '';
    if (!id) {
      makeError(errors, 'DAG_TASK_ID_MISSING', `task at index ${index} has no id`, { index });
      continue;
    }
    if (seen.has(id)) {
      makeError(errors, 'DAG_DUPLICATE_ID', `task id "${id}" is declared more than once`, { id, index });
      continue;
    }
    seen.add(id);
    const dependsOn = dependenciesOf(task).map((dependency) => String(dependency).trim()).filter(Boolean);
    if (new Set(dependsOn).size !== dependsOn.length) {
      makeError(errors, 'DAG_DUPLICATE_DEPENDENCY', `task "${id}" names a dependency more than once`, { id });
    }
    if (dependsOn.includes(id)) {
      makeError(errors, 'DAG_SELF_DEPENDENCY', `task "${id}" depends on itself`, { id });
    }
    tasks.push({
      id,
      task,
      index,
      dependsOn: [...new Set(dependsOn.filter((dependency) => dependency !== id))],
    });
  }

  if (errors.length) return { ok: false, tasks, waves: annotateWaves([], tasks), errors };

  if (options.serializeFileConflicts !== false) {
    const ownerByFile = new Map();
    for (const entry of tasks) {
      for (const file of filesOf(entry.task)) {
        const owner = ownerByFile.get(file);
        if (owner && owner !== entry.id) {
          entry.dependsOn = [...new Set([...entry.dependsOn, owner])];
        }
        ownerByFile.set(file, entry.id);
      }
    }
  }

  const byId = new Map(tasks.map((entry) => [entry.id, entry]));
  for (const entry of tasks) {
    for (const dependency of entry.dependsOn) {
      if (!byId.has(dependency)) {
        makeError(
          errors,
          'DAG_MISSING_DEPENDENCY',
          `task "${entry.id}" depends on missing task "${dependency}"`,
          { id: entry.id, dependency },
        );
      }
    }
  }
  if (errors.length) return { ok: false, tasks, waves: annotateWaves([], tasks), errors };

  const indegree = new Map(tasks.map((entry) => [entry.id, entry.dependsOn.length]));
  const dependents = new Map(tasks.map((entry) => [entry.id, []]));
  for (const entry of tasks) {
    for (const dependency of entry.dependsOn) dependents.get(dependency).push(entry.id);
  }
  let ready = tasks.filter((entry) => indegree.get(entry.id) === 0).map((entry) => entry.id);
  const waves = [];
  let processed = 0;
  while (ready.length) {
    ready = [...new Set(ready)].sort(
      (a, b) => byId.get(a).index - byId.get(b).index || a.localeCompare(b),
    );
    const wave = [...ready];
    waves.push(wave);
    processed += wave.length;
    const next = [];
    for (const id of wave) {
      for (const dependent of dependents.get(id) || []) {
        const count = (indegree.get(dependent) || 0) - 1;
        indegree.set(dependent, count);
        if (count === 0) next.push(dependent);
      }
    }
    ready = next;
  }

  if (processed !== tasks.length) {
    const remaining = tasks.filter((entry) => (indegree.get(entry.id) || 0) > 0).map((entry) => entry.id);
    makeError(errors, 'DAG_CYCLE', `dependency cycle among: ${remaining.join(', ')}`, {
      ids: remaining,
    });
    return { ok: false, tasks, waves: annotateWaves(waves, tasks), errors };
  }
  return { ok: true, tasks, waves: annotateWaves(waves, tasks), errors: [] };
}

/** Build topological waves, throwing one DAGError for an invalid graph. */
export function buildTaskWaves(input, options = {}) {
  const checked = validateTaskGraph(input, options);
  if (!checked.ok) {
    throw new DAGError(checked.errors[0]?.message || 'task graph is invalid', {
      code: checked.errors[0]?.code || 'DAG_INVALID',
      errors: checked.errors,
      tasks: checked.tasks,
      waves: checked.waves,
    });
  }
  return checked.waves;
}

export const planTaskWaves = buildTaskWaves;
export const buildWaves = buildTaskWaves;
export const planWaves = buildTaskWaves;

function normalizeOptions(options) {
  if (typeof options === 'function') return { executeTask: options };
  return options && typeof options === 'object' ? options : {};
}

function normalizeConcurrency(value) {
  if (value === Infinity) return Infinity;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 1) return DEFAULT_MAX_CONCURRENCY;
  return Math.max(1, Math.floor(number));
}

export class TaskDAGExecutor {
  constructor(options = {}, maybeOptions = {}) {
    if (Array.isArray(options)) options = { ...maybeOptions, tasks: options };
    if (typeof options === 'function') options = { executeTask: options };
    options = options && typeof options === 'object' ? options : {};
    if (Array.isArray(options.nodes)) {
      options = { ...options, ...maybeOptions, tasks: options.nodes, goal: options.goal };
    }
    this.tasks = Array.isArray(options.tasks) ? options.tasks : null;
    this.buildDAG = Array.isArray(options.nodes) ? options : null;
    this.goal = typeof options.goal === 'string' ? options.goal : null;
    this.maxConcurrency = normalizeConcurrency(
      options.maxConcurrency ??
        options.maxConcurrent ??
        options.maxParallelism ??
        options.concurrency ??
        options.parallelism,
    );
    this.executeTask =
      options.executeTask || options.execute || options.executor || options.taskExecutor || null;
    this.retries = Math.max(0, Math.floor(Number(options.retries ?? options.maxAttempts) || 0));
    this.retryDelayMs = Math.max(0, Number(options.retryDelayMs) || 0);
    this.continueOnError = options.failFast === true ? false : options.continueOnError !== false;
    this.strictValidation = options.strictValidation !== false;
    this.serializeFileConflicts = options.serializeFileConflicts !== false;
    this.onEvent = typeof options.onEvent === 'function' ? options.onEvent : () => {};
    this.onTaskStart = typeof options.onTaskStart === 'function' ? options.onTaskStart : null;
    this.onTaskComplete = typeof options.onTaskComplete === 'function' ? options.onTaskComplete : null;
    this.onTaskError = typeof options.onTaskError === 'function' ? options.onTaskError : null;
    this.signal = options.signal || null;
  }

  /** Topological waves (throws on cycles/missing deps). */
  plan(tasks) {
    return buildTaskWaves(tasks, { serializeFileConflicts: this.serializeFileConflicts });
  }

  planBuild(dag) {
    return this.plan(dag);
  }

  planDAG(dag) {
    return this.plan(dag);
  }

  waves(tasks) {
    return this.plan(tasks);
  }

  validate(tasks) {
    return validateTaskGraph(tasks, { serializeFileConflicts: this.serializeFileConflicts });
  }

  validateBuild(dag) {
    const build = validateBuildDAG(dag);
    if (!build.ok) return { ok: false, tasks: [], waves: annotateWaves([], []), errors: build.errors };
    return this.validate(dag);
  }

  validateDAG(dag) {
    return this.validateBuild(dag);
  }

  planGraph(tasks) {
    return validateTaskGraph(tasks, { serializeFileConflicts: this.serializeFileConflicts });
  }

  fileConflicts(tasks) {
    return findFileConflicts(tasks);
  }

  _emit(type, data) {
    try {
      this.onEvent({ type, ...data });
    } catch {
      // An observer must not break scheduling.
    }
  }

  async _hook(hook, ...args) {
    if (!hook) return;
    try {
      await hook(...args);
    } catch {
      // Hooks are observability, not part of task success.
    }
  }

  _taskRunner(task, options) {
    return (
      task.execute ||
      task.run ||
      task.build ||
      task.runTask ||
      task.action ||
      task.handler ||
      options.executeTask ||
      options.executor ||
      options.taskExecutor ||
      this.executeTask ||
      null
    );
  }

  async _runOne(entry, waveIndex, options, results, signal) {
    const { id, task } = entry;
    const runner = this._taskRunner(task, options);
    const retries = Number.isInteger(task.retries) ? Math.max(0, task.retries) : options.retries ?? this.retries;
    const retryDelayMs = Math.max(0, Number(options.retryDelayMs ?? this.retryDelayMs) || 0);
    const startedAt = Date.now();
    const record = {
      id,
      status: 'running',
      wave: waveIndex,
      attempts: 0,
      value: undefined,
      error: null,
      startedAt,
      finishedAt: null,
      durationMs: 0,
      task,
    };
    results[id] = record;
    this._emit('task-start', { id, wave: waveIndex, task });
    await this._hook(options.onTaskStart || this.onTaskStart, task, {
      id,
      wave: waveIndex,
      signal,
      executor: this,
    });

    if (!runner) {
      const error = new Error(`no executor supplied for task "${id}"`);
      record.status = 'failed';
      record.error = { code: 'DAG_NO_EXECUTOR', message: error.message };
      record.finishedAt = Date.now();
      record.durationMs = record.finishedAt - startedAt;
      this._emit('task-error', { id, wave: waveIndex, error: record.error });
      return record;
    }

    const dependencyResults = Object.fromEntries(
      entry.dependsOn.map((dependency) => [dependency, results[dependency]]),
    );
    for (let attempt = 1; attempt <= retries + 1; attempt += 1) {
      if (signal?.aborted) {
        record.status = 'skipped';
        record.error = { code: 'DAG_ABORTED', message: 'execution was aborted' };
        break;
      }
      record.attempts = attempt;
      try {
        const value = await runner(task, {
          id,
          wave: waveIndex,
          attempt,
          signal,
          executor: this,
          record,
          results,
          dependencies: dependencyResults,
        });
        record.status = 'completed';
        record.value = value;
        record.output = value;
        record.result = value;
        record.error = null;
        record.finishedAt = Date.now();
        record.durationMs = record.finishedAt - startedAt;
        this._emit('task-complete', { id, wave: waveIndex, attempts: attempt, value, durationMs: record.durationMs });
        await this._hook(options.onTaskComplete || this.onTaskComplete, task, value, {
          id,
          wave: waveIndex,
          attempts: attempt,
          durationMs: record.durationMs,
        });
        return record;
      } catch (error) {
        const normalized = {
          code: error?.code || 'DAG_TASK_FAILED',
          message: error instanceof Error ? error.message : String(error),
        };
        if (attempt <= retries) {
          record.error = normalized;
          if (retryDelayMs) await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
          continue;
        }
        record.status = 'failed';
        record.error = normalized;
        record.finishedAt = Date.now();
        record.durationMs = record.finishedAt - startedAt;
        this._emit('task-error', { id, wave: waveIndex, error: normalized, attempts: attempt });
        await this._hook(options.onTaskError || this.onTaskError, error, task, {
          id,
          wave: waveIndex,
          attempts: attempt,
        });
        return record;
      }
    }

    record.finishedAt = Date.now();
    record.durationMs = record.finishedAt - startedAt;
    if (record.status === 'skipped') {
      this._emit('task-skip', { id, wave: waveIndex, reason: 'aborted' });
    }
    return record;
  }

  _runWave(ids, waveIndex, byId, options, results, signal) {
    const limit = normalizeConcurrency(options.maxConcurrency ?? this.maxConcurrency);
    let cursor = 0;
    const workers = [];
    const workerCount = Math.min(limit, ids.length);
    for (let worker = 0; worker < workerCount; worker += 1) {
      workers.push(
        (async () => {
          while (cursor < ids.length) {
            if (signal?.aborted) return;
            const id = ids[cursor];
            cursor += 1;
            await this._runOne(byId.get(id), waveIndex, options, results, signal);
          }
        })(),
      );
    }
    return Promise.all(workers);
  }

  async _execute(input, options = {}) {
    options = normalizeOptions(options);
    const buildInput = input ?? this.buildDAG ?? null;
    if (input == null && this.tasks) input = this.tasks;
    const inputGoal =
      input && !Array.isArray(input) && typeof input.goal === 'string'
        ? input.goal
        : this.goal;
    const started = Date.now();
    // A BuildDAG must satisfy the planner contract (goal and every BuildNode
    // field) before its nodes reach a runner; task lists skip this pass.
    const build = validateBuildDAG(buildInput);
    const checked = build.ok
      ? validateTaskGraph(input, {
          serializeFileConflicts: options.serializeFileConflicts ?? this.serializeFileConflicts,
        })
      : { ok: false, tasks: [], waves: annotateWaves([], []), errors: build.errors };
    if (!checked.ok) {
      const error = new DAGError(checked.errors[0]?.message || 'task graph is invalid', {
        code: checked.errors[0]?.code || 'DAG_INVALID',
        errors: checked.errors,
        tasks: checked.tasks,
        waves: checked.waves,
      });
      if (options.strictValidation !== false && this.strictValidation) throw error;
      return {
        ok: false,
        waves: annotateWaves([], []),
        completed: [],
        failed: [],
        skipped: [],
        completedTasks: [],
        failedTasks: [],
        skippedTasks: [],
        waveTasks: [],
        completedResults: [],
        failedResults: [],
        results: {},
        errors: checked.errors,
        goal: inputGoal,
        durationMs: Date.now() - started,
        aborted: false,
      };
    }

    const tasks = checked.tasks;
    const waves = checked.waves;
    const byId = new Map(tasks.map((entry) => [entry.id, entry]));
    const results = {};
    const completed = [];
    const failed = [];
    const skipped = [];
    const errors = [];
    const signal = options.signal || this.signal || null;
    const continueOnError = options.continueOnError ?? this.continueOnError;
    let aborted = false;

    for (let waveIndex = 0; waveIndex < waves.length; waveIndex += 1) {
      if (signal?.aborted) {
        aborted = true;
        for (const id of waves.slice(waveIndex).flat()) {
          if (results[id]) continue;
          skipped.push(id);
          results[id] = {
            id,
            status: 'skipped',
            wave: waveIndex,
            attempts: 0,
            value: undefined,
            error: { code: 'DAG_ABORTED', message: 'execution was aborted' },
            startedAt: null,
            finishedAt: null,
            durationMs: 0,
            task: byId.get(id)?.task,
          };
          this._emit('task-skip', { id, wave: waveIndex, reason: 'aborted' });
        }
        break;
      }

      const runnable = [];
      for (const id of waves[waveIndex]) {
        const entry = byId.get(id);
        const blocked = entry.dependsOn.find((dependency) => {
          const status = results[dependency]?.status;
          return status === 'failed' || status === 'skipped';
        });
        if (blocked) {
          skipped.push(id);
          results[id] = {
            id,
            status: 'skipped',
            wave: waveIndex,
            attempts: 0,
            value: undefined,
            error: { code: 'DAG_DEPENDENCY_FAILED', message: `dependency "${blocked}" did not complete` },
            startedAt: null,
            finishedAt: null,
            durationMs: 0,
            task: entry.task,
          };
          this._emit('task-skip', { id, wave: waveIndex, reason: `dependency ${blocked} failed` });
          continue;
        }
        runnable.push(id);
      }

      if (runnable.length) {
        this._emit('wave-start', { wave: waveIndex, ids: [...runnable] });
        await this._runWave(runnable, waveIndex, byId, options, results, signal);
        for (const id of runnable) {
          let record = results[id];
          if (!record) {
            record = {
              id,
              status: 'skipped',
              wave: waveIndex,
              attempts: 0,
              value: undefined,
              error: { code: 'DAG_ABORTED', message: 'execution was aborted' },
              startedAt: null,
              finishedAt: null,
              durationMs: 0,
              task: byId.get(id)?.task,
            };
            results[id] = record;
            this._emit('task-skip', { id, wave: waveIndex, reason: 'aborted' });
          }
          if (record.status === 'completed') completed.push(id);
          else if (record.status === 'failed') {
            failed.push(id);
            errors.push({ id, ...record.error });
          } else if (record.status === 'skipped') skipped.push(id);
        }
        this._emit('wave-complete', {
          wave: waveIndex,
          completed: runnable.filter((id) => results[id]?.status === 'completed'),
          failed: runnable.filter((id) => results[id]?.status === 'failed'),
        });
      } else {
        this._emit('wave-complete', { wave: waveIndex, completed: [], failed: [] });
      }

      if (!continueOnError && failed.length) {
        for (const id of waves.slice(waveIndex + 1).flat()) {
          if (results[id]) continue;
          skipped.push(id);
          results[id] = {
            id,
            status: 'skipped',
            wave: waveIndex + 1,
            attempts: 0,
            value: undefined,
            error: { code: 'DAG_STOPPED_ON_ERROR', message: 'execution stopped after a task failure' },
            startedAt: null,
            finishedAt: null,
            durationMs: 0,
            task: byId.get(id)?.task,
          };
          this._emit('task-skip', { id, wave: waveIndex + 1, reason: 'stopped on error' });
        }
        break;
      }
    }

    const durationMs = Date.now() - started;
    aborted = aborted || Boolean(signal?.aborted);
    const result = {
      ok: failed.length === 0 && skipped.length === 0 && !aborted,
      waves,
      completed,
      failed,
      skipped,
      completedTasks: completed,
      failedTasks: failed,
      skippedTasks: skipped,
      waveTasks: waves.map((ids) => ids.map((id) => byId.get(id)?.task).filter(Boolean)),
      completedResults: completed.map((id) => results[id]),
      failedResults: failed.map((id) => results[id]),
      goal: inputGoal,
      results,
      outputs: Object.fromEntries(
        completed.map((id) => [id, results[id]?.value]),
      ),
      errors,
      durationMs,
      aborted,
    };
    this._emit('done', {
      ok: result.ok,
      completed: completed.length,
      failed: failed.length,
      skipped: skipped.length,
      durationMs,
    });
    return result;
  }

  /** Execute a graph. Invalid graphs throw DAGError by default. */
  async execute(input, options = {}) {
    return this._execute(input, options);
  }

  async run(input, options = {}) {
    return this._execute(input, options);
  }

  async executeDAG(input, options = {}) {
    return this._execute(input, options);
  }

  async executeBuild(dag, options = {}) {
    return this._execute(dag, options);
  }

  async runBuild(dag, options = {}) {
    return this._execute(dag, options);
  }

  async build(dag, options = {}) {
    return this._execute(dag, options);
  }

  async runParallel(input, options = {}) {
    return this._execute(input, options);
  }

  /** Execute and always return a result object, including validation errors. */
  async executeSafe(input, options = {}) {
    const merged = { ...normalizeOptions(options), strictValidation: false };
    try {
      return await this._execute(input, merged);
    } catch (error) {
      return {
        ok: false,
        waves: annotateWaves([], []),
        completed: [],
        failed: [],
        skipped: [],
        completedTasks: [],
        failedTasks: [],
        skippedTasks: [],
        waveTasks: [],
        completedResults: [],
        failedResults: [],
        results: {},
        errors: [{ code: error?.code || 'DAG_ERROR', message: error instanceof Error ? error.message : String(error) }],
        goal: null,
        durationMs: 0,
        aborted: false,
      };
    }
  }

  static plan(tasks, options) {
    return buildTaskWaves(tasks, options);
  }

  static buildWaves(tasks, options) {
    return buildTaskWaves(tasks, options);
  }

  static buildTaskWaves(tasks, options) {
    return buildTaskWaves(tasks, options);
  }

  static validate(tasks, options) {
    return validateTaskGraph(tasks, options);
  }

  static async execute(tasks, options) {
    return new TaskDAGExecutor(options).execute(tasks, options);
  }
}

export function createTaskDAGExecutor(options) {
  return new TaskDAGExecutor(options);
}

export const TaskDagExecutor = TaskDAGExecutor;
export const createTaskDagExecutor = createTaskDAGExecutor;
export default TaskDAGExecutor;
