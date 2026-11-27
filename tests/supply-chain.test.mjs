import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  PackageInstallGuard,
  parseInstallCommand,
} from '../src/core/security/package-guard.mjs';
import { ProjectRulesMemory } from '../src/core/memory/project-rules.mjs';
import {
  PipelineTelemetryStore,
  scrubTelemetry,
} from '../src/core/telemetry/pipeline-store.mjs';

function tempDir(name) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `kiln-${name}-`));
}

function registryFetch(packages, downloads) {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.includes('/downloads/point/')) {
      const name = decodeURIComponent(url.split('/').at(-1));
      if (!(name in downloads)) return { ok: false, status: 404, async json() { return null; } };
      return { ok: true, status: 200, async json() { return { downloads: downloads[name] }; } };
    }
    const name = decodeURIComponent(url.split('/').at(-1));
    if (!(name in packages)) return { ok: false, status: 404, async json() { return null; } };
    return { ok: true, status: 200, async json() { return packages[name]; } };
  };
  return { fetchImpl, calls };
}

function doc({ latest = '1.0.0', created = '2020-01-01T00:00:00.000Z', peerDependencies = {}, files = {} } = {}) {
  return {
    'dist-tags': { latest },
    versions: {
      [latest]: { version: latest, peerDependencies, ...(files[latest] || {}) },
      ...files,
    },
    time: { created, [latest]: '2024-01-01T00:00:00.000Z' },
  };
}

test('package guard parses install flags/specs and skips installed packages', async () => {
  const parsed = parseInstallCommand(
    'cd app && npm install -D @scope/pkg@^1.2.0 react@19 zod -E --workspace web',
  );
  assert.equal(parsed.manager, 'npm');
  assert.equal(parsed.saveDev, true);
  assert.equal(parsed.saveExact, true);
  assert.equal(parsed.workspace, 'web');
  assert.deepEqual(parsed.spec.map((entry) => `${entry.name}@${entry.version}`), [
    '@scope/pkg@^1.2.0',
    'react@19',
    'zod@null',
  ]);
  assert.equal(parseInstallCommand('npm run build'), null);

  const { fetchImpl, calls } = registryFetch({}, {});
  const guard = new PackageInstallGuard({
    packageJson: { dependencies: { react: '^19.0.0', lodash: '^4.17.0' } },
    fetchImpl,
    now: () => Date.parse('2026-01-01T00:00:00.000Z'),
  });
  const summary = await guard.auditCommand('npm install react lodash');
  assert.equal(summary.applicable, true);
  assert.equal(summary.decision, 'allow');
  assert.equal(summary.packages.length, 0);
  assert.equal(summary.skipped.length, 2);
  assert.equal(calls.length, 0);
});

test('package guard blocks typosquats, missing packages and brand-new packages, and warns on peers', async () => {
  const packages = {
    'left-pad': doc({ created: '2020-01-01T00:00:00.000Z' }),
    'fresh-pkg': doc({ created: '2026-12-30T00:00:00.000Z' }),
    'peer-pkg': doc({
      created: '2020-01-01T00:00:00.000Z',
      peerDependencies: { react: '^18.0.0' },
    }),
  };
  const downloads = { 'left-pad': 50_000, 'fresh-pkg': 500, 'peer-pkg': 50_000 };
  const { fetchImpl, calls } = registryFetch(packages, downloads);
  const guard = new PackageInstallGuard({
    packageJson: { dependencies: { react: '^19.0.0' } },
    fetchImpl,
    now: () => Date.parse('2026-01-01T00:00:00.000Z'),
  });
  const summary = await guard.auditCommand(
    'npm install -D left-pad reactt fresh-pkg peer-pkg missing-package',
  );
  assert.equal(summary.decision, 'block');
  assert.equal(summary.ok, false);
  assert.ok(summary.blocked.some((entry) => entry.typosquatTarget === 'react'));
  assert.ok(summary.blocked.some((entry) => entry.packageName === 'fresh-pkg'));
  assert.ok(summary.blocked.some((entry) => entry.packageName === 'missing-package'));
  const peer = summary.warnings.find((entry) => entry.packageName === 'peer-pkg');
  assert.ok(peer);
  assert.match(peer.peerWarnings[0], /react@\^18/);
  assert.equal(summary.requiresConfirmation, true);
  assert.ok(summary.confirmations.some((entry) => entry.packageName === 'peer-pkg'));

  const cachedCalls = calls.length;
  await guard.auditCommand('npm install left-pad');
  assert.equal(calls.length, cachedCalls, 'registry and download lookups are session-cached');

  const global = await guard.auditCommand('npm install -g some-package');
  assert.equal(global.decision, 'block');
  assert.match(global.blocked[0].reasons[0], /global/);
});

test('project rules memory deduplicates corrections and stays readable by the breaker', () => {
  const root = tempDir('rules');
  try {
    let tick = 0;
    const memory = new ProjectRulesMemory({
      cwd: root,
      maxRules: 2,
      now: () => new Date(Date.parse('2026-01-01T00:00:00.000Z') + tick++ * 1_000),
    });
    const first = memory.remember({
      title: 'Avoid duplicate IDs',
      rule: 'Generate unique IDs for every repeated field.',
      mistake: 'The same id was reused in a mapped list.',
      source: 'user',
      tags: ['react', 'a11y'],
    });
    assert.equal(first.added, true);
    const second = memory.remember({
      title: 'Avoid duplicate IDs',
      rule: 'Generate unique IDs for every repeated field.',
      source: 'auditor',
      occurrences: 2,
    });
    assert.equal(second.merged, true);
    assert.equal(second.rule.occurrences, 3);
    assert.equal(second.rule.source, 'user');

    memory.remember({
      title: 'Verify API status',
      rule: 'Treat non-2xx responses as failures.',
      source: 'verifier',
    });
    memory.remember({
      title: 'Evicted rule',
      rule: 'A third rule that exceeds the cap.',
      source: 'import',
    });
    assert.equal(memory.rules.length, 2);
    assert.match(memory.prompt({ maxChars: 500 }), /Project rules/);
    const file = fs.readFileSync(memory.path, 'utf8');
    for (const line of file.split(/\r?\n/).filter((entry) => entry.trim() && !entry.startsWith('#'))) {
      assert.match(line, /^-\s+/);
    }
    assert.match(file, /source: user/);
    assert.match(file, /seen: 3/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('pipeline telemetry summarizes cost/cache/QA and exports scrubbed trajectories', () => {
  const root = tempDir('telemetry');
  try {
    const store = new PipelineTelemetryStore({
      cwd: root,
      maxRecords: 10,
      now: () => new Date('2026-01-01T00:00:00.000Z'),
    });
    store.record({
      id: 't1',
      taskId: 'build-hero',
      phase: 'execute',
      model: 'builder',
      durationMs: 1_200,
      inputTokens: 1_000,
      outputTokens: 400,
      costUsd: 0.012,
      cacheHits: 3,
      cacheMisses: 1,
      qaScore: 8.5,
      qaStatus: 'PASSED',
      success: true,
      prompt: 'User email is ada@example.com and key sk-live-1234567890123456',
      completion: 'Done at C:\\Users\\ada\\app',
      messages: [
        { role: 'user', content: 'Contact ada@example.com' },
        { role: 'assistant', content: 'Used sk-live-1234567890123456' },
      ],
    });
    store.record({
      id: 't2',
      taskId: 'qa',
      phase: 'verify',
      costUsd: 0.003,
      cacheHit: true,
      qaScore: 6,
      qaStatus: 'failed',
      success: false,
      error: 'qa failed',
    });
    const summary = store.summary();
    assert.equal(summary.tasks, 2);
    assert.equal(summary.totalCostUsd, 0.015);
    assert.equal(summary.cacheHits, 4);
    assert.equal(summary.cacheMisses, 1);
    assert.equal(summary.cacheHitRate, 0.8);
    assert.equal(summary.averageQaScore, 7.25);
    assert.equal(summary.qaPassRate, 0.5);
    assert.equal(summary.successRate, 0.5);
    assert.equal(fs.readFileSync(store.path, 'utf8').trim().split('\n').length, 2);

    const result = store.exportJSONL('trajectories.jsonl');
    assert.equal(result.records, 2);
    const lines = result.jsonl.trim().split('\n').map((line) => JSON.parse(line));
    assert.equal(lines[0].messages.length, 2);
    assert.match(result.jsonl, /\[email\]/);
    assert.doesNotMatch(result.jsonl, /ada@example\.com/);
    assert.doesNotMatch(result.jsonl, /sk-live-1234567890123456/);
    assert.doesNotMatch(result.jsonl, /C:\\\\Users\\\\ada/);
    assert.equal(lines[0].metadata.phase, 'execute');
    assert.ok(fs.existsSync(path.join(root, 'trajectories.jsonl')));
    assert.equal(scrubTelemetry('a@b.com', { maxText: 50 }), '[email]');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
