import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSkillSecurityStore } from '../agent/skills/security-store.mjs';
import { createSkillCapabilityBroker } from '../agent/skills/capability-broker.mjs';

function temporaryRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'kiln-security-'));
}

test('permission grants persist across store instances and remain scoped per skill', async (t) => {
  const root = temporaryRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const first = createSkillSecurityStore({ root });
  await first.grant('reader', 'workspace.read', { actor: 'admin' });
  assert.equal(first.hasGrant('reader', 'workspace.read'), true);
  assert.equal(first.hasGrant('writer', 'workspace.read'), false);

  const second = createSkillSecurityStore({ root });
  assert.equal(second.hasGrant('reader', 'workspace.read'), true);
  assert.deepEqual(second.listPermissions(), [
    { skillId: 'reader', capabilities: ['workspace.read'] },
  ]);
});

test('revocation persists and is visible to existing broker scopes immediately', async (t) => {
  const root = temporaryRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = createSkillSecurityStore({ root });
  await store.grant('reader', 'workspace.read');
  let handlerCalls = 0;
  const broker = createSkillCapabilityBroker({
    securityStore: store,
    handlers: { 'workspace.read': async () => { handlerCalls += 1; return { ok: true }; } },
    authorize: async () => true,
  });
  const scope = broker.forSkill({
    skillId: 'reader',
    permissions: { permissions: [{ capability: 'workspace.read', status: 'denied' }] },
  });
  assert.deepEqual(await scope.invoke('workspace.read'), { ok: true });
  await broker.revoke('reader', 'workspace.read', { actor: 'admin' });
  await assert.rejects(scope.invoke('workspace.read'), /not granted/);
  assert.equal(handlerCalls, 1);
  assert.equal(createSkillSecurityStore({ root }).hasGrant('reader', 'workspace.read'), false);
});

test('revocation aborts an in-flight invocation and records the outcome', async (t) => {
  const root = temporaryRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = createSkillSecurityStore({ root });
  await store.grant('reader', 'workspace.read');
  let handlerAborted = false;
  let signalHandlerStarted;
  const started = new Promise((resolve) => { signalHandlerStarted = resolve; });
  const broker = createSkillCapabilityBroker({
    securityStore: store,
    handlers: {
      'workspace.read': ({ signal }) => new Promise((resolve) => {
        signalHandlerStarted();
        signal.addEventListener('abort', () => {
          handlerAborted = true;
          resolve({ cancelled: true });
        }, { once: true });
      }),
    },
    authorize: async () => true,
  });
  const scope = broker.forSkill({
    skillId: 'reader',
    permissions: { permissions: [{ capability: 'workspace.read' }] },
  });
  const pending = scope.invoke('workspace.read');
  await started;
  await broker.revoke('reader', 'workspace.read', { actor: 'admin', reason: 'policy update' });
  await assert.rejects(pending, /revoked/);
  assert.equal(handlerAborted, true);
  assert.ok(store.listAudit({ skillId: 'reader' }).some((entry) => entry.stage === 'permission.revoked'));
});

test('audit history persists, filters, orders newest first and respects retention', async (t) => {
  const root = temporaryRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = createSkillSecurityStore({ root, maxAuditEntries: 3 });
  await store.recordAudit({ skillId: 'alpha', capability: 'workspace.read', stage: 'requested', at: 1 });
  await store.recordAudit({ skillId: 'alpha', capability: 'workspace.read', stage: 'completed', at: 2 });
  await store.recordAudit({ skillId: 'beta', capability: 'terminal.run', stage: 'denied', at: 3 });
  await store.recordAudit({ skillId: 'alpha', capability: 'workspace.write', stage: 'denied', at: 4 });
  const reloaded = createSkillSecurityStore({ root, maxAuditEntries: 3 });
  assert.equal(reloaded.listAudit().length, 3);
  assert.deepEqual(reloaded.listAudit({ skillId: 'alpha', limit: 2 }).map((entry) => entry.at), [4, 2]);
  assert.equal(reloaded.listAudit({ stage: 'denied' }).length, 2);
  assert.ok(Object.isFrozen(reloaded.listAudit()));
});

test('security store rejects malformed identities, unsafe paths and corrupt state', async (t) => {
  const root = temporaryRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = createSkillSecurityStore({ root });
  await assert.rejects(store.grant('../escape', 'workspace.read'), /skillId/);
  await assert.rejects(store.grant('reader', '*'), /exact identifier/);
  assert.throws(() => createSkillSecurityStore({ root, file: '../outside.json' }), /safe relative path/);
  fs.writeFileSync(store.filePath, '{broken', 'utf8');
  assert.throws(() => createSkillSecurityStore({ root }), /cannot load/);
});

test('broker persists request, approval and completion audit events', async (t) => {
  const root = temporaryRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = createSkillSecurityStore({ root });
  await store.grant('reader', 'workspace.read');
  const broker = createSkillCapabilityBroker({
    securityStore: store,
    handlers: { 'workspace.read': async () => ({ content: 'hello' }) },
    authorize: async () => ({ approved: true, actor: 'reviewer-1' }),
  });
  const scope = broker.forSkill({
    skillId: 'reader',
    permissions: { permissions: [{ capability: 'workspace.read' }] },
  });
  await scope.invoke('workspace.read');
  const events = broker.listAudit({ skillId: 'reader' });
  assert.ok(events.some((event) => event.stage === 'requested'));
  assert.ok(events.some((event) => event.stage === 'completed' && event.actor === 'reviewer-1'));
  const invocationEvents = events.filter((event) =>
    ['requested', 'denied', 'completed', 'failed'].includes(event.stage));
  assert.ok(invocationEvents.length >= 2);
  assert.ok(invocationEvents.every((event) => typeof event.requestId === 'string'));
});


test('persisted grants cannot override an explicit host denial or unknown capability', async (t) => {
  const root = temporaryRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = createSkillSecurityStore({ root });
  await store.grant('reader', 'workspace.read');
  await store.grant('reader', 'custom.unknown');
  const broker = createSkillCapabilityBroker({
    securityStore: store,
    handlers: {
      'workspace.read': async () => ({ ok: true }),
      'custom.unknown': async () => ({ ok: true }),
    },
    authorize: async () => true,
  });
  const scope = broker.forSkill({
    skillId: 'reader',
    permissions: {
      permissions: [
        { capability: 'workspace.read', reason: 'explicitly denied by host' },
        { capability: 'custom.unknown', reason: 'unknown capability' },
      ],
    },
  });
  await assert.rejects(scope.invoke('workspace.read'), /not granted/);
  await assert.rejects(scope.invoke('custom.unknown'), /not granted/);
});


test('failed durable permission writes do not publish uncommitted grants', async (t) => {
  const root = temporaryRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = createSkillSecurityStore({ root });
  // The constructor creates the parent directory but intentionally does not
  // write an empty ledger. Occupy the target path with a directory so the
  // atomic rename fails without publishing the candidate grant.
  fs.mkdirSync(store.filePath);
  await assert.rejects(store.grant('reader', 'workspace.read'));
  assert.equal(store.hasGrant('reader', 'workspace.read'), false);
});


test('permission ledger safely handles the lowercase constructor object key', async (t) => {
  const root = temporaryRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = createSkillSecurityStore({ root });
  await store.grant('constructor', 'workspace.read');
  assert.equal(store.hasGrant('constructor', 'workspace.read'), true);
  assert.deepEqual(store.listPermissions('constructor'), [
    { skillId: 'constructor', capabilities: ['workspace.read'] },
  ]);
  await store.revoke('constructor', 'workspace.read');
  assert.equal(store.hasGrant('constructor', 'workspace.read'), false);
  await assert.rejects(store.grant('toString', 'workspace.write'), /skillId/);
});


test('broker exposes persisted grants so orchestrator guidance matches live policy', async (t) => {
  const root = temporaryRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = createSkillSecurityStore({ root });
  await store.grant('reader', 'workspace.read');
  const broker = createSkillCapabilityBroker({ securityStore: store });
  assert.deepEqual(broker.getGrantedCapabilities('reader'), ['workspace.read']);
  await broker.revoke('reader', 'workspace.read');
  assert.deepEqual(broker.getGrantedCapabilities('reader'), []);
});
