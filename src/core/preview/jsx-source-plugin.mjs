import path from 'node:path';
import { parse } from '@babel/parser';
import MagicString from 'magic-string';

/**
 * Dev-only JSX source tagging.
 *
 * Intrinsic opening elements get a data-kiln-source="file:line:column" marker.
 * The transform is purely in-memory: MagicString keeps the original locations
 * and emits a source map, so stack traces and editor jumps stay accurate.
 */

const SOURCE_ATTRIBUTE = 'data-kiln-source';
const JSX_EXTENSIONS = new Set(['.jsx', '.tsx']);

function posixRelative(filename, root) {
  if (!filename) return '';
  const absolute = path.isAbsolute(filename) ? filename : path.resolve(root || process.cwd(), filename);
  const relative = path.relative(root || process.cwd(), absolute).split(path.sep).join('/');
  if (!relative || relative.startsWith('..')) {
    return path.basename(absolute).split(path.sep).join('/');
  }
  return relative;
}

function escapeAttribute(value) {
  return String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

function existingAttribute(node) {
  for (const attribute of node.attributes || []) {
    if (
      attribute &&
      attribute.type === 'JSXAttribute' &&
      attribute.name &&
      attribute.name.type === 'JSXIdentifier' &&
      attribute.name.name === SOURCE_ATTRIBUTE
    ) {
      return true;
    }
  }
  return false;
}

function isIntrinsic(node) {
  const name = node && node.name;
  if (!name || name.type !== 'JSXIdentifier') return false;
  if (!name.name || !/^[a-z]/.test(name.name)) return false;
  // Fragments are JSXFragment/JSXOpeningFragment, not JSXOpeningElement, but
  // guard the conventional sentinels in case a parser exposes them this way.
  return name.name !== 'Fragment' && name.name !== 'React.Fragment';
}

function walk(node, visit) {
  if (!node || typeof node !== 'object') return;
  visit(node);
  for (const key of Object.keys(node)) {
    if (key === 'loc' || key === 'start' || key === 'end' || key === 'extra' || key === 'tokens') continue;
    const value = node[key];
    if (Array.isArray(value)) {
      for (const child of value) {
        if (child && typeof child.type === 'string') walk(child, visit);
      }
    } else if (value && typeof value.type === 'string') {
      walk(value, visit);
    }
  }
}

function looksLikeJsx(code) {
  return /<[A-Za-z][\w.:-]*(?:\s|\/?>)/.test(code) || /<>/.test(code);
}

/**
 * Tag one TSX/JSX module.
 *
 * @param {string} code
 * @param {{filename?: string, root?: string, sourceMap?: boolean}} [options]
 * @returns {{code: string, map: object|null, tags: {file: string, line: number, col: number}[], tagged: number} | null}
 */
export function transformJsxSource(code, options = {}) {
  if (typeof code !== 'string' || !looksLikeJsx(code)) return null;
  const filename = options.filename || 'component.tsx';
  const absolute = path.isAbsolute(filename) ? filename : path.resolve(options.root || process.cwd(), filename);
  const extension = path.extname(filename);
  if (extension && !JSX_EXTENSIONS.has(extension)) return null;

  const ast = parse(code, {
    sourceType: 'unambiguous',
    sourceFilename: absolute,
    plugins: ['jsx', 'typescript', 'decorators-legacy', 'classProperties'],
    allowReturnOutsideFunction: false,
  });

  const relative = posixRelative(absolute, options.root || process.cwd());
  const magic = new MagicString(code);
  const tags = [];
  walk(ast.program, (node) => {
    if (node.type !== 'JSXOpeningElement' || !isIntrinsic(node)) return;
    if (existingAttribute(node)) return;
    const line = Math.max(1, node.loc?.start?.line || 1);
    const col = Math.max(1, (node.loc?.start?.column || 0) + 1);
    const marker = `${relative}:${line}:${col}`;
    magic.appendLeft(node.name.end, ` ${SOURCE_ATTRIBUTE}="${escapeAttribute(marker)}"`);
    tags.push({ file: relative, line, col });
  });

  if (!tags.length) {
    return { code, map: null, tags, tagged: 0 };
  }

  const map =
    options.sourceMap === false
      ? null
      : magic.generateMap({
          source: relative,
          includeContent: true,
          hires: true,
        });
  return { code: magic.toString(), map, tags, tagged: tags.length };
}

/**
 * Vite plugin. `apply: 'serve'` means it is never loaded for `vite build`; the
 * explicit command and NODE_ENV checks cover programmatic builds as well.
 *
 * @param {{root?: string, include?: RegExp, exclude?: RegExp}} [options]
 */
export function kilnSourceTagPlugin(options = {}) {
  let root = options.root || process.cwd();
  let command = 'serve';
  return {
    name: 'kiln-source-tag',
    enforce: 'pre',
    apply: 'serve',
    configResolved(config) {
      root = options.root || config.root || root;
      command = config.command || command;
    },
    transform(code, id) {
      if (process.env.NODE_ENV === 'production') return null;
      if (command !== 'serve') return null;
      const filename = String(id || '').split('?')[0];
      if (!filename || filename.includes('node_modules')) return null;
      if (options.exclude && options.exclude.test(filename)) return null;
      if (options.include && !options.include.test(filename)) return null;
      if (!JSX_EXTENSIONS.has(path.extname(filename))) return null;
      try {
        const result = transformJsxSource(code, {
          filename,
          root,
          sourceMap: true,
        });
        if (!result || !result.tagged) return null;
        return { code: result.code, map: result.map };
      } catch {
        // A malformed development file is Vite's error to report; tagging must
        // never make the module unservable or rewrite a line on disk.
        return null;
      }
    },
  };
}

export default kilnSourceTagPlugin;
