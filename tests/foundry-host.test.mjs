import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import test from 'node:test';

import { FoundryHostClient, FoundryHostError } from '../desktop/foundry-host.mjs';

class FakeChild extends EventEmitter {
  constructor({ respond = true, malformed = false } = {}) {
    super();
    this.stdout = new PassThrough();
    this.stderr = new PassThrough();
    this.writes = [];
    this.killed = false;
    this.stdin = new Writable({
      write: (chunk, _encoding, callback) => {
        this.writes.push(Buffer.from(chunk));
        if (respond) {
          for (const line of Buffer.from(chunk).toString('utf8').split('\n').filter(Boolean)) {
            const request = JSON.parse(line);
            queueMicrotask(() => this.stdout.write(malformed
              ? '{"not":"a protocol response"}\n'
              : JSON.stringify({
                  schema: 'kiln.host-response.v1',
                  request_id: request.request_id,
                  ok: true,
                  result: { method: request.method, params: request.params },
                }) + '\n'));
          }
        }
        callback();
      },
    });
  }

  kill(signal) {
    this.killed = true;
    this.signal = signal;
    queueMicrotask(() => this.emit('close', 0, signal));
    return true;
  }
}

function makeClient(options = {}) {
  const child = new FakeChild(options.fake);
  let invocation;
  const client = new FoundryHostClient({
    repositoryRoot: '/repo',
    databasePath: '/state/tasks.sqlite',
    requestTimeoutMs: options.requestTimeoutMs ?? 1000,
    maxPending: options.maxPending ?? 4,
    spawnProcess: (...args) => {
      invocation = args;
      return child;
    },
    env: { PATH: '/usr/bin' },
  });
  return { client, child, getInvocation: () => invocation };
}

test('spawns the Foundry module with an absolute database path and no shell', async () => {
  const { client, getInvocation } = makeClient();
  const result = await client.describe();
  const [executable, args, options] = getInvocation();
  assert.equal(executable, 'python3');
  assert.deepEqual(args, ['-m', 'training.scratch.host_protocol', '--database', '/state/tasks.sqlite']);
  assert.equal(options.shell, false);
  assert.equal(options.cwd, '/repo');
  assert.equal(result.method, 'protocol.describe');
  client.close();
});

test('typed convenience methods map to the narrow v1 method set', async () => {
  const { client } = makeClient();
  const plan = { plan_id: 'p' };
  assert.equal((await client.validatePlan(plan)).method, 'plan.validate');
  assert.deepEqual((await client.createTask(plan, { taskId: 'task-1', idempotencyKey: 'idem-1' })).params,
    { plan, task_id: 'task-1', idempotency_key: 'idem-1' });
  assert.equal((await client.getTask('task-1')).params.task_id, 'task-1');
  assert.equal((await client.getTaskEvents('task-1')).method, 'task.events');
  client.close();
});

test('rejects arbitrary methods, non-object params and non-finite JSON locally', async () => {
  const { client, child } = makeClient();
  await assert.rejects(client.request('task.run'), (error) => error.code === 'method_not_supported');
  await assert.rejects(client.request('task.get', []), (error) => error.code === 'params_must_be_object');
  await assert.rejects(client.request('task.get', { task_id: NaN }),
    (error) => error.code === 'request_must_be_finite_json');
  assert.equal(child.writes.length, 0);
  client.close();
});

test('enforces request frame size before writing to the child', async () => {
  const { client, child } = makeClient();
  await assert.rejects(client.request('plan.validate', { plan: { data: 'x'.repeat(300_000) } }),
    (error) => error.code === 'request_frame_too_large');
  assert.equal(child.writes.length, 0);
  client.close();
});

test('correlates concurrent replies by request id', async () => {
  const { client } = makeClient();
  const [first, second] = await Promise.all([
    client.request('task.get', { task_id: 'one' }),
    client.request('task.get', { task_id: 'two' }),
  ]);
  assert.equal(first.params.task_id, 'one');
  assert.equal(second.params.task_id, 'two');
  client.close();
});

test('fails closed on malformed child protocol output', async () => {
  const { client, child } = makeClient({ fake: { malformed: true } });
  await assert.rejects(client.describe(), (error) => error.code === 'invalid_host_response_envelope');
  assert.equal(child.killed, true);
  await assert.rejects(client.describe(), (error) => error.code === 'host_client_closed');
});

test('request timeout terminates the ambiguous child session', async () => {
  const { client, child } = makeClient({ fake: { respond: false }, requestTimeoutMs: 100 });
  await assert.rejects(client.describe(), (error) => error.code === 'host_request_timeout');
  assert.equal(child.killed, true);
});

test('rejects pending work when the host client closes', async () => {
  const { client, child } = makeClient({ fake: { respond: false } });
  const pending = client.request('task.get', { task_id: 'slow' });
  client.close();
  await assert.rejects(pending, (error) => error.code === 'host_client_closed');
  assert.equal(child.killed, true);
});

test('constructor requires absolute host-owned paths', () => {
  assert.throws(() => new FoundryHostClient({ repositoryRoot: '.', databasePath: '/state/db' }),
    /repositoryRoot must be an absolute path/);
  assert.throws(() => new FoundryHostClient({ repositoryRoot: '/repo', databasePath: 'db.sqlite' }),
    /databasePath must be an absolute path/);
});
