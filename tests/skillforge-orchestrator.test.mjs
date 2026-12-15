import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createOrchestrator } from '../agent/orchestrator.mjs';

function project(files = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kiln-skillforge-run-'));
  for (const [relative, content] of Object.entries(files)) {
    const target = path.join(root, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
  return root;
}

function blueprint() {
  return `<kiln_blueprint>${JSON.stringify({
    goal: 'Add a small module',
    acceptance: ['The module exports a value'],
    files: [{ path: 'src/skillforge-demo.ts', action: 'create' }],
    contracts: [],
    dependencies: { add: [], remove: [] },
  })}</kiln_blueprint>`;
}

test('orchestrator selects specialist references and passes them to planning and building', async (t) => {
  const root = project({ 'src/index.ts': 'export const ready = true;\n' });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let plannedContext;
  let builtContext;
  const skill = {
    id: 'anthropics/testing-strategy',
    name: 'Testing Strategy',
    version: '1.0.0',
    category: 'testing',
    score: 0,
  };
  const run = await createOrchestrator({
    root,
    skillSelector: async ({ brief, maxSkills }) => {
      assert.match(brief, /small module/);
      assert.equal(maxSkills, 3);
      return {
        available: 6,
        selected: [skill],
        context: '## SkillForge references\nUse focused unit and integration tests.',
        warnings: [],
      };
    },
    planner: (context) => {
      plannedContext = context;
      return blueprint();
    },
    builder: (context) => {
      builtContext = context;
      return '<file_write path="src/skillforge-demo.ts">export const skillforge = true;</file_write>';
    },
    debugger: () => '',
    verify: () => ({
      ok: true,
      stages: [{ name: 'typecheck', ok: true, skipped: false, diagnostics: [] }],
    }),
  }).run('Build a small module');

  assert.equal(run.ok, true, run.synthesis?.text);
  assert.match(plannedContext.skillContext, /focused unit and integration tests/);
  assert.match(builtContext.skillContext, /focused unit and integration tests/);
  assert.deepEqual(plannedContext.selectedSkills.map((entry) => entry.id), [skill.id]);
  assert.deepEqual(run.skills.selected.map((entry) => entry.id), [skill.id]);
  assert.deepEqual(run.skills.workflow.steps.map((step) => step.id), [skill.id]);
  assert.ok(run.events.some((event) => event.type === 'skills-selected'));
});

test('caps context supplied by an injected selector', async (t) => {
  const root = project({ 'src/index.ts': 'export const ready = true;\n' });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let plannerContext;
  const run = await createOrchestrator({
    root,
    skillSelector: () => ({
      available: 1,
      selected: [{ id: 'publisher/test-skill', name: 'Test Skill' }],
      context: 'x'.repeat(30_000),
      warnings: [],
    }),
    planner: (context) => {
      plannerContext = context;
      return blueprint();
    },
    builder: () => '<file_write path="src/skillforge-demo.ts">export const skillforge = true;</file_write>',
    debugger: () => '',
    verify: () => ({
      ok: true,
      stages: [{ name: 'typecheck', ok: true, skipped: false, diagnostics: [] }],
    }),
  }).run('Build a small module');

  assert.equal(run.ok, true, run.synthesis?.text);
  assert.equal(plannerContext.skillContext.length, 18_000);
  assert.equal(run.skills.selected.length, 1);
});

test('default selection loads Kiln-bundled skills when the build workspace is external', async (t) => {
  const root = project({ 'src/index.ts': 'export const ready = true;\n' });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let plannerContext;
  const run = await createOrchestrator({
    root,
    planner: (context) => {
      plannerContext = context;
      return blueprint();
    },
    builder: () => '<file_write path="src/skillforge-demo.ts">export const skillforge = true;</file_write>',
    debugger: () => '',
    verify: () => ({
      ok: true,
      stages: [{ name: 'typecheck', ok: true, skipped: false, diagnostics: [] }],
    }),
  }).run('Build a small module');

  assert.equal(run.ok, true, run.synthesis?.text);
  assert.equal(run.skills.available, 6);
  assert.ok(run.skills.selected.some((entry) => entry.id === 'anthropics/testing-strategy'));
  assert.ok(run.skills.workflow.steps.some((step) => step.id === 'anthropics/testing-strategy'));
  assert.match(plannerContext.skillContext, /Testing Strategy/);
});

test('skill selection can be disabled without changing the normal build flow', async (t) => {
  const root = project({ 'src/index.ts': 'export const ready = true;\n' });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let plannerContext;
  const run = await createOrchestrator({
    root,
    skillsEnabled: false,
    skillSelector: () => {
      assert.fail('disabled selection must not call the selector');
    },
    planner: (context) => {
      plannerContext = context;
      return blueprint();
    },
    builder: () => '<file_write path="src/skillforge-demo.ts">export const skillforge = true;</file_write>',
    debugger: () => '',
    verify: () => ({
      ok: true,
      stages: [{ name: 'typecheck', ok: true, skipped: false, diagnostics: [] }],
    }),
  }).run('Build a small module');

  assert.equal(run.ok, true, run.synthesis?.text);
  assert.equal(plannerContext.skillContext, '');
  assert.equal(run.skills.enabled, false);
  assert.deepEqual(run.skills.selected, []);
});
