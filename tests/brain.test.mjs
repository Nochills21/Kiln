import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { perceive, perceptionBrief } from '../agent/brain/perception.mjs';
import { route, escalate } from '../agent/brain/router.mjs';
import { createPacker, compactDiagnostics } from '../agent/brain/context.mjs';
import { createWorkspaceIndex, brokenImports, importDiagnostics } from '../agent/brain/workspace.mjs';
import { scanRepo } from '../agent/repo-map.mjs';
import { createLoopGuard } from '../agent/brain/loop-guard.mjs';
import { createLessonStore, signatureKey, lessonFromRun } from '../agent/brain/memory.mjs';
import {
  checkPlanConformance,
  checkExportRegression,
  runAcceptanceChecks,
} from '../agent/brain/acceptance.mjs';
import { synthesize } from '../agent/brain/synthesis.mjs';
import { createOrchestrator } from '../agent/orchestrator.mjs';
import { STATES, TRANSITIONS, createMachine, TransitionError } from '../agent/brain/machine.mjs';

const TMP = fs.mkdtempSync(path.join(import.meta.dirname, '.tmp-brain-'));

test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));

function project(files) {
  const dir = fs.mkdtempSync(path.join(TMP, 'p-'));
  for (const [relative, body] of Object.entries(files)) {
    const absolute = path.join(dir, relative);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, body);
  }
  return dir;
}

function blueprint(overrides = {}) {
  return {
    goal: 'Add a checkout page',
    acceptance: ['a card error is shown inline'],
    files: [{ path: 'src/b.ts', action: 'create', why: 'new module' }],
    contracts: [],
    dependencies: { add: [], remove: [] },
    ...overrides,
  };
}

function blueprintText(overrides = {}) {
  return `<kiln_blueprint>${JSON.stringify(blueprint(overrides))}</kiln_blueprint>`;
}

const DIAGNOSTIC = {
  stage: 'typecheck',
  file: 'src/a.ts',
  line: 1,
  column: 1,
  code: 'TS2322',
  message: 'a must be 2',
};

test('perception and routing are deterministic and risk-aware', () => {
  const typo = perceive('Fix the typo in src/pages/Home.tsx');
  assert.equal(typo.intent, 'fix');
  assert.equal(typo.scope, 'single');
  assert.equal(typo.risk, 'low');
  assert.deepEqual(perceive('Fix the typo in src/pages/Home.tsx'), typo, 'perception is deterministic');

  const risky = perceive('Add Stripe checkout with auth, a database migration and permissions');
  assert.equal(risky.risk, 'high');
  assert.ok(risky.riskTerms.includes('auth') || risky.riskTerms.includes('migration'));

  const refactor = perceive('Refactor the shared types across every page');
  assert.equal(refactor.intent, 'refactor');
  assert.equal(refactor.scope, 'multi');

  const vague = perceive('make it better');
  assert.ok(vague.questions.length >= 1, 'a vague brief asks instead of guessing silently');

  const empty = perceive('   ');
  assert.ok(empty.questions.length >= 1);
  assert.ok(empty.assumptions.length >= 1);

  const constrained = perceive('Update the billing form. You must keep the public API stable and never drop fields.');
  assert.ok(constrained.constraints.length >= 1);
  assert.match(constrained.constraints.join(' '), /public API/);

  assert.equal(route(typo).tier, 'fast');
  assert.equal(route(risky).tier, 'deep');
  assert.equal(route(risky).builder, 'fast', 'deep work builds with the fast model by default');
  assert.equal(route(risky).strongBuilder, false);
  assert.equal(route(typo).builder, 'fast');
  assert.equal(route(vague).tier, 'standard', 'an ambiguous fix is not treated as small');
  assert.equal(route(typo, { effort: 'deep' }).tier, 'deep');
  assert.throws(() => route(typo, { effort: 'turbo' }), /unknown effort/);

  const optedIn = route(risky, { overrides: { strongBuilder: true } });
  assert.equal(optedIn.builder, 'strong', 'the strong builder is opt-in, not the deep default');
  assert.equal(optedIn.strongBuilder, true);
  assert.ok(optedIn.notes.some((note) => /strong builder enabled/.test(note)));

  const degraded = route(risky, { capabilities: { strong: false, fast: true } });
  assert.equal(degraded.planner, 'fast');
  assert.equal(degraded.builder, 'fast');
  assert.ok(degraded.notes.some((note) => /strong planner unavailable/.test(note)));
  assert.ok(
    !degraded.notes.some((note) => /strong builder unavailable/.test(note)),
    'the default run never asks for the strong builder',
  );

  const refused = route(risky, {
    capabilities: { strong: false, fast: true },
    overrides: { strongBuilder: true },
  });
  assert.equal(refused.builder, 'fast');
  assert.equal(refused.strongBuilder, false);
  assert.ok(refused.notes.some((note) => /strong builder requested but unavailable/.test(note)));

  const base = route(risky);
  const raised = escalate(base, 'same diagnostics');
  assert.equal(raised.tier, 'deep');
  assert.equal(raised.builder, 'fast', 'escalation does not silently buy the strong builder');
  assert.equal(raised.maxAttempts, base.maxAttempts, 'escalation changes models, not the attempt cap');
  assert.equal(raised.maxReplans, base.maxReplans);

  const optedBase = route(vague, { overrides: { strongBuilder: true } });
  assert.equal(optedBase.tier, 'standard');
  const optedRaised = escalate(optedBase, 'same diagnostics');
  assert.equal(optedRaised.tier, 'deep');
  assert.equal(optedRaised.builder, 'strong', 'an operator opt-in survives escalation');

  const lightUi = route(perceive('Fix the typo in src/pages/Home.tsx'));
  assert.equal(lightUi.ui.mode, 'light');
  const escalatedUi = escalate(lightUi, 'UI blocker survived');
  assert.equal(escalatedUi.ui.mode, 'full', 'a Tier 1 UI failure escalates to the full UI policy');
  assert.equal(escalatedUi.ui.design, 'full');
  assert.deepEqual(escalatedUi.ui.viewports.map((entry) => entry.id), ['desktop', 'mobile']);
  assert.equal(escalatedUi.ui.maxRepairCycles, 2);

  assert.match(perceptionBrief(risky), /risk: high/);

  // Shared regex state must not leak between calls (a global `.test` would).
  for (let index = 0; index < 20; index += 1) {
    assert.deepEqual(perceive('Fix the typo in src/pages/Home.tsx'), typo);
    assert.equal(perceive('Refactor the shared types across every page').scope, 'multi');
    assert.equal(perceive('Update the button label').scope, 'single');
  }
});

test('workspace retrieval and plan pre-flight reject impossible plans', () => {
  const dir = project({
    'src/types.ts': 'export interface Order { id: string }\nexport type Status = "open";\n',
    'src/components/Button.tsx':
      "import { Order } from '../types';\nexport function Button() { return null; }\n",
    'src/pages/Home.tsx':
      "import { Button } from '../components/Button';\nimport Missing from './Missing';\nexport default function Home() { return null; }\n",
  });
  const index = createWorkspaceIndex(dir);
  assert.ok(index.size >= 3);

  const hits = index.search('checkout button order', { limit: 3 });
  assert.ok(hits.some((hit) => hit.path === 'src/components/Button.tsx'));
  assert.ok(hits.every((hit) => hit.score > 0));

  index.attachRuntime({
    selection: { tag: 'button', role: 'button', name: 'Place order', component: 'Button', selector: '#checkout' },
  });
  assert.ok(
    index.focusFiles().some((hit) => hit.path === 'src/components/Button.tsx'),
    'the selected element ranks its owning component',
  );

  assert.equal(index.preflight(blueprint()).ok, true);
  assert.equal(index.preflight(blueprint()).warnings.length, 0);

  const missing = index.preflight(blueprint({ files: [{ path: 'src/nope.ts', action: 'modify' }] }));
  assert.equal(missing.ok, false);
  assert.equal(missing.errors[0].code, 'PLAN_FILE_MISSING');

  const exists = index.preflight(blueprint({ files: [{ path: 'src/types.ts', action: 'create' }] }));
  assert.equal(exists.ok, false);
  assert.equal(exists.errors[0].code, 'PLAN_CREATE_EXISTS');

  const unplannedContract = index.preflight(
    blueprint({ contracts: [{ file: 'src/types.ts', code: 'export interface Order { id: string }' }] }),
  );
  assert.equal(unplannedContract.ok, true, 'a contract on an untouched file is a warning, not a failure');
  assert.equal(unplannedContract.warnings[0].code, 'PLAN_CONTRACT_UNPLANNED');

  const badPackage = index.preflight(blueprint({ dependencies: { add: ['not a package!'], remove: [] } }));
  assert.equal(badPackage.ok, false);
  assert.equal(badPackage.errors[0].code, 'PLAN_BAD_PACKAGE');

  const imports = brokenImports(index, ['src/pages/Home.tsx']);
  assert.equal(imports.length, 1);
  assert.equal(imports[0].code, 'UNRESOLVED_LOCAL_IMPORT');
  assert.match(imports[0].message, /\.\/Missing/);

  assert.equal(brokenImports(index, ['src/components/Button.tsx']).length, 0);

  // A named import must name a real export of the resolved module.
  const symbolDir = project({
    'src/useThing.ts': 'export function useThing() { return 1; }\nexport type Thing = { id: string };\n',
    'src/good.ts': "import { useThing, type Thing } from './useThing';\nexport const ok = [useThing, null as Thing | null];\n",
    'src/bad.ts': "import { useThing, missingApi } from './useThing';\nexport const bad = [useThing, missingApi];\n",
    'src/star.ts': "import { anything } from './barrel';\nexport const value = anything;\n",
    'src/barrel.ts': "export * from './useThing';\n",
  });
  const symbolIndex = createWorkspaceIndex(symbolDir);
  assert.deepEqual(importDiagnostics(symbolIndex, ['src/good.ts']), []);
  const missingApi = importDiagnostics(symbolIndex, ['src/bad.ts']);
  assert.equal(missingApi.length, 1);
  assert.equal(missingApi[0].code, 'IMPORT_SYMBOL_MISSING');
  assert.match(missingApi[0].message, /missingApi/);
  assert.doesNotMatch(missingApi[0].message, /useThing;/, 'a real export is not reported');
  assert.deepEqual(
    importDiagnostics(symbolIndex, ['src/star.ts']),
    [],
    'a star re-export target is unknowable lexically and is skipped',
  );
});

test('the AST skeleton is built from the workspace walker\'s file snapshot', async () => {
  const dir = project({
    'src/a.ts': 'export const a = 1;\n',
    'src/b.ts': 'export function b() { return 2; }\n',
    'src/ignored.ts': 'export const ignored = true;\n',
    '.gitignore': 'src/ignored.ts\n',
  });
  const index = createWorkspaceIndex(dir);
  const text = await index.repoSkeleton({ maxChars: 4_000 });

  assert.match(text, /^repo-map: 2 files · AST symbols/m);
  assert.match(text, /src\/a\.ts/);
  assert.match(text, /export function b/);
  assert.doesNotMatch(text, /src\/ignored\.ts/);
  assert.deepEqual(index.astIndexer.paths, index.paths.filter((pathname) => /\.[cm]?[jt]sx?$/.test(pathname)).sort());
});

test('the workspace index reuses the one scanner and parser', () => {
  const dir = project({
    'src/thing.ts':
      "import { helper } from './helper';\nexport type Thing = { id: string };\nexport function useThing() { return helper(); }\n",
    'src/helper.ts': 'export function helper() { return 1; }\n',
  });
  const scanned = scanRepo(dir).find((file) => file.path === 'src/thing.ts');
  const indexed = createWorkspaceIndex(dir).get('src/thing.ts');
  assert.deepEqual(
    indexed,
    scanned,
    'the workspace must consume repo-map records instead of parsing a second time',
  );
  assert.deepEqual(indexed.namedImports, [{ spec: './helper', line: 1, names: ['helper'] }]);
});

test('context packer enforces a hard budget and drops the lowest priority first', () => {
  const packer = createPacker({ maxChars: 200, minSection: 20 });
  packer.add({ id: 'brief', priority: 100, text: `Brief: ${'a'.repeat(80)}` });
  packer.add({ id: 'blueprint', priority: 90, text: `Blueprint: ${'b'.repeat(80)}` });
  packer.add({ id: 'log', priority: 10, text: `Log: ${'c'.repeat(80)}` });
  packer.add({ id: 'brief', priority: 100, text: 'duplicate must be ignored' });

  const packed = packer.render();
  assert.equal(packer.size, 3);
  assert.ok(packed.used <= 200, `used ${packed.used}`);
  assert.deepEqual(packed.kept, ['brief', 'blueprint']);
  assert.deepEqual(packed.dropped, ['log']);
  assert.match(packed.text, /^Brief:/);
  assert.doesNotMatch(packed.text, /duplicate/);

  const truncating = createPacker({ maxChars: 120, minSection: 20 });
  truncating.add({ id: 'big', priority: 50, text: 'x'.repeat(400) });
  const cut = truncating.render();
  assert.ok(cut.used <= 120);
  assert.deepEqual(cut.truncated, ['big']);
  assert.match(cut.text, /truncated/);

  const diagnostics = compactDiagnostics([DIAGNOSTIC, { ...DIAGNOSTIC }, { ...DIAGNOSTIC, code: 'TS1000' }]);
  assert.equal(diagnostics.length, 2);
});

test('the loop guard detects repetition, stagnation and oscillation', () => {
  const guard = createLoopGuard();
  const action = '<file_write path="src/b.ts">export const b = 1;</file_write>';
  assert.equal(guard.observe({ actions: action, diagnostics: [DIAGNOSTIC], applied: 1 }).stuck, false);
  const repeat = guard.observe({ actions: action, diagnostics: [DIAGNOSTIC], applied: 1 });
  assert.equal(repeat.stuck, true);
  assert.ok(repeat.reasons.includes('identical-actions'));
  assert.match(repeat.directive, /Do not repeat/);

  const signatureGuard = createLoopGuard();
  signatureGuard.observe({ actions: '<a/>', diagnostics: [DIAGNOSTIC], applied: 0 });
  const twice = signatureGuard.observe({ actions: '<b/>', diagnostics: [DIAGNOSTIC], applied: 0 });
  assert.ok(twice.reasons.includes('same-diagnostics'));

  const oscillating = createLoopGuard();
  oscillating.observe({ actions: '<a/>', diagnostics: [DIAGNOSTIC], surface: { 'src/a.ts': ['a'] } });
  oscillating.observe({ actions: '<b/>', diagnostics: [DIAGNOSTIC], surface: { 'src/a.ts': ['b'] } });
  const back = oscillating.observe({ actions: '<c/>', diagnostics: [DIAGNOSTIC], surface: { 'src/a.ts': ['a'] } });
  assert.ok(back.reasons.includes('oscillation'));

  const progress = createLoopGuard();
  progress.observe({ actions: '<a/>', diagnostics: [DIAGNOSTIC], applied: 1, surface: { 'src/a.ts': ['a'] } });
  assert.equal(progress.observe({ actions: '<b/>', diagnostics: [{ ...DIAGNOSTIC, code: 'TS9999' }], applied: 1 }).stuck, false);
});

test('verified lessons are recalled by signature and a newer fix supersedes the older one', () => {
  const dir = project({});
  const store = createLessonStore({ root: dir });
  const key = signatureKey([DIAGNOSTIC]);
  assert.ok(key.includes('ts2322'));

  const first = store.record({
    diagnostics: [DIAGNOSTIC],
    rootCause: 'TS2322: a must be 2',
    fixPattern: 'change a to 2',
    files: ['src/a.ts'],
    patch: 'export const a = 2;',
    verification: { source: 'kiln-orchestrator', ok: true, acceptancePassed: true, uiPassed: true },
  });
  assert.equal(first.supersedes, null);
  assert.equal(store.recall({ diagnostics: [DIAGNOSTIC] }).length, 1);

  const second = store.record({
    diagnostics: [DIAGNOSTIC],
    rootCause: 'TS2322: the contract wants a numeric literal',
    fixPattern: 'type the literal as 2',
    files: ['src/a.ts'],
    patch: 'export const a = 2 as const;',
    verification: { source: 'kiln-orchestrator', ok: true, acceptancePassed: true, uiPassed: true },
  });
  assert.equal(second.supersedes, first.id);
  assert.equal(store.isSuperseded(first.id), true);

  const recalled = store.recall({ diagnostics: [DIAGNOSTIC] });
  assert.equal(recalled.length, 1, 'superseded belief is not served');
  assert.equal(recalled[0].id, second.id);
  assert.equal(store.stats().superseded, 1);
  assert.throws(() => store.record({ diagnostics: [DIAGNOSTIC] }), /verification attestation/);
  assert.throws(() => lessonFromRun({ diagnostics: [DIAGNOSTIC] }), /successful verification/);
  assert.throws(() => store.feedback(first.id, { outcome: 'helpful' }), /unknown or superseded/);
  store.feedback(second.id, { outcome: 'helpful', reason: 'repair succeeded when independently reapplied' });
  assert.equal(store.recall({ diagnostics: [DIAGNOSTIC] })[0].feedback.helpful, 1);
  store.feedback(second.id, { outcome: 'harmful', reason: 'later environment invalidated this fix' });
  assert.equal(store.recall({ diagnostics: [DIAGNOSTIC] })[0].feedback.harmful, 1);

  const unrelated = store.recall({ diagnostics: [{ ...DIAGNOSTIC, code: 'ESLINT_NOUNUSED', file: 'src/z.ts', message: 'unused' }] });
  assert.equal(unrelated.length, 0, 'a different failure does not recall this fix');

  fs.appendFileSync(store.file, 'not json\n');
  assert.equal(store.stats().corrupt, 1, 'a corrupt line is counted, not thrown');

  const linkedRoot = project({});
  const linkedDirectory = path.join(linkedRoot, '.kiln', 'brain');
  fs.mkdirSync(linkedDirectory, { recursive: true });
  const externalLedger = path.join(TMP, 'external-lessons.jsonl');
  fs.writeFileSync(externalLedger, '');
  fs.symlinkSync(externalLedger, path.join(linkedDirectory, 'lessons.jsonl'));
  const linkedStore = createLessonStore({ root: linkedRoot });
  assert.throws(() => linkedStore.record({
    diagnostics: [DIAGNOSTIC],
    verification: { source: 'kiln-orchestrator', ok: true, acceptancePassed: true, uiPassed: true },
  }), /symlink/);

  const derived = lessonFromRun({ diagnostics: [DIAGNOSTIC], files: ['src/a.ts'], patch: 'fixed', verification: { source: 'kiln-orchestrator', ok: true, acceptancePassed: true, uiPassed: true } });
  assert.match(derived.rootCause, /TS2322/);
  assert.match(derived.fixPattern, /src\/a\.ts/);
});

test('verification catches dropped exports and plans that did not land', () => {
  const dir = project({
    'src/a.ts': 'export const a = 1;\nexport function helper() { return 1; }\n',
    'src/types.ts': 'export interface Order { id: string }\n',
  });
  const index = createWorkspaceIndex(dir);

  const notCreated = checkPlanConformance({
    blueprint: blueprint({ files: [{ path: 'src/b.ts', action: 'create' }] }),
    index,
  });
  assert.equal(notCreated[0].code, 'PLAN_FILE_NOT_CREATED');

  const notDeleted = checkPlanConformance({
    blueprint: blueprint({ files: [{ path: 'src/a.ts', action: 'delete' }] }),
    index,
  });
  assert.equal(notDeleted[0].code, 'PLAN_FILE_NOT_DELETED');

  const contract = checkPlanConformance({
    blueprint: blueprint({
      files: [{ path: 'src/types.ts', action: 'modify' }],
      contracts: [{ file: 'src/types.ts', code: 'export interface MissingShape { id: string }' }],
    }),
    index,
  });
  assert.equal(contract[0].code, 'CONTRACT_INCOMPLETE');
  assert.match(contract[0].message, /MissingShape/);

  const dropped = checkExportRegression({
    before: { 'src/a.ts': ['a', 'helper'] },
    after: { 'src/a.ts': ['a'] },
    blueprint: blueprint(),
  });
  assert.equal(dropped.length, 1);
  assert.equal(dropped[0].code, 'REGRESSION_DROPPED_EXPORT');
  assert.match(dropped[0].message, /helper/);

  const plannedRemoval = checkExportRegression({
    before: { 'src/a.ts': ['a', 'helper'] },
    after: {},
    blueprint: blueprint({ files: [{ path: 'src/a.ts', action: 'delete' }] }),
  });
  assert.equal(plannedRemoval.length, 0, 'a planned delete is not a regression');

  const checks = runAcceptanceChecks({
    blueprint: blueprint(),
    index,
    beforeSurface: index.exportSurface(),
    touched: ['src/a.ts'],
    enabled: {},
  });
  assert.ok(Array.isArray(checks.diagnostics));
  assert.equal(checks.imports.length, 0);
});

test('synthesis never claims a check that did not run', () => {
  const base = {
    brief: 'Add a button',
    perception: { assumptions: [], questions: [] },
    policy: { tier: 'standard', planner: 'strong', builder: 'fast', debugger: 'fast' },
    blueprint: blueprint({ acceptance: ['the button is visible'] }),
    applied: [{ type: 'file_write', path: 'src/b.ts', ok: true }],
    acceptance: { diagnostics: [] },
  };

  const verified = synthesize({
    ...base,
    acceptance: { ran: true, diagnostics: [] },
    verification: { ok: true, stages: [{ name: 'typecheck', ok: true, skipped: false, ms: 12 }] },
    qa: { ok: true },
  });
  assert.equal(verified.status, 'verified');
  assert.match(verified.text, /typecheck passed/);
  assert.match(verified.text, /browser QA passed/);
  assert.match(verified.text, /the plan landed/);

  const unranAcceptance = synthesize({
    ...base,
    acceptance: { ran: false, diagnostics: [] },
    verification: { ok: true, stages: [{ name: 'typecheck', ok: true, skipped: false }] },
    qa: { ok: true },
  });
  assert.doesNotMatch(unranAcceptance.text, /the plan landed/, 'an unrun plan check is never claimed');

  const noQa = synthesize({
    ...base,
    verification: { ok: true, stages: [{ name: 'typecheck', ok: true, skipped: false }] },
    qa: null,
  });
  assert.equal(noQa.status, 'partial');
  assert.ok(noQa.unverified.some((line) => /browser QA was not run/.test(line)));
  assert.ok(!noQa.verified.some((line) => /QA/.test(line)));
  assert.ok(noQa.unverified.some((line) => /no deterministic check/.test(line)));

  const failed = synthesize({
    ...base,
    verification: {
      ok: false,
      stages: [
        { name: 'typecheck', ok: false, skipped: false, diagnostics: [DIAGNOSTIC] },
        { name: 'build', ok: false, skipped: true, reason: 'npm not found' },
      ],
    },
    diagnostics: [DIAGNOSTIC],
  });
  assert.equal(failed.status, 'failed');
  assert.match(failed.text, /Not verified/);
  assert.equal(failed.blockers[0].code, 'TS2322');
  assert.ok(failed.unverified.some((line) => /build was skipped/.test(line)));
});

test('the state machine refuses illegal transitions', () => {
  assert.equal(STATES.includes('perceive'), true);
  assert.deepEqual(TRANSITIONS.verify.includes('heal'), true);
  const machine = createMachine({ maxPhases: 3 });
  machine.start('perceive');
  machine.enter('route');
  assert.throws(() => machine.enter('verify'), TransitionError);
  assert.equal(machine.state, 'route');
});

test('the cognitive runtime perceives, routes, grounds, heals, verifies and reports', async () => {
  const dir = project({ 'src/a.ts': 'export const a = 1;\n' });
  const calls = { planner: 0, builder: 0, debugger: 0 };
  let checks = 0;
  const lessonStore = createLessonStore({ root: dir });

  const run = await createOrchestrator({
    root: dir,
    lessonStore,
    planner: () => {
      calls.planner += 1;
      return blueprintText();
    },
    builder: () => {
      calls.builder += 1;
      return '<file_write path="src/b.ts">export const b = 1;</file_write>';
    },
    debugger: () => {
      calls.debugger += 1;
      return `<file_patch path="src/a.ts">
<<<<<<< SEARCH
export const a = 1;
=======
export const a = 2;
>>>>>>> REPLACE
</file_patch>`;
    },
    verify: () => {
      checks += 1;
      return checks === 1
        ? {
            ok: false,
            configured: 1,
            stages: [
              {
                name: 'typecheck',
                ok: false,
                skipped: false,
                ms: 5,
                diagnostics: [DIAGNOSTIC],
              },
            ],
          }
        : {
            ok: true,
            configured: 1,
            stages: [{ name: 'typecheck', ok: true, skipped: false, ms: 5, diagnostics: [] }],
          };
    },
  }).run('Add a checkout page with card validation');

  assert.equal(run.ok, true);
  assert.equal(run.policy.tier, 'standard', 'a feature brief is not routed to the cheap tier');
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
  assert.equal(calls.planner, 1);
  assert.equal(calls.builder, 1);
  assert.equal(calls.debugger, 1);
  assert.equal(run.perception.intent, 'build');
  assert.equal(run.synthesis.status, 'partial', 'no browser QA ran, so the run is not fully verified');
  assert.ok(run.synthesis.verified.some((line) => /typecheck passed/.test(line)));
  assert.ok(!run.synthesis.verified.some((line) => /QA/.test(line)));
  assert.equal(run.events.filter((event) => event.type === 'route').length, 1);
  assert.equal(run.events.filter((event) => event.type === 'synthesis').length, 1);
  assert.equal(lessonStore.stats().active, 1, 'the verified repair is remembered');
  assert.equal(fs.readFileSync(path.join(dir, 'src/a.ts'), 'utf8'), 'export const a = 2;\n');
  assert.equal(fs.readFileSync(path.join(dir, 'src/b.ts'), 'utf8'), 'export const b = 1;');
});

test('a repeated identical action stream forces a strategy change, then the open circuit stops drafting', async () => {
  const dir = project({ 'src/a.ts': 'export const a = 1;\n' });
  let planners = 0;
  let builders = 0;
  const states = [];

  const run = await createOrchestrator({
    root: dir,
    planner: () => {
      planners += 1;
      // After the first attempt creates src/b.ts, a create plan for it is no
      // longer possible; the re-plan must name a real modify target.
      return planners === 1
        ? blueprintText()
        : blueprintText({ files: [{ path: 'src/a.ts', action: 'modify' }] });
    },
    builder: () => {
      builders += 1;
      // The same unusable edit every time: the guard must stop the replay.
      return '<file_write path="src/b.ts">export const b = 1;</file_write>';
    },
    debugger: () => '<file_write path="src/b.ts">export const b = 1;</file_write>',
    verify: () => ({
      ok: false,
      configured: 1,
      stages: [
        { name: 'typecheck', ok: false, skipped: false, diagnostics: [{ ...DIAGNOSTIC, message: 'still broken' }] },
      ],
    }),
    onEvent: (event) => {
      if (event.type === 'state') states.push(event.state);
    },
  }).run('Fix the failing typecheck in src/a.ts');

  assert.equal(run.ok, false);
  assert.equal(run.reason, 'circuit open');
  assert.ok(planners >= 2, 'a stuck run re-plans instead of replaying the same edit');
  assert.ok(run.events.some((event) => event.type === 'loop'), 'the loop guard is observable');
  assert.ok(run.synthesis.blockers.length > 0);
  assert.equal(states.at(-1), 'failed');
});
