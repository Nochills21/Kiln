import fs from 'node:fs';
import path from 'node:path';
import { readRepoFile, renderRepoMap, scanRepo } from '../repo-map.mjs';
import { REPO_MAP_EXTENSIONS, RepoMapIndexer } from '../../src/core/context/repo-map.mjs';

/**
 * A grounded view of the workspace.
 *
 * The planner used to receive a flat map and could name any path it liked; the
 * first time reality disagreed was a failed patch after model spend. This index
 * is the runtime's answer: it reads the real tree, resolves symbols, ranks files
 * against the brief, rejects a plan that names missing (or already existing)
 * paths before execution, and gives the verifier an export surface to compare
 * before and after a rewrite.
 *
 * Walking the tree and parsing exports/types/imports live in
 * `agent/repo-map.mjs`; this module adds the query, pre-flight and
 * export-surface semantics on top of those records.
 *
 * Build-time tooling (Node), never imported by the Worker.
 */

const CODE_EXT = new Set(['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx']);
const RESOLVE_EXT = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json', '.css', '.html', '.md', '.sql'];
const ASSET_EXT = /\.(?:css|scss|sass|less|svg|png|jpe?g|gif|webp|avif|ico|woff2?|ttf|eot|mp4|webm|pdf)$/i;

const MAX_FILES = 4_000;
const MAX_BYTES = 256 * 1024;
const MAX_LIST = 20;

function normalizeSlashes(value) {
  return String(value).replace(/\\/g, '/');
}

function unique(values, limit = MAX_LIST) {
  return [...new Set(values.filter(Boolean))].slice(0, limit);
}

function tokensOf(text) {
  return unique(
    String(text || '')
      .toLowerCase()
      .match(/[a-z0-9][a-z0-9'’-]{1,40}/g) || [],
    60,
  );
}

function diagnostic(overrides) {
  return {
    stage: overrides.stage || 'plan',
    file: overrides.file || '',
    line: overrides.line || 1,
    column: overrides.column || 1,
    code: overrides.code || 'PLAN_ISSUE',
    message: String(overrides.message || '').slice(0, 500),
  };
}

/**
 * Build an index for `root`. `files` is the full record list; `search` ranks
 * against a query; `refresh` re-reads only the named paths after an edit.
 */
export function createWorkspaceIndex(
  root,
  { maxFiles = MAX_FILES, maxBytes = MAX_BYTES, ast = true } = {},
) {
  const absoluteRoot = path.resolve(root);
  if (!fs.existsSync(absoluteRoot) || !fs.statSync(absoluteRoot).isDirectory()) {
    throw new Error(`not a directory: ${absoluteRoot}`);
  }
  const byPath = new Map();
  let truncated = false;
  let runtime = null;
  let astIndexer = null;
  let astReady = null;

  // The AST index is optional: when its grammars cannot load, the planner
  // keeps the regex repo map instead of failing the run.
  function ensureAst() {
    if (!ast || astReady) return astReady || Promise.resolve(null);
    astReady = (async () => {
      const indexer = new RepoMapIndexer({ root: absoluteRoot });
      await indexer.initialize();
      astIndexer = indexer;
      return indexer;
    })().catch(() => null);
    return astReady;
  }

  function load() {
    byPath.clear();
    const records = scanRepo(absoluteRoot, { maxFiles, maxBytes });
    truncated = records.length >= maxFiles;
    for (const record of records) byPath.set(record.path, record);
  }

  load();

  const index = {
    root: absoluteRoot,
    get truncated() {
      return truncated;
    },
    get size() {
      return byPath.size;
    },
    get files() {
      return [...byPath.values()];
    },
    get paths() {
      return [...byPath.keys()];
    },

    get runtime() {
      return runtime;
    },

    get astIndexer() {
      return astIndexer;
    },

    /**
     * Planner-facing structural context: one line per export and import under
     * a character budget. The AST indexer parses exactly the paths this
     * workspace walked, so the model prompt and pre-flight share one file
     * snapshot. If the grammars cannot load, the same records render the
     * compact regex map instead of rescanning from the adapter.
     */
    async repoSkeleton({ maxChars = 12_000, maxExports = 12 } = {}) {
      const indexer = await ensureAst();
      if (indexer) {
        try {
          const supported = new Set(REPO_MAP_EXTENSIONS);
          await indexer.indexPaths(
            index.files.filter((record) => supported.has(record.extension)).map((record) => record.path),
          );
          const text = indexer.render({ maxChars, maxExports });
          if (text) return text;
        } catch {
          // Fall through to the regex rendering of the same records.
        }
      }
      const { text } = renderRepoMap(index.files, { maxChars });
      return text || null;
    },

    /**
     * Attach the live preview context the planner/builder may use to bias file
     * focus. It is inspectable state, not a second file scanner.
     */
    attachRuntime({ selection = null, telemetry = null } = {}) {
      runtime = { selection, telemetry };
      return index;
    },

    /** Files likely to own a user-selected element, ranked by the same index. */
    focusFiles({ limit = 6 } = {}) {
      const selection = runtime?.selection;
      if (!selection) return [];
      const query = [
        selection.component,
        selection.name,
        selection.text,
        selection.tag,
        selection.selector,
      ]
        .filter(Boolean)
        .join(' ');
      return query ? index.search(query, { limit }) : [];
    },
    get(pathname) {
      return byPath.get(normalizeSlashes(pathname)) || null;
    },
    refresh(paths) {
      if (!Array.isArray(paths) || !paths.length) {
        load();
        return index;
      }
      for (const relative of paths) {
        const key = normalizeSlashes(relative);
        const absolute = path.join(absoluteRoot, key);
        if (!fs.existsSync(absolute)) {
          byPath.delete(key);
          continue;
        }
        const record = readRepoFile(absoluteRoot, key, { maxBytes });
        if (record) byPath.set(key, record);
      }
      return index;
    },

    /**
     * Rank files for a brief. Path segments, exported names and declared types
     * all count; a query token may match as a prefix so "checkout" finds
     * "CheckoutPage". Files named by the brief always rank first.
     */
    search(query, { limit = 12, named = [] } = {}) {
      const wanted = tokensOf(query);
      const namedSet = new Set(named.map(normalizeSlashes));
      const results = [];
      for (const record of byPath.values()) {
        if (record.omitted) continue;
        const pathTokens = tokensOf(record.path);
        const symbolTokens = tokensOf([...record.exports, ...record.types].join(' '));
        let score = 0;
        const reasons = [];
        if (namedSet.has(record.path)) {
          score += 100;
          reasons.push('named by the brief');
        }
        for (const token of wanted) {
          if (token.length < 3) continue;
          if (pathTokens.some((part) => part === token || part.startsWith(token))) {
            score += 3;
            reasons.push(`path:${token}`);
            continue;
          }
          if (symbolTokens.some((part) => part.startsWith(token))) {
            score += 2;
            reasons.push(`symbol:${token}`);
          }
        }
        if (CODE_EXT.has(record.extension)) score += 0.5;
        if (score > 0) results.push({ path: record.path, score, reasons: unique(reasons, 4) });
      }
      return results.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path)).slice(0, limit);
    },

    /** Raw source for a file in the index, or null when it is binary/missing. */
    read(pathname, { maxChars = 200_000 } = {}) {
      const record = index.get(pathname);
      if (!record || record.omitted) return null;
      try {
        return fs.readFileSync(path.join(absoluteRoot, record.path), 'utf8').slice(0, maxChars);
      } catch {
        return null;
      }
    },

    /** Read a bounded numbered window from one file for a debugger prompt. */
    slice(pathname, { line = 1, context = 12, maxLines = 120 } = {}) {
      const record = index.get(pathname);
      if (!record || record.omitted) return null;
      let source;
      try {
        source = fs.readFileSync(path.join(absoluteRoot, record.path), 'utf8').split('\n');
      } catch {
        return null;
      }
      const from = Math.max(1, line - context);
      const to = Math.min(source.length, Math.max(from + 1, line + context), from + maxLines - 1);
      return {
        file: record.path,
        from,
        to,
        body: source
          .slice(from - 1, to)
          .map((text, offset) => `${from + offset}: ${text}`)
          .join('\n'),
      };
    },

    /** Head slices for files the planner says it will touch. */
    slices(paths = [], { maxChars = 4_000 } = {}) {
      const out = [];
      let used = 0;
      for (const pathname of paths) {
        const record = index.get(pathname);
        if (!record || record.omitted) continue;
        let source;
        try {
          source = fs.readFileSync(path.join(absoluteRoot, record.path), 'utf8');
        } catch {
          continue;
        }
        const body = source.slice(0, Math.min(maxChars, Math.max(0, maxChars - used)));
        if (!body) break;
        out.push({ file: record.path, body, truncated: body.length < source.length });
        used += body.length;
        if (used >= maxChars) break;
      }
      return out;
    },

    /**
     * Reject a blueprint that cannot land. `errors` block execution; `warnings`
     * are recorded but do not. This is the cheapest place to catch a
     * hallucinated path: before any builder tokens are spent.
     */
    preflight(blueprint) {
      const errors = [];
      const warnings = [];
      if (!blueprint || !Array.isArray(blueprint.files)) {
        return {
          ok: false,
          errors: [diagnostic({ code: 'PLAN_NO_FILES', message: 'blueprint has no files' })],
          warnings,
        };
      }
      const planned = new Set(blueprint.files.map((file) => normalizeSlashes(file.path)));
      for (const file of blueprint.files) {
        const record = index.get(file.path);
        if (file.action === 'create' && record) {
          errors.push(
            diagnostic({
              code: 'PLAN_CREATE_EXISTS',
              file: file.path,
              message: `${file.path} already exists; planned action must be modify, not create`,
            }),
          );
        }
        if ((file.action === 'modify' || file.action === 'delete') && !record) {
          errors.push(
            diagnostic({
              code: 'PLAN_FILE_MISSING',
              file: file.path,
              message: `${file.path} does not exist; the plan names a path that is not in the workspace`,
            }),
          );
        }
        if (file.action === 'delete' && record && file.path.startsWith('.')) {
          warnings.push(
            diagnostic({
              code: 'PLAN_DELETE_HIDDEN',
              file: file.path,
              message: `${file.path} is a hidden path; deleting it is unusual`,
            }),
          );
        }
      }
      for (const contract of blueprint.contracts || []) {
        const target = normalizeSlashes(contract.file);
        if (!planned.has(target)) {
          warnings.push(
            diagnostic({
              code: 'PLAN_CONTRACT_UNPLANNED',
              file: contract.file,
              message: `contract targets ${contract.file}, which the plan does not list; it will not be written by this run`,
            }),
          );
        }
        if (blueprint.files.some((file) => normalizeSlashes(file.path) === target && file.action === 'delete')) {
          errors.push(
            diagnostic({
              code: 'PLAN_CONTRACT_DELETED',
              file: contract.file,
              message: `contract targets ${contract.file}, which the plan deletes`,
            }),
          );
        }
      }
      for (const name of blueprint.dependencies?.add || []) {
        if (!/^@?[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9._-]+)?$/i.test(name)) {
          errors.push(
            diagnostic({
              code: 'PLAN_BAD_PACKAGE',
              message: `"${name}" is not a valid package name`,
            }),
          );
        }
      }
      return { ok: errors.length === 0, errors, warnings };
    },

    /** Exported names per file: the regression baseline for a rewrite. */
    exportSurface(paths) {
      const surface = {};
      const wanted = Array.isArray(paths) ? paths.map(normalizeSlashes) : null;
      for (const record of byPath.values()) {
        if (wanted && !wanted.includes(record.path)) continue;
        if (!CODE_EXT.has(record.extension)) continue;
        surface[record.path] = [...record.exports].sort();
      }
      return surface;
    },

    /** Import graph edges, resolved to real files where possible. */
    resolveImport(fromPath, spec) {
      if (typeof spec !== 'string' || !spec.startsWith('.')) return null;
      const baseDir = path.posix.dirname(normalizeSlashes(fromPath));
      const target = path.posix.normalize(path.posix.join(baseDir, spec.split('?')[0]));
      if (byPath.has(target)) return target;
      for (const extension of RESOLVE_EXT) {
        if (byPath.has(`${target}${extension}`)) return `${target}${extension}`;
      }
      for (const extension of RESOLVE_EXT) {
        const nested = `${target}/index${extension}`;
        if (byPath.has(nested)) return nested;
      }
      return null;
    },
  };

  return index;
}

const COVERED_IMPORT_EXT = /\.(?:json|css|scss|sass|less|md|sql)$/i;

/**
 * Broken relative imports in the named files (or all code files when omitted).
 * Asset imports and bare package specifiers are not checked: the verifier
 * cannot resolve either without the bundler's configuration.
 */
export function brokenImports(index, paths) {
  const diagnostics = [];
  const records = paths ? paths.map((pathname) => index.get(pathname)).filter(Boolean) : index.files;
  for (const record of records) {
    if (!CODE_EXT.has(record.extension)) continue;
    for (const entry of record.importLines) {
      if (!entry.spec.startsWith('.')) continue;
      if (ASSET_EXT.test(entry.spec) || COVERED_IMPORT_EXT.test(entry.spec)) continue;
      if (index.resolveImport(record.path, entry.spec)) continue;
      diagnostics.push(
        diagnostic({
          stage: 'verify',
          file: record.path,
          line: entry.line,
          code: 'UNRESOLVED_LOCAL_IMPORT',
          message: `import "${entry.spec}" does not resolve to a file in the workspace`,
        }),
      );
    }
  }
  return diagnostics;
}

/**
 * Relative imports that do not resolve, plus named imports the target module
 * does not export. A `export *` target is skipped (its surface is unknowable
 * lexically), as are assets and bare packages. The compiler remains the
 * authority; this catches the obvious hallucination before a build is spent.
 */
export function importDiagnostics(index, paths) {
  const diagnostics = brokenImports(index, paths);
  const records = paths ? paths.map((pathname) => index.get(pathname)).filter(Boolean) : index.files;
  for (const record of records) {
    if (!CODE_EXT.has(record.extension)) continue;
    for (const entry of record.namedImports) {
      if (!entry.spec.startsWith('.')) continue;
      if (ASSET_EXT.test(entry.spec) || COVERED_IMPORT_EXT.test(entry.spec)) continue;
      const targetPath = index.resolveImport(record.path, entry.spec);
      if (!targetPath) continue; // Resolution failure already reported.
      const target = index.get(targetPath);
      if (!target || target.omitted || target.hasStarExport) continue;
      const known = new Set([...target.exports, ...target.types]);
      if (!known.size) continue;
      const missing = entry.names.filter((name) => !known.has(name));
      if (!missing.length) continue;
      diagnostics.push(
        diagnostic({
          stage: 'verify',
          file: record.path,
          line: entry.line,
          code: 'IMPORT_SYMBOL_MISSING',
          message: `${targetPath} does not export ${missing.join(', ')}; the import names an API that does not exist`,
        }),
      );
    }
  }
  return diagnostics;
}

/** Convenience for callers that only need a ranked, budgeted map. */
export function rankWorkspace(index, perception, { limit = 12 } = {}) {
  if (!perception) return [];
  const selection = perception.selection;
  const query = [
    perception.brief,
    ...(perception.keywords || []),
    selection?.component,
    selection?.name,
    selection?.text,
    selection?.selector,
  ]
    .filter(Boolean)
    .join(' ');
  return index.search(query, { limit, named: perception.signals?.files || [] });
}
