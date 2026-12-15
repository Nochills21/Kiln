import test from 'node:test';
import assert from 'node:assert/strict';
import { createSkillCapabilityBroker } from '../agent/skills/capability-broker.mjs';

const permission = (...allowedCapabilities) => ({ allowedCapabilities });

test('broker requires both a granted capability and per-call host approval', async () => {
  let calls = 0;
  const broker = createSkillCapabilityBroker({
    handlers: { 'workspace.read': async ({ input }) => ({ content: input.path }) },
    authorize: async () => { calls += 1; return true; },
  });
  const scoped = broker.forSkill({ skillId: 'reader', permissions: permission('workspace.read') });
  assert.deepEqual(await scoped.invoke('workspace.read', { path: 'README.md' }), { content: 'README.md' });
  assert.equal(calls, 1);
});

test('ungranted capabilities are denied before host handler invocation', async () => {
  let ran = false;
  const broker = createSkillCapabilityBroker({
    handlers: { 'terminal.run': async () => { ran = true; return { ok: true }; } },
    authorize: async () => true,
  });
  const scoped = broker.forSkill({ skillId: 'notes', permissions: permission('workspace.read') });
  await assert.rejects(scoped.invoke('terminal.run', {}), /not granted/);
  assert.equal(ran, false);
});

test('host approval defaults to deny and audit records the denial', async () => {
  const events = [];
  const broker = createSkillCapabilityBroker({
    handlers: { 'workspace.read': async () => ({ ok: true }) },
    onAudit: (event) => events.push(event),
  });
  const scoped = broker.forSkill({ skillId: 'reader', permissions: permission('workspace.read') });
  await assert.rejects(scoped.invoke('workspace.read', {}), /not approved/);
  assert.ok(events.some((event) => event.stage === 'denied'));
});

test('broker rejects missing handlers and unsafe payload sizes', async () => {
  const broker = createSkillCapabilityBroker({
    handlers: { 'workspace.read': async () => ({ ok: true }) },
    authorize: async () => true,
    maxInputChars: 10,
  });
  const scoped = broker.forSkill({ skillId: 'reader', permissions: permission('workspace.read', 'workspace.write') });
  await assert.rejects(scoped.invoke('workspace.write', {}), /no host handler/);
  await assert.rejects(scoped.invoke('workspace.read', { content: 'this is too large' }), /character limit/);
});

test('broker enforces timeout, aborts the handler signal, and audits failure', async () => {
  let aborted = false;
  const events = [];
  const broker = createSkillCapabilityBroker({
    handlers: {
      'workspace.read': ({ signal }) => new Promise((resolve) => {
        signal.addEventListener('abort', () => { aborted = true; resolve({ ok: false }); }, { once: true });
      }),
    },
    authorize: async () => true,
    timeoutMs: 5,
    onAudit: (event) => events.push(event),
  });
  const scoped = broker.forSkill({ skillId: 'reader', permissions: permission('workspace.read') });
  await assert.rejects(scoped.invoke('workspace.read', {}), /timed out/);
  assert.equal(aborted, true);
  assert.ok(events.some((event) => event.stage === 'failed'));
});

test('broker validates handler registration and returns immutable scoped facade', () => {
  assert.throws(() => createSkillCapabilityBroker({ handlers: { '*': () => ({}) } }), /invalid handler/);
  const broker = createSkillCapabilityBroker();
  const scoped = broker.forSkill({ skillId: 'empty', permissions: permission() });
  assert.ok(Object.isFrozen(scoped));
  assert.equal(typeof scoped.invoke, 'function');
});
