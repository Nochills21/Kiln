import fs from 'node:fs';
import path from 'node:path';

/**
 * The one workspace walker.
 *
 * The regex repo map (`agent/repo-map.mjs`) and the AST indexer
 * (`src/core/context/repo-map.mjs`) used to keep separate tree walks with
 * slightly different skip rules. Both now discover files here, so the
 * workspace index and the model-facing repo skeleton see the same tree.
 *
 * Build-time tooling (Node), never imported by the Worker.
 */

export const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '.kiln',
  '.wrangler',
  'dist',
  'build',
  'out',
  'coverage',
  '.freebuff',
  '.next',
  '.nuxt',
  '.cache',
  '.turbo',
  '.vercel',
  '.idea',
  '.vscode',
  'checkpoints',
]);

export const LOCKFILES = new Set([
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lock',
  'bun.lockb',
  'composer.lock',
  'cargo.lock',
  'poetry.lock',
  'gemfile.lock',
  'pipfile.lock',
  'uv.lock',
]);

export function normalizeSlashes(value) {
  return String(value || '').replace(/\\/g, '/');
}

export function trimSlashes(value) {
  return normalizeSlashes(value).replace(/^\/+|\/+$/g, '');
}

function posixRelative(root, absolute) {
  return trimSlashes(normalizeSlashes(path.relative(root, absolute)));
}

/**
 * A deliberately small .gitignore matcher. It supports the forms that matter
 * for source discovery: comments, negation, leading slash, directory-only
 * patterns, `*`, `**` and `?`.
 */
export function parseGitignore(root) {
  const rules = [];
  let text = '';
  try {
    text = fs.readFileSync(path.join(root, '.gitignore'), 'utf8');
  } catch {
    return rules;
  }
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    let negated = false;
    if (line.startsWith('!')) {
      negated = true;
      line = line.slice(1).trim();
    }
    if (!line) continue;
    const directoryOnly = line.endsWith('/');
    line = line.replace(/\/+$/, '');
    const rooted = line.startsWith('/');
    line = line.replace(/^\/+/, '');
    if (!line) continue;
    rules.push({ raw: line, negated, directoryOnly, rooted, hasSlash: line.includes('/') });
  }
  return rules;
}

function globToRegExp(pattern) {
  let out = '';
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    if (char === '*') {
      if (pattern[index + 1] === '*') {
        index += 1;
        if (pattern[index + 1] === '/') {
          index += 1;
          out += '(?:.*/)?';
        } else {
          out += '.*';
        }
      } else {
        out += '[^/]*';
      }
    } else if (char === '?') {
      out += '[^/]';
    } else {
      out += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return out;
}

function gitignoreMatch(rule, relative, directory) {
  if (rule.directoryOnly && !directory) return false;
  const target = normalizeSlashes(relative);
  const body = globToRegExp(rule.raw);
  const prefix = rule.rooted || rule.hasSlash ? '^' : '(?:^|.*/)';
  const suffix = rule.directoryOnly ? '(?:/.*)?$' : '(?:$|/.*$)';
  return new RegExp(`${prefix}${body}${suffix}`).test(target);
}

function isIgnored(relative, directory, rules) {
  let ignored = false;
  for (const rule of rules) {
    if (gitignoreMatch(rule, relative, directory)) ignored = !rule.negated;
  }
  return ignored;
}

function matchesAny(patterns, relative) {
  for (const pattern of patterns) {
    pattern.lastIndex = 0;
    if (pattern.test(relative)) return true;
  }
  return false;
}

/**
 * Walk a project and return POSIX relative paths.
 *
 * `extensions` narrows the result to a Set/list of lowercase extensions; omit
 * it to receive every non-ignored file. Hidden entries, symlinks, build
 * directories, lockfiles and .gitignore rules are handled once here.
 */
export function walkWorkspace(
  root,
  {
    maxFiles = 4_000,
    extensions = null,
    ignore = [],
    useGitignore = true,
    skipLockfiles = true,
  } = {},
) {
  const absoluteRoot = path.resolve(root);
  const allowed = extensions ? new Set(extensions) : null;
  const ignorePatterns = (ignore || []).map((entry) =>
    entry instanceof RegExp ? entry : new RegExp(String(entry)),
  );
  const rules = useGitignore ? parseGitignore(absoluteRoot) : [];
  const files = [];
  const skipped = {
    directories: 0,
    gitignored: 0,
    lockfiles: 0,
    unsupported: 0,
    symlinks: 0,
    errors: [],
  };
  let truncated = false;

  const visit = (directory) => {
    if (files.length >= maxFiles) {
      truncated = true;
      return;
    }
    let entries;
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch (error) {
      skipped.errors.push({ path: posixRelative(absoluteRoot, directory), message: error.message });
      return;
    }
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      if (files.length >= maxFiles) {
        truncated = true;
        return;
      }
      if (entry.name.startsWith('.')) {
        if (entry.isDirectory()) skipped.directories += 1;
        continue;
      }
      const absolute = path.join(directory, entry.name);
      const relative = posixRelative(absoluteRoot, absolute);
      if (entry.isSymbolicLink()) {
        skipped.symlinks += 1;
        continue;
      }
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) {
          skipped.directories += 1;
          continue;
        }
        if (isIgnored(`${relative}/`, true, rules)) {
          skipped.gitignored += 1;
          continue;
        }
        if (matchesAny(ignorePatterns, relative)) {
          skipped.directories += 1;
          continue;
        }
        visit(absolute);
        continue;
      }
      if (!entry.isFile()) continue;
      if (skipLockfiles && LOCKFILES.has(entry.name.toLowerCase())) {
        skipped.lockfiles += 1;
        continue;
      }
      if (isIgnored(relative, false, rules)) {
        skipped.gitignored += 1;
        continue;
      }
      if (matchesAny(ignorePatterns, relative)) continue;
      if (allowed && !allowed.has(path.extname(entry.name).toLowerCase())) {
        skipped.unsupported += 1;
        continue;
      }
      files.push(relative);
    }
  };

  visit(absoluteRoot);
  return { files, skipped, truncated };
}
