import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { buildRepoMap, classify, relevantFiles } from '../agent/repo-map.mjs';
import { createBlueprintBuildDAG, orderSteps, parseBlueprint, validateBlueprint } from '../agent/blueprint.mjs';
import { applyActions, applyHunks, parseActions, parseHunks } from '../agent/patch.mjs';
import { parseDiagnostics, runVerification } from '../agent/verify.mjs';
import { createOrchestrator } from '../agent/orchestrator.mjs';
import { createEscalationCircuitBreaker } from '../src/core/orchestration/circuit-breaker.mjs';
import { validateBuildDAG } from '../src/core/orchestration/dag-executor.mjs';
import { buildRecord, readFailures, recordFailure, summarize, toFewShot } from '../agent/failures.mjs';

const TMP = fs.mkdtempSync(path.join(import.meta.dirname, '.tmp-'));

test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));

function project(files) {
  const dir = fs.mkdtempSync(path.join(TMP, 'p-'));
  for (const [relative, body] of Object.entries(files)) {
    const absolute = path.join(dir, relative);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, body);
  }
  return dir;
}

function blueprintText(overrides = {}) {
  return `<kiln_blueprint>${JSON.stringify({
    goal: 'Add a checkout page',
    acceptance: ['A card error is shown inline'],
    files: [
      { path: 'src/pages/Checkout.tsx', action: 'create' },
      { path: 'src/types.ts', action: 'modify' },
    ],
    contracts: [{ file: 'src/types.ts', code: 'export interface Order { id: string }' }],
    dependencies: { add: ['zod'], remove: [] },
    ...overrides,
  })}</kiln_blueprint>`;
}

/** A plan the scripted builder can actually satisfy in the fixture project. */
function runnableBlueprint(overrides = {}) {
  return `<kiln_blueprint>${JSON.stringify({
    goal: 'Add a checkout page',
    acceptance: ['A card error is shown inline'],
    files: [{ path: 'src/b.ts', action: 'create' }],
    contracts: [],
    dependencies: { add: ['zod'], remove: [] },
    ...overrides,
  })}</kiln_blueprint>`;
}

test('repo map indexes exports, types and imports without build noise', () => {
  const dir = project({
    'src/types.ts': 'export interface User { id: string }\nexport type Role = "admin" | "member";\n',
    'src/components/Button.tsx': "import { User } from '../types';\nexport function Button() { return null; }\n",
    'src/pages/Home.tsx': "import { Button } from '../components/Button';\nexport default function Home() { return null; }\n",
    'node_modules/junk/index.js': 'export const nope = 1;',
  });
  const map = buildRepoMap(dir, { maxChars: 4000 });
  assert.deepEqual(map.files.map((file) => file.path), [
    'src/components/Button.tsx',
    'src/pages/Home.tsx',
    'src/types.ts',
  ]);
  assert.match(map.text, /## contracts/);
  assert.match(map.text, /src\/types\.ts/);
  assert.doesNotMatch(map.text, /node_modules/);
  assert.equal(classify('src/pages/Home.tsx'), 'page');
  assert.equal(classify('src/types.ts'), 'types');

  const tiny = buildRepoMap(dir, { maxChars: 60 });
  assert.ok(tiny.omitted > 0, 'budget must drop files');
  assert.equal(tiny.shown, 0, 'nothing fits a 60-char budget');
  assert.match(tiny.text, /omitted for budget/);

  const neighbours = relevantFiles(map.files, ['src/types.ts']);
  assert.ok(neighbours.some((file) => file.path === 'src/components/Button.tsx'));
});

test('blueprint parsing is strict and ordered types-first', () => {
  const parsed = parseBlueprint(blueprintText());
  assert.ok(parsed.ok, parsed.errors.join('; '));
  assert.deepEqual(parsed.blueprint.dependencies.add, ['zod']);
  assert.deepEqual(
    orderSteps(parsed.blueprint.files).map((file) => file.path),
    ['src/types.ts', 'src/pages/Checkout.tsx'],
  );

  const missing = parseBlueprint('<kiln_blueprint>{"goal":"x","acceptance":[],"files":[]}</kiln_blueprint>');
  assert.equal(missing.ok, false);
  assert.ok(missing.errors.length >= 2);

  const placeholder = validateBlueprint({
    goal: 'g',
    acceptance: ['a'],
    files: [{ path: 'src/types.ts', action: 'modify' }],
    contracts: [{ file: 'src/types.ts', code: 'export interface X {}\n// TODO: fields' }],
  });
  assert.equal(placeholder.ok, false);
  assert.match(placeholder.errors.join(' '), /placeholder/);

  const escape = validateBlueprint({
    goal: 'g',
    acceptance: ['a'],
    files: [{ path: '../evil.ts', action: 'create' }],
  });
  assert.equal(escape.ok, false);

  assert.equal(parseBlueprint('no tags here').ok, false);
});

test('hunks apply exactly, then fuzzily, and refuse ambiguity', () => {
  const exact = applyHunks('line one\nline two\nline three\n', [{ search: 'line two', replace: 'line TWO' }]);
  assert.ok(exact.ok);
  assert.equal(exact.content, 'line one\nline TWO\nline three\n');

  const fuzzy = applyHunks('  function a() {\n    return 1;\n  }\n', [
    { search: 'function a() {\n  return 1;\n}', replace: '  function a() {\n    return 2;\n  }' },
  ]);
  assert.ok(fuzzy.ok, fuzzy.error);
  assert.equal(fuzzy.fuzzy, 1);
  assert.equal(fuzzy.content, '  function a() {\n    return 2;\n  }\n');

  const ambiguous = applyHunks('x\ny\nx\ny\n', [{ search: 'x', replace: 'z' }]);
  assert.equal(ambiguous.ok, false);
  assert.match(ambiguous.error, /matches 2/);

  assert.equal(applyHunks('a\n', [{ search: 'q', replace: 'w' }]).ok, false);
  assert.throws(() => parseHunks('<<<<<<< SEARCH\na\n'), /separator/);
  assert.equal(parseHunks('<<<<<<< SEARCH\nold\n=======\nnew\n>>>>>>> REPLACE').length, 1);
});

test('actions write new files, patch existing ones, and guard overwrites', () => {
  const dir = project({
    'src/App.tsx': 'export default function App() {\n  return null;\n}\n',
  });

  const stream = `<install_packages>["zod"]</install_packages>
<file_write path="src/new.ts">export const created = true;</file_write>
<file_patch path="src/App.tsx">
<<<<<<< SEARCH
  return null;
=======
  return <main />;
>>>>>>> REPLACE
</file_patch>
<verify/>`;

  const result = applyActions(stream, { root: dir });
  assert.ok(result.ok, JSON.stringify(result.results));
  assert.equal(fs.readFileSync(path.join(dir, 'src/new.ts'), 'utf8'), 'export const created = true;');
  assert.match(fs.readFileSync(path.join(dir, 'src/App.tsx'), 'utf8'), /return <main \/>;/);
  assert.deepEqual(result.packages, ['zod']);
  assert.deepEqual(result.touched.sort(), ['src/App.tsx', 'src/new.ts']);

  const replay = applyActions(
    '<file_write path="src/new.ts">export const created = true;</file_write>',
    { root: dir },
  );
  assert.equal(replay.ok, true, 'replaying an identical create is safe');
  assert.equal(replay.results[0].unchanged, true);
  assert.deepEqual(replay.touched, [], 'an idempotent replay does not report a file change');
  assert.equal(fs.readFileSync(path.join(dir, 'src/new.ts'), 'utf8'), 'export const created = true;');

  const conflictingReplay = applyActions(
    '<file_write path="src/new.ts">export const created = false;</file_write>',
    { root: dir },
  );
  assert.equal(conflictingReplay.ok, false, 'a create cannot silently replace different content');
  assert.match(conflictingReplay.results[0].error, /different content/);
  assert.equal(fs.readFileSync(path.join(dir, 'src/new.ts'), 'utf8'), 'export const created = true;');

  const overwrite = applyActions('<file_write path="src/App.tsx">gone</file_write>', { root: dir });
  assert.equal(overwrite.ok, false);
  assert.match(overwrite.results[0].error, /file exists/);

  const escape = applyActions('<file_write path="../evil.ts">x</file_write>', { root: dir });
  assert.equal(escape.ok, false);
  assert.match(escape.results[0].error, /escapes/);

  const missing = applyActions('<file_patch path="src/none.ts">\n<<<<<<< SEARCH\na\n=======\nb\n>>>>>>> REPLACE\n</file_patch>', { root: dir });
  assert.equal(missing.ok, false);

  assert.deepEqual(
    parseActions('<install_packages>["a","b"]</install_packages><verify/>').map((action) => action.type),
    ['install_packages', 'verify'],
  );
});

test('compiler output becomes structured diagnostics; no stages is not a pass', () => {
  const parsed = parseDiagnostics(
    'typecheck',
    "src/App.tsx(12,5): error TS2322: Type 'string' is not assignable to type 'number'.",
  );
  assert.deepEqual(parsed[0], {
    stage: 'typecheck',
    file: 'src/App.tsx',
    line: 12,
    column: 5,
    code: 'TS2322',
    message: "Type 'string' is not assignable to type 'number'.",
  });

  const vite = parseDiagnostics(
    'build',
    "[UNRESOLVED_IMPORT] Could not resolve './Banner' in src/App.jsx\n   ╭─[ src/App.jsx:2:27 ]\n   │\n 2 │ import Banner from './Banner';\n",
  );
  assert.deepEqual(vite[0], {
    stage: 'build',
    file: 'src/App.jsx',
    line: 2,
    column: 27,
    code: 'UNRESOLVED_IMPORT',
    message: "Could not resolve './Banner' in src/App.jsx",
  });

  const empty = runVerification({ root: project({}), stages: [] });
  assert.equal(empty.ok, false);
  assert.equal(empty.configured, 0);
});

test('orchestrator plans, executes, verifies, heals once and stops green', async () => {
  const dir = project({ 'src/a.ts': 'export const a = 1;\n' });
  const calls = { planner: 0, builder: 0, debugger: 0 };
  let checks = 0;

  const run = await createOrchestrator({
    root: dir,
    planner: () => {
      calls.planner += 1;
      return runnableBlueprint();
    },
    builder: () => {
      calls.builder += 1;
      return '<file_write path="src/b.ts">export const b = 1;</file_write>';
    },
    debugger: () => {
      calls.debugger += 1;
      return `<file_patch path="src/a.ts">
<<<<<<< SEARCH
export const a = 1;
=======
export const a = 2;
>>>>>>> REPLACE
</file_patch>`;
    },
    verify: () => {
      checks += 1;
      return checks === 1
        ? { ok: false, stages: [{ name: 'typecheck', diagnostics: [{ file: 'src/a.ts', line: 1, code: 'TS2322', message: 'x' }] }] }
        : { ok: true, stages: [] };
    },
  }).run('Add b');

  assert.equal(run.ok, true);
  assert.deepEqual(run.builtBy, ['fast'], 'the run records the builder tier it used');
  assert.match(run.synthesis.text, /Built by\n- fast builder/);
  assert.deepEqual(run.states, [
    'perceive',
    'route',
    'recall',
    'plan',
    'execute',
    'verify',
    'heal',
    'verify',
    'synthesize',
    'done',
  ]);
  assert.equal(calls.planner, 1);
  assert.equal(calls.builder, 1);
  assert.equal(calls.debugger, 1);
  assert.equal(fs.readFileSync(path.join(dir, 'src/a.ts'), 'utf8'), 'export const a = 2;\n');
  assert.equal(run.synthesis.status, 'partial', 'injected verify has no stages, so nothing is claimed as verified');
  assert.match(run.synthesis.text, /Not verified/);
});

test('a BuildDAG runs independent nodes in parallel waves and keeps the verify/heal flow', async () => {
  const dir = project({
    'src/types.ts': 'export interface Old {}\n',
    'src/index.ts': 'export const index = true;\n',
  });
  const started = [];
  const finished = [];
  let active = 0;
  let peak = 0;
  let builderCalls = 0;
  let verifyCalls = 0;

  const dag = {
    goal: 'Add the data and page modules',
    nodes: [
      {
        id: 'types',
        title: 'Order types',
        targetFiles: ['src/types.ts'],
        dependsOn: [],
        contractSummary: 'export interface Order { id: string }',
        instructions: 'Extend the order types.',
      },
      {
        id: 'data',
        title: 'Data loader',
        targetFiles: ['src/data.ts'],
        dependsOn: [],
        contractSummary: 'export const data = true',
        instructions: 'Add the data loader.',
      },
      {
        id: 'page',
        title: 'Page',
        targetFiles: ['src/page.ts'],
        dependsOn: ['types', 'data'],
        contractSummary: 'export const page = true',
        instructions: 'Compose the page after its prerequisites.',
      },
    ],
  };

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
  const runPromise = createOrchestrator({
    root: dir,
    buildDag: dag,
    buildConcurrency: 2,
    planner: () =>
      runnableBlueprint({
        files: [
          { path: 'src/types.ts', action: 'modify' },
          { path: 'src/data.ts', action: 'create' },
          { path: 'src/page.ts', action: 'create' },
        ],
      }),
    builder: async (context) => {
      builderCalls += 1;
      started.push(context.node.id);
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => releases.set(context.node.id, resolve));
      active -= 1;
      finished.push(context.node.id);
      if (context.node.id === 'types') {
        return `<file_patch path="src/types.ts">
<<<<<<< SEARCH
export interface Old {}
=======
export interface Old {}\nexport interface Order { id: string }
>>>>>>> REPLACE
</file_patch>`;
      }
      return `<file_write path="${context.node.targetFiles[0]}">export const ${context.node.id} = true;</file_write>`;
    },
    debugger: () => `<file_patch path="src/data.ts">
<<<<<<< SEARCH
export const data = true;
=======
export const data = 2;
>>>>>>> REPLACE
</file_patch>`,
    verify: () => {
      verifyCalls += 1;
      return verifyCalls === 1
        ? {
            ok: false,
            stages: [
              {
                name: 'typecheck',
                ok: false,
                skipped: false,
                diagnostics: [{ file: 'src/data.ts', line: 1, code: 'TS2322', message: 'wrong value' }],
              },
            ],
          }
        : {
            ok: true,
            stages: [{ name: 'typecheck', ok: true, skipped: false, diagnostics: [] }],
          };
    },
  }).run('Add data and page');

  await waitForStart(['types', 'data'], 'the parallel root builders');
  assert.equal(peak, 2, 'independent nodes build concurrently');
  assert.equal(started.includes('page'), false, 'the dependent node waits for both prerequisites');
  release('types');
  release('data');

  await waitForStart(['page'], 'the dependent page builder');
  release('page');
  const run = await runPromise;

  assert.equal(run.ok, true, run.synthesis?.text);
  assert.equal(builderCalls, 3, 'one builder call per BuildNode');
  assert.deepEqual(run.dag.waves, [['types', 'data'], ['page']]);
  assert.deepEqual(run.dag.completed, ['types', 'data', 'page']);
  assert.deepEqual(run.dag.failed, []);
  assert.ok(
    finished.indexOf('types') < started.indexOf('page') && finished.indexOf('data') < started.indexOf('page'),
    'the dependent node waits for both prerequisites',
  );
  assert.deepEqual(new Set(started), new Set(['types', 'data', 'page']));

  assert.equal(verifyCalls, 2, 'the existing verify/heal flow still runs after the DAG build');
  assert.deepEqual(run.states, [
    'perceive',
    'route',
    'recall',
    'plan',
    'execute',
    'verify',
    'heal',
    'verify',
    'synthesize',
    'done',
  ]);
  assert.match(fs.readFileSync(path.join(dir, 'src/types.ts'), 'utf8'), /interface Order/);
  assert.match(fs.readFileSync(path.join(dir, 'src/data.ts'), 'utf8'), /export const data = 2;/);
  assert.match(fs.readFileSync(path.join(dir, 'src/page.ts'), 'utf8'), /export const page = true;/);
  assert.ok(
    run.applied.some((entry) => entry.path === 'src/page.ts' && entry.ok),
    JSON.stringify(run.applied),
  );
  assert.ok(run.trace.events.some((event) => event.type === 'apply' && event.data.source === 'builder:page'));
  assert.ok(run.trace.events.some((event) => event.type === 'build-dag'));
});

test('the planner receives the AST skeleton instead of a fresh regex repo scan', async () => {
  const dir = project({
    'src/orders.ts': [
      'export interface Order { id: string }',
      'export function formatOrder(order: Order): string {',
      '  return order.id.toUpperCase();',
      '}',
      '',
    ].join('\n'),
  });
  let plannerContext = null;

  const run = await createOrchestrator({
    root: dir,
    planner: (context) => {
      plannerContext = context;
      return runnableBlueprint();
    },
    builder: () => '<file_write path="src/b.ts">export const b = 1;</file_write>',
    verify: () => ({
      ok: true,
      stages: [{ name: 'typecheck', ok: true, skipped: false, diagnostics: [] }],
    }),
  }).run('Add b');

  assert.equal(run.ok, true, run.synthesis?.text);
  assert.ok(plannerContext?.repoMap, 'the planner context carries the workspace skeleton');
  assert.match(plannerContext.repoMap, /^repo-map: \d+ files · AST symbols/m);
  assert.match(plannerContext.repoMap, /src\/orders\.ts/);
  assert.match(plannerContext.repoMap, /formatOrder/);
  assert.match(plannerContext.repoMap, /\[function\]/);
  assert.doesNotMatch(
    plannerContext.repoMap,
    /toUpperCase/,
    'the skeleton keeps signatures and drops bodies instead of replaying source',
  );
});

test('the run records the strong builder only when it is opted in', async () => {
  const deepBrief = 'Add Stripe checkout with auth, a database migration and permissions';

  async function runWith(strongBuilder) {
    const dir = project({ 'src/a.ts': 'export const a = 1;\n' });
    const run = await createOrchestrator({
      root: dir,
      strongBuilder,
      planner: () => runnableBlueprint({ goal: 'Add the checkout module' }),
      builder: () => '<file_write path="src/b.ts">export const b = 1;</file_write>',
      verify: () => ({
        ok: true,
        configured: true,
        stages: [{ name: 'build', ok: true, skipped: false, ms: 1, diagnostics: [] }],
      }),
    }).run(deepBrief);
    return run;
  }

  const fast = await runWith(false);
  assert.equal(fast.ok, true);
  assert.equal(fast.policy.tier, 'deep');
  assert.equal(fast.policy.builder, 'fast');
  assert.deepEqual(fast.builtBy, ['fast']);
  assert.deepEqual(fast.synthesis.evidence.builtBy, ['fast']);
  assert.match(fast.synthesis.text, /Built by\n- fast builder/);

  const strong = await runWith(true);
  assert.equal(strong.ok, true);
  assert.equal(strong.policy.builder, 'strong');
  assert.deepEqual(strong.builtBy, ['strong']);
  assert.deepEqual(strong.synthesis.evidence.builtBy, ['strong']);
  assert.match(strong.synthesis.text, /Built by\n- strong builder/);
  const builderEvents = strong.trace.events.filter(
    (event) => event.type === 'model' && event.data.kind === 'builder',
  );
  assert.equal(builderEvents.length, 1);
  assert.equal(builderEvents[0].data.model, 'strong');
});

test('a tripped circuit skips re-planning and allows only the frontier repair', async () => {
  const dir = project({ 'src/a.ts': 'export const a = 1;\n' });
  let plannerCalls = 0;
  let builderCalls = 0;
  let debuggerCalls = 0;

  const run = await createOrchestrator({
    root: dir,
    planner: () => {
      plannerCalls += 1;
      return runnableBlueprint({ goal: `attempt ${plannerCalls}` });
    },
    builder: () => {
      builderCalls += 1;
      return '';
    },
    debugger: () => {
      debuggerCalls += 1;
      return '';
    },
    verify: () => ({
      ok: false,
      stages: [{ name: 'typecheck', diagnostics: [{ file: 'src/a.ts', line: 1, code: 'TS1000', message: 'same' }] }],
    }),
    maxReplans: 2,
  }).run('Broken');

  assert.equal(run.ok, false);
  assert.equal(run.reason, 'circuit open');
  assert.equal(plannerCalls, 1, 'the open circuit consumes no further re-plan');
  assert.equal(builderCalls, 1, 'the builder does not run after the circuit opens');
  assert.equal(debuggerCalls, 2, 'one pre-trip repair, one frontier repair, then stop');
  assert.equal(run.states.at(-1), 'failed');
  assert.ok(run.synthesis.blockers.length > 0, 'a failed run reports what blocked it');
  const circuit = run.events.find((event) => event.type === 'circuit-breaker');
  assert.ok(circuit, 'the breaker is observable');
  assert.equal(run.escalation.triggerReason, 'repeated_signature');
  assert.equal(circuit.packet.triggerReason, 'repeated_signature');
  assert.equal(circuit.packet.subtaskId, run.trace.id);
  assert.ok(circuit.packet.attemptHistory.length >= 2);
  assert.equal(circuit.packet.attemptHistory[0].modelId, 'unknown');
  assert.equal(circuit.packet.attemptHistory[0].modelTier, 'fast');
  assert.match(circuit.packet.fullDiagnostics, /TS1000/);
});

test('an open circuit refuses builder and debugger calls', async () => {
  const dir = project({ 'src/a.ts': 'export const a = 1;\n' });
  const breaker = createEscalationCircuitBreaker({
    workspaceRoot: dir,
    maxRepeatedFailures: 9,
    maxConsecutiveFailures: 9,
    maxTotalFailures: 1,
  });
  const seeded = breaker.recordAttempt({
    signature: 'seed-failure',
    diagnostics: [{ file: 'src/a.ts', line: 1, code: 'TS1000', message: 'already open' }],
    rawSummary: 'seed failure',
  });
  assert.equal(seeded.tripped, true);
  assert.equal(breaker.allowAttempt(), false);

  let plannerCalls = 0;
  let builderCalls = 0;
  let debuggerCalls = 0;
  const run = await createOrchestrator({
    root: dir,
    planner: () => {
      plannerCalls += 1;
      return runnableBlueprint({ goal: 'Blocked run' });
    },
    builder: () => {
      builderCalls += 1;
      return '';
    },
    debugger: () => {
      debuggerCalls += 1;
      return '';
    },
    verify: () => ({ ok: true, stages: [] }),
    circuitBreaker: breaker,
  }).run('Blocked run');

  assert.equal(run.ok, false);
  assert.equal(run.reason, 'circuit open');
  assert.equal(plannerCalls, 1);
  assert.equal(builderCalls, 0, 'no builder call while the circuit is open');
  assert.equal(debuggerCalls, 0, 'no debugger call while the circuit is open');
  assert.ok(run.events.some((event) => event.type === 'circuit-block' && event.boundary === 'builder'));
  assert.equal(run.escalation, seeded.packet);
});

test('the escalated debugger receives the escalation packet', async () => {
  const dir = project({ 'src/a.ts': 'export const a = 1;\n' });
  const blueprint = `<kiln_blueprint>${JSON.stringify({
    goal: 'Repair a',
    acceptance: ['a passes'],
    files: [{ path: 'src/a.ts', action: 'modify' }],
    contracts: [],
    dependencies: { add: [], remove: [] },
  })}</kiln_blueprint>`;
  let debuggerContext = null;
  let verifyCalls = 0;
  const breaker = createEscalationCircuitBreaker({
    workspaceRoot: dir,
    maxRepeatedFailures: 1,
    maxConsecutiveFailures: 9,
    maxTotalFailures: 9,
  });

  const run = await createOrchestrator({
    root: dir,
    planner: () => blueprint,
    builder: () => ({
      text: `<file_patch path="src/a.ts">
<<<<<<< SEARCH
export const a = 1;
=======
export const a = 2;
>>>>>>> REPLACE
</file_patch>`,
      model: 'provider-builder-v3',
      tier: 'fast',
    }),
    debugger: (context) => {
      debuggerContext = context;
      return {
        text: `<file_patch path="src/a.ts">
<<<<<<< SEARCH
export const a = 2;
=======
export const a = 1;
>>>>>>> REPLACE
</file_patch>`,
        model: 'provider-auditor-v4',
        tier: 'strong',
      };
    },
    verify: () => {
      verifyCalls += 1;
      return verifyCalls === 1
        ? { ok: false, stages: [{ name: 'typecheck', diagnostics: [{ file: 'src/a.ts', line: 1, code: 'TS1000', message: 'broken' }] }] }
        : { ok: true, stages: [{ name: 'typecheck', diagnostics: [] }] };
    },
    circuitBreaker: breaker,
    maxAttempts: 1,
    maxReplans: 0,
  }).run('Repair a');

  assert.equal(run.ok, true);
  assert.ok(debuggerContext, 'the debugger ran');
  assert.equal(debuggerContext.escalated, true);
  assert.ok(debuggerContext.escalation, 'the debugger received the escalation packet');
  assert.equal(debuggerContext.escalation, debuggerContext.escalationPacket);
  assert.equal(debuggerContext.escalation, run.escalation);
  assert.equal(debuggerContext.escalation.triggerReason, 'repeated_signature');
  assert.match(debuggerContext.escalation.fullDiagnostics, /TS1000/);
  assert.equal(debuggerContext.escalation.attemptHistory.length, 1);
  assert.equal(debuggerContext.escalation.attemptHistory[0].modelId, 'provider-builder-v3');
  assert.equal(debuggerContext.escalation.attemptHistory[0].modelTier, 'fast');
  assert.equal(debuggerContext.escalation.subtaskId, run.trace.id);
});

test('failure log round-trips and exports few-shot pairs', () => {
  const dir = path.join(TMP, 'failures');
  const record = buildRecord({
    brief: 'Add b',
    diagnostics: [{ file: 'src/a.ts', line: 1, code: 'TS2322', message: 'x' }],
    builderOutput: '<file_write path="src/b.ts">',
    repairOutput: '<file_patch path="src/a.ts">ok</file_patch>',
    outcome: 'healed',
  });
  const file = recordFailure(dir, record);
  const records = readFailures(file);
  assert.equal(records.length, 1);
  assert.equal(records[0].id.length, 16);
  assert.equal(summarize(records).healed, 1);
  assert.equal(toFewShot(records).length, 1);
});



test('large multi-layer blueprints become bounded, ordered BuildDAG stages', () => {
  const checked = validateBlueprint({
    goal: 'Build a user directory feature',
    acceptance: ['The user directory renders'],
    files: [
      { path: 'src/pages/Users.tsx', action: 'create', why: 'render the route' },
      { path: 'src/components/UserCard.tsx', action: 'create', why: 'render a user' },
      { path: 'src/services/users.ts', action: 'create', why: 'load users' },
      { path: 'src/types/User.ts', action: 'create', why: 'share the User contract' },
    ],
    contracts: [{
      file: 'src/types/User.ts',
      code: 'export interface User { id: string; name: string }',
    }],
  });
  assert.equal(checked.ok, true, checked.errors.join('; '));

  const dag = createBlueprintBuildDAG(checked.blueprint);
  assert.ok(dag);
  assert.equal(dag.goal, checked.blueprint.goal);
  assert.deepEqual(dag.nodes.map((node) => node.id), [
    'phase-types-1',
    'phase-logic-1',
    'phase-ui-1',
    'phase-page-1',
  ]);
  assert.deepEqual(dag.nodes.map((node) => node.dependsOn), [
    [],
    ['phase-types-1'],
    ['phase-logic-1'],
    ['phase-ui-1'],
  ]);
  assert.deepEqual(dag.nodes.map((node) => node.targetFiles), [
    ['src/types/User.ts'],
    ['src/services/users.ts'],
    ['src/components/UserCard.tsx'],
    ['src/pages/Users.tsx'],
  ]);
  assert.match(dag.nodes[0].contractSummary, /export interface User/);
  assert.match(dag.nodes[3].instructions, /Do not write to.*outside targetFiles/);
  assert.equal(validateBuildDAG(dag).ok, true);
});


test('small or single-layer blueprints keep the legacy single builder path', () => {
  const threeFiles = {
    goal: 'Small change',
    files: [
      { path: 'src/types/User.ts', action: 'create' },
      { path: 'src/services/users.ts', action: 'create' },
      { path: 'src/pages/Users.tsx', action: 'create' },
    ],
  };
  assert.equal(createBlueprintBuildDAG(threeFiles), null);
  const sameLayer = {
    goal: 'Add helper modules',
    files: Array.from({ length: 4 }, (_, index) => ({
      path: `src/lib/helper-${index}.ts`,
      action: 'create',
    })),
  };
  assert.equal(createBlueprintBuildDAG(sameLayer), null);
});


test('the orchestrator uses generated stages and verifies their combined workspace', async () => {
  const dir = project({});
  const blueprint = {
    goal: 'Build a user directory feature',
    acceptance: ['Types, data, component and page files exist'],
    files: [
      { path: 'src/types/User.ts', action: 'create', why: 'shared contract' },
      { path: 'src/services/users.ts', action: 'create', why: 'data access' },
      { path: 'src/components/UserCard.tsx', action: 'create', why: 'user presentation' },
      { path: 'src/pages/Users.tsx', action: 'create', why: 'route page' },
    ],
    contracts: [{
      file: 'src/types/User.ts',
      code: 'export interface User { id: string; name: string }',
    }],
    dependencies: { add: [], remove: [] },
  };
  const contents = {
    'src/types/User.ts': 'export interface User { id: string; name: string }\n',
    'src/services/users.ts': "import type { User } from '../types/User';\nexport const users: User[] = [];\n",
    'src/components/UserCard.tsx': "import type { User } from '../types/User';\nexport function UserCard(user: User) { return user.name; }\n",
    'src/pages/Users.tsx': "import { users } from '../services/users';\nexport const pageUsers = users;\n",
  };
  const builderStages = [];
  const run = await createOrchestrator({
    root: dir,
    buildDag: ({ blueprint: planned }) => createBlueprintBuildDAG(planned),
    planner: () => `<kiln_blueprint>${JSON.stringify(blueprint)}</kiln_blueprint>`,
    builder: ({ node }) => {
      builderStages.push(node.id);
      return node.targetFiles.map((file) =>
        `<file_write path="${file}">${contents[file]}</file_write>`
      ).join('\n');
    },
    verify: () => {
      const complete = Object.keys(contents).every((file) =>
        fs.existsSync(path.join(dir, file))
      );
      return {
        ok: complete,
        configured: true,
        stages: [{
          name: 'build',
          ok: complete,
          skipped: false,
          diagnostics: complete ? [] : [{ stage: 'build', code: 'MISSING_STAGE_FILE', message: 'a planned file is missing' }],
        }],
      };
    },
  }).run('Build a user directory feature');

  assert.equal(run.ok, true, JSON.stringify(run.diagnostics));
  assert.deepEqual(builderStages, [
    'phase-types-1',
    'phase-logic-1',
    'phase-ui-1',
    'phase-page-1',
  ]);
  assert.deepEqual(run.dag.completed, builderStages);
  assert.equal(run.dag.failed.length, 0);
  assert.equal(run.verifications.at(-1).verification.ok, true);
  for (const [file, expected] of Object.entries(contents)) {
    assert.equal(fs.readFileSync(path.join(dir, file), 'utf8'), expected);
  }
});
