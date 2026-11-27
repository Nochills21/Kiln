import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

/**
 * ShadowCheckpointManager
 *
 * Checkpoints a workspace in a private bare repository at
 * `<workspaceRoot>/.kiln/shadow-git`. Every git invocation receives GIT_DIR,
 * GIT_WORK_TREE and a dedicated GIT_INDEX_FILE, so the user's repository,
 * index, refs and stash are never read or written.
 *
 * The worktree is filtered before staging: ignored paths and files larger than
 * `maxFileBytes` never enter the shadow object database. Restore only touches
 * files the shadow repository manages, so untracked user media and uploads are
 * preserved.
 *
 * TypeScript interfaces for this module live in `types.d.ts`; the agent
 * runtime is Node ESM, so the executable implementation is `.mjs`.
 */

const EXCLUDED_DIRS = new Set([
  '.kiln',
  '.git',
  'node_modules',
  '.next',
  '.nuxt',
  'dist',
  'build',
  '.turbo',
  '.cache',
  'coverage',
  '.wrangler',
]);

const EXCLUDED_EXTENSIONS = new Set(['.pem', '.key', '.sqlite', '.db']);
const DEFAULT_MAX_FILE_BYTES = 5 * 1024 * 1024;
const DEFAULT_MAX_DIFF_CHARS = 12_000;
const CHECKPOINT_ID_RE = /^cp_\d+_[a-f0-9]{6,}$/;
const COMMIT_RE = /^[a-f0-9]{7,40}$/;
const GIT_CONFIG = ['-c', 'user.name=Kiln', '-c', 'user.email=kiln@localhost', '-c', 'core.autocrlf=false', '-c', 'core.eol=lf'];

function normalizeRelative(value) {
  return String(value || '').replace(/\\/g, '/').replace(/^\.\/+/, '');
}

function isExcluded(relative) {
  const normalized = normalizeRelative(relative);
  const segments = normalized.split('/').filter(Boolean);
  if (segments.some((segment) => EXCLUDED_DIRS.has(segment))) return true;
  const name = segments.at(-1) || '';
  if (name === '.env' || name.startsWith('.env.')) return true;
  return EXCLUDED_EXTENSIONS.has(path.extname(name).toLowerCase());
}

function isInside(root, relative) {
  const absolute = path.resolve(root, relative);
  return absolute === root || absolute.startsWith(`${root}${path.sep}`);
}

function scanWorkspace(root, maxFileBytes) {
  const eligible = [];
  const oversized = [];
  const walk = (relativeDir) => {
    const absoluteDir = path.join(root, relativeDir);
    let entries;
    try {
      entries = fs.readdirSync(absoluteDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      const relative = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (!isExcluded(relative)) walk(relative);
        continue;
      }
      if (!entry.isFile() || isExcluded(relative)) continue;
      let size = 0;
      try {
        size = fs.statSync(path.join(root, relative)).size;
      } catch {
        continue;
      }
      if (size > maxFileBytes) oversized.push(relative);
      else eligible.push(relative);
    }
  };
  walk('');
  return { eligible, oversized };
}

function emptyDirTree(root) {
  const walk = (relativeDir) => {
    const absolute = relativeDir ? path.join(root, relativeDir) : root;
    let entries;
    try {
      entries = fs.readdirSync(absolute, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      const relative = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
      if (isExcluded(relative)) continue;
      walk(relative);
    }
    if (!relativeDir) return;
    try {
      if (fs.readdirSync(absolute).length === 0) fs.rmdirSync(absolute);
    } catch {
      // A directory that vanished or became busy is harmless to leave behind.
    }
  };
  walk('');
}

function capDiff(diff, maxChars) {
  const text = String(diff || '');
  if (text.length <= maxChars) return { unifiedDiff: text, truncated: false };
  const marker = '\n… [turn diff truncated to fit model context]';
  return {
    unifiedDiff: `${text.slice(0, Math.max(0, maxChars - marker.length)).replace(/\s+$/, '')}${marker}`,
    truncated: true,
  };
}

function numstatDestination(rawPath) {
  const brace = rawPath.match(/^(.*)\{(.*) => (.*)\}(.*)$/);
  if (brace) return `${brace[1]}${brace[3]}${brace[4]}`;
  if (rawPath.includes('=>')) return rawPath.split('=>').at(-1).trim();
  return rawPath;
}

export class ShadowCheckpointManager {
  constructor(options = {}) {
    const {
      workspaceRoot,
      gitDir = null,
      maxFileBytes = DEFAULT_MAX_FILE_BYTES,
      maxDiffChars = DEFAULT_MAX_DIFF_CHARS,
      now = () => Date.now(),
      randomSuffix = () => crypto.randomBytes(3).toString('hex'),
    } = typeof options === 'string' ? { workspaceRoot: options } : options || {};
    if (!workspaceRoot) throw new Error('workspaceRoot is required');
    const root = path.resolve(workspaceRoot);
    if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
      throw new Error(`workspaceRoot is not a directory: ${root}`);
    }
    this.workspaceRoot = root;
    this.gitDir = path.resolve(gitDir || path.join(root, '.kiln', 'shadow-git'));
    this.maxFileBytes = Math.max(1, Number(maxFileBytes) || DEFAULT_MAX_FILE_BYTES);
    this.maxDiffChars = Math.min(60_000, Math.max(500, Number(maxDiffChars) || DEFAULT_MAX_DIFF_CHARS));
    this.now = now;
    this.randomSuffix = randomSuffix;
    this.metadataFile = path.join(this.gitDir, 'kiln-checkpoints.json');
    this.emptyConfigFile = path.join(this.gitDir, 'kiln.gitconfig');
    this.initialized = false;
    this.records = [];
  }

  initialize() {
    if (this.initialized) return this;
    fs.mkdirSync(this.gitDir, { recursive: true });
    if (!fs.existsSync(path.join(this.gitDir, 'HEAD'))) {
      // Git itself rejects GIT_WORK_TREE on `init`; no worktree is touched
      // during initialization, and every later process gets both variables.
      this.runGit(['init', '--bare', '-q'], { workTree: false });
    }
    fs.mkdirSync(path.join(this.gitDir, 'info'), { recursive: true });
    fs.writeFileSync(
      path.join(this.gitDir, 'info', 'exclude'),
      [
        '.kiln/',
        '.git/',
        'node_modules/',
        '.next/',
        '.nuxt/',
        'dist/',
        'build/',
        '.turbo/',
        '.cache/',
        'coverage/',
        '.env',
        '.env.*',
        '*.pem',
        '*.key',
        '*.sqlite',
        '*.db',
        '.wrangler/',
        '',
      ].join('\n'),
    );
    if (!fs.existsSync(this.emptyConfigFile)) fs.writeFileSync(this.emptyConfigFile, '');
    this.records = this.loadRecords();
    this.initialized = true;
    return this;
  }

  loadRecords() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.metadataFile, 'utf8'));
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(
        (entry) =>
          entry &&
          typeof entry === 'object' &&
          typeof entry.id === 'string' &&
          typeof entry.commitSha === 'string' &&
          CHECKPOINT_ID_RE.test(entry.id),
      );
    } catch {
      return [];
    }
  }

  saveRecords() {
    const temp = `${this.metadataFile}.${process.pid}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify(this.records, null, 2)}\n`);
    fs.renameSync(temp, this.metadataFile);
  }

  git(args, options) {
    this.initialize();
    return this.runGit(args, options);
  }

  runGit(args, { input, workTree = true, allowFailure = false, timeoutMs = 30_000 } = {}) {
    const env = {
      ...process.env,
      GIT_DIR: this.gitDir,
      GIT_TERMINAL_PROMPT: '0',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: this.emptyConfigFile,
      GIT_INDEX_FILE: path.join(this.gitDir, 'index'),
    };
    // A caller's object redirection must not leak into the shadow repository.
    delete env.GIT_OBJECT_DIRECTORY;
    delete env.GIT_ALTERNATE_OBJECT_DIRECTORIES;
    delete env.GIT_COMMON_DIR;
    delete env.GIT_NAMESPACE;
    if (workTree) env.GIT_WORK_TREE = this.workspaceRoot;
    else delete env.GIT_WORK_TREE;

    const result = spawnSync('git', [...GIT_CONFIG, ...args], {
      cwd: this.workspaceRoot,
      env,
      encoding: 'utf8',
      input,
      maxBuffer: 32 * 1024 * 1024,
      timeout: timeoutMs,
    });
    if (result.error || result.status !== 0) {
      if (allowFailure) return { ok: false, stdout: result.stdout || '', stderr: result.stderr || '', status: result.status };
      const detail = (result.stderr || result.stdout || result.error?.message || '').trim();
      throw new Error(`git ${args[0]} failed${detail ? `: ${detail}` : ''}`);
    }
    return { ok: true, stdout: result.stdout || '', stderr: result.stderr || '', status: result.status };
  }

  trackedFiles() {
    this.initialize();
    return this.git(['ls-files', '-z']).stdout.split('\0').filter(Boolean);
  }

  treeFiles(commitSha) {
    this.initialize();
    return this.git(['ls-tree', '-r', '--name-only', '-z', commitSha]).stdout.split('\0').filter(Boolean);
  }

  stage() {
    const { eligible, oversized } = scanWorkspace(this.workspaceRoot, this.maxFileBytes);
    const oversizedSet = new Set(oversized);
    const tracked = this.trackedFiles();
    const remove = new Set();
    for (const relative of tracked) {
      if (isExcluded(relative) || oversizedSet.has(relative)) {
        remove.add(relative);
        continue;
      }
      try {
        if (fs.statSync(path.join(this.workspaceRoot, relative)).size > this.maxFileBytes) remove.add(relative);
      } catch {
        // A deleted tracked path is staged as a deletion below.
      }
    }

    if (remove.size) {
      this.git(['update-index', '--force-remove', '-z', '--stdin'], {
        input: `${[...remove].join('\0')}\0`,
      });
    }

    const paths = [...new Set([...tracked, ...eligible])].filter(
      (relative) => !isExcluded(relative) && !oversizedSet.has(relative) && !remove.has(relative),
    );
    // The path list can exceed a Windows command line; NUL pathspec input keeps
    // staging bounded and safe for spaces in names.
    if (paths.length) {
      this.git(['add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], {
        input: `${paths.join('\0')}\0`,
      });
    }
  }

  checkpoint(options = {}, maybeLabel = undefined) {
    this.initialize();
    const input = typeof options === 'string' ? { turnId: options, label: maybeLabel } : options || {};
    const turnId = String(input.turnId || 'turn').slice(0, 200);
    const rawLabel = String(input.label || 'checkpoint').replace(/\s+/g, ' ').trim().slice(0, 120) || 'checkpoint';
    const createdAt = this.now();
    this.stage();
    this.git([
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      `${rawLabel} [${turnId}]`.slice(0, 240),
    ]);
    const commitSha = this.git(['rev-parse', 'HEAD']).stdout.trim();
    const treeSha = this.git(['rev-parse', 'HEAD^{tree}']).stdout.trim();
    const filesChanged = this.git([
      'diff-tree',
      '--root',
      '--no-commit-id',
      '--name-only',
      '-r',
      '-z',
      commitSha,
    ]).stdout.split('\0').filter(Boolean);

    const suffix = String(this.randomSuffix?.() || '').replace(/[^a-f0-9]/g, '').slice(0, 8) || crypto.randomBytes(3).toString('hex');
    let id = `cp_${createdAt}_${suffix}`;
    for (let counter = 1; this.records.some((entry) => entry.id === id); counter += 1) {
      id = `cp_${createdAt}_${suffix}${counter.toString(16).padStart(2, '0')}`;
      if (counter > 4_096) throw new Error('could not allocate a unique checkpoint id');
    }
    const meta = {
      id,
      turnId,
      commitSha,
      treeSha,
      label: rawLabel,
      createdAt,
      filesChangedCount: filesChanged.length,
    };
    this.records.push(meta);
    this.saveRecords();
    return { ...meta };
  }

  createCheckpoint(options = {}, maybeLabel = undefined) {
    return this.checkpoint(options, maybeLabel);
  }

  list() {
    this.initialize();
    return this.records.map((entry) => ({ ...entry }));
  }

  get(id) {
    this.initialize();
    return this.records.find((entry) => entry.id === id) || null;
  }

  resolveBase(id) {
    const record = this.get(id);
    if (record) return { id, commitSha: record.commitSha, turnId: record.turnId };
    if (COMMIT_RE.test(String(id || ''))) return { id, commitSha: String(id), turnId: 'turn' };
    throw new Error(`unknown checkpoint: ${id}`);
  }

  /** Compare a checkpoint with the current worktree (the legacy `diff(id)` shape). */
  diffWorkspace(id) {
    this.initialize();
    const base = this.resolveBase(id);
    this.stage();
    const output = this.git([
      'diff',
      '--name-status',
      '--no-renames',
      '--no-ext-diff',
      base.commitSha,
      '--',
      '.',
    ]).stdout;
    const changes = [];
    for (const line of output.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const [code, ...parts] = line.split('\t');
      if (!code || !parts.length) continue;
      const status = code.startsWith('A')
        ? 'added'
        : code.startsWith('D')
          ? 'deleted'
          : code.startsWith('R')
            ? 'renamed'
            : 'modified';
      changes.push({ path: normalizeRelative(parts.at(-1)), status });
    }
    return changes.sort((left, right) => left.path.localeCompare(right.path));
  }

  diffWorkingTree(id) {
    return this.diffWorkspace(id);
  }

  diffTurn({ turnId = null, baseCheckpointId, maxDiffChars = this.maxDiffChars } = {}) {
    this.initialize();
    if (!baseCheckpointId) throw new Error('baseCheckpointId is required');
    const base = this.resolveBase(baseCheckpointId);
    const head = this.git(['rev-parse', 'HEAD'], { allowFailure: true });
    if (!head.ok || !head.stdout.trim()) {
      return {
        turnId: turnId || base.turnId,
        baseCheckpointId,
        unifiedDiff: '',
        truncated: false,
        changedFiles: [],
      };
    }
    const headSha = head.stdout.trim();
    const nameStatus = this.git([
      'diff',
      '--name-status',
      '-M',
      '--no-ext-diff',
      base.commitSha,
      headSha,
      '--',
      '.',
    ]).stdout;
    const numstat = this.git([
      'diff',
      '--numstat',
      '-M',
      '--no-ext-diff',
      base.commitSha,
      headSha,
      '--',
      '.',
    ]).stdout;
    const stats = new Map();
    for (const line of numstat.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const [insertions, deletions, ...rest] = line.split('\t');
      const target = numstatDestination(rest.join('\t'));
      stats.set(target, {
        insertions: Number(insertions) || 0,
        deletions: Number(deletions) || 0,
      });
    }

    const changedFiles = [];
    for (const line of nameStatus.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const [code, ...parts] = line.split('\t');
      if (!code || !parts.length) continue;
      let file = parts.at(-1) || '';
      let status = 'modified';
      if (code.startsWith('A')) status = 'added';
      else if (code.startsWith('D')) status = 'deleted';
      else if (code.startsWith('R')) status = 'renamed';
      else if (code.startsWith('C')) status = 'added';
      file = normalizeRelative(file);
      const counts = stats.get(file) || stats.get(normalizeRelative(parts[0])) || { insertions: 0, deletions: 0 };
      changedFiles.push({ path: file, status, ...counts });
    }
    changedFiles.sort((left, right) => left.path.localeCompare(right.path));

    const raw = this.git(
      [
        'diff',
        '--no-ext-diff',
        '--unified=3',
        base.commitSha,
        headSha,
        '--',
        '.',
      ],
      { allowFailure: true },
    );
    const capped = raw.ok
      ? capDiff(
          raw.stdout,
          Math.min(60_000, Math.max(500, Number(maxDiffChars) || this.maxDiffChars)),
        )
      : { unifiedDiff: '… [turn diff unavailable: git output exceeded its bound]', truncated: true };
    return {
      turnId: turnId || base.turnId,
      baseCheckpointId,
      unifiedDiff: capped.unifiedDiff,
      truncated: capped.truncated,
      changedFiles,
    };
  }

  diff(options = {}) {
    return this.diffTurn(options);
  }

  getDiff(options = {}) {
    return this.diffTurn(options);
  }

  /**
   * The escalation packet wants the unified diff text, not the full turn
   * metadata. Keep the structured method for callers that need both.
   */
  getTurnDiff(options = {}) {
    return this.diffTurn(options).unifiedDiff;
  }

  restore(id) {
    this.initialize();
    const base = this.resolveBase(id);
    const target = new Set(this.treeFiles(base.commitSha));
    // Include edits made since the latest checkpoint so a rollback also removes
    // newly added managed files. Ignored, secret and oversized files stay out
    // of the index and are therefore preserved.
    this.stage();
    const current = this.trackedFiles();
    for (const relative of current) {
      if (target.has(relative)) continue;
      if (!isInside(this.workspaceRoot, relative)) continue;
      fs.rmSync(path.join(this.workspaceRoot, relative), { force: true });
    }
    if (target.size) this.git(['checkout', '-q', base.commitSha, '--', '.']);
    emptyDirTree(this.workspaceRoot);
    return { id, commitSha: base.commitSha, restored: target.size };
  }

  rollback(id) {
    return this.restore(id);
  }

  dispose() {
    // The manager owns no long-lived process. Kept for hosts that close stores.
  }
}

export function createShadowCheckpointManager(options) {
  return new ShadowCheckpointManager(options);
}
