import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';

import { createModelAdapters } from '../agent/adapters/models.mjs';

function fakeRuntimeSpawn() {
  const calls = [];
  const children = [];
  const spawnImpl = (executable, args, options) => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new Writable({
      write(chunk, encoding, callback) {
        try {
          const request = JSON.parse(String(chunk).trim());
          calls.push(request);
          queueMicrotask(() => {
            child.stdout.write(JSON.stringify({
              type: 'result',
              id: request.id,
              text: '<kiln_blueprint>{}</kiln_blueprint>',
              usage: { prompt_tokens: 12, completion_tokens: 4 },
            }) + '\n');
          });
          callback();
        } catch (error) {
          callback(error);
        }
      },
    });
    child.kill = () => {
      child.stdout.end();
      child.stderr.end();
      child.emit('exit', null, 'SIGTERM');
      return true;
    };
    children.push({ child, executable, args, options });
    queueMicrotask(() => {
      child.stdout.write(JSON.stringify({
        type: 'ready',
        model: {
          id: 'kacf:fixture',
          parameter_count: 1234,
          device: 'cpu',
          max_seq_len: 32,
        },
      }) + '\n');
    });
    return child;
  };
  return { spawnImpl, calls, children };
}

test('the KACF adapter runs planner, builder and debugger through one resident native process', async () => {
  const fake = fakeRuntimeSpawn();
  const adapters = createModelAdapters({
    root: import.meta.dirname,
    mode: 'kacf',
    env: {
      KILN_KACF_CHECKPOINT: 'artifacts/kacf-fixture.pt',
      KILN_KACF_DEVICE: 'cpu',
      KILN_KACF_THREADS: '2',
      KILN_KACF_QUANTIZATION: 'int8-dynamic',
      KILN_KACF_INT4_TILE_GROUPS: '3',
      KILN_KACF_KV_CACHE_PRECISION: 'fp16',
      KILN_KACF_MEMORY_BUDGET_MB: '768',
    },
    fetchImpl: () => {
      assert.fail('KACF must not perform HTTP inference');
    },
    spawnImpl: fake.spawnImpl,
  });

  assert.equal(adapters.kind, 'kacf');
  assert.equal(adapters.models.planner, 'kacf:kacf-fixture.pt');

  const planner = await adapters.planner({
    brief: 'Add a small helper',
    repoMap: 'src/helper.ts exports helper',
  });
  const builder = await adapters.builder({
    brief: 'Add a small helper',
    blueprint: {
      goal: 'Add helper',
      files: [{ path: 'src/helper.ts', action: 'create' }],
      contracts: [],
      dependencies: { add: [], remove: [] },
    },
    repoMap: 'src/helper.ts',
  });
  const debuggerResult = await adapters.debugger({
    brief: 'Fix helper',
    diagnostics: [{ file: 'src/helper.ts', line: 1, code: 'TS1000', message: 'syntax' }],
    repoMap: 'src/helper.ts',
  });

  assert.match(planner.text, /<kiln_blueprint>/);
  assert.match(builder.text, /<kiln_blueprint>/);
  assert.match(debuggerResult.text, /<kiln_blueprint>/);
  assert.equal(fake.children.length, 1, 'the model process starts only once');
  assert.equal(fake.calls.length, 3);
  assert.deepEqual(fake.calls.map((entry) => entry.id), ['1', '2', '3']);
  assert.ok(fake.calls.every((entry) => typeof entry.system === 'string' && typeof entry.user === 'string'));
  assert.match(fake.calls[0].system, /<kiln_blueprint>/);
  assert.match(fake.calls[0].user, /Add a small helper/);
  assert.match(fake.calls[1].system, /file_write.*file_patch/);
  assert.match(fake.calls[2].system, /Repair observed diagnostics/);
  assert.equal(fake.children[0].executable, process.platform === 'win32' ? 'python' : 'python3');
  assert.deepEqual(fake.children[0].args.slice(0, 2), ['-m', 'training.kacf.runtime']);
  assert.ok(fake.children[0].args.includes('--quantization'));
  assert.ok(fake.children[0].args.includes('int8-dynamic'));
  assert.ok(fake.children[0].args.includes('--kv-cache-precision'));
  assert.ok(fake.children[0].args.includes('fp16'));
  assert.deepEqual(fake.children[0].args.slice(-4, -2), ['--memory-budget-mb', '768']);
  assert.deepEqual(fake.children[0].args.slice(-2), ['--quantization', 'int8-dynamic']);
  assert.equal(fake.children[0].options.shell, false);

  adapters.close();
});


test('the KACF adapter requires a local checkpoint and never requires a model-server URL', () => {
  assert.throws(
    () => createModelAdapters({ mode: 'kacf', env: {} }),
    /KILN_KACF_CHECKPOINT/,
  );
  const fake = fakeRuntimeSpawn();
  const adapters = createModelAdapters({
    mode: 'kacf',
    env: { KILN_KACF_CHECKPOINT: 'model.pt' },
    spawnImpl: fake.spawnImpl,
  });
  assert.equal(adapters.kind, 'kacf');
  adapters.close();
});


test('the KACF adapter validates quantization and rejects INT8 with explicit CUDA', () => {
  assert.throws(
    () => createModelAdapters({
      mode: 'kacf',
      env: { KILN_KACF_CHECKPOINT: 'model.pt', KILN_KACF_QUANTIZATION: 'int4' },
    }),
    /KILN_KACF_QUANTIZATION must be/,
  );
  assert.throws(
    () => createModelAdapters({
      mode: 'kacf',
      env: {
        KILN_KACF_CHECKPOINT: 'model.pt',
        KILN_KACF_DEVICE: 'cuda',
        KILN_KACF_QUANTIZATION: 'int8-dynamic',
      },
    }),
    /requires KILN_KACF_DEVICE=cpu or auto/,
  );
});


test('the KACF adapter forwards bounded INT4 tile tuning only for INT4 mode', async () => {
  const fake = fakeRuntimeSpawn();
  const adapters = createModelAdapters({
    mode: 'kacf',
    env: {
      KILN_KACF_CHECKPOINT: 'model.pt',
      KILN_KACF_QUANTIZATION: 'int4-groupwise',
      KILN_KACF_INT4_TILE_GROUPS: '6',
    },
    spawnImpl: fake.spawnImpl,
  });
  await adapters.planner({ brief: 'test', repoMap: '' });
  assert.deepEqual(fake.children[0].args.slice(-8), [
    '--kv-cache-precision', 'fp32',
    '--quantization', 'int4-groupwise',
    '--int4-tile-groups', '6',
    '--int4-backend', 'pytorch',
  ]);
  adapters.close();
});

test('the KACF adapter rejects invalid INT4 tile group settings', () => {
  assert.throws(
    () => createModelAdapters({
      mode: 'kacf',
      env: {
        KILN_KACF_CHECKPOINT: 'model.pt',
        KILN_KACF_QUANTIZATION: 'int4-groupwise',
        KILN_KACF_INT4_TILE_GROUPS: '0',
      },
    }),
    /KILN_KACF_INT4_TILE_GROUPS/,
  );
});


test('the KACF adapter forwards the opt-in native INT4 backend', async () => {
  const fake = fakeRuntimeSpawn();
  const adapters = createModelAdapters({
    mode: 'kacf',
    env: {
      KILN_KACF_CHECKPOINT: 'model.pt',
      KILN_KACF_QUANTIZATION: 'int4-groupwise',
      KILN_KACF_INT4_BACKEND: 'native',
    },
    spawnImpl: fake.spawnImpl,
  });
  await adapters.planner({ brief: 'native backend', repoMap: '' });
  assert.deepEqual(fake.children[0].args.slice(-6), [
    '--quantization', 'int4-groupwise',
    '--int4-tile-groups', '4',
    '--int4-backend', 'native',
  ]);
  adapters.close();
});

test('native INT4 backend cannot be selected without INT4 quantization', () => {
  assert.throws(
    () => createModelAdapters({
      mode: 'kacf',
      env: {
        KILN_KACF_CHECKPOINT: 'model.pt',
        KILN_KACF_INT4_BACKEND: 'native',
      },
    }),
    /requires KILN_KACF_QUANTIZATION=int4-groupwise/,
  );
});


test('the KACF adapter forwards INT8 KV cache precision', async () => {
  const fake = fakeRuntimeSpawn();
  const adapters = createModelAdapters({
    mode: 'kacf',
    env: { KILN_KACF_CHECKPOINT: 'model.pt', KILN_KACF_KV_CACHE_PRECISION: 'int8' },
    spawnImpl: fake.spawnImpl,
  });
  await adapters.planner({ brief: 'int8 cache', repoMap: '' });
  assert.deepEqual(fake.children[0].args.slice(-2), ['--kv-cache-precision', 'int8']);
  adapters.close();
});

test('the KACF adapter rejects unknown KV cache precision settings', () => {
  assert.throws(
    () => createModelAdapters({
      mode: 'kacf',
      env: { KILN_KACF_CHECKPOINT: 'model.pt', KILN_KACF_KV_CACHE_PRECISION: 'int4' },
    }),
    /KILN_KACF_KV_CACHE_PRECISION must be/,
  );
});


test('the KACF adapter rejects invalid memory budgets', () => {
  assert.throws(
    () => createModelAdapters({
      mode: 'kacf',
      env: {
        KILN_KACF_CHECKPOINT: 'model.pt',
        KILN_KACF_MEMORY_BUDGET_MB: '0',
      },
    }),
    /KILN_KACF_MEMORY_BUDGET_MB/,
  );
});


test('the KACF adapter passes an explicit CUDA expert-residency budget to the local runtime', async () => {
  const fake = fakeRuntimeSpawn();
  const adapters = createModelAdapters({
    root: import.meta.dirname,
    mode: 'kacf',
    env: {
      KILN_KACF_CHECKPOINT: 'artifacts/kacf-fixture.pt',
      KILN_KACF_DEVICE: 'cuda',
      KILN_KACF_EXPERT_RESIDENCY_MB: '512',
    },
    fetchImpl: () => {
      assert.fail('KACF must not perform HTTP inference');
    },
    spawnImpl: fake.spawnImpl,
  });

  await adapters.planner({ brief: 'Inspect expert placement', repoMap: 'training/kacf/model.py' });
  assert.ok(fake.children[0].args.includes('--expert-residency-mb'));
  assert.ok(fake.children[0].args.includes('512'));
  adapters.close();
});

test('the KACF adapter rejects expert residency with CPU-only quantization', () => {
  const fake = fakeRuntimeSpawn();
  assert.throws(() => createModelAdapters({
    root: import.meta.dirname,
    mode: 'kacf',
    env: {
      KILN_KACF_CHECKPOINT: 'artifacts/kacf-fixture.pt',
      KILN_KACF_DEVICE: 'cpu',
      KILN_KACF_QUANTIZATION: 'int8-dynamic',
      KILN_KACF_EXPERT_RESIDENCY_MB: '512',
    },
    spawnImpl: fake.spawnImpl,
  }), /requires KILN_KACF_DEVICE=cuda or auto|cannot be combined with CPU weight quantization/);
});


test('the KACF adapter passes a bounded async expert-prefetch reservation', async () => {
  const fake = fakeRuntimeSpawn();
  const adapters = createModelAdapters({
    root: import.meta.dirname,
    mode: 'kacf',
    env: {
      KILN_KACF_CHECKPOINT: 'artifacts/kacf-fixture.pt',
      KILN_KACF_DEVICE: 'cuda',
      KILN_KACF_EXPERT_RESIDENCY_MB: '512',
      KILN_KACF_EXPERT_PREFETCH_MB: '128',
    },
    spawnImpl: fake.spawnImpl,
  });
  await adapters.planner({ brief: 'Prefetch specialists', repoMap: 'training/kacf/model.py' });
  assert.ok(fake.children[0].args.includes('--expert-residency-mb'));
  assert.ok(fake.children[0].args.includes('512'));
  assert.ok(fake.children[0].args.includes('--expert-prefetch-mb'));
  assert.ok(fake.children[0].args.includes('128'));
  adapters.close();
});

test('expert-prefetch reservation requires expert residency to be enabled', () => {
  assert.throws(() => createModelAdapters({
    mode: 'kacf',
    env: {
      KILN_KACF_CHECKPOINT: 'model.pt',
      KILN_KACF_EXPERT_PREFETCH_MB: '128',
    },
  }), /requires KILN_KACF_EXPERT_RESIDENCY_MB/);
});

test('the KACF adapter rejects invalid expert-prefetch reservations', () => {
  assert.throws(() => createModelAdapters({
    mode: 'kacf',
    env: {
      KILN_KACF_CHECKPOINT: 'model.pt',
      KILN_KACF_EXPERT_RESIDENCY_MB: '512',
      KILN_KACF_EXPERT_PREFETCH_MB: '0',
    },
  }), /KILN_KACF_EXPERT_PREFETCH_MB/);
});


test('the KACF adapter forwards a separate pinned-host cache budget', async () => {
  const fake = fakeRuntimeSpawn();
  const adapters = createModelAdapters({
    root: import.meta.dirname,
    mode: 'kacf',
    env: {
      KILN_KACF_CHECKPOINT: 'artifacts/kacf-fixture.pt',
      KILN_KACF_DEVICE: 'cuda',
      KILN_KACF_EXPERT_RESIDENCY_MB: '512',
      KILN_KACF_EXPERT_PREFETCH_MB: '128',
      KILN_KACF_EXPERT_PINNED_HOST_MB: '256',
    },
    spawnImpl: fake.spawnImpl,
  });
  await adapters.planner({ brief: 'Pinned specialist cache', repoMap: 'training/kacf/residency.py' });
  assert.ok(fake.children[0].args.includes('--expert-pinned-host-mb'));
  assert.ok(fake.children[0].args.includes('256'));
  adapters.close();
});

test('pinned-host cache budget requires expert residency', () => {
  assert.throws(() => createModelAdapters({
    mode: 'kacf',
    env: {
      KILN_KACF_CHECKPOINT: 'model.pt',
      KILN_KACF_EXPERT_PINNED_HOST_MB: '256',
    },
  }), /requires KILN_KACF_EXPERT_RESIDENCY_MB/);
});

test('the KACF adapter rejects invalid pinned-host cache budgets', () => {
  assert.throws(() => createModelAdapters({
    mode: 'kacf',
    env: {
      KILN_KACF_CHECKPOINT: 'model.pt',
      KILN_KACF_EXPERT_RESIDENCY_MB: '512',
      KILN_KACF_EXPERT_PINNED_HOST_MB: '0',
    },
  }), /KILN_KACF_EXPERT_PINNED_HOST_MB/);
});
