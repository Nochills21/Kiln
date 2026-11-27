import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import Parser from 'web-tree-sitter';
import { LOCKFILES, SKIP_DIRS, walkWorkspace } from './workspace-walk.mjs';

/**
 * AST-backed repo map.
 *
 * File discovery comes from `workspace-walk.mjs`, the same walker the regex
 * repo map and workspace index use. This module is the structural parser:
 * web-tree-sitter parses TypeScript, TSX, JavaScript, Python and CSS into a
 * compact symbol and import graph that can be cached and refreshed one file at
 * a time. `indexPaths()` lets a caller that already walked the workspace (the
 * cognitive runtime) feed this indexer without a second scan.
 */

const require = createRequire(import.meta.url);

const CACHE_VERSION = 1;
const DEFAULT_MAX_FILES = 4_000;
const DEFAULT_MAX_BYTES = 256 * 1024;
const DEFAULT_MAX_CHARS = 12_000;
const SIGNATURE_LIMIT = 240;
const SPECIFIER_LIMIT = 50;

const LANGUAGE_BY_EXT = new Map([
  ['.ts', 'typescript'],
  ['.mts', 'typescript'],
  ['.cts', 'typescript'],
  ['.tsx', 'tsx'],
  ['.js', 'javascript'],
  ['.mjs', 'javascript'],
  ['.cjs', 'javascript'],
  ['.jsx', 'javascript'],
  ['.py', 'python'],
  ['.css', 'css'],
]);

const GRAMMAR_FILE = {
  typescript: 'tree-sitter-typescript.wasm',
  tsx: 'tree-sitter-tsx.wasm',
  javascript: 'tree-sitter-javascript.wasm',
  python: 'tree-sitter-python.wasm',
  css: 'tree-sitter-css.wasm',
};

const RESOLVE_EXTENSIONS = [
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.py',
  '.css',
  '.json',
];

let parserInit = null;
const languageCache = new Map();

function normalizeSlashes(value) {
  return String(value || '').replace(/\\/g, '/');
}

function trimSlashes(value) {
  return normalizeSlashes(value).replace(/^\/+|\/+$/g, '');
}

function posixRelative(root, absolute) {
  return trimSlashes(normalizeSlashes(path.relative(root, absolute)));
}

function lineOf(node) {
  return (node?.startPosition?.row ?? 0) + 1;
}

function compact(value, limit = SIGNATURE_LIMIT) {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  return text.length > limit ? `${text.slice(0, Math.max(0, limit - 1))}…` : text;
}

function unique(values, limit = SPECIFIER_LIMIT) {
  const out = [];
  const seen = new Set();
  for (const value of values || []) {
    const text = String(value || '').trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
    if (out.length >= limit) break;
  }
  return out;
}

function hashContent(content) {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function fileName(pathname) {
  return path.posix.basename(normalizeSlashes(pathname));
}

function stem(pathname) {
  const name = fileName(pathname);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

function pascalName(pathname) {
  return stem(pathname)
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');
}

function isPascalCase(name) {
  return /^[A-Z][A-Za-z0-9_$]*$/.test(String(name || ''));
}

function isRoutePath(pathname) {
  const normalized = normalizeSlashes(pathname);
  return (
    /(^|\/)(pages?|routes?|views)\//.test(normalized) ||
    /(^|\/)app\/.*\/(page|layout|template|route|loading|error|not-found)\.[cm]?[jt]sx?$/.test(normalized) ||
    /(^|\/)(page|route|layout)\.[cm]?[jt]sx?$/.test(normalized)
  );
}

function hasJsx(rootNode) {
  if (!rootNode) return false;
  const stack = [rootNode];
  let visited = 0;
  while (stack.length && visited < 800) {
    const node = stack.pop();
    visited += 1;
    if (
      node.type === 'jsx_element' ||
      node.type === 'jsx_self_closing_element' ||
      node.type === 'jsx_fragment'
    ) {
      return true;
    }
    for (const child of node.namedChildren || []) stack.push(child);
  }
  return false;
}

function nodeText(source, node) {
  if (!node) return '';
  return source.slice(node.startIndex, node.endIndex);
}

function header(source, node, stopNode) {
  if (!node) return '';
  const end = stopNode && stopNode.startIndex > node.startIndex ? stopNode.startIndex : node.endIndex;
  return compact(source.slice(node.startIndex, end));
}

function stringValue(source, node) {
  const raw = compact(nodeText(source, node), 400);
  const quoted = raw.match(/^['"`]([\s\S]*)['"`]$/);
  return quoted ? quoted[1] : raw;
}

function declarationKind(node) {
  switch (node?.type) {
    case 'interface_declaration':
      return 'interface';
    case 'type_alias_declaration':
    case 'enum_declaration':
      return 'type';
    case 'class_declaration':
    case 'class':
      return 'class';
    case 'function_declaration':
    case 'generator_function_declaration':
    case 'function_definition':
      return 'function';
    default:
      return 'const';
  }
}

function functionShape(node) {
  const value = node?.childForFieldName?.('value');
  if (value?.type === 'arrow_function' || value?.type === 'function_expression' || value?.type === 'function') {
    return { fn: value, arrow: value.type === 'arrow_function' };
  }
  if (node?.type === 'function_declaration' || node?.type === 'function_expression') return { fn: node, arrow: false };
  return null;
}

function functionSignature(source, prefix, name, fn) {
  const params = fn.childForFieldName?.('parameters') || fn.childForFieldName?.('parameter');
  const returnType = fn.childForFieldName?.('return_type');
  const generics = fn.childForFieldName?.('type_parameters');
  const parts = [prefix];
  if (name) parts.push(name);
  if (generics) parts.push(compact(nodeText(source, generics), 80));
  parts.push(params ? compact(nodeText(source, params), 160) : '()');
  if (returnType) parts.push(compact(nodeText(source, returnType), 100));
  return compact(parts.join(' '));
}

function variableSignature(source, exportPrefix, declaration, declarator) {
  const nameNode = declarator.childForFieldName?.('name');
  const name = compact(nodeText(source, nameNode), 100);
  const typeNode = declarator.childForFieldName?.('type');
  const shape = functionShape(declarator);
  if (shape) {
    const fn = shape.fn;
    const params = fn.childForFieldName?.('parameters') || fn.childForFieldName?.('parameter');
    const returnType = fn.childForFieldName?.('return_type');
    const candidate = [
      exportPrefix,
      declaration ? 'const' : '',
      name,
      typeNode ? compact(nodeText(source, typeNode), 100) : '',
      '=',
      params ? compact(nodeText(source, params), 160) : '()',
      '=>',
      returnType ? compact(nodeText(source, returnType), 100) : '',
    ]
      .filter(Boolean)
      .join(' ');
    return compact(candidate);
  }
  return compact(source.slice(declaration?.startIndex ?? declarator.startIndex, declaration?.endIndex ?? declarator.endIndex), 200);
}

function extractJsExports(source, rootNode, pathname) {
  const exports = [];
  const seen = new Set();
  const route = isRoutePath(pathname);
  const jsx = hasJsx(rootNode);

  const push = (kind, name, signature, line) => {
    const clean = compact(name, 120);
    if (!clean) return;
    const key = `${kind}:${clean}`;
    if (seen.has(key)) return;
    seen.add(key);
    exports.push({ kind, name: clean, signature: compact(signature), line: Math.max(1, line || 1) });
  };

  const addDefault = (declaration) => {
    if (!declaration) return;
    if (declaration.type === 'function_declaration' || declaration.type === 'generator_function_declaration') {
      const nameNode = declaration.childForFieldName?.('name');
      const name = nodeText(source, nameNode) || pascalName(pathname) || 'default';
      const body = declaration.childForFieldName?.('body');
      const kind = route || (jsx && isPascalCase(name)) || isPascalCase(name) ? 'component' : 'function';
      push(route ? 'route' : kind, name, `export default ${header(source, declaration, body)}`, lineOf(declaration));
      return;
    }
    if (declaration.type === 'class_declaration') {
      const nameNode = declaration.childForFieldName?.('name');
      const name = nodeText(source, nameNode) || pascalName(pathname) || 'default';
      const body = declaration.childForFieldName?.('body');
      push('class', name, `export default ${header(source, declaration, body)}`, lineOf(declaration));
      return;
    }
    if (declaration.type === 'arrow_function' || declaration.type === 'function_expression') {
      const name = pascalName(pathname) || 'default';
      const kind = route || (jsx && isPascalCase(name)) ? 'component' : 'function';
      push(route ? 'route' : kind, name, compact(nodeText(source, top), 240), lineOf(declaration));
      return;
    }
    if (declaration.type === 'lexical_declaration' || declaration.type === 'variable_declaration') {
      for (const declarator of declaration.namedChildren || []) {
        if (declarator.type !== 'variable_declarator') continue;
        const nameNode = declarator.childForFieldName?.('name');
        const name = nodeText(source, nameNode) || pascalName(pathname) || 'default';
        const shape = functionShape(declarator);
        const component = (jsx || isRoutePath(pathname)) && isPascalCase(name);
        const kind = route && component ? 'route' : component ? 'component' : 'const';
        push(kind, name, variableSignature(source, 'export default', declaration, declarator), lineOf(declarator));
      }
      return;
    }
    const kind = declarationKind(declaration);
    const nameNode = declaration.childForFieldName?.('name');
    const name = nodeText(source, nameNode) || pascalName(pathname) || 'default';
    const body = declaration.childForFieldName?.('body');
    push(kind, name, `export default ${header(source, declaration, body)}`, lineOf(declaration));
  };

  for (const top of rootNode.namedChildren || []) {
    if (top.type !== 'export_statement') continue;
    const text = compact(nodeText(source, top), 500);
    const declaration = top.childForFieldName?.('declaration');
    const isDefault = /^export\s+default\b/.test(text);

    if (isDefault) {
      addDefault(declaration);
      continue;
    }

    if (declaration) {
      if (declaration.type === 'ambient_declaration') {
        for (const child of declaration.namedChildren || []) {
          if (child.type === 'function_signature' || child.type === 'function_declaration') {
            const nameNode = child.childForFieldName?.('name');
            push('function', nodeText(source, nameNode), compact(nodeText(source, top), 240), lineOf(child));
          } else if (child.type === 'class_declaration') {
            const nameNode = child.childForFieldName?.('name');
            push('class', nodeText(source, nameNode), compact(nodeText(source, top), 240), lineOf(child));
          } else if (child.type === 'interface_declaration') {
            const nameNode = child.childForFieldName?.('name');
            push('interface', nodeText(source, nameNode), compact(nodeText(source, top), 240), lineOf(child));
          } else if (child.type === 'type_alias_declaration') {
            const nameNode = child.childForFieldName?.('name');
            push('type', nodeText(source, nameNode), compact(nodeText(source, top), 240), lineOf(child));
          } else if (child.type === 'lexical_declaration' || child.type === 'variable_declaration') {
            for (const declarator of child.namedChildren || []) {
              if (declarator.type !== 'variable_declarator') continue;
              const nameNode = declarator.childForFieldName?.('name');
              push('const', nodeText(source, nameNode), compact(nodeText(source, top), 240), lineOf(declarator));
            }
          }
        }
        continue;
      }
      if (declaration.type === 'interface_declaration') {
        const nameNode = declaration.childForFieldName?.('name');
        const body = declaration.childForFieldName?.('body');
        push(
          'interface',
          nodeText(source, nameNode),
          header(source, top, body),
          lineOf(declaration),
        );
        continue;
      }
      if (declaration.type === 'type_alias_declaration') {
        const nameNode = declaration.childForFieldName?.('name');
        push('type', nodeText(source, nameNode), compact(nodeText(source, top), 200), lineOf(declaration));
        continue;
      }
      if (declaration.type === 'enum_declaration') {
        const nameNode = declaration.childForFieldName?.('name');
        const body = declaration.childForFieldName?.('body');
        push('type', nodeText(source, nameNode), header(source, top, body), lineOf(declaration));
        continue;
      }
      if (declaration.type === 'class_declaration') {
        const nameNode = declaration.childForFieldName?.('name');
        const body = declaration.childForFieldName?.('body');
        push('class', nodeText(source, nameNode), header(source, top, body), lineOf(declaration));
        continue;
      }
      if (
        declaration.type === 'function_declaration' ||
        declaration.type === 'generator_function_declaration'
      ) {
        const nameNode = declaration.childForFieldName?.('name');
        const name = nodeText(source, nameNode);
        const body = declaration.childForFieldName?.('body');
        const component = jsx && isPascalCase(name);
        const kind = route && component ? 'route' : component ? 'component' : 'function';
        push(kind, name, header(source, top, body), lineOf(declaration));
        continue;
      }
      if (declaration.type === 'lexical_declaration' || declaration.type === 'variable_declaration') {
        for (const declarator of declaration.namedChildren || []) {
          if (declarator.type !== 'variable_declarator') continue;
          const nameNode = declarator.childForFieldName?.('name');
          const name = nodeText(source, nameNode);
          if (!/^[A-Za-z_$][\w$]*$/.test(name)) continue;
          const shape = functionShape(declarator);
          const component = Boolean(shape) && jsx && isPascalCase(name);
          const kind = route && component ? 'route' : component ? 'component' : 'const';
          push(kind, name, variableSignature(source, 'export', declaration, declarator), lineOf(declarator));
        }
        continue;
      }
      const nameNode = declaration.childForFieldName?.('name');
      const body = declaration.childForFieldName?.('body');
      if (nameNode) {
        push(declarationKind(declaration), nodeText(source, nameNode), header(source, top, body), lineOf(declaration));
      }
      continue;
    }

    const clause = (top.namedChildren || []).find((child) => child.type === 'export_clause');
    if (clause) {
      for (const specifier of clause.namedChildren || []) {
        if (specifier.type !== 'export_specifier') continue;
        const nameNode = specifier.childForFieldName?.('name');
        const aliasNode = specifier.childForFieldName?.('alias');
        const exported = nodeText(source, aliasNode) || nodeText(source, nameNode);
        push('const', exported, `export { ${compact(nodeText(source, specifier), 120)} }`, lineOf(specifier));
      }
    }
  }

  // CommonJS: module.exports = { a, b as c } / exports.name = ...
  const stack = [...(rootNode.namedChildren || [])];
  while (stack.length) {
    const node = stack.pop();
    if (node.type === 'assignment_expression') {
      const left = node.childForFieldName?.('left');
      const right = node.childForFieldName?.('right');
      const leftText = compact(nodeText(source, left), 200);
      if (leftText === 'module.exports' && right?.type === 'object') {
        for (const property of right.namedChildren || []) {
          if (
            property.type === 'shorthand_property_identifier' ||
            property.type === 'shorthand_property_identifier_pattern'
          ) {
            push('const', nodeText(source, property), compact(nodeText(source, node), 200), lineOf(property));
          } else if (property.type === 'pair') {
            const key = property.childForFieldName?.('key');
            push('const', nodeText(source, key), compact(nodeText(source, node), 200), lineOf(property));
          }
        }
      } else if (/^exports\.[A-Za-z_$][\w$]*$/.test(leftText)) {
        push('const', leftText.slice('exports.'.length), compact(nodeText(source, node), 200), lineOf(node));
      }
    }
    for (const child of node.namedChildren || []) stack.push(child);
  }

  return exports.sort((a, b) => a.line - b.line || a.name.localeCompare(b.name));
}

function extractJsImports(source, rootNode) {
  const imports = [];
  const push = (specifier, specifiers = []) => {
    const clean = String(specifier || '').trim();
    if (!clean) return;
    imports.push({ source: clean, specifiers: unique(specifiers) });
  };

  const stack = [...(rootNode.namedChildren || [])];
  while (stack.length) {
    const node = stack.pop();
    if (node.type === 'import_statement') {
      const sourceNode = node.childForFieldName?.('source');
      const specifiers = [];
      const clause = (node.namedChildren || []).find((child) => child.type === 'import_clause');
      if (clause) {
        for (const child of clause.namedChildren || []) {
          if (child.type === 'identifier') specifiers.push('default');
          if (child.type === 'namespace_import') {
            const id = (child.namedChildren || []).find((entry) => entry.type === 'identifier');
            specifiers.push(`* as ${nodeText(source, id) || 'namespace'}`);
          }
          if (child.type === 'named_imports') {
            for (const specifier of child.namedChildren || []) {
              if (specifier.type !== 'import_specifier') continue;
              const nameNode = specifier.childForFieldName?.('name');
              const name = nodeText(source, nameNode);
              if (name) specifiers.push(name);
            }
          }
        }
      }
      push(stringValue(source, sourceNode), specifiers);
    } else if (node.type === 'export_statement') {
      const sourceNode = node.childForFieldName?.('source');
      if (sourceNode) {
        const specifiers = [];
        const clause = (node.namedChildren || []).find((child) => child.type === 'export_clause');
        if (clause) {
          for (const specifier of clause.namedChildren || []) {
            if (specifier.type !== 'export_specifier') continue;
            const nameNode = specifier.childForFieldName?.('name');
            const name = nodeText(source, nameNode);
            if (name && name !== '*') specifiers.push(name);
          }
        }
        push(stringValue(source, sourceNode), specifiers);
      }
    } else if (node.type === 'call_expression') {
      const fn = node.childForFieldName?.('function');
      const args = node.childForFieldName?.('arguments');
      const fnText = compact(nodeText(source, fn), 40);
      if ((fnText === 'require' || fnText === 'import') && args) {
        const first = (args.namedChildren || [])[0];
        if (first?.type === 'string') push(stringValue(source, first), []);
      }
    }
    for (const child of node.namedChildren || []) stack.push(child);
  }
  return imports;
}

function extractPythonExports(source, rootNode) {
  const exports = [];
  for (const node of rootNode.namedChildren || []) {
    if (node.type === 'function_definition') {
      const nameNode = node.childForFieldName?.('name');
      const body = node.childForFieldName?.('body');
      exports.push({
        kind: 'function',
        name: nodeText(source, nameNode),
        signature: header(source, node, body),
        line: lineOf(node),
      });
    } else if (node.type === 'class_definition') {
      const nameNode = node.childForFieldName?.('name');
      const body = node.childForFieldName?.('body');
      exports.push({
        kind: 'class',
        name: nodeText(source, nameNode),
        signature: header(source, node, body),
        line: lineOf(node),
      });
    } else if (node.type === 'decorated_definition') {
      const definition = (node.namedChildren || []).find(
        (child) => child.type === 'function_definition' || child.type === 'class_definition',
      );
      if (!definition) continue;
      const nameNode = definition.childForFieldName?.('name');
      const body = definition.childForFieldName?.('body');
      exports.push({
        kind: definition.type === 'class_definition' ? 'class' : 'function',
        name: nodeText(source, nameNode),
        signature: header(source, node, body),
        line: lineOf(node),
      });
    } else if (node.type === 'expression_statement') {
      const assignment = (node.namedChildren || []).find((child) => child.type === 'assignment');
      if (!assignment) continue;
      const left = assignment.childForFieldName?.('left');
      const name = nodeText(source, left);
      if (!/^[A-Za-z_][\w]*$/.test(name)) continue;
      exports.push({
        kind: 'const',
        name,
        signature: compact(nodeText(source, node)),
        line: lineOf(node),
      });
    }
  }
  return exports;
}

function extractPythonImports(source, rootNode) {
  const imports = [];
  for (const node of rootNode.namedChildren || []) {
    if (node.type === 'import_statement') {
      for (const child of node.namedChildren || []) {
        if (child.type === 'dotted_name' || child.type === 'aliased_import') {
          const nameNode =
            child.type === 'aliased_import' ? child.childForFieldName?.('name') : child;
          imports.push({ source: compact(nodeText(source, nameNode), 300), specifiers: [] });
        }
      }
    } else if (node.type === 'import_from_statement') {
      const moduleNode = node.childForFieldName?.('module_name');
      const sourceText = compact(nodeText(source, moduleNode), 300);
      if (!sourceText) continue;
      const specifiers = [];
      for (const child of node.namedChildren || []) {
        if (child === moduleNode) continue;
        if (child.type === 'aliased_import') {
          const nameNode = child.childForFieldName?.('name');
          const name = compact(nodeText(source, nameNode), 120);
          if (name) specifiers.push(name.split('.').pop());
        } else if (child.type === 'dotted_name') {
          const name = compact(nodeText(source, child), 120);
          if (name) specifiers.push(name.split('.').pop());
        }
      }
      imports.push({ source: sourceText, specifiers: unique(specifiers) });
    }
  }
  return imports;
}

function extractCssImports(source, rootNode) {
  const imports = [];
  for (const node of rootNode.namedChildren || []) {
    if (node.type !== 'import_statement') continue;
    const raw = nodeText(source, node);
    const match = raw.match(/@import\s+(?:url\(\s*)?['"]([^'"]+)['"]/);
    if (match) imports.push({ source: match[1], specifiers: [] });
  }
  return imports;
}

function pythonSourceToRelative(source) {
  const raw = String(source || '');
  if (!raw.startsWith('.')) return raw;
  const dots = raw.match(/^\.+/)?.[0].length || 0;
  const rest = raw.slice(dots);
  if (!rest) return '.';
  return dots === 1 ? `./${rest}` : `${'../'.repeat(dots - 1)}${rest}`;
}

function resolveFile(source, fromPath, fileSet, aliases) {
  const raw = String(source || '').trim();
  if (!raw) return null;
  let candidate = raw;
  if (raw.startsWith('.')) {
    candidate = path.posix.normalize(path.posix.join(path.posix.dirname(fromPath), raw));
  } else {
    for (const [prefix, replacement] of Object.entries(aliases || {})) {
      if (raw === prefix || raw.startsWith(`${prefix}/`)) {
        candidate = path.posix.normalize(`${replacement}${raw.slice(prefix.length)}`);
        break;
      }
    }
    // Python's `from .mod import` convention: one dot is the current package.
    if (!candidate.startsWith('.') && !candidate.startsWith('/') && raw.startsWith('.')) {
      candidate = raw;
    }
  }
  candidate = trimSlashes(candidate);
  if (!candidate || candidate.startsWith('..')) return null;
  const candidates = [candidate];
  const extension = path.posix.extname(candidate).toLowerCase();
  if (!RESOLVE_EXTENSIONS.includes(extension)) {
    for (const ext of RESOLVE_EXTENSIONS) candidates.push(`${candidate}${ext}`);
    for (const ext of RESOLVE_EXTENSIONS) candidates.push(`${candidate}/index${ext}`);
  } else if (['.js', '.jsx', '.mjs', '.cjs'].includes(extension)) {
    // NodeNext source commonly imports the emitted `.js` name while the
    // workspace still holds the `.ts`/`.tsx` source.
    const base = candidate.slice(0, -extension.length);
    for (const ext of ['.ts', '.tsx', '.mts', '.cts']) candidates.push(`${base}${ext}`);
  }
  for (const entry of candidates) {
    if (fileSet.has(entry)) return entry;
  }
  return null;
}

function normalizeAliases(aliases) {
  const base = { '@/': 'src/', '~/': 'src/' };
  for (const [key, value] of Object.entries(aliases || {})) {
    base[String(key)] = trimSlashes(value);
  }
  return base;
}

/**
 * A deliberately small .gitignore matcher. It supports the forms that matter
 * for source discovery: comments, negation, leading slash, directory-only
 * patterns, `*`, `**` and `?`.
 */
async function ensureParser() {
  if (!parserInit) {
    parserInit = Parser.init().catch((error) => {
      parserInit = null;
      throw error;
    });
  }
  await parserInit;
}

async function loadLanguage(grammar, wasmDirectory) {
  if (languageCache.has(grammar)) return languageCache.get(grammar);
  const file = GRAMMAR_FILE[grammar];
  const candidates = [];
  if (wasmDirectory) candidates.push(path.join(wasmDirectory, file));
  try {
    candidates.push(require.resolve(`tree-sitter-wasms/out/${file}`));
  } catch {
    // The fallback path below gives a useful error if the package is present
    // in a non-standard layout.
  }
  candidates.push(path.resolve('node_modules/tree-sitter-wasms/out', file));
  let lastError = null;
  for (const candidate of candidates) {
    try {
      const language = await Parser.Language.load(candidate);
      languageCache.set(grammar, language);
      return language;
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(`could not load ${file}: ${lastError?.message || 'grammar not found'}`);
}

function mergeImports(imports) {
  const bySource = new Map();
  for (const entry of imports) {
    if (!entry?.source) continue;
    const current = bySource.get(entry.source);
    if (current) {
      current.specifiers = unique([...current.specifiers, ...(entry.specifiers || [])]);
    } else {
      bySource.set(entry.source, {
        source: entry.source,
        specifiers: unique(entry.specifiers || []),
      });
    }
  }
  return [...bySource.values()];
}

function exportLines(summary, maxExports) {
  const exports = summary.exports.slice(0, maxExports);
  if (!exports.length) return ['  exports: (none)'];
  return exports.map((entry) => `  ${entry.signature || entry.name}  [${entry.kind}] :${entry.line}`);
}

function renderSummary(summary, { maxExports = 12, includeImports = true } = {}) {
  const lines = [summary.path];
  lines.push(...exportLines(summary, maxExports));
  if (summary.exports.length > maxExports) lines.push(`  … ${summary.exports.length - maxExports} more exports`);
  if (includeImports) {
    if (!summary.imports.length) lines.push('  imports: (none)');
    for (const entry of summary.imports.slice(0, 20)) {
      const resolved = entry.resolvedPath || 'external';
      const names = entry.specifiers.length ? ` { ${entry.specifiers.join(', ')} }` : '';
      lines.push(`  import ${entry.source}${names} -> ${resolved}`);
    }
    if (summary.imports.length > 20) lines.push(`  … ${summary.imports.length - 20} more imports`);
  }
  return lines;
}

export class RepoMapIndexer {
  constructor(rootOrOptions = '.', maybeOptions = {}) {
    const options =
      typeof rootOrOptions === 'string' || rootOrOptions instanceof URL
        ? { ...maybeOptions, root: String(rootOrOptions) }
        : { ...(rootOrOptions || {}) };
    this.root = path.resolve(options.root || '.');
    this.maxFiles = Number.isFinite(options.maxFiles) ? Math.max(1, options.maxFiles) : DEFAULT_MAX_FILES;
    this.maxBytes = Number.isFinite(options.maxBytes) ? Math.max(1, options.maxBytes) : DEFAULT_MAX_BYTES;
    this.maxChars = Number.isFinite(options.maxChars) ? Math.max(1, options.maxChars) : DEFAULT_MAX_CHARS;
    this.wasmDirectory = options.wasmDirectory || options.wasmDir || null;
    this.useGitignore = options.useGitignore !== false && options.gitignore !== false;
    this.aliases = normalizeAliases(options.aliases);
    this.ignore = (options.ignore || []).map((entry) =>
      entry instanceof RegExp ? entry : new RegExp(String(entry)),
    );
    this.cacheFile = options.cacheFile
      ? path.resolve(this.root, options.cacheFile)
      : options.cache === true
        ? path.join(this.root, '.kiln', 'repo-map-cache.json')
        : null;
    this.persistCache =
      options.persistCache !== false &&
      (Boolean(options.cacheFile) || options.cache === true || options.persistCache === true);
    this.byPath = new Map();
    this.errors = [];
    this.stats = {
      files: 0,
      parsed: 0,
      reused: 0,
      removed: 0,
      skipped: 0,
      errors: 0,
      durationMs: 0,
      truncated: false,
    };
    this._indexing = null;
    this._diskCache = null;
    this._parsers = new Map();
  }

  get size() {
    return this.byPath.size;
  }

  get files() {
    return [...this.byPath.values()].sort((a, b) => a.path.localeCompare(b.path));
  }

  get summaries() {
    return this.files;
  }

  get paths() {
    return this.files.map((file) => file.path);
  }

  has(pathname) {
    return this.byPath.has(trimSlashes(pathname));
  }

  get(pathname) {
    return this.byPath.get(trimSlashes(pathname)) || null;
  }

  getFile(pathname) {
    return this.get(pathname);
  }

  getSummary(pathname) {
    return this.get(pathname);
  }

  getFileSummary(pathname) {
    return this.get(pathname);
  }

  summaryFor(pathname) {
    return this.get(pathname);
  }

  static create(rootOrOptions, maybeOptions) {
    return new RepoMapIndexer(rootOrOptions, maybeOptions);
  }

  /** Scan and parse the tree, reusing unchanged summaries. */
  async index() {
    if (this._indexing) return this._indexing;
    this._indexing = this._index().finally(() => {
      this._indexing = null;
    });
    return this._indexing;
  }

  async indexAll() {
    return this.index();
  }

  async build() {
    return this.index();
  }

  async scan() {
    return this.index();
  }

  async indexRepository() {
    return this.index();
  }

  async buildIndex() {
    return this.index();
  }

  async updateFile(pathname) {
    return this.indexFile(pathname);
  }

  async invalidate(pathname) {
    return this.refresh([pathname]);
  }

  removeFile(pathname) {
    return this.remove(pathname);
  }

  async _index() {
    const started = Date.now();
    await this.initialize();
    this._loadCache();
    const walked = walkWorkspace(this.root, {
      maxFiles: this.maxFiles,
      extensions: [...LANGUAGE_BY_EXT.keys()],
      ignore: this.ignore,
      useGitignore: this.useGitignore,
    });
    const nextPaths = new Set(walked.files);
    let removed = 0;
    for (const relative of walked.files) {
      if (this.byPath.has(relative)) continue;
      const cached = this._diskCache?.get(relative);
      if (cached) this.byPath.set(relative, cached);
    }
    for (const key of [...this.byPath.keys()]) {
      if (!nextPaths.has(key)) {
        this.byPath.delete(key);
        removed += 1;
      }
    }
    let parsed = 0;
    let reused = 0;
    const errors = [];
    for (const relative of walked.files) {
      const absolute = path.join(this.root, relative);
      let stat;
      try {
        stat = fs.statSync(absolute);
      } catch (error) {
        errors.push({ path: relative, message: error.message });
        continue;
      }
      const previous = this.byPath.get(relative);
      if (previous && previous.mtimeMs === stat.mtimeMs) {
        reused += 1;
        continue;
      }
      try {
        const summary = this._parseFile(relative, stat);
        if (summary) {
          this.byPath.set(relative, summary);
          parsed += 1;
        }
      } catch (error) {
        errors.push({ path: relative, message: error.message });
      }
    }
    this._resolveAllImports();
    this.errors = errors;
    this.stats = {
      files: this.byPath.size,
      parsed,
      reused,
      removed,
      skipped: Object.values(walked.skipped).reduce(
        (sum, value) => sum + (Array.isArray(value) ? value.length : Number(value) || 0),
        0,
      ),
      errors: errors.length,
      durationMs: Date.now() - started,
      truncated: walked.truncated,
    };
    this._saveCache();
    return this;
  }

  /** Parse or reparse one file without walking the tree. */
  async indexFile(pathname) {
    await this.initialize();
    const relative = trimSlashes(pathname);
    const absolute = path.join(this.root, relative);
    let stat;
    try {
      stat = fs.statSync(absolute);
    } catch {
      this.byPath.delete(relative);
      this._resolveAllImports();
      return null;
    }
    if (!LANGUAGE_BY_EXT.has(path.extname(relative).toLowerCase())) return null;
    const summary = this._parseFile(relative, stat);
    if (!summary) return null;
    this.byPath.set(relative, summary);
    this._resolveAllImports();
    return summary;
  }

  /**
   * Parse exactly the paths the caller walked. The workspace index uses this
   * so the model-facing skeleton is built from the same tree snapshot as
   * pre-flight, without a second walk or a competing ignore policy.
   */
  async indexPaths(paths) {
    await this.initialize();
    const wanted = new Set();
    const errors = [];
    for (const pathname of paths || []) {
      const relative = trimSlashes(pathname);
      if (!relative) continue;
      const extension = path.extname(relative).toLowerCase();
      if (!LANGUAGE_BY_EXT.has(extension)) continue;
      const absolute = path.join(this.root, relative);
      let stat;
      try {
        stat = fs.statSync(absolute);
      } catch (error) {
        errors.push({ path: relative, message: error.message });
        continue;
      }
      wanted.add(relative);
      const previous = this.byPath.get(relative);
      if (previous && previous.mtimeMs === stat.mtimeMs) continue;
      try {
        const summary = this._parseFile(relative, stat);
        if (summary) this.byPath.set(relative, summary);
      } catch (error) {
        errors.push({ path: relative, message: error.message });
      }
    }
    for (const key of [...this.byPath.keys()]) {
      if (!wanted.has(key)) this.byPath.delete(key);
    }
    this._resolveAllImports();
    this.errors = errors;
    this.stats.truncated = false;
    return this;
  }

  /**
   * Re-read selected paths after an edit; no arguments means a full index.
   * This is the seam the orchestrator already uses for its workspace index.
   */
  async refresh(paths) {
    if (!Array.isArray(paths) || !paths.length) return this.index();
    if (!this.byPath.size) await this.index();
    for (const relative of paths) {
      const key = trimSlashes(relative);
      if (!key) continue;
      const absolute = path.join(this.root, key);
      let stat;
      try {
        stat = fs.statSync(absolute);
      } catch {
        this.byPath.delete(key);
        continue;
      }
      if (!LANGUAGE_BY_EXT.has(path.extname(key).toLowerCase())) continue;
      const previous = this.byPath.get(key);
      if (previous && previous.mtimeMs === stat.mtimeMs) continue;
      try {
        const summary = this._parseFile(key, stat);
        if (summary) this.byPath.set(key, summary);
      } catch (error) {
        this.errors.push({ path: key, message: error.message });
      }
    }
    this._resolveAllImports();
    return this;
  }

  remove(pathname) {
    const removed = this.byPath.delete(trimSlashes(pathname));
    if (removed) this._resolveAllImports();
    return removed;
  }

  _parseFile(relative, stat) {
    const extension = path.extname(relative).toLowerCase();
    const grammar = LANGUAGE_BY_EXT.get(extension);
    if (!grammar) return null;
    let source;
    try {
      source = fs.readFileSync(path.join(this.root, relative), 'utf8');
    } catch {
      return null;
    }
    if (source.length > this.maxBytes) return null;
    const contentHash = hashContent(source);

    let imports = [];
    let exports = [];
    const parser = this._parserFor(grammar);
    const tree = parser.parse(source);
    if (!tree) throw new Error('parser returned no tree');
    if (grammar === 'python') {
      imports = extractPythonImports(source, tree.rootNode);
      exports = extractPythonExports(source, tree.rootNode);
    } else if (grammar === 'css') {
      imports = extractCssImports(source, tree.rootNode);
    } else {
      imports = extractJsImports(source, tree.rootNode);
      exports = extractJsExports(source, tree.rootNode, relative);
    }
    tree.delete?.();

    return {
      path: relative,
      contentHash,
      mtimeMs: stat.mtimeMs,
      imports: mergeImports(imports).map((entry) => ({
        source: entry.source,
        resolvedPath: null,
        specifiers: entry.specifiers,
      })),
      exports: exports.map((entry) => ({
        kind: entry.kind,
        name: entry.name,
        signature: entry.signature,
        line: entry.line,
      })),
    };
  }

  _resolveAllImports() {
    const fileSet = new Set(this.byPath.keys());
    for (const summary of this.byPath.values()) {
      summary.imports = summary.imports.map((entry) => {
        const absoluteSource =
          summary.path.endsWith('.py') && entry.source.startsWith('.')
            ? pythonSourceToRelative(entry.source)
            : entry.source;
        return {
          ...entry,
          resolvedPath: resolveFile(absoluteSource, summary.path, fileSet, this.aliases),
        };
      });
    }
  }

  async _prepareLanguages() {
    await ensureParser();
    if (!this._languageCache) this._languageCache = new Map();
    for (const grammar of new Set(LANGUAGE_BY_EXT.values())) {
      if (this._languageCache.has(grammar)) continue;
      this._languageCache.set(grammar, await loadLanguage(grammar, this.wasmDirectory));
    }
  }

  _parserFor(grammar) {
    if (this._parsers.has(grammar)) return this._parsers.get(grammar);
    const language = this._languageCache?.get(grammar);
    if (!language) throw new Error(`grammar ${grammar} was not loaded`);
    const parser = new Parser();
    parser.setLanguage(language);
    this._parsers.set(grammar, parser);
    return parser;
  }

  /** Release the WASM parsers held by this indexer. */
  dispose() {
    for (const parser of this._parsers.values()) parser.delete?.();
    this._parsers.clear();
  }

  _loadCache() {
    if (!this.cacheFile || !this.persistCache) return;
    if (this._diskCache) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.cacheFile, 'utf8'));
      if (parsed?.version === CACHE_VERSION && parsed?.root === this.root) {
        this._diskCache = new Map((parsed.files || []).map((file) => [file.path, file]));
      }
    } catch {
      this._diskCache = new Map();
    }
  }

  _saveCache() {
    if (!this.cacheFile || !this.persistCache) return;
    try {
      fs.mkdirSync(path.dirname(this.cacheFile), { recursive: true });
      fs.writeFileSync(
        this.cacheFile,
        JSON.stringify({
          version: CACHE_VERSION,
          root: this.root,
          files: this.files,
        }),
      );
    } catch {
      // A cache is an optimization; an unwritable cache must not fail a scan.
    }
  }

  /** Structural text under a character budget. */
  render({ maxChars = this.maxChars, maxExports = 12, includeImports = true } = {}) {
    const files = this.files;
    const head = `repo-map: ${files.length} files · AST symbols · budget ${maxChars} chars`;
    const lines = [head];
    let used = head.length;
    let shown = 0;
    let omitted = 0;
    for (const summary of files) {
      const block = renderSummary(summary, { maxExports, includeImports });
      const text = `\n${block.join('\n')}`;
      if (used + text.length > maxChars) {
        omitted += 1;
        continue;
      }
      lines.push(text);
      used += text.length;
      shown += 1;
    }
    if (omitted) lines.push(`\n(${omitted} more files omitted for budget)`);
    return lines.join('\n');
  }

  renderMap(options = {}) {
    const text = this.render(options);
    return {
      text,
      shown: (text.match(/\n(?=[^\s])/g) || []).length,
      used: text.length,
    };
  }

  /** A single file's skeleton, or all files when no path is supplied. */
  skeleton(pathname, options = {}) {
    if (!pathname) return this.render(options);
    const summary = this.get(pathname);
    if (!summary) return '';
    return renderSummary(summary, options).join('\n');
  }

  renderSkeleton(pathname, options = {}) {
    return this.skeleton(pathname, options);
  }

  toSkeleton(pathname, options = {}) {
    return this.skeleton(pathname, options);
  }

  toPrompt({ paths = null, ...options } = {}) {
    if (!Array.isArray(paths) || !paths.length) return this.render(options);
    const sections = paths
      .map((pathname) => this.get(pathname))
      .filter(Boolean)
      .map((summary) => renderSummary(summary, options).join('\n'));
    return sections.join('\n\n');
  }

  toMarkdown(options = {}) {
    return this.render(options);
  }

  /** Every exported symbol named `name` across the index. */
  findSymbol(name) {
    const wanted = String(name || '');
    return this.files.flatMap((summary) =>
      summary.exports
        .filter((entry) => entry.name === wanted)
        .map((entry) => ({ path: summary.path, ...entry })),
    );
  }

  /** Direct import edges from a file. */
  dependencies(pathname) {
    const summary = this.get(pathname);
    return summary ? summary.imports.filter((entry) => entry.resolvedPath).map((entry) => entry.resolvedPath) : [];
  }

  /** Files that directly import the target. */
  dependents(pathname) {
    const wanted = trimSlashes(pathname);
    return this.files
      .filter((summary) => summary.imports.some((entry) => entry.resolvedPath === wanted))
      .map((summary) => summary.path);
  }

  /**
   * Load all grammars. The first index does this lazily; call it explicitly
   * when a failure should happen before scanning.
   */
  async initialize() {
    await this._prepareLanguages();
    return this;
  }

  snapshot() {
    return {
      root: this.root,
      files: this.files,
      stats: { ...this.stats },
      errors: [...this.errors],
    };
  }
}

export function createRepoMapIndexer(rootOrOptions, maybeOptions) {
  return new RepoMapIndexer(rootOrOptions, maybeOptions);
}

export default RepoMapIndexer;

export const REPO_MAP_LANGUAGES = ['typescript', 'tsx', 'javascript', 'python', 'css'];
export const REPO_MAP_EXTENSIONS = [...LANGUAGE_BY_EXT.keys()];
export const REPO_MAP_SKIP_DIRS = [...SKIP_DIRS];
export const REPO_MAP_LOCKFILES = [...LOCKFILES];
