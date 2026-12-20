#!/usr/bin/env node
/**
 * Kiln model manager: pinned checkpoint download, integrity verification and
 * immutable source / working-copy separation.
 *
 * Weights are large and never live in Git. This module only handles metadata
 * and file bytes: it never deserialises a checkpoint and accepts only safe
 * tensor formats (.safetensors, .gguf) plus plain config/tokenizer files.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const MANIFEST_PATH = path.join(ROOT, 'model', 'manifest.json');

/** Extensions that can embed executable pickled objects. Never load them. */
export const UNSAFE_EXTENSIONS = Object.freeze([
  '.pt', '.pth', '.bin', '.pkl', '.pickle', '.joblib', '.ckpt', '.h5', '.pb', '.msgpack',
]);
/** Formats Kiln's loaders accept. */
export const SAFE_EXTENSIONS = Object.freeze([
  '.safetensors', '.gguf', '.json', '.txt', '.md', '.model', '.tiktoken', '.yaml', '.yml', '.gitattributes',
]);

export class ModelManagerError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export function loadManifest(file = MANIFEST_PATH) {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  validateManifest(raw);
  return raw;
}

export function validateManifest(manifest) {
  if (!manifest || manifest.schema !== 'kiln.model-manifest.v1') {
    throw new ModelManagerError('manifest_invalid', 'manifest schema must be kiln.model-manifest.v1');
  }
  const base = manifest.base || {};
  if (typeof base.id !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(base.id)) {
    throw new ModelManagerError('manifest_invalid', 'base.id must be owner/name');
  }
  if (typeof base.revision !== 'string' || !/^[0-9a-f]{40}$/.test(base.revision)) {
    throw new ModelManagerError('manifest_invalid', 'base.revision must be a 40-character commit hash');
  }
  if (typeof base.license !== 'string' || !base.license.trim()) {
    throw new ModelManagerError('manifest_invalid', 'base.license is required');
  }
  if (!base.licenseFile || !fs.existsSync(path.join(ROOT, 'model', base.licenseFile))) {
    throw new ModelManagerError('manifest_invalid', 'base.licenseFile must exist under model/');
  }
  if (!base.noticeFile || !fs.existsSync(path.join(ROOT, 'model', base.noticeFile))) {
    throw new ModelManagerError('manifest_invalid', 'base.noticeFile must exist under model/');
  }
  if (!Array.isArray(manifest.files) || manifest.files.length === 0) {
    throw new ModelManagerError('manifest_invalid', 'manifest.files must not be empty');
  }
  for (const entry of manifest.files) {
    assertSafeRelativePath(entry.path);
    if (!Number.isInteger(entry.size) || entry.size <= 0) {
      throw new ModelManagerError('manifest_invalid', `bad size for ${entry.path}`);
    }
    if (typeof entry.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(entry.sha256)) {
      throw new ModelManagerError('manifest_invalid', `bad sha256 for ${entry.path}`);
    }
    assertSafeModelFile(entry.path);
  }
  return manifest;
}

/** Reject absolute paths and traversal in manifest paths. */
export function assertSafeRelativePath(value) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ModelManagerError('unsafe_path', 'path must be a non-empty string');
  }
  if (value.includes('\0') || value.startsWith('/') || value.startsWith('\\') || /^[A-Za-z]:/.test(value)) {
    throw new ModelManagerError('unsafe_path', `absolute path is not allowed: ${value}`);
  }
  const normalized = value.replace(/\\/g, '/');
  if (normalized.split('/').some((part) => part === '..' || part === '')) {
    throw new ModelManagerError('unsafe_path', `path traversal is not allowed: ${value}`);
  }
  return normalized;
}

/** Safe checkpoint loading gate: refuse pickle-style formats. */
export function assertSafeModelFile(name) {
  const base = path.basename(String(name));
  if (['.gitattributes', 'LICENSE', 'NOTICE', 'COPYING'].includes(base)) return true;
  const ext = path.extname(base).toLowerCase();
  if (UNSAFE_EXTENSIONS.includes(ext)) {
    throw new ModelManagerError(
      'unsafe_checkpoint_format',
      `Refusing ${ext} file (unsafe pickle-style checkpoint): ${name}`,
    );
  }
  if (!SAFE_EXTENSIONS.includes(ext)) {
    throw new ModelManagerError('unsupported_format', `Unsupported model file type ${ext}: ${name}`);
  }
  return true;
}

export function modelHome(env = process.env) {
  const override = env?.KILN_MODEL_DIR;
  return override ? path.resolve(String(override)) : path.join(os.homedir(), '.kiln', 'models');
}

export function resolveModelDirs(manifest, env = process.env) {
  const home = modelHome(env);
  const [owner, name] = manifest.base.id.split('/');
  const revision = manifest.base.revision.slice(0, 12);
  const gguf = manifest.inference?.gguf || {};
  return {
    home,
    sourceDir: path.join(home, owner, name, revision),
    workingDir: path.join(home, 'working', manifest.kilnModel),
    ggufDir: path.join(home, 'gguf'),
    ggufPath: gguf.file ? path.join(home, 'gguf', gguf.file) : null,
  };
}

export async function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

async function fileSize(filePath) {
  try {
    const stat = await fsp.stat(filePath);
    return stat.isFile() ? stat.size : -1;
  } catch {
    return -1;
  }
}

/**
 * Verify one file against its pinned size and SHA-256.
 * Returns { ok, path, reason? }.
 */
export async function verifyFile(filePath, expectedSize, expectedSha256) {
  const size = await fileSize(filePath);
  if (size < 0) return { ok: false, path: filePath, reason: 'missing' };
  if (Number.isInteger(expectedSize) && size !== expectedSize) {
    return { ok: false, path: filePath, reason: `size mismatch: ${size} != ${expectedSize}` };
  }
  const digest = await sha256File(filePath);
  if (digest !== expectedSha256) {
    return { ok: false, path: filePath, reason: `sha256 mismatch: ${digest} != ${expectedSha256}` };
  }
  return { ok: true, path: filePath };
}

/**
 * Resumable download with size + SHA-256 verification. Bytes land in
 * `<dest>.part` and only become `<dest>` after both checks pass.
 */
export async function downloadResumable({
  url,
  dest,
  expectedSize,
  expectedSha256,
  fetchImpl = fetch,
  log = () => {},
  maxAttempts = 3,
}) {
  if (await fileSize(dest) >= 0) {
    const verified = await verifyFile(dest, expectedSize, expectedSha256);
    if (verified.ok) return { ok: true, path: dest, skipped: true };
    throw new ModelManagerError('integrity_failed', `Existing file failed verification: ${dest} (${verified.reason})`);
  }
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  const part = `${dest}.part`;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const start = Math.max(0, await fileSize(part));
    if (Number.isInteger(expectedSize) && start > expectedSize) {
      await fsp.rm(part, { force: true });
      continue;
    }
    if (Number.isInteger(expectedSize) && start === expectedSize) {
      break;
    }
    const headers = start > 0 ? { range: `bytes=${start}-` } : {};
    let response;
    try {
      response = await fetchImpl(url, { headers, redirect: 'follow' });
    } catch (error) {
      if (attempt === maxAttempts) {
        throw new ModelManagerError('download_failed', `Download failed for ${path.basename(dest)}: ${error?.message || error}`);
      }
      continue;
    }
    if (response.status === 416 && start > 0) break;
    if (!response.ok) {
      if (attempt === maxAttempts) {
        throw new ModelManagerError('download_failed', `HTTP ${response.status} for ${path.basename(dest)}`);
      }
      continue;
    }
    const append = response.status === 206 && start > 0;
    if (!append) await fsp.rm(part, { force: true });
    const total = Number(response.headers?.get?.('content-length') || 0);
    let written = append ? start : 0;
    if (response.body && typeof response.body.getReader === 'function') {
      const handle = await fsp.open(part, append ? 'a' : 'w');
      try {
        const reader = response.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value?.length) continue;
          await handle.write(Buffer.from(value));
          written += value.length;
          if (total > 0) log(`  ${path.basename(dest)} ${written}/${total}`);
        }
      } finally {
        await handle.close();
      }
    } else {
      const buffer = Buffer.from(await response.arrayBuffer());
      await fsp.writeFile(part, buffer);
      written = buffer.length;
    }
    if (Number.isInteger(expectedSize) && written !== expectedSize) {
      if (attempt === maxAttempts) {
        throw new ModelManagerError('size_mismatch', `Downloaded ${written} bytes, expected ${expectedSize}`);
      }
      continue;
    }
    break;
  }

  const verified = await verifyFile(part, expectedSize, expectedSha256);
  if (!verified.ok) {
    await fsp.rm(part, { force: true });
    throw new ModelManagerError('integrity_failed', `Downloaded file failed verification: ${verified.reason}`);
  }
  await fsp.rm(dest, { force: true });
  await fsp.rename(part, dest);
  return { ok: true, path: dest, skipped: false };
}

export function fileUrl(manifest, file) {
  return `https://huggingface.co/${manifest.base.id}/resolve/${manifest.base.revision}/${file.path
    .split('/')
    .map(encodeURIComponent)
    .join('/')}`;
}

export async function fetchModel({
  manifest = loadManifest(),
  env = process.env,
  files = null,
  fetchImpl = fetch,
  log = () => {},
} = {}) {
  const dirs = resolveModelDirs(manifest, env);
  const selected = files ? manifest.files.filter((entry) => files.includes(entry.path)) : manifest.files;
  const results = [];
  for (const entry of selected) {
    const dest = path.join(dirs.sourceDir, assertSafeRelativePath(entry.path));
    const result = await downloadResumable({
      url: fileUrl(manifest, entry),
      dest,
      expectedSize: entry.size,
      expectedSha256: entry.sha256,
      fetchImpl,
      log,
    });
    results.push({ path: entry.path, skipped: Boolean(result.skipped) });
  }
  const marker = path.join(dirs.sourceDir, '.kiln-source.json');
  await fsp.writeFile(
    marker,
    JSON.stringify(
      {
        model: manifest.base.id,
        revision: manifest.base.revision,
        license: manifest.base.license,
        immutable: true,
        verifiedAt: new Date().toISOString(),
        files: manifest.files.length,
      },
      null,
      2,
    ) + '\n',
  );
  return {
    sourceDir: dirs.sourceDir,
    downloaded: results.filter((r) => !r.skipped).length,
    skipped: results.filter((r) => r.skipped).length,
    results,
  };
}

export async function verifyModel({ manifest = loadManifest(), env = process.env, dirs = null } = {}) {
  const resolved = dirs || resolveModelDirs(manifest, env);
  const results = [];
  for (const entry of manifest.files) {
    const target = path.join(resolved.sourceDir, assertSafeRelativePath(entry.path));
    const result = await verifyFile(target, entry.size, entry.sha256);
    results.push({ path: entry.path, ok: result.ok, reason: result.reason || null });
  }
  return { ok: results.every((r) => r.ok), sourceDir: resolved.sourceDir, results };
}

/**
 * Create a separate working copy. The source directory is never modified.
 * Files are copied (never hard-linked) so edits to the working copy cannot
 * write through to the immutable source.
 */
export async function createWorkingCopy({ manifest = loadManifest(), env = process.env, force = false } = {}) {
  const dirs = resolveModelDirs(manifest, env);
  const verified = await verifyModel({ manifest, env, dirs });
  if (!verified.ok) {
    throw new ModelManagerError('source_not_verified', 'Source weights are missing or fail verification; run fetch/verify first.');
  }
  if (fs.existsSync(dirs.workingDir)) {
    if (!force) return { workingDir: dirs.workingDir, created: false };
    await fsp.rm(dirs.workingDir, { recursive: true, force: true });
  }
  await fsp.mkdir(dirs.workingDir, { recursive: true });
  for (const entry of manifest.files) {
    const rel = assertSafeRelativePath(entry.path);
    const from = path.join(dirs.sourceDir, rel);
    const to = path.join(dirs.workingDir, rel);
    await fsp.mkdir(path.dirname(to), { recursive: true });
    await fsp.copyFile(from, to);
  }
  await fsp.writeFile(
    path.join(dirs.workingDir, '.kiln-working.json'),
    JSON.stringify(
      { source: dirs.sourceDir, model: manifest.base.id, revision: manifest.base.revision, createdAt: new Date().toISOString() },
      null,
      2,
    ) + '\n',
  );
  return { workingDir: dirs.workingDir, created: true };
}

export async function fetchGguf({ manifest = loadManifest(), env = process.env, fetchImpl = fetch, log = () => {} } = {}) {
  const gguf = manifest.inference?.gguf;
  if (!gguf?.file) throw new ModelManagerError('no_gguf', 'Manifest has no GGUF entry');
  assertSafeModelFile(gguf.file);
  const dirs = resolveModelDirs(manifest, env);
  const dest = dirs.ggufPath;
  const url = `https://huggingface.co/${gguf.repo}/resolve/${gguf.revision}/${gguf.file}`;
  const result = await downloadResumable({
    url,
    dest,
    expectedSize: gguf.size,
    expectedSha256: gguf.sha256,
    fetchImpl,
    log,
  });
  return { path: dest, skipped: Boolean(result.skipped), quantization: gguf.quantization };
}

export async function modelStatus({ manifest = loadManifest(), env = process.env } = {}) {
  const dirs = resolveModelDirs(manifest, env);
  const present = [];
  const missing = [];
  for (const entry of manifest.files) {
    const target = path.join(dirs.sourceDir, assertSafeRelativePath(entry.path));
    if (await fileSize(target) === entry.size) present.push(entry.path);
    else missing.push(entry.path);
  }
  const gguf = manifest.inference?.gguf;
  const ggufPresent = dirs.ggufPath ? await fileSize(dirs.ggufPath) > 0 : false;
  return {
    model: manifest.base.id,
    revision: manifest.base.revision,
    license: manifest.base.license,
    kilnModel: manifest.kilnModel,
    sourceDir: dirs.sourceDir,
    workingDir: dirs.workingDir,
    ggufPath: dirs.ggufPath,
    sourceFiles: { present: present.length, total: manifest.files.length, missing },
    workingCopy: fs.existsSync(dirs.workingDir),
    gguf: gguf ? { file: gguf.file, quantization: gguf.quantization, present: ggufPresent } : null,
    ready: missing.length === 0,
  };
}

function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        flags[key] = next;
        i += 1;
      } else flags[key] = true;
    } else positional.push(arg);
  }
  return { command: positional[0], flags };
}

async function main() {
  const { command, flags } = parseArgs(process.argv.slice(2));
  const manifest = loadManifest();
  const env = process.env;
  const log = (line) => console.log(line);
  try {
    if (!command || command === 'help') {
      console.log('Usage: node scripts/model-manager.mjs <status|manifest|fetch|verify|working-copy|fetch-gguf|paths>');
      return 0;
    }
    if (command === 'manifest') {
      console.log(JSON.stringify(manifest.base, null, 2));
      return 0;
    }
    if (command === 'paths') {
      console.log(JSON.stringify(resolveModelDirs(manifest, env), null, 2));
      return 0;
    }
    if (command === 'status') {
      console.log(JSON.stringify(await modelStatus({ manifest, env }), null, 2));
      return 0;
    }
    if (command === 'fetch') {
      const files = typeof flags.files === 'string' ? flags.files.split(',') : null;
      const result = await fetchModel({ manifest, env, files, log });
      console.log(`Source weights verified in ${result.sourceDir} (${result.downloaded} downloaded)`);
      return 0;
    }
    if (command === 'verify') {
      const result = await verifyModel({ manifest, env });
      console.log(JSON.stringify(result, null, 2));
      return result.ok ? 0 : 1;
    }
    if (command === 'working-copy') {
      const result = await createWorkingCopy({ manifest, env, force: Boolean(flags.force) });
      console.log(result.created ? `Working copy created: ${result.workingDir}` : `Working copy already exists: ${result.workingDir}`);
      return 0;
    }
    if (command === 'fetch-gguf') {
      const result = await fetchGguf({ manifest, env, log });
      console.log(`GGUF ready: ${result.path} (${result.quantization})`);
      return 0;
    }
    console.error(`Unknown command: ${command}`);
    return 2;
  } catch (error) {
    console.error(`model-manager: ${error.code || 'error'}: ${error.message}`);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => process.exit(code));
}
