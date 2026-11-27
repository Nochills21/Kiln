import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/**
 * StaticVerificationGate
 *
 * Fast, bounded static feedback for the inner loop. It collects diagnostics
 * from tsc, Biome, Oxlint and ESLint, then returns a small deterministic result
 * that is safe to inject into an LLM repair prompt.
 *
 * The whole gate is bounded by `budgetMs` (default 1.5s). A tool that exceeds
 * the remaining budget is reported in `skippedTools`, never as a pass.
 */

const DEFAULT_BUDGET_MS = 1_500;
const DEFAULT_MAX_FILES = 160;
const MAX_DIAGNOSTICS = 15;
const SOURCE_EXTENSIONS = new Set(['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.mts', '.cts']);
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
const TSC_RE = /^(.+?)\((\d+),(\d+)\):\s+error\s+(TS\d+):\s+(.+)$/gm;
const ANSI_RE = /\u001b\[[0-9;]*m/g;
const TSC_IMPORT_CODES = new Set(['TS2307', 'TS2792', 'TS2882']);
const ASSET_MODULE_DECLARATIONS = [
  "declare module '*.css';",
  "declare module '*.scss';",
  "declare module '*.sass';",
  "declare module '*.less';",
  "declare module '*.svg';",
  "declare module '*.png';",
  "declare module '*.jpg';",
  "declare module '*.jpeg';",
  "declare module '*.webp';",
  "declare module '*.gif';",
  "declare module '*.ico';",
  "declare module '*.html';",
].join('\n');
const ESLINT_CONFIGS = [
  'eslint.config.js',
  'eslint.config.mjs',
  'eslint.config.cjs',
  'eslint.config.ts',
  '.eslintrc',
  '.eslintrc.js',
  '.eslintrc.cjs',
  '.eslintrc.json',
  '.eslintrc.yml',
  '.eslintrc.yaml',
];

function binaryNames(name) {
  return process.platform === 'win32' ? [`${name}.exe`, `${name}.cmd`, name] : [name];
}

function normalizePath(root, file) {
  let value = String(file || '');
  if (value.startsWith('file://')) {
    try {
      value = fileURLToPath(value);
    } catch {
      value = value.replace(/^file:\/\//, '');
    }
  }
  const absolute = path.isAbsolute(value) ? value : path.resolve(root, value);
  return path.relative(root, absolute).replace(/\\/g, '/');
}

function isExcluded(relative) {
  const normalized = relative.replace(/\\/g, '/');
  const segments = normalized.split('/').filter(Boolean);
  if (segments.some((segment) => EXCLUDED_DIRS.has(segment))) return true;
  const name = segments.at(-1) || '';
  if (name === '.env' || name.startsWith('.env.')) return true;
  return ['.pem', '.key', '.sqlite', '.db'].includes(path.extname(name).toLowerCase());
}

function walkSourceFiles(root, maxFiles) {
  const files = [];
  let truncated = false;
  const walk = (relativeDir) => {
    if (truncated) return;
    const absoluteDir = path.join(root, relativeDir);
    let entries;
    try {
      entries = fs.readdirSync(absoluteDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      if (truncated) return;
      const relative = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (!isExcluded(relative)) walk(relative);
        continue;
      }
      if (entry.isFile() && SOURCE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
        if (files.length >= maxFiles) {
          truncated = true;
          return;
        }
        files.push(relative);
      }
    }
  };
  walk('');
  return { files, truncated };
}

function cleanMessage(message) {
  return String(message || '')
    .replace(ANSI_RE, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 800);
}

function diagnostic(tool, file, line, col, code, message, severity = 'error') {
  return {
    tool,
    file: String(file || ''),
    line: Math.max(1, Number(line) || 1),
    col: Math.max(1, Number(col) || 1),
    code: String(code || tool),
    message: cleanMessage(message),
    severity: severity === 'error' ? 'error' : 'warning',
  };
}

function hasFile(absolute) {
  try {
    return fs.statSync(absolute).isFile();
  } catch {
    return false;
  }
}

function writeAssetModuleDeclarations(root) {
  const dir = path.join(root, '.kiln', 'static');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'imports.d.ts');
  fs.writeFileSync(file, `${ASSET_MODULE_DECLARATIONS}\n`);
  return path.relative(root, file).replace(/\\/g, '/');
}

function isImportResolutionDiagnostic(entry) {
  if (!TSC_IMPORT_CODES.has(entry.code)) return false;
  // Path aliases need the project's tsconfig; without one tsc cannot resolve
  // them and reporting every aliased import would be noise, not a defect.
  return !/['"](?:@\/|~\/)/.test(entry.message);
}

function stripAnsi(value) {
  return String(value || '').replace(ANSI_RE, '');
}

function parseJsonOutput(output) {
  const text = stripAnsi(output).trim();
  if (!text) return null;
  const starts = [text.indexOf('{'), text.indexOf('[')].filter((index) => index >= 0);
  const start = starts.length ? Math.min(...starts) : 0;
  try {
    return JSON.parse(text.slice(start));
  } catch {
    return null;
  }
}

function parseTscDiagnostics(output, root) {
  const diagnostics = [];
  const text = stripAnsi(output);
  TSC_RE.lastIndex = 0;
  for (const match of text.matchAll(TSC_RE)) {
    diagnostics.push(
      diagnostic(
        'tsc',
        normalizePath(root, match[1].trim()),
        Number(match[2]),
        Number(match[3]),
        match[4],
        match[5],
      ),
    );
  }
  return diagnostics;
}

function parseEslintOutput(output, root) {
  const parsed = parseJsonOutput(output);
  if (!parsed) return [];
  const results = Array.isArray(parsed) ? parsed : parsed.results || [];
  const diagnostics = [];
  for (const result of results) {
    if (!result || !Array.isArray(result.messages)) continue;
    const file = normalizePath(root, result.filePath || result.file || '');
    for (const message of result.messages) {
      const severityValue = message.severity;
      const severity = severityValue === 2 || severityValue === 'error' ? 'error' : 'warning';
      diagnostics.push(
        diagnostic(
          'eslint',
          file,
          message.line,
          message.column,
          message.ruleId || message.messageId || 'eslint',
          message.message || message.text || 'ESLint diagnostic',
          severity,
        ),
      );
    }
  }
  return diagnostics;
}

function flattenBiomeMessage(value) {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return '';
  return value
    .map((part) => (typeof part === 'string' ? part : part?.content || part?.elements?.join?.('') || ''))
    .join('');
}

function parseBiomeOutput(output, root) {
  const parsed = parseJsonOutput(output);
  if (!parsed) return [];
  const list = Array.isArray(parsed) ? parsed : parsed.diagnostics || [];
  const diagnostics = [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const location = entry.location || {};
    const rawFile =
      typeof location.path === 'string' ? location.path : location.path?.file || entry.file || '';
    const start = location.start || location.span || {};
    // Biome's JSON positions are zero-based; the gate reports one-based lines
    // and columns like tsc and the linters that emit them already one-based.
    const severityValue = String(entry.severity || '').trim().toLowerCase();
    diagnostics.push(
      diagnostic(
        'biome',
        normalizePath(root, rawFile),
        Number.isFinite(start.line) ? start.line + 1 : start.line,
        Number.isFinite(start.column) ? start.column + 1 : start.column,
        entry.category || entry.rule || 'biome',
        flattenBiomeMessage(entry.message) || entry.description || 'Biome diagnostic',
        severityValue === 'error' ? 'error' : 'warning',
      ),
    );
  }
  return diagnostics;
}

function parseOxlintOutput(output, root) {
  const parsed = parseJsonOutput(output);
  if (!parsed) return [];
  const list = Array.isArray(parsed) ? parsed : parsed.diagnostics || [];
  const diagnostics = [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    // Accept the ESLint-shaped JSON some Oxlint versions expose.
    if (Array.isArray(entry.messages)) {
      diagnostics.push(...parseEslintOutput(JSON.stringify([entry]), root));
      continue;
    }
    const span = entry.labels?.[0]?.span || entry.label?.span || {};
    const severityValue = String(entry.severity || '').trim().toLowerCase();
    diagnostics.push(
      diagnostic(
        'oxlint',
        normalizePath(root, entry.filename || entry.file || ''),
        span.line || entry.line,
        span.column || entry.column,
        entry.code || 'oxlint',
        entry.message || entry.help || 'Oxlint diagnostic',
        severityValue === 'error' ? 'error' : 'warning',
      ),
    );
  }
  return diagnostics;
}

const LINTERS = [
  {
    tool: 'biome',
    binaries: binaryNames('biome'),
    args: ['lint', '--reporter=json'],
    parse: parseBiomeOutput,
  },
  {
    tool: 'oxlint',
    binaries: binaryNames('oxlint'),
    args: ['--format', 'json'],
    parse: parseOxlintOutput,
  },
  {
    tool: 'eslint',
    binaries: binaryNames('eslint'),
    args: ['--format', 'json', '--no-color'],
    configRequired: true,
    parse: parseEslintOutput,
  },
];

function findLocalBinary(root, names) {
  const binDir = path.join(root, 'node_modules', '.bin');
  for (const name of names) {
    const candidate = path.join(binDir, name);
    if (hasFile(candidate)) return candidate;
  }
  return null;
}

function hasEslintConfig(root) {
  if (ESLINT_CONFIGS.some((name) => hasFile(path.join(root, name)))) return true;
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    return Boolean(pkg?.eslintConfig);
  } catch {
    return false;
  }
}

function findTsc(root) {
  const candidates = [
    path.join(root, 'node_modules', 'typescript', 'bin', 'tsc'),
    path.resolve(import.meta.dirname, '..', '..', '..', 'node_modules', 'typescript', 'bin', 'tsc'),
  ];
  return candidates.find(hasFile) || null;
}

function remainingBudget(started, budgetMs, reserveMs = 80) {
  return Math.max(0, budgetMs - (Date.now() - started) - reserveMs);
}

function spawnTool(command, args, { cwd, timeout, shell = false }) {
  if (shell) {
    const quoted = [command, ...args]
      .map((value) => `"${String(value).replace(/"/g, '""')}"`)
      .join(' ');
    return spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${quoted}"`], {
      cwd,
      encoding: 'utf8',
      timeout: Math.max(100, timeout),
      maxBuffer: 8 * 1024 * 1024,
      windowsVerbatimArguments: true,
    });
  }
  return spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    timeout: Math.max(100, timeout),
    maxBuffer: 8 * 1024 * 1024,
  });
}

function toolFailure(tool, output, status) {
  const tail = stripAnsi(output)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-4)
    .join(' ')
    .slice(0, 500);
  return diagnostic(tool, '', 1, 1, `${tool.toUpperCase()}_FAILED`, tail || `${tool} exited ${status}`, 'error');
}

function isTimeout(run) {
  return run?.error?.code === 'ETIMEDOUT' || run?.signal === 'SIGKILL' || run?.signal === 'SIGTERM';
}

function runLinter(definition, root, files, timeout) {
  const binary = findLocalBinary(root, definition.binaries);
  if (!binary) return { skipped: { tool: definition.tool, reason: 'not installed' } };
  if (definition.configRequired && !hasEslintConfig(root)) {
    return { skipped: { tool: definition.tool, reason: 'no ESLint config' } };
  }

  const run = spawnTool(binary, [...definition.args, ...files], {
    cwd: root,
    timeout,
    shell: process.platform === 'win32' && /\.(cmd|bat)$/i.test(binary),
  });
  if (isTimeout(run)) {
    return { skipped: { tool: definition.tool, reason: 'exceeded the static budget' } };
  }
  if (run.error) {
    return { skipped: { tool: definition.tool, reason: `could not start: ${run.error.message}` } };
  }

  let diagnostics = [];
  try {
    diagnostics = definition.parse(`${run.stdout || ''}\n${run.stderr || ''}`, root);
  } catch {
    diagnostics = [];
  }
  if (run.status !== 0 && diagnostics.length === 0) {
    diagnostics = [toolFailure(definition.tool, `${run.stdout || ''}\n${run.stderr || ''}`, run.status)];
  }
  return { diagnostics };
}

function finalize(rawDiagnostics, skippedTools, started, budgetMs, coverage = {}) {
  const seen = new Set();
  const unique = [];
  for (const entry of rawDiagnostics) {
    if (!entry) continue;
    const key = `${entry.tool}:${entry.file}:${entry.line}:${entry.col}:${entry.code}:${entry.message}:${entry.severity}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(entry);
  }
  unique.sort(
    (left, right) =>
      left.file.localeCompare(right.file) ||
      left.line - right.line ||
      left.col - right.col ||
      left.tool.localeCompare(right.tool) ||
      left.code.localeCompare(right.code),
  );
  const diagnostics = unique.slice(0, MAX_DIAGNOSTICS);
  const totalRawErrors = rawDiagnostics.filter((entry) => entry?.severity === 'error').length;
  const durationMs = Date.now() - started;
  const uncheckedFiles = coverage.uncheckedFiles || [];
  const complete = coverage.truncated !== true && uncheckedFiles.length === 0;
  const status = totalRawErrors > 0 ? 'FAILED' : complete ? 'PASSED' : 'INCOMPLETE';
  const passed = status === 'PASSED';
  const block =
    status === 'PASSED'
      ? ''
      : status === 'INCOMPLETE'
        ? formatIncompleteBlock({
            selected: coverage.selected || [],
            requested: coverage.requested ?? null,
            truncated: coverage.truncated === true,
            uncheckedFiles,
            skippedTools,
            durationMs,
            budgetMs,
            maxFiles: coverage.maxFiles,
          })
        : formatPromptBlock({
            diagnostics,
            skippedTools,
            totalRawErrors,
            rawCount: rawDiagnostics.length,
            durationMs,
            budgetMs,
          });
  return {
    passed,
    status,
    complete,
    durationMs,
    skippedTools,
    diagnostics,
    totalRawErrors,
    uncheckedFiles,
    formattedPromptBlock: block,
  };
}

function formatIncompleteBlock({
  selected,
  requested,
  truncated,
  uncheckedFiles,
  skippedTools,
  durationMs,
  budgetMs,
  maxFiles,
}) {
  const checked = selected.length;
  const scope = requested == null ? `${checked} source file${checked === 1 ? '' : 's'}` : `${checked} of ${requested} requested file${requested === 1 ? '' : 's'}`;
  const lines = [
    `Static verification incomplete in ${durationMs}ms (budget ${budgetMs}ms): ${scope} checked.`,
  ];
  if (truncated) {
    lines.push(`- Stopped at maxFiles (${maxFiles}); more changed files were not checked.`);
  }
  for (const entry of uncheckedFiles.slice(0, 10)) {
    lines.push(`- ${entry.path || '(project)'}: ${entry.reason}`);
  }
  if (uncheckedFiles.length > 10) {
    lines.push(`- ${uncheckedFiles.length - 10} more unchecked file${uncheckedFiles.length - 10 === 1 ? '' : 's'}.`);
  }
  if (skippedTools.length) {
    lines.push('', `Skipped tools: ${skippedTools.map((entry) => `${entry.tool} (${entry.reason})`).join(', ')}`);
  }
  lines.push('', 'The full verifier must run before this change is considered green.');
  return lines.join('\n');
}

function formatPromptBlock({ diagnostics, skippedTools, totalRawErrors, rawCount, durationMs, budgetMs }) {
  const lines = [
    `Static verification failed in ${durationMs}ms (budget ${budgetMs}ms): ${totalRawErrors} error${
      totalRawErrors === 1 ? '' : 's'
    }.`,
  ];
  for (const entry of diagnostics) {
    lines.push(
      `- [${entry.tool}] ${entry.file || '(project)'}:${entry.line}:${entry.col} ${entry.code} (${entry.severity}) ${entry.message}`,
    );
  }
  const omitted = rawCount - diagnostics.length;
  if (omitted > 0) lines.push(`- ${omitted} more diagnostic${omitted === 1 ? '' : 's'} omitted.`);
  if (skippedTools.length) {
    lines.push('', `Skipped tools: ${skippedTools.map((entry) => `${entry.tool} (${entry.reason})`).join(', ')}`);
  }
  return lines.join('\n');
}

export class StaticVerificationGate {
  constructor(options = {}) {
    const {
      root = '.',
      budgetMs = DEFAULT_BUDGET_MS,
      maxFiles = DEFAULT_MAX_FILES,
      typecheck = true,
      tsconfig = null,
    } = typeof options === 'string' ? { root: options } : options || {};
    this.root = path.resolve(root);
    this.budgetMs = Math.max(200, Number(budgetMs) || DEFAULT_BUDGET_MS);
    this.maxFiles = Math.max(1, Number(maxFiles) || DEFAULT_MAX_FILES);
    this.typecheckEnabled = typecheck !== false;
    this.tsconfig = tsconfig ? path.resolve(this.root, tsconfig) : path.join(this.root, 'tsconfig.json');
  }

  selectFiles(files) {
    return this.selectFilesDetailed(files).selected;
  }

  selectFilesDetailed(files) {
    if (Array.isArray(files)) {
      // An empty turn is not an invitation to scan the whole repository.
      if (files.length === 0) {
        return { selected: [], requested: 0, truncated: false, uncheckedFiles: [] };
      }
      const selected = [];
      const uncheckedFiles = [];
      const seen = new Set();
      let requested = 0;
      let truncated = false;
      for (const file of files) {
        const absolute = path.resolve(this.root, String(file));
        const relative = normalizePath(this.root, absolute);
        if (seen.has(relative)) continue;
        seen.add(relative);
        requested += 1;
        if (!hasFile(absolute)) {
          uncheckedFiles.push({ path: relative, reason: 'does not exist' });
          continue;
        }
        if (isExcluded(relative)) {
          uncheckedFiles.push({ path: relative, reason: 'excluded from static verification' });
          continue;
        }
        if (!SOURCE_EXTENSIONS.has(path.extname(absolute).toLowerCase())) {
          uncheckedFiles.push({ path: relative, reason: 'not a supported source file' });
          continue;
        }
        if (selected.length >= this.maxFiles) {
          truncated = true;
          uncheckedFiles.push({ path: relative, reason: `maxFiles (${this.maxFiles}) reached` });
          continue;
        }
        selected.push(relative);
      }
      return { selected, requested, truncated, uncheckedFiles };
    }
    const walked = walkSourceFiles(this.root, this.maxFiles);
    return {
      selected: walked.files,
      requested: null,
      truncated: walked.truncated,
      uncheckedFiles: walked.truncated
        ? [{ path: '(additional source files)', reason: `maxFiles (${this.maxFiles}) reached` }]
        : [],
    };
  }

  check({ files } = {}) {
    const started = Date.now();
    const selection = this.selectFilesDetailed(files);
    const selected = selection.selected;
    const coverage = {
      selected,
      requested: selection.requested,
      truncated: selection.truncated,
      uncheckedFiles: selection.uncheckedFiles,
      maxFiles: this.maxFiles,
    };
    const rawDiagnostics = [];
    const skippedTools = [];
    const skip = (tool, reason) => skippedTools.push({ tool, reason });

    if (selected.length === 0) {
      for (const tool of ['tsc', ...LINTERS.map((entry) => entry.tool)]) skip(tool, 'no changed files');
      return finalize(rawDiagnostics, skippedTools, started, this.budgetMs, coverage);
    }

    const tsc = findTsc(this.root);
    const hasTsconfig = hasFile(this.tsconfig);
    const resolveImportsWithTsc = Boolean(tsc && (!hasTsconfig || !this.typecheckEnabled));
    let assetDeclarations = '';
    let syntaxErrorFiles = new Set();

    if (!tsc) {
      skip('tsc', 'typescript is not installed');
    } else {
      const syntaxBudget = remainingBudget(started, this.budgetMs, 120);
      if (syntaxBudget < 100) {
        skip('tsc', 'static budget exhausted before syntax check');
      } else {
        if (resolveImportsWithTsc) {
          try {
            assetDeclarations = writeAssetModuleDeclarations(this.root);
          } catch (error) {
            skip('tsc', `could not prepare import resolution: ${error.message}`);
          }
        }
        const run = spawnTool(
          process.execPath,
          [
            tsc,
            '--noEmit',
            // Without a project typecheck, this same pass resolves modules
            // with tsc. Otherwise keep it a parser-only pass so JSX and asset
            // imports do not become false type failures.
            ...(resolveImportsWithTsc ? ['--checkJs'] : ['--noCheck']),
            // TypeScript 7 refuses file arguments when it discovers a
            // tsconfig; --ignoreConfig keeps this a standalone pass.
            '--ignoreConfig',
            '--allowJs',
            '--jsx',
            'preserve',
            '--skipLibCheck',
            '--target',
            'ES2022',
            '--module',
            'ESNext',
            '--moduleResolution',
            'Bundler',
            '--pretty',
            'false',
            ...selected,
            ...(assetDeclarations ? [assetDeclarations] : []),
          ],
          { cwd: this.root, timeout: syntaxBudget },
        );
        if (isTimeout(run)) {
          skip('tsc', 'syntax check exceeded the static budget');
        } else if (run.error) {
          skip('tsc', `could not start: ${run.error.message}`);
        } else {
          const output = `${run.stdout || ''}\n${run.stderr || ''}`;
          const parsed = parseTscDiagnostics(output, this.root);
          const retained = resolveImportsWithTsc
            ? parsed.filter(
                (entry) => /^TS1\d{3}$/.test(entry.code) || isImportResolutionDiagnostic(entry),
              )
            : parsed;
          if (run.status !== 0 && parsed.length === 0) {
            retained.push(toolFailure('tsc', output, run.status));
          }
          rawDiagnostics.push(...retained);
          syntaxErrorFiles = new Set(
            retained.filter((entry) => /^TS1\d{3}$/.test(entry.code)).map((entry) => entry.file),
          );
        }
      }
    }

    // tsc suppresses module diagnostics when any file in the program fails to
    // parse, so retry imports on the parseable files after a syntax failure.
    if (resolveImportsWithTsc && syntaxErrorFiles.size > 0) {
      const importFiles = selected.filter((file) => !syntaxErrorFiles.has(file));
      const budget = remainingBudget(started, this.budgetMs, 150);
      if (importFiles.length === 0) {
        // Every selected file already failed parsing; there is nothing tsc can
        // resolve until those syntax errors are fixed.
      } else if (budget < 100) {
        skip('tsc', 'static budget exhausted before import resolution');
      } else {
        if (!assetDeclarations) {
          try {
            assetDeclarations = writeAssetModuleDeclarations(this.root);
          } catch (error) {
            skip('tsc', `could not prepare import resolution: ${error.message}`);
          }
        }
        if (assetDeclarations) {
          const run = spawnTool(
            process.execPath,
            [
              tsc,
              '--noEmit',
              '--allowJs',
              '--checkJs',
              '--ignoreConfig',
              '--jsx',
              'preserve',
              '--skipLibCheck',
              '--target',
              'ES2022',
              '--module',
              'ESNext',
              '--moduleResolution',
              'Bundler',
              '--pretty',
              'false',
              ...importFiles,
              assetDeclarations,
            ],
            { cwd: this.root, timeout: budget },
          );
          if (isTimeout(run)) {
            skip('tsc', 'import resolution exceeded the static budget');
          } else if (run.error) {
            skip('tsc', `could not start import resolution: ${run.error.message}`);
          } else {
            const output = `${run.stdout || ''}\n${run.stderr || ''}`;
            const parsed = parseTscDiagnostics(output, this.root);
            const imports = parsed.filter(isImportResolutionDiagnostic);
            if (run.status !== 0 && parsed.length === 0) {
              imports.push(toolFailure('tsc', output, run.status));
            }
            rawDiagnostics.push(...imports);
          }
        }
      }
    }

    const hasErrors = rawDiagnostics.some((entry) => entry.severity === 'error');
    if (hasErrors) {
      for (const definition of LINTERS) skip(definition.tool, 'syntax or import errors already failed');
    } else {
      for (const definition of LINTERS) {
        const timeout = remainingBudget(started, this.budgetMs, 80);
        if (timeout < 120) {
          skip(definition.tool, 'static budget exhausted');
          continue;
        }
        const result = runLinter(definition, this.root, selected, timeout);
        if (result.skipped) skip(result.skipped.tool, result.skipped.reason);
        else rawDiagnostics.push(...(result.diagnostics || []));
      }
    }

    if (!this.typecheckEnabled) {
      skip('tsc', 'project typecheck disabled');
    } else if (!hasTsconfig) {
      skip('tsc', 'no tsconfig.json; project typecheck skipped');
    } else if (!tsc) {
      // tsc was already reported as missing before the syntax pass.
    } else if (hasErrors) {
      skip('tsc', 'typecheck skipped after syntax or import errors');
    } else {
      const budget = remainingBudget(started, this.budgetMs);
      if (budget < 150) {
        skip('tsc', 'static budget exhausted before typecheck');
      } else {
        const infoDir = path.join(this.root, '.kiln', 'static');
        fs.mkdirSync(infoDir, { recursive: true });
        const run = spawnTool(
          process.execPath,
          [
            tsc,
            '--project',
            this.tsconfig,
            '--noEmit',
            '--pretty',
            'false',
            '--incremental',
            '--tsBuildInfoFile',
            path.join(infoDir, 'tsconfig.tsbuildinfo'),
          ],
          { cwd: this.root, timeout: budget },
        );
        if (isTimeout(run)) {
          skip('tsc', 'typecheck exceeded the static budget');
        } else if (run.error) {
          skip('tsc', `could not start: ${run.error.message}`);
        } else {
          const output = `${run.stdout || ''}\n${run.stderr || ''}`;
          const typeDiagnostics = parseTscDiagnostics(output, this.root);
          if (run.status !== 0 && typeDiagnostics.length === 0) {
            typeDiagnostics.push(toolFailure('tsc', output, run.status));
          }
          rawDiagnostics.push(...typeDiagnostics);
        }
      }
    }

    return finalize(rawDiagnostics, skippedTools, started, this.budgetMs, coverage);
  }

  verify(options = {}) {
    return this.check(options);
  }
}

export function createStaticVerificationGate(options) {
  return new StaticVerificationGate(options);
}
