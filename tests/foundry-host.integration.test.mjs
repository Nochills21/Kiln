import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { FoundryHostClient } from '../desktop/foundry-host.mjs';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('real Node client executes an audited read-only task through the Python host', {
  skip: process.platform === 'win32' || process.env.KILN_FOUNDRY_E2E !== '1'
    ? 'enabled only in the Foundry integration-test job on supported POSIX hosts'
    : false,
}, async (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'kiln-foundry-e2e-'));
  const state = path.join(root, 'state');
  const workspace = path.join(root, 'workspace');
  mkdirSync(path.join(workspace, 'src'), { recursive: true });
  mkdirSync(state, { recursive: true });
  writeFileSync(path.join(workspace, 'src', 'README.md'),
    'Kiln real host integration passed.\n', 'utf8');

  const client = new FoundryHostClient({
    repositoryRoot,
    databasePath: path.join(state, 'tasks.sqlite'),
    auditPath: path.join(state, 'audit.jsonl'),
    workspacePath: workspace,
    workspaceId: 'e2e-workspace',
    sessionId: 'e2e-session',
    policyId: 'e2e-readonly-policy',
    readableRoots: ['src'],
    requestTimeoutMs: 20_000,
  });

  t.after(() => {
    client.close({ force: true });
    rmSync(root, { recursive: true, force: true });
  });

  const description = await client.describe();
  assert.equal(description.protocol, 'kiln.host.v1');
  assert.equal(description.execution_methods_enabled, true);
  assert.deepEqual(description.execution_tools, ['inspect_file', 'search_files']);

  const plan = {
    schema_version: 'kiln.agent-plan.v1',
    plan_id: 'node-python-e2e',
    workspace_id: 'e2e-workspace',
    session_id: 'e2e-session',
    policy_id: 'e2e-readonly-policy',
    steps: [{
      step_id: 'read-readme',
      tool: 'inspect_file',
      arguments: { path: 'src/README.md', max_bytes: 4096 },
      depends_on: [],
    }],
  };

  const created = await client.createTask(plan, {
    taskId: 'node-python-e2e-task',
    idempotencyKey: 'node-python-e2e-request',
  });
  assert.equal(created.task.status, 'queued');

  const execution = await client.runTask(created.task.task_id);
  assert.equal(execution.run.status, 'completed');
  assert.equal(execution.run.steps.length, 1);
  assert.equal(execution.run.steps[0].tool_result.output.content,
    'Kiln real host integration passed.\n');
  assert.equal(execution.run.steps[0].tool_result.execution_performed, true);

  const persisted = await client.getTask(created.task.task_id);
  assert.equal(persisted.task.status, 'completed');
  assert.equal(persisted.task.steps[0].state, 'completed');

  const events = await client.getTaskEvents(created.task.task_id);
  assert.ok(events.events.some((event) => event.event_type === 'task.finished'
    && event.details.status === 'completed'));

  const audit = readFileSync(path.join(state, 'audit.jsonl'), 'utf8');
  assert.match(audit, /tool.completed/);
  assert.doesNotMatch(audit, /Kiln real host integration passed/);

  const cancellation = await client.cancelTask(created.task.task_id);
  assert.equal(cancellation.cancellation_requested, false);
});
