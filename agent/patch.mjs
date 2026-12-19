import fs from 'node:fs';
import path from 'node:path';

/**
 * Action stream + surgical patching.
 *
 * The builder emits
 *   <file_write path="src/types.ts">complete file</file_write>
 *   <file_patch path="src/App.tsx">
 *   <<<<<<< SEARCH
 *   old lines
 *   =======
 *   new lines
 *   >>>>>>> REPLACE
 *   </file_patch>
 *   <install_packages>["zod"]</install_packages>
 *   <verify/>
 *
 * `file_write` is accepted only for new files. Existing files change through
 * anchored hunks, so a model cannot silently drop the rest of a file.
 */

const ACTION_RE =
  /<(file_write|file_patch|install_packages|verify)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/g;
const THINK_RE = /<(?:think|thinking)>([\s\S]*?)<\/(?:think|thinking)>/g;

/** Split a `<file_patch>` body into ordered SEARCH/REPLACE hunks. */
export function parseHunks(body) {
  const lines = String(body).split(/\r?\n/);
  const hunks = [];
  let index = 0;
  while (index < lines.length) {
    if (!/^<{7}\s*SEARCH/.test(lines[index])) {
      index += 1;
      continue;
    }
    index += 1;
    const search = [];
    while (index < lines.length && !/^={7}/.test(lines[index])) search.push(lines[index++]);
    if (index >= lines.length) throw new Error('SEARCH block has no ======= separator');
    index += 1;
    const replace = [];
    while (index < lines.length && !/^>{7}\s*REPLACE/.test(lines[index])) replace.push(lines[index++]);
    if (index >= lines.length) throw new Error('REPLACE block has no closing >>>>>>> REPLACE');
    index += 1;
    hunks.push({ search: search.join('\n'), replace: replace.join('\n') });
  }
  return hunks;
}

function normalize(line) {
  return line.replace(/\s+/g, ' ').trim();
}

function findWindows(lines, searchLines, same) {
  const windows = [];
  for (let start = 0; start + searchLines.length <= lines.length; start += 1) {
    let matched = true;
    for (let offset = 0; offset < searchLines.length; offset += 1) {
      if (!same(lines[start + offset], searchLines[offset])) {
        matched = false;
        break;
      }
    }
    if (matched) windows.push(start);
  }
  return windows;
}

/**
 * Apply hunks to file content. Exact match first, then a whitespace-insensitive
 * match; both must be unique or the patch is rejected.
 */
export function applyHunks(content, hunks) {
  if (!hunks.length) return { ok: false, error: 'no SEARCH/REPLACE hunks in the patch' };
  let lines = String(content).split('\n');
  let fuzzyUsed = 0;

  for (const [index, hunk] of hunks.entries()) {
    if (!hunk.search.trim()) return { ok: false, error: `hunk ${index + 1} has an empty SEARCH block` };
    const searchLines = hunk.search.split('\n');
    const replaceLines = hunk.replace === '' ? [] : hunk.replace.split('\n');

    let windows = findWindows(lines, searchLines, (left, right) => left === right);
    if (!windows.length) {
      windows = findWindows(lines, searchLines, (left, right) => normalize(left) === normalize(right));
      if (windows.length) fuzzyUsed += 1;
    }
    if (!windows.length) return { ok: false, error: `hunk ${index + 1}: SEARCH text not found` };
    if (windows.length > 1) {
      return { ok: false, error: `hunk ${index + 1}: SEARCH text matches ${windows.length} places; include more context` };
    }

    const start = windows[0];
    lines = [...lines.slice(0, start), ...replaceLines, ...lines.slice(start + searchLines.length)];
  }

  return { ok: true, content: lines.join('\n'), hunks: hunks.length, fuzzy: fuzzyUsed };
}

function attributes(raw) {
  const path = (raw.match(/path="([^"]+)"/) || [])[1];
  return { path, overwrite: /\boverwrite="true"/.test(raw) };
}

function safePath(root, relative) {
  const base = path.resolve(root);
  const absolute = path.resolve(base, relative);
  if (absolute !== base && !absolute.startsWith(base + path.sep)) {
    throw new Error(`path escapes the project: ${relative}`);
  }
  return absolute;
}

/** Parse an agent turn into ordered, executable actions. */
export function parseActions(text) {
  const source = String(text ?? '');
  const actions = [];
  for (const match of source.matchAll(THINK_RE)) {
    actions.push({ type: 'think', body: match[1].trim() });
  }
  for (const match of source.matchAll(ACTION_RE)) {
    const type = match[1];
    const rawAttributes = match[2] || '';
    const body = match[3] ?? '';
    const action = { type, body: body.replace(/^\r?\n/, '') };
    if (type === 'file_write' || type === 'file_patch') Object.assign(action, attributes(rawAttributes));
    if (type === 'install_packages') {
      const trimmed = body.trim();
      try {
        const parsed = JSON.parse(trimmed);
        action.packages = Array.isArray(parsed) ? parsed.map(String) : [];
      } catch {
        action.packages = trimmed.split(/[\s,]+/).filter(Boolean);
      }
    }
    actions.push(action);
  }
  return actions;
}

/**
 * Execute parsed actions against a project directory.
 * `install_packages` never touches the network: it returns the list so the
 * engine can update package.json and let the verification step install.
 */
export function applyActions(text, { root = '.', writeFile = fs.writeFileSync, readFile = fs.readFileSync } = {}) {
  const results = [];
  const packages = [];
  const touched = [];

  const fail = (action, error) =>
    results.push({ type: action.type, path: action.path, ok: false, error });

  for (const action of parseActions(text)) {
    if (action.type === 'think' || action.type === 'verify') {
      results.push({ type: action.type, ok: true });
      continue;
    }
    if (action.type === 'install_packages') {
      packages.push(...action.packages);
      results.push({ type: 'install_packages', ok: true, packages: action.packages });
      continue;
    }
    if (!action.path) {
      fail(action, 'missing path attribute');
      continue;
    }

    let absolute;
    try {
      absolute = safePath(root, action.path);
    } catch (error) {
      fail(action, error.message);
      continue;
    }

    if (action.type === 'file_write') {
      const exists = fs.existsSync(absolute);
      if (exists && !action.overwrite) {
        // Model retries can replay an already-applied create after a later
        // verification stage failed. Treat an exact replay as success without
        // touching the file; never turn a create into an implicit overwrite.
        const existing = readFile(absolute, 'utf8');
        if (existing === action.body) {
          results.push({ type: action.type, path: action.path, ok: true, unchanged: true });
          continue;
        }
        fail(action, 'file exists with different content; use <file_patch> or overwrite="true"');
        continue;
      }
      fs.mkdirSync(path.dirname(absolute), { recursive: true });
      writeFile(absolute, action.body);
      touched.push(action.path);
      results.push({ type: action.type, path: action.path, ok: true });
      continue;
    }

    // file_patch
    if (!fs.existsSync(absolute)) {
      fail(action, 'file does not exist; new files need <file_write>');
      continue;
    }
    let hunks;
    try {
      hunks = parseHunks(action.body);
    } catch (error) {
      fail(action, error.message);
      continue;
    }
    const applied = applyHunks(readFile(absolute, 'utf8'), hunks);
    if (!applied.ok) {
      fail(action, applied.error);
      continue;
    }
    writeFile(absolute, applied.content);
    touched.push(action.path);
    results.push({
      type: action.type,
      path: action.path,
      ok: true,
      hunks: applied.hunks,
      fuzzy: applied.fuzzy,
    });
  }

  return {
    ok: results.every((result) => result.ok),
    results,
    packages: [...new Set(packages)],
    touched: [...new Set(touched)],
  };
}
