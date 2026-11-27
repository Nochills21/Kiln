import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { ShadowCheckpointManager } from '../src/core/verification/shadow-checkpoint.mjs';

/**
 * One checkpoint API for the agent loop and the `snapshots` CLI command.
 *
 *   const store = createSnapshots(root);
 *   const before = store.checkpoint({ turnId, label: 'before execute' });
 *   store.diffTurn({ baseCheckpointId: before.id });
 *   store.restore(before.id);
 *
 * The git backend is the existing ShadowCheckpointManager: a private bare
 * repository with filtered staging and bounded diffs. Machines without git use
 * the content-addressed (sha256) store below. The old `commit/list/diff/restore`
 * methods remain available for callers and the CLI.
 */

const IGNORED = new Set(['node_modules', '.git', '.kiln', '.wrangler']);
const DEFAULT_DIR = path.join('.kiln', 'snapshots');
const ID_RE = /^[a-f0-9]{8,40}$/;

export function gitAvailable() {
  const run = spawnSync('git', ['--version'], { encoding: 'utf8' });
  return run.status === 0;
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function normalizeRelative(value) {
  return String(value || '').replace(/\\/g, '/');
}

function walkFiles(root) {
  const base = path.resolve(root);
  const files = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const absolute = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!IGNORED.has(entry.name)) walk(absolute);
        continue;
      }
      if (entry.isFile()) files.push(normalizeRelative(path.relative(base, absolute)));
    }
  };
  walk(base);
  return files;
}

function pruneEmptyDirs(root) {
  const base = path.resolve(root);
  const walk = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory() && !IGNORED.has(entry.name)) walk(path.join(dir, entry.name));
    }
    if (dir === base) return;
    try {
      if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
    } catch {
      // Directory vanished or is busy; leaving it is harmless.
    }
  };
  walk(base);
}

function sortChanges(changes) {
  return changes.sort((a, b) => a.path.localeCompare(b.path));
}

function casBackend(root, store) {
  const objects = path.join(store, 'objects');
  const trees = path.join(store, 'trees');
  const indexFile = path.join(store, 'index.jsonl');
  fs.mkdirSync(objects, { recursive: true });
  fs.mkdirSync(trees, { recursive: true });

  const manifestPath = (id) => {
    if (!ID_RE.test(id)) throw new Error(`invalid checkpoint id: ${id}`);
    const file = path.join(trees, `${id}.json`);
    if (!fs.existsSync(file)) throw new Error(`unknown checkpoint: ${id}`);
    return file;
  };

  const readManifest = (id) => JSON.parse(fs.readFileSync(manifestPath(id), 'utf8'));

  const diff = (id) => {
    const manifest = readManifest(id);
    const current = new Map(
      walkFiles(root).map((relative) => [relative, sha256(fs.readFileSync(path.join(root, relative)))]),
    );
    const changes = [];
    for (const [relative, hash] of Object.entries(manifest.files)) {
      if (!current.has(relative)) changes.push({ path: relative, status: 'deleted' });
      else if (current.get(relative) !== hash) changes.push({ path: relative, status: 'modified' });
    }
    for (const relative of current.keys()) {
      if (!(relative in manifest.files)) changes.push({ path: relative, status: 'added' });
    }
    return sortChanges(changes);
  };

  const list = () => {
    if (!fs.existsSync(indexFile)) return [];
    return fs
      .readFileSync(indexFile, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const entry = JSON.parse(line);
        return {
          ...entry,
          commitSha: entry.id,
          treeSha: entry.id,
          createdAt: Date.parse(entry.at),
          filesChangedCount: entry.files,
        };
      });
  };

  const commit = (label = 'checkpoint') => {
    const files = {};
    for (const relative of walkFiles(root)) {
      const bytes = fs.readFileSync(path.join(root, relative));
      const hash = sha256(bytes);
      const object = path.join(objects, hash);
      if (!fs.existsSync(object)) fs.writeFileSync(object, bytes);
      files[relative] = hash;
    }
    const treeHash = sha256(
      Object.keys(files)
        .sort()
        .map((relative) => `${relative}:${files[relative]}`)
        .join('\n'),
    ).slice(0, 16);
    const at = new Date().toISOString();
    const message = String(label).replace(/\s+/g, ' ').trim().slice(0, 120) || 'checkpoint';
    const manifest = { id: treeHash, label: message, at, backend: 'cas', files };
    fs.writeFileSync(path.join(trees, `${treeHash}.json`), JSON.stringify(manifest));
    fs.appendFileSync(
      indexFile,
      `${JSON.stringify({ id: treeHash, label: message, at, backend: 'cas', files: Object.keys(files).length })}\n`,
    );
    return { id: treeHash, label: message, backend: 'cas', at, files: Object.keys(files).length };
  };

  const api = {
    backend: 'cas',
    root,
    store,
    initialize() {
      return api;
    },
    commit,
    checkpoint(options = {}, maybeLabel = undefined) {
      const input = typeof options === 'string' ? { turnId: options, label: maybeLabel } : options || {};
      const label = String(input.label || 'checkpoint').slice(0, 120) || 'checkpoint';
      const meta = commit(label);
      return {
        ...meta,
        turnId: String(input.turnId || 'turn').slice(0, 200),
        commitSha: meta.id,
        treeSha: meta.id,
        createdAt: Date.parse(meta.at),
        filesChangedCount: meta.files,
      };
    },
    createCheckpoint(options = {}, maybeLabel = undefined) {
      return this.checkpoint(options, maybeLabel);
    },
    list,
    get(id) {
      return list().find((entry) => entry.id === id) || null;
    },
    diff,
    diffTurn({ turnId = null, baseCheckpointId } = {}) {
      if (!baseCheckpointId) throw new Error('baseCheckpointId is required');
      return {
        turnId: turnId || 'turn',
        baseCheckpointId,
        unifiedDiff: '',
        truncated: false,
        changedFiles: diff(baseCheckpointId).map((change) => ({
          ...change,
          insertions: 0,
          deletions: 0,
        })),
      };
    },
    getDiff(options = {}) {
      return this.diffTurn(options);
    },
    getTurnDiff(options = {}) {
      return this.diffTurn(options).unifiedDiff;
    },
    restore(id) {
      const manifest = readManifest(id);
      for (const relative of walkFiles(root)) {
        if (!(relative in manifest.files)) fs.rmSync(path.join(root, relative), { force: true });
      }
      for (const [relative, hash] of Object.entries(manifest.files)) {
        const object = path.join(objects, hash);
        if (!fs.existsSync(object)) throw new Error(`missing object ${hash} for ${relative}`);
        const bytes = fs.readFileSync(object);
        if (sha256(bytes) !== hash) throw new Error(`corrupt object ${hash} for ${relative}`);
        const absolute = path.join(root, relative);
        fs.mkdirSync(path.dirname(absolute), { recursive: true });
        fs.writeFileSync(absolute, bytes);
      }
      pruneEmptyDirs(root);
      return { id, backend: 'cas', restored: Object.keys(manifest.files).length };
    },
    rollback(id) {
      return this.restore(id);
    },
    trackedFiles() {
      return walkFiles(root);
    },
    dispose() {},
  };
  return api;
}

/** Create a checkpoint store for `root`. `backend`: 'auto' | 'git' | 'shadow-git' | 'cas'. */
export function createSnapshots(
  root,
  { dir = DEFAULT_DIR, backend = 'auto', gitDir = null, maxFileBytes, maxDiffChars } = {},
) {
  const absoluteRoot = path.resolve(root);
  if (!fs.existsSync(absoluteRoot) || !fs.statSync(absoluteRoot).isDirectory()) {
    throw new Error(`not a directory: ${absoluteRoot}`);
  }
  if (!['auto', 'git', 'shadow-git', 'cas'].includes(backend)) {
    throw new Error(`unknown backend: ${backend}`);
  }

  const store = path.resolve(absoluteRoot, dir);
  const useGit = backend === 'git' || backend === 'shadow-git' || (backend === 'auto' && gitAvailable());
  if (!useGit) return casBackend(absoluteRoot, store);

  const manager = new ShadowCheckpointManager({
    workspaceRoot: absoluteRoot,
    gitDir: gitDir || path.join(store, 'git'),
    ...(maxFileBytes === undefined ? {} : { maxFileBytes }),
    ...(maxDiffChars === undefined ? {} : { maxDiffChars }),
  });
  manager.initialize();
  const api = {
    backend: 'git',
    implementation: 'shadow-git',
    root: absoluteRoot,
    store,
    initialize() {
      manager.initialize();
      return api;
    },
    commit(label = 'checkpoint') {
      return { ...manager.checkpoint({ label }), backend: 'git' };
    },
    checkpoint(options = {}, maybeLabel = undefined) {
      return { ...manager.checkpoint(options, maybeLabel), backend: 'git' };
    },
    createCheckpoint(options = {}, maybeLabel = undefined) {
      return api.checkpoint(options, maybeLabel);
    },
    list() {
      return manager.list().map((entry) => ({ ...entry, backend: 'git' }));
    },
    get(id) {
      return manager.get(id);
    },
    diff(id) {
      return manager.diffWorkspace(id);
    },
    diffTurn(options = {}) {
      return manager.diffTurn(options);
    },
    getDiff(options = {}) {
      return manager.diffTurn(options);
    },
    getTurnDiff(options = {}) {
      return manager.getTurnDiff(options);
    },
    restore(id) {
      return { ...manager.restore(id), backend: 'git' };
    },
    rollback(id) {
      return api.restore(id);
    },
    trackedFiles() {
      return manager.trackedFiles();
    },
    dispose() {
      manager.dispose();
    },
  };
  return api;
}

export const createCheckpoints = createSnapshots;

export { ShadowCheckpointManager };
export default createSnapshots;
