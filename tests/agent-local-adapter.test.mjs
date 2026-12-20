import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  createModelAdapters,
  localIdentity,
  DEEPSEEK_BUILDER_PROMPT,
  NEMOTRON_PLANNER_PROMPT,
} from '../agent/adapters/models.mjs';
import { createOrchestrator } from '../agent/orchestrator.mjs';

const BLUEPRINT = {
  goal: 'Create the b module',
  acceptance: ['src/b.ts exports b = 1'],
  files: [{ path: 'src/b.ts', action: 'create', why: 'new module' }],
  contracts: [],
  dependencies: { add: [], remove: [] },
};

const reply = (content) =>
  new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

test('local mode needs no API keys and runs every role on Kiln\'s own model', async () => {
  const app = fs.mkdtempSync(path.join(os.tmpdir(), 'kiln-local-agent-'));
  fs.mkdirSync(path.join(app, 'src'));
  fs.writeFileSync(path.join(app, 'src', 'a.ts'), 'export const a = 1;\n');
  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, body });
    const system = body.messages[0].content;
    if (system.includes('<kiln_blueprint>')) return reply(`<kiln_blueprint>${JSON.stringify(BLUEPRINT)}</kiln_blueprint>`);
    return reply('<file_write path="src/b.ts">\nexport const b = 1;\n</file_write>');
  };
  const adapters = createModelAdapters({ root: app, fetchImpl, mode: 'local', env: { KILN_LOCAL_MODEL: 'kiln-360m' } });
  assert.equal(adapters.kind, 'local');
  assert.deepEqual(adapters.capabilities, { fast: true, strong: false });
  assert.equal(adapters.models.planner, 'kiln-360m');

  const run = await createOrchestrator({
    root: app,
    planner: adapters.planner,
    builder: adapters.builder,
    debugger: adapters.debugger,
    capabilities: adapters.capabilities,
    verify: async () => ({ ok: true, configured: true, stages: [] }),
  }).run('Create src/b.ts exporting b = 1.');

  assert.equal(run.ok, true);
  assert.equal(fs.readFileSync(path.join(app, 'src', 'b.ts'), 'utf8').trim(), 'export const b = 1;');
  assert.ok(calls.length >= 2);
  for (const call of calls) {
    assert.equal(call.url, 'http://127.0.0.1:18080/v1/chat/completions');
    assert.equal(call.body.model, 'kiln-360m');
    assert.ok(call.body.max_tokens <= 8192);
    assert.doesNotMatch(call.body.messages[0].content, /^You are (DeepSeek|Nemotron)/);
  }
  fs.rmSync(app, { recursive: true, force: true });
});

test('the local model is told it is Kiln, with the role contract unchanged', () => {
  const builder = localIdentity(DEEPSEEK_BUILDER_PROMPT);
  assert.match(builder, /^You are Kiln, the builder for Kiln\./);
  assert.equal(builder.slice(builder.indexOf(',')), DEEPSEEK_BUILDER_PROMPT.slice(DEEPSEEK_BUILDER_PROMPT.indexOf(',')));
  assert.match(localIdentity(NEMOTRON_PLANNER_PROMPT), /^You are Kiln, the planner/);
});

test('local mode refuses a server that is not on this computer', () => {
  const fetchImpl = async () => reply('');
  assert.throws(
    () => createModelAdapters({ mode: 'local', fetchImpl, env: { KILN_LOCAL_MODEL: 'test-model', KILN_LOCAL_MODEL_BASE_URL: 'https://api.example.com/v1' } }),
    /local model endpoint must use HTTP/,
  );
  assert.doesNotThrow(() =>
    createModelAdapters({ mode: 'local', fetchImpl, env: { KILN_LOCAL_MODEL: 'test-model', KILN_LOCAL_MODEL_BASE_URL: 'http://localhost:9000/v1' } }),
  );
  assert.throws(
    () => createModelAdapters({
      mode: 'local',
      fetchImpl,
      env: { KILN_LOCAL_MODEL: 'test-model', KILN_LOCAL_MODEL_BASE_URL: 'https://gpu.example.com/v1', KILN_LOCAL_ALLOW_REMOTE: '1' },
    }),
    /must use HTTP\(S\) on 127\.0\.0\.1/,
  );
});
