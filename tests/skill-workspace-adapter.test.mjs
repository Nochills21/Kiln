import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createWorkspaceCapabilityHandlers } from '../agent/skills/adapters/workspace.mjs';

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'kiln-skill-workspace-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

test('workspace read and list stay scoped to the configured root', async (t) => {
  const root = await fixture(t);
  await fs.mkdir(path.join(root, 'src'));
  await fs.writeFile(path.join(root, 'src', 'main.js'), 'export const answer = 42;');
  const handlers = createWorkspaceCapabilityHandlers({ root });
  const read = await handlers['workspace.read']({ input: { path: 'src/main.js' } });
  assert.equal(read.content, 'export const answer = 42;');
  const listing = await handlers['workspace.read']({ input: { operation: 'list', path: 'src' } });
  assert.deepEqual(listing.entries, [{ name: 'main.js', type: 'file' }]);
});

test('workspace paths reject traversal, absolute paths and backslashes', async (t) => {
  const root = await fixture(t);
  const handlers = createWorkspaceCapabilityHandlers({ root });
  for (const unsafe of ['../outside.txt', '/etc/passwd', 'C:/secret', 'folder\\secret']) {
    await assert.rejects(handlers['workspace.read']({ input: { path: unsafe } }));
  }
});

test('workspace reads reject symlinks and oversized files', async (t) => {
  const root = await fixture(t);
  const outside = path.join(path.dirname(root), 'kiln-outside.txt');
  await fs.writeFile(outside, 'outside');
  t.after(() => fs.rm(outside, { force: true }));
  await fs.symlink(outside, path.join(root, 'linked.txt'));
  await fs.writeFile(path.join(root, 'large.txt'), '0123456789');
  const handlers = createWorkspaceCapabilityHandlers({ root, maxReadBytes: 5 });
  await assert.rejects(handlers['workspace.read']({ input: { path: 'linked.txt' } }), /symbolic links/);
  await assert.rejects(handlers['workspace.read']({ input: { path: 'large.txt' } }), /read limit/);
});

test('workspace write atomically creates and replaces regular files', async (t) => {
  const root = await fixture(t);
  await fs.mkdir(path.join(root, 'src'));
  await fs.writeFile(path.join(root, 'src', 'app.js'), 'old');
  const handlers = createWorkspaceCapabilityHandlers({ root });
  const result = await handlers['workspace.write']({ input: { path: 'src/app.js', content: 'new contents' } });
  assert.equal(result.written, true);
  assert.equal(await fs.readFile(path.join(root, 'src', 'app.js'), 'utf8'), 'new contents');
  await handlers['workspace.write']({ input: { path: 'src/new.js', content: 'created' } });
  assert.equal(await fs.readFile(path.join(root, 'src', 'new.js'), 'utf8'), 'created');
});

test('workspace write rejects symlinks, missing parents and oversized content', async (t) => {
  const root = await fixture(t);
  const outside = path.join(path.dirname(root), 'kiln-write-outside.txt');
  await fs.writeFile(outside, 'safe');
  t.after(() => fs.rm(outside, { force: true }));
  await fs.symlink(outside, path.join(root, 'linked.txt'));
  const handlers = createWorkspaceCapabilityHandlers({ root, maxWriteBytes: 4 });
  await assert.rejects(handlers['workspace.write']({ input: { path: 'linked.txt', content: 'x' } }), /symbolic links|regular files/);
  await assert.rejects(handlers['workspace.write']({ input: { path: 'missing/file.txt', content: 'x' } }));
  await assert.rejects(handlers['workspace.write']({ input: { path: 'new.txt', content: 'too long' } }), /write limit/);
  assert.equal(await fs.readFile(outside, 'utf8'), 'safe');
});

test('workspace handlers honor an already-aborted signal', async (t) => {
  const root = await fixture(t);
  const handlers = createWorkspaceCapabilityHandlers({ root });
  const controller = new AbortController();
  controller.abort(new Error('cancelled'));
  await assert.rejects(handlers['workspace.read']({ input: { path: 'x' }, signal: controller.signal }), /cancelled/);
});
