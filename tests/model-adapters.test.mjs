import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  createModelAdapters,
  validateLocalModelBaseUrl,
  DEEPSEEK_BUILDER_PROMPT,
  DEEPSEEK_DEBUGGER_PROMPT,
  NEMOTRON_BUILDER_PROMPT,
  NEMOTRON_PLANNER_PROMPT,
} from '../agent/adapters/models.mjs';
import { createOrchestrator } from '../agent/orchestrator.mjs';
import { perceive } from '../agent/brain/perception.mjs';
import { route } from '../agent/brain/router.mjs';

const TMP = fs.mkdtempSync(path.join(import.meta.dirname, '.tmp-model-adapters-'));

test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const BLUEPRINT = {
  goal: 'Add the b module and align a with the contract',
  acceptance: ['src/a.ts exports a = 2', 'src/b.ts exports b = 1'],
  files: [
    { path: 'src/a.ts', action: 'modify', why: 'align the exported value' },
    { path: 'src/b.ts', action: 'create', why: 'new module from the blueprint' },
  ],
  contracts: [],
  dependencies: { add: [], remove: [] },
};

const BUILDER = `<file_write path="src/b.ts">
export const b = 1;
</file_write>`;

const DEBUGGER = `<file_patch path="src/a.ts">
<<<<<<< SEARCH
export const a = 1;
=======
export const a = 2;
>>>>>>> REPLACE
</file_patch>`;

function chatResponse(content) {
  return new Response(
    JSON.stringify({
      choices: [{ message: { role: 'assistant', content } }],
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

test('live DeepSeek/Nemotron adapters complete plan -> execute -> verify -> heal offline', async () => {
  const app = path.join(TMP, 'app');
  fs.mkdirSync(path.join(app, 'src'), { recursive: true });
  fs.writeFileSync(path.join(app, 'src', 'a.ts'), 'export const a = 1;\n');

  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, headers: init.headers, body });
    const system = body.messages[0].content;
    if (system === NEMOTRON_PLANNER_PROMPT) {
      return chatResponse(`<kiln_blueprint>${JSON.stringify(BLUEPRINT)}</kiln_blueprint>`);
    }
    if (system === DEEPSEEK_BUILDER_PROMPT) return chatResponse(BUILDER);
    if (system === DEEPSEEK_DEBUGGER_PROMPT) return chatResponse(DEBUGGER);
    throw new Error(`unexpected system prompt: ${system.slice(0, 80)}`);
  };

  const adapters = createModelAdapters({
    root: app,
    fetchImpl,
    env: {
      DEEPSEEK_API_KEY: 'test-deepseek-key',
      DEEPSEEK_MODEL: 'test-deepseek-model',
      DEEPSEEK_BASE_URL: 'https://deepseek.test/v1',
      NVIDIA_API_KEY: 'test-nvidia-key',
      NEMOTRON_MODEL: 'test-nemotron-model',
      NEMOTRON_BASE_URL: 'https://nemotron.test/v1',
    },
  });
  assert.equal(adapters.kind, 'live');

  let checks = 0;
  const verify = async () => {
    checks += 1;
    const source = fs.readFileSync(path.join(app, 'src', 'a.ts'), 'utf8');
    const ok = source.includes('export const a = 2;');
    return {
      ok,
      configured: true,
      stages: [
        {
          name: 'typecheck',
          ok,
          skipped: false,
          ms: 1,
          output: '',
          diagnostics: ok
            ? []
            : [
                {
                  stage: 'typecheck',
                  file: 'src/a.ts',
                  line: 1,
                  column: 14,
                  code: 'TS2322',
                  message: 'a must be 2',
                },
              ],
        },
      ],
    };
  };

  const run = await createOrchestrator({
    root: app,
    planner: adapters.planner,
    builder: adapters.builder,
    debugger: adapters.debugger,
    verify,
  }).run('Add b and align a with the contract.');

  assert.equal(run.ok, true);
  assert.equal(run.attempts, 1);
  assert.equal(checks, 2);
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
  assert.equal(fs.readFileSync(path.join(app, 'src', 'a.ts'), 'utf8'), 'export const a = 2;\n');
  assert.equal(fs.readFileSync(path.join(app, 'src', 'b.ts'), 'utf8'), 'export const b = 1;\n');
  assert.ok(run.applied.some((entry) => entry.path === 'src/a.ts' && entry.ok));
  assert.ok(run.applied.some((entry) => entry.path === 'src/b.ts' && entry.ok));

  assert.equal(calls.length, 3);
  assert.equal(calls[0].url, 'https://nemotron.test/v1/chat/completions');
  assert.equal(calls[0].body.model, 'test-nemotron-model');
  assert.equal(calls[0].headers.authorization, 'Bearer test-nvidia-key');
  assert.match(calls[0].body.messages[1].content, /src\/a\.ts/);

  assert.equal(calls[1].url, 'https://deepseek.test/v1/chat/completions');
  assert.equal(calls[1].body.model, 'test-deepseek-model');
  assert.equal(calls[1].headers.authorization, 'Bearer test-deepseek-key');
  assert.match(calls[1].body.messages[1].content, /Add b and align a/);
  assert.match(calls[1].body.messages[1].content, /export const a = 1/);

  assert.equal(calls[2].url, 'https://deepseek.test/v1/chat/completions');
  assert.equal(calls[2].headers.authorization, 'Bearer test-deepseek-key');
  assert.match(calls[2].body.messages[1].content, /TS2322/);
  assert.match(calls[2].body.messages[1].content, /### src\/a\.ts:1-\d+/);
});

test('deep routing builds with the fast model unless the strong builder is opted in', async () => {
  const app = path.join(TMP, 'deep');
  fs.mkdirSync(path.join(app, 'src'), { recursive: true });
  fs.writeFileSync(path.join(app, 'src', 'a.ts'), 'export const a = 1;\n');

  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    return chatResponse('<file_patch path="src/a.ts">\n<<<<<<< SEARCH\nx\n=======\ny\n>>>>>>> REPLACE\n</file_patch>');
  };
  const adapters = createModelAdapters({
    root: app,
    fetchImpl,
    env: {
      DEEPSEEK_API_KEY: 'test-deepseek-key',
      DEEPSEEK_MODEL: 'test-deepseek-model',
      DEEPSEEK_BASE_URL: 'https://deepseek.test/v1',
      NVIDIA_API_KEY: 'test-nvidia-key',
      NEMOTRON_MODEL: 'test-nemotron-model',
      NEMOTRON_BASE_URL: 'https://nemotron.test/v1',
    },
  });

  const perception = perceive('Add Stripe checkout with auth and a database migration');
  const policy = route(perception);
  assert.equal(policy.tier, 'deep');
  assert.equal(policy.builder, 'fast', 'deep work builds with the fast model by default');

  const context = {
    brief: 'Add Stripe checkout with auth and a database migration',
    perception,
    blueprint: {
      goal: 'Add checkout',
      acceptance: ['payments work'],
      files: [{ path: 'src/a.ts', action: 'modify' }],
      contracts: [],
      dependencies: { add: [], remove: [] },
    },
  };
  const fastBuild = await adapters.builder({ ...context, policy });

  const optedPolicy = route(perception, { overrides: { strongBuilder: true } });
  assert.equal(optedPolicy.builder, 'strong');
  const strongBuild = await adapters.builder({ ...context, policy: optedPolicy });

  assert.equal(fastBuild.model, 'test-deepseek-model');
  assert.equal(fastBuild.tier, 'fast');
  assert.equal(strongBuild.model, 'test-nemotron-model');
  assert.equal(strongBuild.tier, 'strong');

  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'https://deepseek.test/v1/chat/completions');
  assert.equal(calls[0].body.model, 'test-deepseek-model');
  assert.equal(calls[0].body.messages[0].content, DEEPSEEK_BUILDER_PROMPT);
  assert.equal(calls[0].body.messages[1].content.includes('risk: high'), true);

  assert.equal(calls[1].url, 'https://nemotron.test/v1/chat/completions');
  assert.equal(calls[1].body.model, 'test-nemotron-model');
  assert.equal(calls[1].body.messages[0].content, NEMOTRON_BUILDER_PROMPT);
  assert.equal(calls[1].body.messages[1].content.includes('risk: high'), true);
});

test('live adapters fail clearly when provider env vars are missing', () => {
  assert.throws(
    () => createModelAdapters({ env: {}, fetchImpl: async () => chatResponse('') }),
    /DEEPSEEK_API_KEY/,
  );
  assert.throws(
    () =>
      createModelAdapters({
        env: { DEEPSEEK_API_KEY: 'key', NVIDIA_API_KEY: 'key' },
        fetchImpl: async () => chatResponse(''),
      }),
    /NEMOTRON_MODEL/,
  );
});


test('local adapters use only loopback inference and route fast/strong model tiers', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, headers: init.headers, body, redirect: init.redirect });
    return chatResponse('<file_write path="src/local.ts">export const local = true;</file_write>');
  };
  const adapters = createModelAdapters({
    root: TMP,
    mode: 'local',
    fetchImpl,
    env: {
      KILN_LOCAL_MODEL_BASE_URL: 'http://127.0.0.1:11434/v1',
      KILN_LOCAL_FAST_MODEL: 'qwen-local-fast',
      KILN_LOCAL_STRONG_MODEL: 'qwen-local-strong',
    },
  });
  assert.equal(adapters.kind, 'local');
  assert.equal(adapters.models.plannerFast, 'qwen-local-fast');
  assert.equal(adapters.models.builder, 'qwen-local-fast');
  assert.equal(adapters.models.planner, 'qwen-local-strong');
  assert.equal(adapters.models.builderStrong, 'qwen-local-strong');

  const policy = {
    tier: 'deep',
    planner: 'fast',
    builder: 'strong',
    debugger: 'strong',
    context: {
      promptChars: 12_000,
      repoMapChars: 3_000,
      fileChars: 2_000,
      filesChars: 4_000,
      memoryChars: 500,
      slices: 4,
    },
  };
  await adapters.planner({ brief: 'Plan a small local change', policy, repoMap: 'src/local.ts' });
  await adapters.builder({ brief: 'Build a local module', blueprint: BLUEPRINT, policy, repoMap: 'src/local.ts' });
  await adapters.debugger({
    brief: 'Repair the local module',
    blueprint: BLUEPRINT,
    policy,
    repoMap: 'src/local.ts',
    diagnostics: [{ file: 'src/a.ts', line: 1, column: 1, code: 'TEST', message: 'expected value' }],
    slices: [{ file: 'src/a.ts', from: 1, to: 1, body: 'export const a = 1;' }],
  });

  assert.equal(calls.length, 3);
  assert.deepEqual(calls.map((call) => call.body.model), [
    'qwen-local-fast',
    'qwen-local-strong',
    'qwen-local-strong',
  ]);
  assert.ok(calls.every((call) => call.url === 'http://127.0.0.1:11434/v1/chat/completions'));
  assert.ok(calls.every((call) => !('authorization' in call.headers)));
  assert.ok(calls.every((call) => call.redirect === 'error'));
  assert.deepEqual(calls.map((call) => call.body.max_tokens), [2600, 5120, 4096]);
  assert.ok(calls.every((call) => call.body.max_tokens <= 8192));
  assert.ok(calls.every((call) => !/DeepSeek|Nemotron/.test(call.body.messages[0].content)));
  assert.match(calls[0].body.messages[0].content, /local fast model/i);
  assert.match(calls[1].body.messages[0].content, /local strong model/i);
});

test('local adapter requires a model name and rejects non-loopback endpoints', () => {
  assert.throws(
    () => createModelAdapters({ root: TMP, mode: 'local', env: {}, fetchImpl: async () => chatResponse('') }),
    /KILN_LOCAL_MODEL/,
  );
  assert.throws(() => validateLocalModelBaseUrl('https://api.example.com/v1'), /local model endpoint/);
  assert.throws(() => validateLocalModelBaseUrl('http://127.0.0.1:11434/v1?proxy=1'), /without credentials/);
  assert.throws(() => validateLocalModelBaseUrl('http://user:pass@127.0.0.1:11434/v1'), /without credentials/);
  assert.match(validateLocalModelBaseUrl('http://[::1]:8080/v1'), /^http:\/\/\[::1\]:8080\/v1$/);
});
