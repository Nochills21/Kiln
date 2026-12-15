import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateSkillPermissions } from '../agent/skills/policy.mjs';
import { createSkillExecutionContext } from '../agent/skills/execution-context.mjs';

const skill = (permissions) => ({ id: 'demo', metadata: { id: 'demo', permissions } });

test('permissions are default-deny and require exact host grants', () => {
  const result = evaluateSkillPermissions(skill(['workspace.read', 'terminal.run']), { grants: ['workspace.read'] });
  assert.deepEqual(result.allowed, ['workspace.read']);
  assert.deepEqual(result.denied, ['terminal.run']);
  assert.equal(result.executable, false);
});

test('explicit host denials override grants', () => {
  const result = evaluateSkillPermissions(skill(['network.request']), { grants: ['network.request'], denied: ['network.request'] });
  assert.deepEqual(result.allowed, []);
  assert.deepEqual(result.denied, ['network.request']);
  assert.match(result.permissions[0].reason, /denied by host/);
});

test('unknown capabilities are denied even when granted', () => {
  const result = evaluateSkillPermissions(skill(['filesystem.root']), { grants: ['filesystem.root'] });
  assert.deepEqual(result.allowed, []);
  assert.deepEqual(result.denied, ['filesystem.root']);
  assert.match(result.permissions[0].reason, /unknown/);
});

test('wildcards and malformed capability identifiers are rejected', () => {
  assert.throws(() => evaluateSkillPermissions(skill(['workspace.*']), { grants: ['workspace.*'] }), /wildcard/);
  assert.throws(() => evaluateSkillPermissions(skill(['Workspace.Read'])), /invalid/);
});

test('execution context is descriptive only and exposes no invocation function', () => {
  const context = createSkillExecutionContext(skill(['workspace.read']), { grants: ['workspace.read'] });
  assert.equal(context.canExecute, false);
  assert.equal(context.invoke, undefined);
  assert.deepEqual(context.allowedCapabilities, ['workspace.read']);
  assert.ok(Object.isFrozen(context));
  assert.ok(Object.isFrozen(context.allowedCapabilities));
  assert.ok(Object.isFrozen(context.permissions));
});
