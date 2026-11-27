import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Project-local mistake memory.
 *
 * A user correction or an auditor's verified fix becomes one durable bullet in
 * `.kiln/rules.md`. The file deliberately stays plain Markdown: the existing
 * escalation breaker can read it without depending on this module, and a human
 * can review or edit the rules. Metadata is embedded at the end of each bullet
 * so rewrites remain deterministic.
 */

const DEFAULT_FILE = '.kiln/rules.md';
const DEFAULT_MAX_RULES = 50;
const DEFAULT_MAX_PROMPT_CHARS = 1_600;
const TITLE_MAX = 72;
const TEXT_MAX = 600;
const SOURCE_ORDER = ['user', 'auditor', 'verifier', 'build', 'import'];

function clean(value, limit = TEXT_MAX) {
  return String(value ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, limit);
}

function unique(values, limit = 20) {
  return [...new Set(values.map((value) => clean(value, 80)).filter(Boolean))].slice(0, limit);
}

function normalizeSource(value) {
  const source = clean(value || 'user', 40).toLowerCase();
  if (SOURCE_ORDER.includes(source)) return source;
  if (/audit|frontier|teacher/.test(source)) return 'auditor';
  if (/verify|test|lint|build/.test(source)) return 'verifier';
  return 'user';
}

function normalizeTags(value) {
  if (Array.isArray(value)) return unique(value.map((tag) => String(tag)), 12);
  if (!value) return [];
  return unique(String(value).split(/[,\s]+/), 12);
}

function idFor(title, rule) {
  return crypto.createHash('sha1').update(`${title}\n${rule}`).digest('hex').slice(0, 10);
}

function parseMetadata(line) {
  const match = String(line).match(
    /^-\s+(?:\*\*(.*?)\*\*\s+—\s+)?(.*?)(?:\s+\(mistake:\s*(.*?);\s*source:\s*([^;)]+);\s*seen:\s*(\d+)(?:;\s*tags:\s*([^;)]*))?(?:;\s*id:\s*([a-z0-9]+))?;\s*updated:\s*([^)]+)\))?$/,
  );
  if (!match && !/^-\s+/.test(String(line))) return null;
  const body = clean(match?.[2] || String(line).replace(/^\s*[-*]\s*/, ''), TEXT_MAX);
  if (!body) return null;
  const title = clean(match?.[1] || body, TITLE_MAX) || 'Project rule';
  const rule = body;
  const mistake = clean(match?.[3] || '', TEXT_MAX);
  const source = normalizeSource(match?.[4] || 'import');
  const occurrences = Math.max(1, Math.trunc(Number(match?.[5]) || 1));
  const tags = normalizeTags(match?.[6] || '');
  const id = clean(match?.[7] || idFor(title, rule), 20);
  const updatedAt = clean(match?.[8] || '', 40) || new Date(0).toISOString();
  return {
    id,
    title,
    rule,
    mistake,
    source,
    tags,
    occurrences,
    createdAt: updatedAt,
    updatedAt,
    lastSeenAt: updatedAt,
  };
}

function parseRules(body) {
  const rules = [];
  for (const line of String(body || '').split(/\r?\n/)) {
    if (!line.trim().startsWith('-')) continue;
    const parsed = parseMetadata(line.trim());
    if (parsed) rules.push(parsed);
  }
  return rules;
}

function formatRule(rule) {
  const title = clean(rule.title || rule.rule, TITLE_MAX) || 'Project rule';
  const body = clean(rule.rule, TEXT_MAX);
  const mistake = clean(rule.mistake, TEXT_MAX);
  const tags = normalizeTags(rule.tags).join(',');
  return `- **${title}** — ${body} (mistake: ${mistake}; source: ${normalizeSource(rule.source)}; seen: ${Math.max(
    1,
    Math.trunc(Number(rule.occurrences) || 1),
  )}; tags: ${tags}; id: ${clean(rule.id, 20) || idFor(title, body)}; updated: ${clean(
    rule.updatedAt || new Date().toISOString(),
    40,
  )})`;
}

function renderRules(rules) {
  // Keep this file machine-readable for the escalation breaker: every
  // non-heading, non-blank line must be a project rule bullet.
  const lines = ['# Kiln project rules', ''];
  for (const rule of rules) lines.push(formatRule(rule));
  return `${lines.join('\n').trim()}\n`;
}

function tokenize(text) {
  return [
    ...new Set(
      String(text || '')
        .toLowerCase()
        .match(/[a-z0-9][a-z0-9'_-]{1,40}/g) || [],
    ),
  ];
}

function ruleScore(rule, tokens) {
  if (!tokens.length) return 1;
  const haystack = tokenize(`${rule.title} ${rule.rule} ${rule.mistake} ${rule.tags.join(' ')}`);
  let score = 0;
  for (const token of tokens) if (haystack.some((word) => word === token || word.startsWith(token))) score += 2;
  return score + Math.min(5, rule.occurrences || 1) * 0.1;
}

export class ProjectRulesMemory {
  constructor(options = {}) {
    if (typeof options === 'string') options = { file: options };
    const root = options.cwd || options.root || process.cwd();
    this.root = path.resolve(root);
    this.file = path.resolve(
      this.root,
      options.file || options.rulesFile || options.path || DEFAULT_FILE,
    );
    this.maxRules = Math.max(1, Math.trunc(Number(options.maxRules) || DEFAULT_MAX_RULES));
    this.maxPromptChars = Math.max(120, Number(options.maxPromptChars) || DEFAULT_MAX_PROMPT_CHARS);
    this.now = options.now || (() => new Date());
  }

  get path() {
    return this.file;
  }

  read() {
    try {
      return parseRules(fs.readFileSync(this.file, 'utf8')).sort(
        (left, right) => (right.occurrences || 1) - (left.occurrences || 1) ||
          String(right.updatedAt).localeCompare(String(left.updatedAt)),
      );
    } catch {
      return [];
    }
  }

  get rules() {
    return this.read();
  }

  remember(input, context = {}) {
    const value =
      typeof input === 'string'
        ? { rule: input, ...(context && typeof context === 'object' ? context : {}) }
        : input || {};
    const mistake = clean(value.mistake || value.error || value.signature || value.problem || '');
    const rule = clean(
      value.rule || value.fix || value.correction || value.resolution || value.lesson || mistake,
    );
    if (!rule) throw new Error('ProjectRulesMemory.remember requires a rule or mistake');
    const title = clean(value.title || rule, TITLE_MAX) || 'Project rule';
    const source = normalizeSource(value.source || 'user');
    const tags = normalizeTags(value.tags);
    const timestamp = this.now();
    const at = (timestamp instanceof Date ? timestamp : new Date(timestamp)).toISOString();
    const rules = this.read();
    const key = `${rule.toLowerCase()}|${mistake.toLowerCase()}`;
    const existing = rules.find(
      (entry) => `${entry.rule.toLowerCase()}|${entry.mistake.toLowerCase()}` === key ||
        (!mistake && entry.rule.toLowerCase() === rule.toLowerCase()),
    );
    let merged = false;
    let stored;
    if (existing) {
      merged = true;
      existing.occurrences = Math.max(1, existing.occurrences || 1) + Math.max(1, Number(value.occurrences) || 1);
      existing.updatedAt = at;
      existing.lastSeenAt = at;
      existing.mistake = mistake || existing.mistake;
      existing.rule = rule;
      existing.title = title;
      existing.tags = unique([...existing.tags, ...tags], 12);
      if (source === 'user' || SOURCE_ORDER.indexOf(source) < SOURCE_ORDER.indexOf(existing.source)) {
        existing.source = source;
      }
      stored = existing;
    } else {
      stored = {
        id: idFor(title, rule),
        title,
        rule,
        mistake,
        source,
        tags,
        occurrences: Math.max(1, Number(value.occurrences) || 1),
        createdAt: at,
        updatedAt: at,
        lastSeenAt: at,
      };
      rules.push(stored);
    }

    const kept = [...rules]
      .sort(
        (left, right) =>
          (left.source === 'user' ? -1 : 0) - (right.source === 'user' ? -1 : 0) ||
          (right.occurrences || 1) - (left.occurrences || 1) ||
          String(right.updatedAt).localeCompare(String(left.updatedAt)),
      )
      .slice(0, this.maxRules);
    this.write(kept);
    return { rule: stored, added: !merged, merged, total: kept.length };
  }

  add(input, context = {}) {
    return this.remember(input, context);
  }

  capture(input, context = {}) {
    return this.remember(input, context);
  }

  save(input, context = {}) {
    if (input === undefined) return this.write();
    return this.remember(input, context);
  }

  addRule(input) {
    return this.remember(input);
  }

  recordMistake(input) {
    return this.remember(input);
  }

  rememberMany(inputs) {
    return (Array.isArray(inputs) ? inputs : []).map((input) => this.remember(input));
  }

  distillMistakes(inputs) {
    return this.rememberMany(inputs);
  }

  getRules() {
    return this.read();
  }

  getPrompt(options = {}) {
    return this.prompt(options);
  }

  rulesForPrompt(options = {}) {
    return this.prompt(options);
  }

  learn(input) {
    return this.remember(input);
  }

  record(input) {
    return this.remember(input);
  }

  addMistake(input) {
    return this.remember(input);
  }

  distill(input) {
    return this.remember(input);
  }

  write(rules = this.read()) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const body = renderRules(
      [...rules].slice(0, this.maxRules).sort(
        (left, right) =>
          String(right.updatedAt).localeCompare(String(left.updatedAt)) ||
          (right.occurrences || 1) - (left.occurrences || 1),
      ),
    );
    const temporary = `${this.file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(temporary, body, 'utf8');
    try {
      fs.renameSync(temporary, this.file);
    } catch {
      fs.writeFileSync(this.file, body, 'utf8');
      try {
        fs.rmSync(temporary, { force: true });
      } catch {
        // best-effort cleanup
      }
    }
    return rules;
  }

  clear() {
    this.write([]);
    return this;
  }

  relevant(query, { limit = 8, tags = [] } = {}) {
    const wantedTags = new Set(normalizeTags(tags));
    const tokens = tokenize(query);
    return this.read()
      .filter((rule) => !wantedTags.size || rule.tags.some((tag) => wantedTags.has(tag)))
      .map((rule) => ({ rule, score: ruleScore(rule, tokens) }))
      .filter((entry) => !tokens.length || entry.score > 0)
      .sort((left, right) => right.score - left.score)
      .slice(0, Math.max(1, limit))
      .map((entry) => entry.rule);
  }

  prompt({ maxChars = this.maxPromptChars, maxRules = 12, query = '', tags = [] } = {}) {
    const rules = query || tags.length ? this.relevant(query, { limit: maxRules, tags }) : this.read().slice(0, maxRules);
    if (!rules.length) return '';
    const lines = ['Project rules from .kiln/rules.md:', ...rules.map((rule) => `- ${clean(rule.rule, 240)}`)];
    let text = lines.join('\n');
    if (text.length <= maxChars) return text;
    text = text.slice(0, Math.max(0, maxChars - 42)).replace(/\s+\S*$/, '');
    return `${text}\n… [project rules truncated]`;
  }

  toPrompt(options = {}) {
    return this.prompt(options);
  }
}

export function readProjectRules(file) {
  try {
    return parseRules(fs.readFileSync(file, 'utf8'));
  } catch {
    return [];
  }
}

export function createProjectRulesMemory(options = {}) {
  return new ProjectRulesMemory(options);
}

export { formatRule, parseRules };

export default ProjectRulesMemory;
