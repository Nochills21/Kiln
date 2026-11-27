import fs from 'node:fs';
import path from 'node:path';
import { walkWorkspace } from '../src/core/context/workspace-walk.mjs';

/**
 * Dependency-aware repo map: a compact index of every file's exports, type
 * declarations and imports, rendered to a character budget so a planner gets
 * structure without the whole tree.
 *
 * File discovery is shared with the AST indexer through
 * `src/core/context/workspace-walk.mjs`, so the workspace index and the model
 * skeleton cannot disagree about which files exist. This module owns the
 * regex fallback parser and the cheap rendered map; the cognitive runtime's
 * workspace index (`agent/brain/workspace.mjs`) reads these records instead of
 * keeping a second copy of the same regexes.
 *
 * This is build-time tooling (Node), not part of the Worker bundle.
 */

const TEXT_EXT = new Set([
  '.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.json', '.css', '.html', '.md', '.sql',
  '.yaml', '.yml', '.toml', '.py', '.go', '.rs', '.rb', '.java', '.sh',
]);

const MAX_FILE_BYTES = 256 * 1024;
const MAX_FILES = 400;
const LIST_LIMIT = 6;
const PARSE_LIMIT = 20;

const EXPORT_RE =
  /export\s+(?:default\s+)?(?:async\s+)?(?:function\*?|class|const|let|var)\s+([A-Za-z_$][\w$]*)/g;
const EXPORT_LIST_RE = /export\s+(?:type\s+)?\{([^}]*)\}/g;
// Used with `.test`, so no `g` flag: a global regex remembers `lastIndex`.
const EXPORT_DEFAULT_RE = /export\s+default\b/;
const TYPE_RE = /(?:export\s+)?(?:interface|type|enum)\s+([A-Za-z_$][\w$]*)/g;
const IMPORT_RE =
  /(?:import[^'"]*?from\s*|import\s*\(\s*|require\s*\(\s*|import\s+)['"]([^'"]+)['"]/g;
// Named-specifier imports, captured separately so a hallucinated API name can
// be checked against the target module's real exports.
const IMPORT_CLAUSE_RE = /import\s+(?!\()([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/g;
const STAR_EXPORT_RE = /export\s*\*\s*(?:as\s+\w+\s*)?from\s*['"]/;

/** Coarse layer used to order work: contracts before UI, UI before pages. */
export function classify(file) {
  const normalized = file.replace(/\\/g, '/');
  if (/(^|\/)(types?|schemas?)(\/|\.)/.test(normalized) || /\.d\.ts$/.test(normalized)) return 'types';
  if (/(^|\/)(hooks|store|state|server|api|services?)\//.test(normalized) || /(^|\/)db\.[jt]s$/.test(normalized)) {
    return 'logic';
  }
  if (/(^|\/)(components?|ui)\//.test(normalized)) return 'ui';
  if (
    /(^|\/)(pages?|routes?|app|views)\//.test(normalized) ||
    /(page|route|layout)\.[jt]sx?$/.test(normalized)
  ) {
    return 'page';
  }
  return 'module';
}

function normalizeSlashes(value) {
  return String(value).replace(/\\/g, '/');
}

function unique(values, limit = PARSE_LIMIT) {
  return [...new Set(values.filter(Boolean))].slice(0, limit);
}

function lineAt(source, index) {
  let line = 1;
  for (let cursor = 0; cursor < index; cursor += 1) if (source.charCodeAt(cursor) === 10) line += 1;
  return line;
}

/** Extract `import { a, type B as C }` names; default/namespace imports are
 * intentionally ignored because their export shape differs. */
function namedSpecifiers(clause) {
  const braces = String(clause || '').match(/\{([\s\S]*)\}/);
  if (!braces) return [];
  const names = [];
  for (const part of braces[1].split(',')) {
    const cleaned = part.trim().replace(/^type\s+/, '');
    if (!cleaned) continue;
    const name = cleaned.split(/\s+as\s+/)[0].trim();
    if (/^[A-Za-z_$][\w$]*$/.test(name)) names.push(name);
  }
  return unique(names);
}

/** Parse a JavaScript/TypeScript module's export and import surface. */
export function parseModuleSource(source) {
  return {
    lineCount: source.split('\n').length,
    exports: unique([
      ...[...source.matchAll(EXPORT_RE)].map((match) => match[1]),
      ...[...source.matchAll(EXPORT_LIST_RE)].flatMap((match) =>
        match[1].split(',').map((part) => part.trim().split(/\s+as\s+/).pop()),
      ),
      ...(EXPORT_DEFAULT_RE.test(source) ? ['default'] : []),
    ]),
    types: unique([...source.matchAll(TYPE_RE)].map((match) => match[1])),
    importLines: [...source.matchAll(IMPORT_RE)].map((match) => ({
      spec: match[1],
      line: lineAt(source, match.index),
    })),
    namedImports: [...source.matchAll(IMPORT_CLAUSE_RE)].flatMap((match) => {
      const names = namedSpecifiers(match[1]);
      return names.length ? [{ spec: match[2], line: lineAt(source, match.index), names }] : [];
    }),
    hasStarExport: STAR_EXPORT_RE.test(source),
  };
}

/**
 * Read one project file into a record. The universal record shape is the
 * superset both the repo map and the workspace index need; `omitted` marks a
 * binary or oversized file that carries no parsed surface.
 */
export function readRepoFile(root, relative, { maxBytes = MAX_FILE_BYTES } = {}) {
  const normalized = normalizeSlashes(relative);
  const absolute = path.join(root, normalized);
  const extension = path.extname(normalized).toLowerCase();
  const record = {
    path: normalized,
    bytes: 0,
    layer: classify(normalized),
    extension,
    lineCount: 0,
    exports: [],
    types: [],
    imports: [],
    importLines: [],
    namedImports: [],
    hasStarExport: false,
    omitted: false,
  };
  let stat;
  try {
    stat = fs.statSync(absolute);
  } catch {
    return null;
  }
  record.bytes = stat.size;
  if (!TEXT_EXT.has(extension) || stat.size > maxBytes) {
    record.omitted = true;
    return record;
  }
  let source;
  try {
    source = fs.readFileSync(absolute, 'utf8');
  } catch {
    record.omitted = true;
    return record;
  }
  const parsed = parseModuleSource(source);
  record.lineCount = parsed.lineCount;
  record.exports = parsed.exports;
  record.types = parsed.types;
  record.importLines = parsed.importLines;
  record.imports = unique(parsed.importLines.map((entry) => entry.spec));
  record.namedImports = parsed.namedImports;
  record.hasStarExport = parsed.hasStarExport;
  return record;
}

/**
 * Walk a project and return one record per text file. Discovery, skip rules
 * and .gitignore handling come from the shared workspace walker.
 */
export function scanRepo(
  root,
  { maxFiles = MAX_FILES, maxBytes = MAX_FILE_BYTES, ignore = [], useGitignore = true } = {},
) {
  const absoluteRoot = path.resolve(root);
  const { files: paths } = walkWorkspace(absoluteRoot, {
    maxFiles,
    extensions: TEXT_EXT,
    ignore,
    useGitignore,
  });

  const files = [];
  for (const relative of paths) {
    const record = readRepoFile(absoluteRoot, relative, { maxBytes });
    if (record) files.push(record);
  }
  return files;
}

const LAYER_ORDER = ['types', 'logic', 'ui', 'page', 'module'];
const LAYER_TITLE = {
  types: 'contracts',
  logic: 'state & server',
  ui: 'components',
  page: 'pages',
  module: 'modules',
};

function kilobytes(bytes) {
  return `${(bytes / 1024).toFixed(1)}k`;
}

function describe(file) {
  const parts = [`- ${file.path} ${kilobytes(file.bytes)}`];
  if (file.exports.length) parts.push(`exports: ${file.exports.slice(0, LIST_LIMIT).join(', ')}`);
  if (file.types.length) parts.push(`types: ${file.types.slice(0, LIST_LIMIT).join(', ')}`);
  if (file.imports.length) parts.push(`imports: ${file.imports.slice(0, LIST_LIMIT).join(', ')}`);
  return parts.join(' | ');
}

/**
 * Render the map under a hard character budget. Files are ordered by layer so
 * the contracts a builder must follow survive truncation first.
 */
export function renderRepoMap(files, { maxChars = 12000 } = {}) {
  const ordered = [...files].sort((a, b) => {
    const byLayer = LAYER_ORDER.indexOf(a.layer) - LAYER_ORDER.indexOf(b.layer);
    return byLayer !== 0 ? byLayer : a.path.localeCompare(b.path);
  });

  const lines = [`repo: ${files.length} files · budget ${maxChars} chars`];
  let used = lines[0].length;
  let shown = 0;
  let omitted = 0;

  for (const layer of LAYER_ORDER) {
    const group = ordered.filter((file) => file.layer === layer);
    if (!group.length) continue;
    const heading = `\n## ${LAYER_TITLE[layer]}`;
    if (used + heading.length > maxChars) {
      omitted += group.length;
      continue;
    }
    lines.push(heading);
    used += heading.length;
    for (const file of group) {
      const line = describe(file);
      if (used + line.length + 1 > maxChars) {
        omitted += 1;
        continue;
      }
      lines.push(line);
      used += line.length + 1;
      shown += 1;
    }
  }

  if (omitted) lines.push(`\n(${omitted} more files omitted for budget)`);
  return { text: lines.join('\n'), shown, omitted, used };
}

/** Convenience: scan and render in one call. */
export function buildRepoMap(root, options = {}) {
  const files = scanRepo(root, options);
  return { files, ...renderRepoMap(files, options) };
}

/**
 * Narrow the map to the files an execution step touches plus their direct
 * neighbours in the import graph, so a builder prompt stays small.
 */
export function relevantFiles(files, paths) {
  const wanted = new Set(paths);
  const byPath = new Map(files.map((file) => [file.path, file]));
  for (const target of paths) {
    const stem = target.replace(/\.[^.]+$/, '');
    for (const file of files) {
      const base = path.posix.dirname(file.path);
      const importsTarget = file.imports.some(
        (spec) =>
          spec.startsWith('.') && path.posix.normalize(path.posix.join(base, spec)) === stem,
      );
      if (importsTarget) wanted.add(file.path);
    }
  }
  return [...wanted].map((file) => byPath.get(file)).filter(Boolean);
}
