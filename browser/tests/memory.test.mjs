import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { KilnMemory, errorHash, failureSignature, formatMemoryPatterns } from '../dist/memory.js';

function tempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiln-memory-'));
  return { dir, file: path.join(dir, 'memory.sqlite') };
}

test('kiln_memory stores a verified fix and recalls it by exact hash', () => {
  const { dir, file } = tempDb();
  const memory = new KilnMemory(file);
  try {
    const signature = failureSignature([
      { stage: 'runtime', code: 'RUNTIME_EXCEPTION', message: 'Cannot read properties of null' },
    ]);
    const versions = { react: '19.3.1' };
    const fix = memory.remember({
      errorHash: errorHash(signature, versions),
      signature,
      libraryVersions: versions,
      rootCause: 'A nullable query result was read before the loading branch.',
      fixPattern: 'Guard the query result before reading .items.',
      evidence: 'https://docs.example.test/guard',
      libraries: { react: '19.x' },
    });
    assert.equal(memory.count(), 1);
    const matches = memory.recall({ signature, libraryVersions: versions });
    assert.equal(matches[0].id, fix.id);
    assert.equal(matches[0].score, 1);
    assert.match(formatMemoryPatterns(matches), /Verified fixes from kiln_memory/);
  } finally {
    memory.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('kiln_memory falls back to vector similarity for a related signature', () => {
  const { dir, file } = tempDb();
  const memory = new KilnMemory(file);
  try {
    const signature = failureSignature([
      { stage: 'runtime', code: 'RUNTIME_EXCEPTION', message: 'Hydration failed because the server rendered HTML did not match the client' },
    ]);
    memory.remember({
      errorHash: 'different-hash',
      signature,
      libraryVersions: { next: '15.0.0' },
      rootCause: 'A date was rendered during SSR with the server timezone.',
      fixPattern: 'Render the date after mount or use a fixed timezone.',
      evidence: 'https://nextjs.org/docs/hydration',
      libraries: { next: '15.x' },
    });
    const matches = memory.recall({
      signature: 'hydration mismatch server html client timezone',
      libraryVersions: { next: '15.0.0' },
      text: 'server rendered HTML did not match client',
    });
    assert.ok(matches.length >= 1);
    assert.match(matches[0].fixPattern, /timezone/i);
  } finally {
    memory.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
