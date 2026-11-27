import fs from 'node:fs';
import path from 'node:path';

/**
 * Package-install supply-chain guard.
 *
 * This module never installs anything. It parses an install command, verifies
 * each new registry package against npm metadata, flags likely typosquats and
 * peer conflicts, and returns a deterministic allow / warn_confirm / block
 * decision. Network failures fail closed; the caller decides whether to ask a
 * human or stop before running the shell command.
 */

const DEFAULT_REGISTRY = 'https://registry.npmjs.org';
const DEFAULT_DOWNLOADS = 'https://api.npmjs.org/downloads/point/last-week';
const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_MIN_AGE_DAYS = 30;
const DEFAULT_MIN_DOWNLOADS = 100;
const DEFAULT_BLOCK_AGE_DAYS = 7;
const DEFAULT_BLOCK_DOWNLOADS = 10;

const MANAGERS = {
  npm: new Set(['i', 'install', 'add']),
  pnpm: new Set(['i', 'install', 'add']),
  yarn: new Set(['add']),
  bun: new Set(['add', 'i', 'install']),
};

const VALUE_FLAGS = new Set([
  '--registry',
  '--tag',
  '--prefix',
  '--cache',
  '--cwd',
  '--dir',
  '--omit',
  '--include',
  '--filter',
  '--workspace',
  '-w',
  '--save-prefix',
  '--install-strategy',
]);

const LOCAL_SPEC = /^(?:file:|link:|workspace:|portal:|\.{0,2}[\\/]|git\+|https?:|ssh:)/i;

// A small curated set catches the highest-value slopsquat targets without
// pretending to be a complete popularity database. Project dependencies are
// added at runtime, so project-specific names are covered too.
export const POPULAR_PACKAGES = [
  'react',
  'react-dom',
  'next',
  'vue',
  'svelte',
  'angular',
  'express',
  'fastify',
  'koa',
  'hono',
  'lodash',
  'axios',
  'zod',
  'typescript',
  'vite',
  'webpack',
  'rollup',
  'esbuild',
  'tailwindcss',
  'postcss',
  'autoprefixer',
  'eslint',
  'prettier',
  'biome',
  'jest',
  'vitest',
  'mocha',
  'playwright',
  'puppeteer',
  'jsdom',
  'dotenv',
  'cors',
  'helmet',
  'mongoose',
  'prisma',
  'drizzle-orm',
  'sequelize',
  'pg',
  'mysql2',
  'redis',
  'socket.io',
  'ws',
  'zustand',
  'redux',
  'react-redux',
  'react-router',
  'react-router-dom',
  'framer-motion',
  'motion',
  'clsx',
  'classnames',
  'lucide-react',
  'date-fns',
  'dayjs',
  'uuid',
  'nanoid',
  'commander',
  'chalk',
  'ora',
  'inquirer',
  'yargs',
  'sharp',
  'jimp',
  'marked',
  'remark',
  'unified',
  'cheerio',
  'zod-to-json-schema',
  'openai',
  'anthropic',
  'langchain',
  'ai',
  'stripe',
  'resend',
];

function clean(value, limit = 500) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, limit);
}

function finite(value, fallback = 0) {
  return Number.isFinite(Number(value)) ? Number(value) : fallback;
}

function unique(values) {
  return [...new Set(values.filter(Boolean))];
}

function tokenize(command) {
  const tokens = [];
  const source = String(command || '');
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let match;
  while ((match = re.exec(source))) tokens.push(match[1] ?? match[2] ?? match[3]);
  return tokens;
}

function splitSegments(tokens) {
  const segments = [];
  let current = [];
  for (const token of tokens) {
    if (['&&', '||', ';', '|'].includes(token)) {
      if (current.length) segments.push(current);
      current = [];
      continue;
    }
    current.push(token);
  }
  if (current.length) segments.push(current);
  return segments;
}

function parseSpec(spec) {
  const raw = String(spec || '').trim();
  if (!raw) return null;
  if (LOCAL_SPEC.test(raw)) return { name: raw, version: null, local: true };
  if (raw.startsWith('-')) return null;
  let name = raw;
  let version = null;
  if (raw.startsWith('@')) {
    const slash = raw.indexOf('/');
    if (slash < 0) return { name: raw, version: null, invalid: true };
    const at = raw.indexOf('@', slash);
    if (at > slash) {
      name = raw.slice(0, at);
      version = raw.slice(at + 1) || null;
    }
  } else {
    const at = raw.indexOf('@');
    if (at > 0) {
      name = raw.slice(0, at);
      version = raw.slice(at + 1) || null;
    }
  }
  return {
    name,
    version,
    local: Boolean(version && LOCAL_SPEC.test(version)),
    alias: Boolean(version && /^npm:/i.test(version)),
  };
}

function parseSegment(tokens) {
  if (!tokens.length) return null;
  const manager = String(tokens[0] || '').toLowerCase();
  if (!MANAGERS[manager]) return null;
  const subcommand = String(tokens[1] || '').toLowerCase();
  if (!MANAGERS[manager].has(subcommand)) return null;
  const flags = [];
  const specs = [];
  let saveDev = false;
  let saveExact = false;
  let global = false;
  let workspace = null;
  let stopFlags = false;
  for (let index = 2; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!stopFlags && token === '--') {
      stopFlags = true;
      continue;
    }
    if (!stopFlags && token.startsWith('-')) {
      flags.push(token);
      const equals = token.indexOf('=');
      const flag = equals >= 0 ? token.slice(0, equals) : token;
      if (['-D', '--save-dev', '--dev', '-d'].includes(flag)) saveDev = true;
      if (['-E', '--save-exact'].includes(flag)) saveExact = true;
      if (['-g', '--global'].includes(flag)) global = true;
      if (flag === '--workspace' || flag === '-w') {
        if (equals >= 0) workspace = token.slice(equals + 1);
        else if (tokens[index + 1] && !tokens[index + 1].startsWith('-')) workspace = tokens[++index];
      } else if (equals < 0 && VALUE_FLAGS.has(flag) && tokens[index + 1] && !tokens[index + 1].startsWith('-')) {
        index += 1;
      }
      continue;
    }
    const spec = parseSpec(token);
    if (spec) specs.push(spec);
  }
  return {
    manager,
    subcommand,
    flags,
    spec: specs,
    saveDev,
    saveExact,
    global,
    workspace,
  };
}

export function parseInstallCommands(command) {
  const segments = splitSegments(tokenize(command));
  return segments.map(parseSegment).filter(Boolean);
}

/** Parse the first install segment, or null when this is not an install. */
export function parseInstallCommand(command) {
  return parseInstallCommands(command)[0] || null;
}

export function isPackageInstallCommand(command) {
  return parseInstallCommands(command).length > 0;
}

function versionOf(value) {
  return String(value || '').match(/(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
}

function majorOf(value) {
  const match = versionOf(value);
  return match ? Number(match[1]) : null;
}

function majorBump(requested, installed) {
  const next = majorOf(requested);
  const current = majorOf(installed);
  return next != null && current != null && next > current;
}

function compareVersions(left, right) {
  const a = String(left || '').replace(/^v/, '').split(/[.+-]/).map((part) => Number(part) || 0);
  const b = String(right || '').replace(/^v/, '').split(/[.+-]/).map((part) => Number(part) || 0);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    if ((a[index] || 0) !== (b[index] || 0)) return (a[index] || 0) - (b[index] || 0);
  }
  return 0;
}

function rangeSatisfiesMajor(range, installed) {
  const value = String(range || '').trim();
  const major = majorOf(installed);
  if (major == null) return false;
  if (!value || value === '*' || /^x$/i.test(value)) return true;
  if (/\|\|/.test(value)) return value.split('||').some((part) => rangeSatisfiesMajor(part, installed));
  const match = value.match(/(\^|~|>=|>|<=|<|=)?\s*v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
  if (!match) return true;
  const operator = match[1] || '';
  const wanted = Number(match[2]);
  if (operator === '^') return wanted === major;
  if (operator === '~') return wanted === major;
  if (operator === '>=') return major >= wanted;
  if (operator === '>') return major > wanted;
  if (operator === '<=') return major <= wanted;
  if (operator === '<') return major < wanted;
  return wanted === major;
}

function levenshtein(left, right) {
  const a = String(left);
  const b = String(right);
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      current[j] = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return previous[b.length];
}

function nearestTyposquat(name, candidates) {
  const target = String(name || '').toLowerCase();
  if (!target || candidates.has(target)) return null;
  for (const candidate of candidates) {
    if (!candidate || candidate === target) continue;
    const distance = levenshtein(target, candidate);
    if ((target.length >= 8 && distance <= 2) || (target.length >= 4 && distance === 1)) return candidate;
  }
  return null;
}

function readPackageJson({ cwd, packageJson, packageJsonPath }) {
  if (packageJson && typeof packageJson === 'object') return packageJson;
  const file = packageJsonPath || path.join(cwd || process.cwd(), 'package.json');
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
}

function projectVersions(pkg) {
  return {
    ...(pkg.peerDependencies || {}),
    ...(pkg.devDependencies || {}),
    ...(pkg.dependencies || {}),
  };
}

function fetchWithTimeout(fetchImpl, url, timeoutMs) {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller?.abort();
      reject(new Error(`registry request timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });
  const request = Promise.resolve().then(() =>
    fetchImpl(url, {
      signal: controller?.signal,
      headers: { accept: 'application/json', 'user-agent': 'Kiln-PackageInstallGuard/1' },
    }),
  );
  return Promise.race([request, timeout]).finally(() => clearTimeout(timer));
}

async function readJson(response) {
  if (!response) return null;
  if (response.status === 404) return null;
  if (!response.ok && response.status >= 400) {
    throw new Error(`registry returned ${response.status}`);
  }
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function emptySummary(command, applicable = false) {
  return {
    applicable,
    command: String(command || ''),
    ok: true,
    decision: 'allow',
    requiresConfirmation: false,
    parsers: [],
    packages: [],
    allowed: [],
    warnings: [],
    blocked: [],
    skipped: [],
    reasons: [],
    confirmations: [],
  };
}

export class PackageInstallBlockedError extends Error {
  constructor(summary) {
    const names = (summary?.blocked || []).map((entry) => entry.packageName).join(', ');
    super(`Package install blocked${names ? `: ${names}` : ''}`);
    this.name = 'PackageInstallBlockedError';
    this.code = 'PACKAGE_INSTALL_BLOCKED';
    this.summary = summary;
    this.results = summary?.packages || [];
  }
}

export class PackageInstallGuard {
  constructor(options = {}) {
    this.cwd = path.resolve(options.cwd || process.cwd());
    this.packageJson = options.packageJson || null;
    this.packageJsonPath = options.packageJsonPath || null;
    this.fetchImpl = options.fetchImpl || options.fetch || globalThis.fetch?.bind(globalThis);
    this.registryUrl = String(options.registryUrl || DEFAULT_REGISTRY).replace(/\/+$/, '');
    this.downloadsUrl = String(options.downloadsUrl || DEFAULT_DOWNLOADS).replace(/\/+$/, '');
    this.timeoutMs = Math.max(100, Number(options.timeoutMs) || DEFAULT_TIMEOUT_MS);
    this.now = options.now || (() => Date.now());
    this.minAgeDays = Number.isFinite(Number(options.minAgeDays))
      ? Math.max(0, Number(options.minAgeDays))
      : DEFAULT_MIN_AGE_DAYS;
    this.minWeeklyDownloads = Number.isFinite(Number(options.minWeeklyDownloads))
      ? Math.max(0, Number(options.minWeeklyDownloads))
      : DEFAULT_MIN_DOWNLOADS;
    this.blockAgeDays = Number.isFinite(Number(options.blockAgeDays))
      ? Math.max(0, Number(options.blockAgeDays))
      : DEFAULT_BLOCK_AGE_DAYS;
    this.blockDownloads = Number.isFinite(Number(options.blockDownloads))
      ? Math.max(0, Number(options.blockDownloads))
      : DEFAULT_BLOCK_DOWNLOADS;
    this.popular = new Set(
      [...POPULAR_PACKAGES, ...(Array.isArray(options.popularPackages) ? options.popularPackages : [])]
        .map((name) => String(name).toLowerCase())
        .filter(Boolean),
    );
    this.registryCache = new Map();
    this.downloadCache = new Map();
  }

  clearCache() {
    this.registryCache.clear();
    this.downloadCache.clear();
    return this;
  }

  packageVersions() {
    return projectVersions(readPackageJson(this));
  }

  peerCandidates() {
    return new Set([
      ...this.popular,
      ...Object.keys(this.packageVersions()).map((name) => name.toLowerCase()),
    ]);
  }

  async registryDocument(name) {
    const key = String(name);
    if (!this.registryCache.has(key)) {
      this.registryCache.set(
        key,
        (async () => {
          if (typeof this.fetchImpl !== 'function') throw new Error('no fetch implementation');
          const response = await fetchWithTimeout(
            this.fetchImpl,
            `${this.registryUrl}/${encodeURIComponent(key)}`,
            this.timeoutMs,
          );
          return readJson(response);
        })(),
      );
    }
    return this.registryCache.get(key);
  }

  async weeklyDownloads(name) {
    const key = String(name);
    if (!this.downloadCache.has(key)) {
      this.downloadCache.set(
        key,
        (async () => {
          if (typeof this.fetchImpl !== 'function') throw new Error('no fetch implementation');
          const response = await fetchWithTimeout(
            this.fetchImpl,
            `${this.downloadsUrl}/${encodeURIComponent(key)}`,
            this.timeoutMs,
          );
          const data = await readJson(response);
          if (Array.isArray(data?.downloads)) {
            return data.downloads.reduce((total, entry) => total + finite(entry?.downloads), 0);
          }
          return data && Number.isFinite(Number(data.downloads)) ? Number(data.downloads) : null;
        })(),
      );
    }
    return this.downloadCache.get(key);
  }

  async auditPackage(packageName, requestedVersion = 'latest', context = {}) {
    const name = String(packageName || '').trim();
    const version = requestedVersion == null || requestedVersion === '' ? 'latest' : String(requestedVersion);
    const result = {
      packageName: name,
      requestedVersion: version,
      decision: 'allow',
      reasons: [],
      peerWarnings: [],
    };
    if (!name) {
      return { ...result, decision: 'block', reasons: ['empty package name'] };
    }
    if (!/^(?:@[a-z0-9._~-]+\/)?[a-z0-9._~-]+$/i.test(name)) {
      return { ...result, decision: 'block', reasons: ['invalid npm package name'] };
    }

    const installed = context.installed || this.packageVersions()[name];
    if (installed && !context.forceMajor && !majorBump(installed, version)) {
      return {
        ...result,
        decision: 'allow',
        skipped: true,
        reasons: [`already installed as ${installed}`],
      };
    }

    const target = nearestTyposquat(name, this.peerCandidates());
    if (target) {
      result.typosquatTarget = target;
      result.reasons.push(`looks like a typosquat of "${target}"`);
      result.decision = 'block';
    }

    let document;
    let downloads;
    try {
      document = await this.registryDocument(name);
      downloads = await this.weeklyDownloads(name);
    } catch (error) {
      result.decision = 'block';
      result.reasons.push(`registry verification failed: ${clean(error?.message || error, 180)}`);
      return result;
    }
    if (!document) {
      result.decision = 'block';
      result.reasons.push('package does not exist in the npm registry');
      return result;
    }

    const distTags = document['dist-tags'] && typeof document['dist-tags'] === 'object'
      ? document['dist-tags']
      : {};
    const latest = clean(distTags.latest || document.version || '', 80) || undefined;
    result.latestVersion = latest;
    if (downloads != null) result.weeklyDownloads = downloads;

    const versions = document.versions && typeof document.versions === 'object' ? document.versions : {};
    const exact = version !== 'latest' && !/[\^~*<>=|]/.test(version) ? versions[version] : null;
    const inspectedVersion = exact || versions[latest] || null;
    if (version !== 'latest' && !/[\^~*<>=|]/.test(version) && !exact) {
      result.reasons.push(`version ${version} is not published`);
      result.decision = 'block';
    }
    if (inspectedVersion?.deprecated) {
      result.reasons.push(`version is deprecated: ${clean(inspectedVersion.deprecated, 160)}`);
      if (result.decision === 'allow') result.decision = 'warn_confirm';
    }

    const created = Date.parse(document.time?.created || document.time?.[latest] || '');
    if (Number.isFinite(created)) {
      result.createdDaysAgo = Math.max(0, Math.floor((this.now() - created) / 86_400_000));
      if (result.createdDaysAgo < this.blockAgeDays) {
        result.reasons.push(`package is only ${result.createdDaysAgo} day(s) old`);
        result.decision = 'block';
      } else if (result.createdDaysAgo < this.minAgeDays) {
        result.reasons.push(`package is newer than ${this.minAgeDays} days`);
        if (result.decision === 'allow') result.decision = 'warn_confirm';
      }
    }

    if (downloads != null) {
      if (downloads < this.blockDownloads) {
        result.reasons.push(`only ${downloads} weekly download(s)`);
        result.decision = 'block';
      } else if (downloads < this.minWeeklyDownloads) {
        result.reasons.push(`low weekly downloads (${downloads})`);
        if (result.decision === 'allow') result.decision = 'warn_confirm';
      }
    }

    const installedVersions = context.projectVersions || this.packageVersions();
    const peers = inspectedVersion?.peerDependencies && typeof inspectedVersion.peerDependencies === 'object'
      ? inspectedVersion.peerDependencies
      : {};
    const optionalPeers = inspectedVersion?.peerDependenciesMeta || {};
    for (const [peer, range] of Object.entries(peers)) {
      if (optionalPeers?.[peer]?.optional) continue;
      const installedRange = installedVersions[peer];
      if (!installedRange) {
        result.peerWarnings.push(`peer ${peer}@${range} is not installed`);
        continue;
      }
      if (!rangeSatisfiesMajor(range, installedRange)) {
        result.peerWarnings.push(`peer ${peer}@${range} conflicts with installed ${peer}@${installedRange}`);
      }
    }
    if (result.peerWarnings.length) {
      result.reasons.push(...result.peerWarnings);
      if (result.decision === 'allow') result.decision = 'warn_confirm';
    }

    if (!result.reasons.length) result.reasons.push('registry, age, downloads and peers look safe');
    return result;
  }

  async auditCommand(command, context = {}) {
    const summary = emptySummary(command);
    const parsed = parseInstallCommands(command);
    summary.applicable = parsed.length > 0;
    summary.parsers = parsed;
    if (!parsed.length) return summary;

    const project = readPackageJson(this);
    const installed = projectVersions(project);
    for (const segment of parsed) {
      if (segment.global) {
        const blocked = {
          packageName: segment.spec.map((entry) => entry.name).filter(Boolean).join(', ') || '(global)',
          requestedVersion: 'latest',
          decision: 'block',
          reasons: ['global package installs are disabled by the project guard'],
          peerWarnings: [],
        };
        summary.blocked.push(blocked);
        summary.packages.push(blocked);
        continue;
      }
      for (const spec of segment.spec) {
        if (spec.local) {
          summary.skipped.push({ packageName: spec.name, reason: 'local or non-registry specifier' });
          continue;
        }
        if (spec.alias) {
          summary.skipped.push({ packageName: spec.name, reason: 'npm alias specifier is not audited automatically' });
          continue;
        }
        const current = installed[spec.name];
        const requested = spec.version || 'latest';
        if (current && !majorBump(requested, current)) {
          summary.skipped.push({
            packageName: spec.name,
            reason: `already installed as ${current}`,
          });
          continue;
        }
        const result = await this.auditPackage(spec.name, requested, {
          installed: current,
          projectVersions: installed,
          forceMajor: Boolean(current && majorBump(requested, current)),
        });
        if (result.skipped) {
          summary.skipped.push({ packageName: result.packageName, reason: result.reasons[0] });
          continue;
        }
        summary.packages.push(result);
        if (result.decision === 'block') summary.blocked.push(result);
        else if (result.decision === 'warn_confirm') summary.warnings.push(result);
        else summary.allowed.push(result);
      }
    }

    if (summary.blocked.length) summary.decision = 'block';
    else if (summary.warnings.length) summary.decision = 'warn_confirm';
    else summary.decision = 'allow';
    summary.ok = summary.decision === 'allow';
    // A blocked package wins the decision, but warnings still need a human
    // decision if the blocked package is removed or replaced.
    summary.requiresConfirmation = summary.warnings.length > 0;
    summary.confirmations = summary.warnings.map((entry) => ({
      packageName: entry.packageName,
      reasons: entry.reasons,
    }));
    summary.reasons = unique([
      ...summary.blocked.flatMap((entry) => entry.reasons),
      ...summary.warnings.flatMap((entry) => entry.reasons),
      ...summary.skipped.map((entry) => entry.reason),
    ]);
    return summary;
  }

  check(command, context = {}) {
    return this.auditCommand(command, context);
  }

  guard(command, context = {}) {
    return this.auditCommand(command, context);
  }

  guardCommand(command, context = {}) {
    return this.auditCommand(command, context);
  }

  audit(command, context = {}) {
    return this.auditCommand(command, context);
  }

  checkInstall(command, context = {}) {
    return this.auditCommand(command, context);
  }

  evaluate(command, context = {}) {
    return this.auditCommand(command, context);
  }

  async assertSafe(command, context = {}) {
    const summary = await this.auditCommand(command, context);
    if (summary.decision === 'block') throw new PackageInstallBlockedError(summary);
    return summary;
  }
}

export function createPackageInstallGuard(options = {}) {
  return new PackageInstallGuard(options);
}

export async function auditInstallCommand(command, options = {}) {
  return new PackageInstallGuard(options).auditCommand(command);
}

export default PackageInstallGuard;
