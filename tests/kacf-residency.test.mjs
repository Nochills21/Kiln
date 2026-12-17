import test from 'node:test';
import assert from 'node:assert/strict';
import { planWeightResidency } from '../engine/kacf/residency.mjs';

test('residency always pins the core and stays within its exact byte ceiling', () => {
  const plan = planWeightResidency({
    modules: [
      { id: 'core', role: 'core', bytes: 400 },
      { id: 'code', bytes: 350, accessCount: 100, lastUsedAt: 9_900, predictedNeed: 1 },
      { id: 'math', bytes: 350, accessCount: 20, lastUsedAt: 9_700, predictedNeed: 0.8 },
      { id: 'vision', bytes: 200, accessCount: 1, lastUsedAt: 1_000, predictedNeed: 0.1 },
    ],
    maxResidentBytes: 800,
    nowMs: 10_000,
    halfLifeMs: 1_000,
  });

  assert.ok(plan.residentIds.includes('core'));
  assert.ok(plan.residentIds.includes('code'));
  assert.equal(plan.residentBytes, 750);
  assert.ok(plan.residentBytes <= plan.maxResidentBytes);
  assert.ok(plan.deferredIds.includes('math'));
  assert.ok(plan.deferredIds.includes('vision'));
});

test('explicitly pinned modules are loaded even when they are not hot', () => {
  const plan = planWeightResidency({
    modules: [
      { id: 'core', role: 'core', bytes: 100 },
      { id: 'required-tool', bytes: 200 },
      { id: 'hot-expert', bytes: 300, accessCount: 50, lastUsedAt: 9_900, predictedNeed: 1 },
    ],
    maxResidentBytes: 600,
    pinnedModuleIds: ['required-tool'],
    nowMs: 10_000,
  });

  assert.deepEqual(plan.residentIds, ['core', 'required-tool', 'hot-expert']);
  assert.deepEqual(plan.loadIds, ['core', 'required-tool', 'hot-expert']);
  assert.equal(plan.residentBytes, 600);
});

test('currently resident modules win exact heat ties to avoid needless churn', () => {
  const plan = planWeightResidency({
    modules: [
      { id: 'core', role: 'core', bytes: 100, resident: true },
      { id: 'resident-b', bytes: 300, accessCount: 5, lastUsedAt: 9_000, predictedNeed: 0.5 },
      { id: 'candidate-a', bytes: 300, accessCount: 5, lastUsedAt: 9_000, predictedNeed: 0.5 },
    ],
    maxResidentBytes: 400,
    currentlyResidentIds: ['resident-b'],
    nowMs: 10_000,
  });

  assert.ok(plan.residentIds.includes('resident-b'));
  assert.ok(!plan.residentIds.includes('candidate-a'));
  assert.deepEqual(plan.loadIds, []);
  assert.deepEqual(plan.evictIds, []);
});

test('a low-memory budget evicts cold modules and returns explicit load and defer sets', () => {
  const plan = planWeightResidency({
    modules: [
      { id: 'core', role: 'core', bytes: 250, resident: true },
      { id: 'hot', bytes: 250, accessCount: 80, lastUsedAt: 10_000, predictedNeed: 1, resident: true },
      { id: 'cold', bytes: 250, accessCount: 1, lastUsedAt: 1_000, predictedNeed: 0, resident: true },
      { id: 'new-hot', bytes: 250, accessCount: 100, lastUsedAt: 10_000, predictedNeed: 1 },
    ],
    maxResidentBytes: 500,
    nowMs: 10_000,
  });

  assert.deepEqual(new Set(plan.residentIds), new Set(['core', 'hot']));
  assert.deepEqual(plan.loadIds, []);
  assert.deepEqual(plan.evictIds, ['cold']);
  assert.ok(plan.deferredIds.includes('new-hot'));
  assert.equal(plan.residentBytes, 500);
});

test('pinned core exceeding the memory budget fails closed', () => {
  assert.throws(() => planWeightResidency({
    modules: [{ id: 'core', role: 'core', bytes: 1_001 }],
    maxResidentBytes: 1_000,
  }), /pinned core requires 1001 bytes/);
});

test('unknown pinned and resident module ids are rejected', () => {
  const modules = [{ id: 'core', role: 'core', bytes: 100 }];

  assert.throws(() => planWeightResidency({
    modules,
    maxResidentBytes: 100,
    pinnedModuleIds: ['missing'],
  }), /pinned module not found/);

  assert.throws(() => planWeightResidency({
    modules,
    maxResidentBytes: 100,
    currentlyResidentIds: ['missing'],
  }), /resident module not found/);
});

test('bad byte budgets and duplicate module ids are rejected', () => {
  assert.throws(() => planWeightResidency({
    modules: [],
    maxResidentBytes: 0,
  }), /positive safe integer/);

  assert.throws(() => planWeightResidency({
    modules: [
      { id: 'duplicate', bytes: 100 },
      { id: 'duplicate', bytes: 200 },
    ],
    maxResidentBytes: 500,
  }), /duplicate module id/);
});
