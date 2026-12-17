import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { blueprintBuildDAG, parseBlueprint } from '../agent/blueprint.mjs';
import { createOrchestrator, validateNodeActionScope } from '../agent/orchestrator.mjs';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'kiln-planner-dag-'));
test.after(() => fs.rmSync(ROOT, { recursive: true, force: true }));

function blueprint(overrides = {}) {
  return {
    goal: 'Add a typed service and a page',
    acceptance: ['Both modules exist and export their public functions'],
    files: [
      { path: 'src/types.ts', action: 'create', why: 'shared contract' },
      { path: 'src/service.ts', action: 'create', why: 'service implementation' },
      { path: 'src/page.ts', action: 'create', why: 'page composition' },
    ],
    tasks: [
      {
        id: 'types',
        title: 'Create shared types',
        targetFiles: ['src/types.ts'],
        dependsOn: [],
        contractSummary: 'Export the User type with an id string.',
        instructions: 'Create the shared User type.',
        acceptance: ['User is exported'],
      },
      {
        id: 'service',
        title: 'Create service module',
        targetFiles: ['src/service.ts'],
        dependsOn: ['types'],
        contractSummary: 'Export a function that accepts User and returns a greeting.',
        instructions: 'Implement the greeting service using the shared User type.',
        acceptance: ['The service imports User', 'The greeting function is exported'],
      },
      {
        id: 'page',
        title: 'Create page module',
        targetFiles: ['src/page.ts'],
        dependsOn: ['service'],
        contractSummary: 'Export a page label derived from the service.',
        instructions: 'Compose the page from the service.',
        acceptance: ['The page module exports its label'],
      },
    ],
    contracts: [],
    dependencies: { add: [], remove: [] },
    ...overrides,
  };
}

function wrapped(value) {
  return '<kiln_blueprint>' + JSON.stringify(value) + '</kiln_blueprint>';
}

test('planner task DAG validates and converts into the executor BuildDAG contract', () => {
  const parsed = parseBlueprint(wrapped(blueprint()));
  assert.equal(parsed.ok, true, parsed.errors.join('; '));
  assert.equal(parsed.blueprint.tasks.length, 3);
  const dag = blueprintBuildDAG(parsed.blueprint);
  assert.equal(dag.goal, parsed.blueprint.goal);
  assert.deepEqual(dag.nodes.map((node) => node.id), ['types', 'service', 'page']);
  assert.deepEqual(dag.nodes.map((node) => node.dependsOn), [[], ['types'], ['service']]);
  assert.match(dag.nodes[1].instructions, /The service imports User/);
});

test('planner task DAG rejects cycles, overlapping ownership, unknown files and uncovered files', () => {
  const cyclic = blueprint();
  cyclic.tasks[0].dependsOn = ['page'];
  assert.match(parseBlueprint(wrapped(cyclic)).errors.join(' '), /DAG_CYCLE/);

  const overlap = blueprint();
  overlap.tasks[1].targetFiles.push('src/types.ts');
  assert.match(parseBlueprint(wrapped(overlap)).errors.join(' '), /ownership overlaps/);

  const duplicateDependency = blueprint();
  duplicateDependency.tasks[2].dependsOn = ['service', 'service'];
  assert.match(parseBlueprint(wrapped(duplicateDependency)).errors.join(' '), /DAG_DUPLICATE_DEPENDENCY/);

  const duplicateId = blueprint();
  duplicateId.tasks[2].id = 'service';
  assert.match(parseBlueprint(wrapped(duplicateId)).errors.join(' '), /DAG_DUPLICATE_ID/);

  const unknown = blueprint();
  unknown.tasks[0].targetFiles = ['../outside.ts'];
  assert.match(parseBlueprint(wrapped(unknown)).errors.join(' '), /safe relative file paths/);

  const uncovered = blueprint();
  uncovered.tasks.pop();
  assert.match(parseBlueprint(wrapped(uncovered)).errors.join(' '), /do not cover planned files/);
});

test('DAG builder actions cannot escape their assigned target files', () => {
  const node = { targetFiles: ['src/types.ts', 'src/service.ts'] };
  assert.equal(validateNodeActionScope([
    { type: 'file_write', path: 'src/types.ts' },
    { type: 'file_write', path: 'src/service.ts' },
  ], node).ok, true);

  const escaped = validateNodeActionScope([
    { type: 'file_write', path: 'src/types.ts' },
    { type: 'file_write', path: '../outside.ts' },
  ], node);
  assert.equal(escaped.ok, false);
  assert.ok(escaped.errors.some((entry) => entry.code === 'BUILD_NODE_OUT_OF_SCOPE'));
  assert.ok(escaped.errors.some((entry) => entry.code === 'BUILD_NODE_TARGET_NOT_TOUCHED'));

  const empty = validateNodeActionScope([{ type: 'verify' }], node);
  assert.equal(empty.ok, false);
  assert.ok(empty.errors.some((entry) => entry.code === 'BUILD_NODE_NO_FILE_ACTION'));
});

test('orchestrator executes planner-authored tasks in dependency order without an injected DAG', async () => {
  const root = fs.mkdtempSync(path.join(ROOT, 'project-'));
  const plan = blueprint();
  const starts = [];
  const finishes = [];
  const verify = async () => ({
    ok: true,
    stages: [{ name: 'fixture', ok: true, skipped: false, diagnostics: [] }],
  });

  const run = await createOrchestrator({
    root,
    uiQaEnabled: false,
    buildConcurrency: 2,
    planner: async () => wrapped(plan),
    builder: async ({ node }) => {
      starts.push(node.id);
      const source = {
        types: 'export interface User { id: string }',
        service: "import type { User } from './types';\nexport function greeting(user: User) { return 'Hello ' + user.id; }",
        page: "import { greeting } from './service';\nexport const pageLabel = greeting({ id: 'Kiln' });",
      }[node.id];
      finishes.push(node.id);
      return '<file_write path="' + node.targetFiles[0] + '">' + source + '</file_write>';
    },
    verify,
  }).run('Add a typed service and a page');

  assert.equal(run.ok, true, run.synthesis?.text || run.reason);
  assert.deepEqual(run.dag.waves, [['types'], ['service'], ['page']]);
  assert.deepEqual(run.dag.completed, ['types', 'service', 'page']);
  assert.deepEqual(starts, ['types', 'service', 'page']);
  assert.deepEqual(finishes, ['types', 'service', 'page']);
  assert.match(fs.readFileSync(path.join(root, 'src/page.ts'), 'utf8'), /pageLabel/);
  assert.equal(run.blueprint.tasks.length, 3);
});
