import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DAGError,
  TaskDAGExecutor,
  buildTaskWaves,
  createTaskDAGExecutor,
  findFileConflicts,
  planTaskWaves,
  validateBuildDAG,
  validateTaskGraph,
} from '../src/core/orchestration/dag-executor.mjs';


test('builds deterministic topological waves and accepts dependency aliases', () => {
  const tasks = [
    { id: 'page', dependsOn: ['styles', 'data'] },
    { id: 'types' },
    { id: 'data', deps: ['types'] },
    { id: 'styles', blockedBy: ['types'] },
    { id: 'tests', after: ['page'] },
  ];
  assert.deepEqual(buildTaskWaves(tasks), [
    ['types'],
    ['data', 'styles'],
    ['page'],
    ['tests'],
  ]);
  assert.deepEqual(planTaskWaves(tasks), buildTaskWaves(tasks));

  const fromMap = buildTaskWaves({
    a: {},
    b: { needs: ['a'] },
    c: { dependencies: ['a'] },
  });
  assert.deepEqual(fromMap, [['a'], ['b', 'c']]);
});

test('accepts BuildDAG and BuildNode contracts directly', async () => {
  const dag = {
    goal: 'Build the checkout page',
    nodes: [
      {
        id: 'node_types',
        title: 'Order types',
        targetFiles: ['src/types.ts'],
        dependsOn: [],
        contractSummary: 'export interface Order { id: string }',
        instructions: 'Add the Order contract.',
      },
      {
        id: 'node_navbar',
        title: 'Navbar',
        targetFiles: ['src/Navbar.tsx'],
        dependsOn: ['node_types'],
        contractSummary: 'export function Navbar()',
        instructions: 'Add navigation links.',
      },
      {
        id: 'node_checkout_page',
        title: 'Checkout page',
        targetFiles: ['src/Checkout.tsx'],
        dependsOn: ['node_navbar'],
        contractSummary: 'export default function Checkout()',
        instructions: 'Compose the checkout page.',
      },
    ],
  };
  const executor = new TaskDAGExecutor(dag, { maxConcurrency: 2 });
  assert.deepEqual(executor.planBuild(dag), [['node_types'], ['node_navbar'], ['node_checkout_page']]);
  const seen = [];
  const result = await executor.execute(undefined, {
    executeTask: async (node) => {
      seen.push({
        id: node.id,
        title: node.title,
        files: node.targetFiles,
        contract: node.contractSummary,
        instructions: node.instructions,
      });
      return node.id;
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.goal, 'Build the checkout page');
  assert.deepEqual(result.completed, ['node_types', 'node_navbar', 'node_checkout_page']);
  assert.deepEqual(seen[0], {
    id: 'node_types',
    title: 'Order types',
    files: ['src/types.ts'],
    contract: 'export interface Order { id: string }',
    instructions: 'Add the Order contract.',
  });

  const direct = await new TaskDAGExecutor().execute(dag, {
    executeTask: async (node) => node.id,
  });
  assert.equal(direct.ok, true);
  assert.equal(direct.goal, 'Build the checkout page');
  assert.deepEqual(direct.waveTasks.map((wave) => wave.map((node) => node.id)), [
    ['node_types'],
    ['node_navbar'],
    ['node_checkout_page'],
  ]);

  const shared = {
    goal: 'Two writers',
    nodes: [
      { ...dag.nodes[0], id: 'a', targetFiles: ['src/shared.ts'] },
      { ...dag.nodes[0], id: 'b', targetFiles: ['src/shared.ts'] },
    ],
  };
  assert.deepEqual(buildTaskWaves(shared), [['a'], ['b']]);
});

const BUILD_NODE = {
  id: 'node_a',
  title: 'Module A',
  targetFiles: ['src/a.ts'],
  dependsOn: [],
  contractSummary: 'export const a = 1',
  instructions: 'Create src/a.ts.',
};

test('rejects a BuildDAG without a goal before any node runs', async () => {
  const dag = { nodes: [{ ...BUILD_NODE }] };
  assert.deepEqual(validateBuildDAG(dag), {
    ok: false,
    errors: [{ code: 'DAG_GOAL_MISSING', message: 'build DAG has no goal' }],
  });
  assert.equal(validateBuildDAG({ goal: '   ', nodes: [BUILD_NODE] }).ok, false);
  assert.deepEqual(validateBuildDAG({ goal: 'Ship it', nodes: [BUILD_NODE] }), {
    ok: true,
    errors: [],
  });
  assert.deepEqual(validateBuildDAG([BUILD_NODE]), { ok: true, errors: [] });

  let ran = 0;
  const executor = new TaskDAGExecutor();
  await assert.rejects(
    () =>
      executor.execute(dag, {
        executeTask: async () => {
          ran += 1;
        },
      }),
    (error) =>
      error instanceof DAGError &&
      error.code === 'DAG_GOAL_MISSING' &&
      error.errors[0]?.code === 'DAG_GOAL_MISSING',
  );
  assert.equal(ran, 0, 'no node runs when the DAG contract is invalid');

  const safe = await executor.executeSafe(dag, {
    executeTask: async () => {
      ran += 1;
    },
  });
  assert.equal(safe.ok, false);
  assert.deepEqual(safe.errors.map((entry) => entry.code), ['DAG_GOAL_MISSING']);
  assert.equal(ran, 0);

  const constructed = new TaskDAGExecutor({ goal: '', nodes: [BUILD_NODE] });
  await assert.rejects(
    () => constructed.execute(undefined, { executeTask: async () => 1 }),
    (error) => error instanceof DAGError && error.code === 'DAG_GOAL_MISSING',
  );
});

test('requires every BuildNode field with a specific DAG code', () => {
  const without = (field) => {
    const node = { ...BUILD_NODE };
    delete node[field];
    return node;
  };
  const cases = [
    ['id', 'DAG_NODE_ID_MISSING', without('id')],
    ['id blank', 'DAG_NODE_ID_MISSING', { ...BUILD_NODE, id: '   ' }],
    ['title', 'DAG_NODE_TITLE_MISSING', without('title')],
    ['title blank', 'DAG_NODE_TITLE_MISSING', { ...BUILD_NODE, title: '' }],
    ['targetFiles', 'DAG_NODE_TARGET_FILES_MISSING', without('targetFiles')],
    ['targetFiles empty', 'DAG_NODE_TARGET_FILES_MISSING', { ...BUILD_NODE, targetFiles: [] }],
    ['dependsOn', 'DAG_NODE_DEPENDS_ON_MISSING', without('dependsOn')],
    ['contractSummary', 'DAG_NODE_CONTRACT_SUMMARY_MISSING', without('contractSummary')],
    ['instructions', 'DAG_NODE_INSTRUCTIONS_MISSING', without('instructions')],
  ];
  for (const [label, code, node] of cases) {
    const result = validateBuildDAG({ goal: 'Ship it', nodes: [node] });
    assert.equal(result.ok, false, label);
    assert.equal(result.errors.length, 1, `${label}: ${JSON.stringify(result.errors)}`);
    assert.equal(result.errors[0].code, code, label);
    assert.match(result.errors[0].message, /node/i, label);
  }

  // A root node needs an explicit empty dependsOn, not a missing one.
  assert.equal(validateBuildDAG({ goal: 'Ship it', nodes: [{ ...BUILD_NODE, dependsOn: [] }] }).ok, true);

  const many = validateBuildDAG({
    nodes: [without('title'), { ...without('instructions'), id: 'node_b' }],
  });
  assert.deepEqual(
    many.errors.map(({ code, id }) => ({ code, id })),
    [
      { code: 'DAG_GOAL_MISSING', id: undefined },
      { code: 'DAG_NODE_TITLE_MISSING', id: 'node_a' },
      { code: 'DAG_NODE_INSTRUCTIONS_MISSING', id: 'node_b' },
    ],
  );
});

test('rejects an invalid BuildNode before execution and reports it from validateBuild', async () => {
  const dag = {
    goal: 'Ship it',
    nodes: [{ ...BUILD_NODE, instructions: undefined }],
  };
  const executor = new TaskDAGExecutor();
  const checked = executor.validateBuild(dag);
  assert.equal(checked.ok, false);
  assert.equal(checked.errors[0].code, 'DAG_NODE_INSTRUCTIONS_MISSING');
  assert.equal(checked.errors[0].id, 'node_a');
  assert.deepEqual(checked.tasks, []);
  assert.deepEqual(executor.validateDAG(dag).errors.map((entry) => entry.code), [
    'DAG_NODE_INSTRUCTIONS_MISSING',
  ]);

  let ran = 0;
  await assert.rejects(
    () =>
      executor.execute(dag, {
        executeTask: async () => {
          ran += 1;
        },
      }),
    (error) => error instanceof DAGError && error.code === 'DAG_NODE_INSTRUCTIONS_MISSING',
  );
  assert.equal(ran, 0);

  const valid = await executor.execute(
    { goal: 'Ship it', nodes: [{ ...BUILD_NODE }] },
    { executeTask: async (node) => node.id },
  );
  assert.equal(valid.ok, true);
  assert.equal(valid.goal, 'Ship it');
  assert.deepEqual(valid.completed, ['node_a']);
});

test('serializes independent tasks that write the same file', () => {
  const tasks = [
    { id: 'schema', files: ['src/schema.ts'] },
    { id: 'button', files: ['src/Button.tsx'] },
    { id: 'page', files: ['src/Button.tsx', 'src/Page.tsx'] },
  ];
  assert.deepEqual(buildTaskWaves(tasks), [['schema', 'button'], ['page']]);
  assert.deepEqual(buildTaskWaves(tasks, { serializeFileConflicts: false }), [
    ['schema', 'button', 'page'],
  ]);
  assert.deepEqual(findFileConflicts(tasks), [{ file: 'src/Button.tsx', ids: ['button', 'page'] }]);
});

test('validates missing, duplicate, self-referential and cyclic graphs', () => {
  const missing = validateTaskGraph([{ id: 'a', dependsOn: ['nope'] }]);
  assert.equal(missing.ok, false);
  assert.equal(missing.errors[0].code, 'DAG_MISSING_DEPENDENCY');
  assert.throws(
    () => buildTaskWaves([{ id: 'a', dependsOn: ['nope'] }]),
    (error) => error instanceof DAGError && error.code === 'DAG_MISSING_DEPENDENCY',
  );

  const duplicate = validateTaskGraph([{ id: 'a' }, { id: 'a' }]);
  assert.equal(duplicate.errors[0].code, 'DAG_DUPLICATE_ID');

  const self = validateTaskGraph([{ id: 'a', dependsOn: ['a'] }]);
  assert.equal(self.errors[0].code, 'DAG_SELF_DEPENDENCY');

  const cycle = validateTaskGraph([
    { id: 'a', dependsOn: ['b'] },
    { id: 'b', dependsOn: ['c'] },
    { id: 'c', dependsOn: ['a'] },
  ]);
  assert.equal(cycle.ok, false);
  assert.equal(cycle.errors[0].code, 'DAG_CYCLE');
  assert.deepEqual(cycle.errors[0].ids.sort(), ['a', 'b', 'c']);

  const empty = validateTaskGraph([]);
  assert.deepEqual(empty, { ok: true, tasks: [], waves: [], errors: [] });
  assert.throws(() => buildTaskWaves([{ nope: true }]), /no id/);
});

test('executes a wave in parallel while respecting the dependency barrier', async () => {
  const tasks = [
    { id: 'a' },
    { id: 'b', dependsOn: ['a'] },
    { id: 'c', dependsOn: ['a'] },
    { id: 'd', dependsOn: ['b', 'c'] },
  ];
  let active = 0;
  let peak = 0;
  const started = [];
  const finished = [];
  const releases = new Map();
  const release = (id) => {
    const resolve = releases.get(id);
    assert.ok(resolve, `no builder is waiting for ${id}`);
    releases.delete(id);
    resolve();
  };
  const waitForStart = async (ids, label) => {
    const deadline = Date.now() + 5_000;
    while (!ids.every((id) => started.includes(id))) {
      if (Date.now() > deadline) {
        assert.fail(`timed out waiting for ${label}: started ${started.join(', ')}`);
      }
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  const executor = new TaskDAGExecutor({ maxConcurrency: 2 });
  const run = executor.execute(tasks, {
    executeTask: async (task) => {
      started.push(task.id);
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => releases.set(task.id, resolve));
      active -= 1;
      finished.push(task.id);
      return task.id.toUpperCase();
    },
  });

  await waitForStart(['a'], 'the root task');
  assert.deepEqual(started, ['a'], 'dependent tasks wait for the root');
  release('a');

  await waitForStart(['b', 'c'], 'the parallel wave after a');
  assert.equal(started.includes('d'), false, 'd waits for both b and c');
  assert.equal(peak, 2, 'maxConcurrency bounds active work');
  release('b');
  release('c');

  await waitForStart(['d'], 'the dependent task');
  release('d');
  const result = await run;

  assert.equal(result.ok, true);
  assert.deepEqual(result.waves, [['a'], ['b', 'c'], ['d']]);
  assert.deepEqual(result.completed, ['a', 'b', 'c', 'd']);
  assert.deepEqual(result.failed, []);
  assert.deepEqual(result.skipped, []);
  assert.ok(finished.indexOf('a') < finished.indexOf('b'));
  assert.ok(finished.indexOf('a') < finished.indexOf('c'));
  assert.ok(finished.indexOf('b') < finished.indexOf('d'));
  assert.ok(finished.indexOf('c') < finished.indexOf('d'));
  assert.equal(result.results.a.value, 'A');
  assert.equal(result.results.d.attempts, 1);
  assert.equal(result.results.a.wave, 0);
  assert.equal(result.results.d.wave, 2);
});

test('a failed task skips its dependents but not independent work', async () => {
  const events = [];
  const executor = new TaskDAGExecutor({
    maxConcurrency: 3,
    onEvent: (event) => events.push(event),
  });
  const result = await executor.execute(
    [
      { id: 'root' },
      { id: 'child', dependsOn: ['root'] },
      { id: 'grandchild', dependsOn: ['child'] },
      { id: 'independent' },
    ],
    {
      executeTask: async (task) => {
        if (task.id === 'root') throw new Error('root broke');
        return task.id;
      },
    },
  );

  assert.equal(result.ok, false);
  assert.deepEqual(result.failed, ['root']);
  assert.deepEqual(result.completed, ['independent']);
  assert.deepEqual(result.skipped, ['child', 'grandchild']);
  assert.equal(result.results.child.error.code, 'DAG_DEPENDENCY_FAILED');
  assert.equal(result.results.grandchild.error.code, 'DAG_DEPENDENCY_FAILED');
  assert.match(result.errors[0].message, /root broke/);
  assert.ok(events.some((event) => event.type === 'task-error' && event.id === 'root'));
  assert.ok(events.some((event) => event.type === 'task-skip' && event.id === 'child'));
  assert.equal(events.at(-1).type, 'done');
});

test('retries a task and records every attempt', async () => {
  let attempts = 0;
  const executor = createTaskDAGExecutor({ retries: 2 });
  const result = await executor.run(
    [{ id: 'flaky' }],
    {
      executeTask: async () => {
        attempts += 1;
        if (attempts < 3) throw new Error(`attempt ${attempts}`);
        return 'ok';
      },
    },
  );
  assert.equal(result.ok, true);
  assert.equal(attempts, 3);
  assert.equal(result.results.flaky.attempts, 3);
  assert.equal(result.results.flaky.status, 'completed');
});

test('stops scheduling new work when continueOnError is false', async () => {
  const ran = [];
  const executor = new TaskDAGExecutor({ maxConcurrency: 1, continueOnError: false });
  const result = await executor.execute(
    [
      { id: 'a' },
      { id: 'b', dependsOn: ['a'] },
      { id: 'c', dependsOn: ['b'] },
    ],
    {
      executeTask: async (task) => {
        ran.push(task.id);
        if (task.id === 'a') throw new Error('stop');
        return true;
      },
    },
  );
  assert.deepEqual(ran, ['a']);
  assert.deepEqual(result.failed, ['a']);
  assert.deepEqual(result.skipped, ['b', 'c']);
  assert.equal(result.results.b.error.code, 'DAG_STOPPED_ON_ERROR');
});

test('private tasks can carry their own runner and executeSafe reports invalid graphs', async () => {
  const executor = new TaskDAGExecutor({ maxConcurrency: 2 });
  const result = await executor.execute([
    { id: 'one', execute: async () => 1 },
    { id: 'two', dependsOn: ['one'], run: async (task, context) => `${task.id}:${context.attempt}` },
  ]);
  assert.equal(result.ok, true);
  assert.equal(result.results.one.value, 1);
  assert.equal(result.results.two.value, 'two:1');

  const invalid = await executor.executeSafe([
    { id: 'a', dependsOn: ['b'] },
    { id: 'b', dependsOn: ['a'] },
  ]);
  assert.equal(invalid.ok, false);
  assert.equal(invalid.errors[0].code, 'DAG_CYCLE');

  const missingExecutor = await executor.execute([{ id: 'solo' }]);
  assert.equal(missingExecutor.ok, false);
  assert.equal(missingExecutor.results.solo.error.code, 'DAG_NO_EXECUTOR');

  await assert.rejects(
    () => executor.execute([{ id: 'a', dependsOn: ['missing'] }]),
    (error) => error instanceof DAGError && error.code === 'DAG_MISSING_DEPENDENCY',
  );
});
