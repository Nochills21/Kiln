import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  ModelManagerError,
  assertSafeModelFile,
  assertSafeRelativePath,
  createWorkingCopy,
  downloadResumable,
  fetchModel,
  loadManifest,
  modelStatus,
  resolveModelDirs,
  sha256File,
  validateManifest,
  verifyFile,
} from '../scripts/model-manager.mjs';

const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');

test('pinned manifest is Apache-2.0, pinned to a revision and keeps upstream notices', () => {
  const manifest = loadManifest();
  assert.equal(manifest.base.id, 'Qwen/Qwen3-14B-Base');
  assert.match(manifest.base.revision, /^[0-9a-f]{40}$/);
  assert.equal(manifest.base.license, 'Apache-2.0');
  const weights = manifest.files.filter((f) => f.path.endsWith('.safetensors'));
  assert.ok(weights.length >= 8);
  for (const file of weights) assert.match(file.sha256, /^[0-9a-f]{64}$/);
  const licence = fs.readFileSync('model/LICENSE', 'utf8');
  assert.match(licence, /Apache License/);
  assert.match(licence, /Version 2\.0/);
  const notice = fs.readFileSync('model/NOTICE', 'utf8');
  assert.match(notice, /Qwen3-14B/);
  assert.match(notice, /Apache-2\.0/);
  assert.equal(manifest.base.sourceUrl.includes(manifest.base.revision), true);
});

test('manifest validation rejects unpinned revisions and traversal paths', () => {
  const manifest = structuredClone(loadManifest());
  manifest.base.revision = 'main';
  assert.throws(() => validateManifest(manifest), /40-character commit hash/);
  const traversal = structuredClone(loadManifest());
  traversal.files[0].path = '../escape.json';
  assert.throws(() => validateManifest(traversal), /traversal/);
  assert.throws(() => assertSafeRelativePath('/etc/passwd'), /absolute path/);
  assert.throws(() => assertSafeRelativePath('C:\\models\\x.gguf'), /absolute path/);
});

test('unsafe pickle-style checkpoint formats are refused', () => {
  for (const name of ['model.pt', 'checkpoint.pth', 'pytorch_model.bin', 'x.pkl', 'x.ckpt']) {
    assert.throws(() => assertSafeModelFile(name), (error) => error instanceof ModelManagerError && error.code === 'unsafe_checkpoint_format');
  }
  assert.equal(assertSafeModelFile('model-00001-of-00008.safetensors'), true);
  assert.equal(assertSafeModelFile('Qwen3-14B-Base.Q4_K_M.gguf'), true);
});

test('downloadResumable downloads, verifies and skips an already verified file', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'kiln-model-'));
  const content = 'hello kiln model bytes';
  const dest = path.join(dir, 'file.json');
  const url = 'https://example.invalid/file.json';
  const fetchImpl = async (target) => {
    assert.equal(target, url);
    return new Response(content, { status: 200, headers: { 'content-length': String(content.length) } });
  };
  const first = await downloadResumable({ url, dest, expectedSize: content.length, expectedSha256: sha(content), fetchImpl });
  assert.equal(first.ok, true);
  assert.equal(first.skipped, false);
  assert.equal(await fsp.readFile(dest, 'utf8'), content);
  let called = 0;
  const second = await downloadResumable({
    url,
    dest,
    expectedSize: content.length,
    expectedSha256: sha(content),
    fetchImpl: async () => {
      called += 1;
      throw new Error('must not fetch');
    },
  });
  assert.equal(second.skipped, true);
  assert.equal(called, 0);
  await fsp.rm(dir, { recursive: true, force: true });
});

test('downloadResumable resumes from a partial file with an HTTP range request', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'kiln-model-'));
  const content = '0123456789abcdef';
  const half = 8;
  const dest = path.join(dir, 'resume.bin');
  await fsp.writeFile(`${dest}.part`, content.slice(0, half));
  let sawRange = null;
  const fetchImpl = async (_url, options) => {
    sawRange = options.headers.range;
    return new Response(content.slice(half), {
      status: 206,
      headers: { 'content-length': String(content.length - half) },
    });
  };
  const result = await downloadResumable({
    url: 'https://example.invalid/resume.bin',
    dest,
    expectedSize: content.length,
    expectedSha256: sha(content),
    fetchImpl,
  });
  assert.equal(sawRange, `bytes=${half}-`);
  assert.equal(result.ok, true);
  assert.equal(await fsp.readFile(dest, 'utf8'), content);
  await fsp.rm(dir, { recursive: true, force: true });
});

test('downloadResumable rejects a corrupted file', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'kiln-model-'));
  const dest = path.join(dir, 'bad.bin');
  const fetchImpl = async () => new Response('wrong bytes', { status: 200 });
  await assert.rejects(
    () => downloadResumable({ url: 'https://example.invalid/bad.bin', dest, expectedSize: 11, expectedSha256: sha('right bytes'), fetchImpl }),
    (error) => error.code === 'integrity_failed',
  );
  assert.equal(fs.existsSync(dest), false);
  assert.equal(fs.existsSync(`${dest}.part`), false);
  await fsp.rm(dir, { recursive: true, force: true });
});

test('verifyFile checks size and hash', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'kiln-model-'));
  const file = path.join(dir, 'a.txt');
  await fsp.writeFile(file, 'abc');
  assert.equal((await verifyFile(file, 3, sha('abc'))).ok, true);
  assert.equal((await verifyFile(file, 4, sha('abc'))).ok, false);
  assert.equal((await verifyFile(file, 3, sha('abd'))).ok, false);
  assert.equal(await sha256File(file), sha('abc'));
  await fsp.rm(dir, { recursive: true, force: true });
});

test('working copy is separate and the source stays immutable', async () => {
  const home = await fsp.mkdtemp(path.join(os.tmpdir(), 'kiln-home-'));
  const content = '{"hidden_size": 5120}';
  const manifest = {
    schema: 'kiln.model-manifest.v1',
    kilnModel: 'unit-test-model',
    base: { id: 'unit/test', revision: 'a'.repeat(40), license: 'Apache-2.0' },
    files: [{ path: 'config.json', size: content.length, sha256: sha(content) }],
    inference: { gguf: null },
  };
  const dirs = resolveModelDirs(manifest, { KILN_MODEL_DIR: home });
  await fsp.mkdir(dirs.sourceDir, { recursive: true });
  await fsp.writeFile(path.join(dirs.sourceDir, 'config.json'), content);
  const result = await createWorkingCopy({ manifest, env: { KILN_MODEL_DIR: home } });
  assert.equal(result.created, true);
  assert.notEqual(result.workingDir, dirs.sourceDir);
  assert.equal(await fsp.readFile(path.join(result.workingDir, 'config.json'), 'utf8'), content);
  await fsp.writeFile(path.join(result.workingDir, 'config.json'), 'changed');
  assert.equal(await fsp.readFile(path.join(dirs.sourceDir, 'config.json'), 'utf8'), content);
  const status = await modelStatus({ manifest, env: { KILN_MODEL_DIR: home } });
  assert.equal(status.ready, true);
  assert.equal(status.workingCopy, true);
  await fsp.rm(home, { recursive: true, force: true });
});

test('fetchModel verifies every pinned file from the injected fetch', async () => {
  const home = await fsp.mkdtemp(path.join(os.tmpdir(), 'kiln-home-'));
  const manifest = loadManifest();
  const sizes = { 'config.json': 12, 'tokenizer.json': 20, 'LICENSE': 9 };
  const make = (name) => Buffer.alloc(sizes[name], 'x');
  // Synthetic manifest: same base/revision/licence, tiny files with matching hashes.
  const synthetic = {
    ...manifest,
    files: Object.keys(sizes).map((name) => ({ path: name, size: sizes[name], sha256: sha(make(name).toString()) })),
  };
  const fetchImpl = async (url, options) => {
    const name = decodeURIComponent(url.split('/').pop().split('?')[0]);
    assert.ok(name in sizes, `unexpected url ${url}`);
    assert.equal(options.headers.range, undefined);
    return new Response(make(name), { status: 200 });
  };
  const result = await fetchModel({ manifest: synthetic, env: { KILN_MODEL_DIR: home }, fetchImpl });
  assert.equal(result.downloaded, 3);
  assert.ok(fs.existsSync(path.join(result.sourceDir, '.kiln-source.json')));
  // Second run skips files already verified.
  const again = await fetchModel({ manifest: synthetic, env: { KILN_MODEL_DIR: home }, fetchImpl: async () => { throw new Error('must not fetch'); } });
  assert.equal(again.skipped, 3);
  await fsp.rm(home, { recursive: true, force: true });
});
