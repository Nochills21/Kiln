import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { KilnMemory } from '../dist/memory.js';
import { distillRecord } from '../dist/teacherDistiller.js';

const record = {
  id: 'failure-1',
  at: new Date().toISOString(),
  signature: 'runtime:runtime_exception:cannot read properties of null',
  errorHash: 'hash-1',
  libraryVersions: { react: '19.3.1' },
  brief: 'Build a dashboard',
  route: '/dashboard',
  error: {
    type: 'RUNTIME_EXCEPTION',
    message: 'Cannot read properties of null',
    route: '/dashboard',
    url: 'http://127.0.0.1:8787/',
    at: new Date().toISOString(),
  },
  diagnostics: [{ stage: 'runtime', code: 'RUNTIME_EXCEPTION', message: 'Cannot read properties of null' }],
};

function deps(memory, validateOk) {
  return {
    search: async () => [
      { title: 'React docs', url: 'https://react.dev/errors/null', snippet: 'guard nullable state' },
    ],
    fetchDocs: async (url) => ({
      url,
      title: 'React docs',
      markdown: '# React docs\n\nGuard nullable state before reading it.',
      truncated: false,
      bytes: 50,
    }),
    complete: async () => ({
      rootCause: 'The component read a nullable value during the first render.',
      fixPattern: 'Return an empty state until the value is available.',
      patch: 'if (!value) return null;',
      confidence: 0.92,
      libraries: { react: '19.x' },
    }),
    validate: async () =>
      validateOk
        ? { ok: true, evidence: 'applied and verified in sandbox' }
        : { ok: false, reason: 'patch did not pass verification' },
    memory,
  };
}

test('a validated proposal is written to kiln_memory', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiln-teacher-'));
  const memory = new KilnMemory(path.join(dir, 'memory.sqlite'));
  try {
    const outcome = await distillRecord(record, deps(memory, true));
    assert.equal(outcome.verified, true);
    assert.equal(memory.count(), 1);
    const matches = memory.recall({
      signature: record.signature,
      libraryVersions: record.libraryVersions,
    });
    assert.match(matches[0].fixPattern, /empty state/i);
  } finally {
    memory.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an unverified proposal is never written to kiln_memory', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiln-teacher-'));
  const memory = new KilnMemory(path.join(dir, 'memory.sqlite'));
  try {
    const outcome = await distillRecord(record, deps(memory, false));
    assert.equal(outcome.verified, false);
    assert.match(outcome.reason, /did not pass/);
    assert.equal(memory.count(), 0);
  } finally {
    memory.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
