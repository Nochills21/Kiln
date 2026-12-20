import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';

function isInside(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function checkAbort(signal) {
  if (signal?.aborted) throw signal.reason || new Error('workspace operation aborted');
}

function validateRelativePath(value) {
  if (typeof value !== 'string' || value.length > 2_048 || value.includes('\0') || value.includes('\\')) {
    throw new TypeError('path must be a short, relative POSIX path');
  }
  if (path.posix.isAbsolute(value) || /^[a-zA-Z]:/.test(value)) throw new Error('absolute paths are not allowed');
  const segments = value.split('/');
  if (segments.some((part) => part === '..' || part === '.' || part === '')) {
    if (value !== '') throw new Error('path traversal and empty path segments are not allowed');
  }
  return segments.filter(Boolean);
}

/**
 * Create narrowly scoped workspace handlers for the SkillForge capability broker.
 *
 * The returned functions are NOT registered automatically. Trusted host code
 * must explicitly register them with createSkillCapabilityBroker and retain
 * control of grants and per-call authorization.
 */
export function createWorkspaceCapabilityHandlers({
  root = process.cwd(),
  maxReadBytes = 1_000_000,
  maxWriteBytes = 256_000,
  maxListEntries = 500,
} = {}) {
  if (!Number.isInteger(maxReadBytes) || maxReadBytes < 1) throw new TypeError('maxReadBytes must be positive');
  if (!Number.isInteger(maxWriteBytes) || maxWriteBytes < 1) throw new TypeError('maxWriteBytes must be positive');
  if (!Number.isInteger(maxListEntries) || maxListEntries < 1) throw new TypeError('maxListEntries must be positive');

  let rootRealPath;
  const ready = fs.realpath(path.resolve(root)).then(async (resolved) => {
    const stat = await fs.stat(resolved);
    if (!stat.isDirectory()) throw new Error('workspace root must be a directory');
    rootRealPath = resolved;
  });

  async function resolveSafe(relativePath, { allowMissingLeaf = false } = {}) {
    await ready;
    const segments = validateRelativePath(relativePath);
    let current = rootRealPath;
    for (let index = 0; index < segments.length; index += 1) {
      current = path.join(current, segments[index]);
      if (!isInside(rootRealPath, current)) throw new Error('workspace path escapes the configured root');
      try {
        const stat = await fs.lstat(current);
        if (stat.isSymbolicLink()) throw new Error('symbolic links are not allowed in workspace capability paths');
        if (index < segments.length - 1 && !stat.isDirectory()) throw new Error('parent path component is not a directory');
      } catch (error) {
        if (allowMissingLeaf && index === segments.length - 1 && error?.code === 'ENOENT') return current;
        throw error;
      }
    }
    return current;
  }

  async function read({ input, signal }) {
    checkAbort(signal);
    if (!input || typeof input.path !== 'string') throw new TypeError('workspace.read requires input.path');
    const target = await resolveSafe(input.path);
    const handle = await fs.open(target, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0));
    try {
      checkAbort(signal);
      const stat = await handle.stat();
      if (!stat.isFile()) throw new Error('workspace.read only supports regular files');
      if (stat.size > maxReadBytes) throw new RangeError(`file exceeds the ${maxReadBytes}-byte read limit`);
      const content = await handle.readFile({ encoding: 'utf8' });
      checkAbort(signal);
      return { path: input.path, content, bytes: Buffer.byteLength(content) };
    } finally {
      await handle.close();
    }
  }

  async function list({ input = {}, signal }) {
    checkAbort(signal);
    const relative = input.path ?? '';
    const target = await resolveSafe(relative);
    const stat = await fs.stat(target);
    if (!stat.isDirectory()) throw new Error('workspace.read list operation requires a directory');
    const entries = await fs.readdir(target, { withFileTypes: true });
    const result = [];
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      checkAbort(signal);
      if (result.length >= maxListEntries) break;
      if (entry.isSymbolicLink()) continue;
      if (!entry.isFile() && !entry.isDirectory()) continue;
      result.push({ name: entry.name, type: entry.isDirectory() ? 'directory' : 'file' });
    }
    return { path: relative, entries: result, truncated: entries.length > result.length };
  }

  async function write({ input, signal }) {
    checkAbort(signal);
    if (!input || typeof input.path !== 'string' || typeof input.content !== 'string') {
      throw new TypeError('workspace.write requires string input.path and input.content');
    }
    const bytes = Buffer.byteLength(input.content, 'utf8');
    if (bytes > maxWriteBytes) throw new RangeError(`content exceeds the ${maxWriteBytes}-byte write limit`);
    const segments = validateRelativePath(input.path);
    if (!segments.length) throw new Error('workspace.write cannot replace the workspace root');
    const leaf = segments.pop();
    const parentRelative = segments.join('/');
    const parent = await resolveSafe(parentRelative);
    const parentStat = await fs.stat(parent);
    if (!parentStat.isDirectory()) throw new Error('workspace.write parent must be a directory');
    const target = path.join(parent, leaf);
    if (!isInside(rootRealPath, target)) throw new Error('workspace path escapes the configured root');
    try {
      const existing = await fs.lstat(target);
      if (existing.isSymbolicLink() || !existing.isFile()) throw new Error('workspace.write only replaces regular files');
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }

    const temporary = path.join(parent, `.kiln-write-${randomUUID()}.tmp`);
    let handle;
    try {
      checkAbort(signal);
      handle = await fs.open(temporary, fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY | (fsConstants.O_NOFOLLOW || 0), 0o600);
      await handle.writeFile(input.content, 'utf8');
      await handle.sync();
      await handle.close();
      handle = null;
      checkAbort(signal);
      await fs.rename(temporary, target);
      return { path: input.path, bytes, written: true };
    } finally {
      if (handle) await handle.close().catch(() => {});
      await fs.unlink(temporary).catch(() => {});
    }
  }

  return Object.freeze({
    'workspace.read': async (context) => {
      const operation = context?.input?.operation || 'read';
      if (operation === 'read') return read(context);
      if (operation === 'list') return list(context);
      throw new Error('workspace.read operation must be read or list');
    },
    'workspace.write': write,
  });
}
