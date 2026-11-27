import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseRules } from '../memory/project-rules.mjs';

/**
 * Escalation circuit breaker for a single repair subtask.
 *
 * A drafting model can keep producing patches that fail the same way. This
 * breaker counts those attempts in code, independent of any prompt, and opens
 * once a repeat/consecutive/total threshold is crossed. While open it refuses
 * further drafting attempts and can produce one complete EscalationPacket for
 * the frontier auditor.
 *
 * It deliberately does not execute retries, call a model, or choose a provider.
 * The orchestrator remains the owner of that policy.
 */

export const CIRCUIT_STATES = Object.freeze(['closed', 'open', 'half-open']);

export const DEFAULT_CIRCUIT_OPTIONS = Object.freeze({
  /** Identical failure signatures needed to trip. */
  maxRepeatedFailures: 2,
  /** Consecutive failures needed to trip, even with different signatures. */
  maxConsecutiveFailures: 3,
  /** Failures in the whole run needed to trip. */
  maxTotalFailures: 6,
  /** Optional subtask iteration cap; null means use the other limits. */
  maxSubtaskIterations: null,
  /** Optional token budget; ignored when null/undefined/0. */
  maxTokens: null,
  /** Optional workspace used to load `.kiln/rules.md` for the packet. */
  workspaceRoot: null,
  /** Relative rules file read when the caller does not supply projectRules. */
  rulesFile: '.kiln/rules.md',
});

function hash(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex').slice(0, 16);
}

function canonical(value) {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, Object.keys(value).sort());
  } catch {
    return String(value);
  }
}

function text(value, limit = 2_000) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, limit);
}

function exactText(value, limit = 20_000) {
  return String(value ?? '').trim().slice(0, limit);
}

function summaryOf(value) {
  if (Array.isArray(value)) {
    return value
      .slice(0, 8)
      .map((entry) => {
        if (!entry || typeof entry !== 'object') return text(entry, 300);
        return text(
          [entry.code, entry.stage, entry.file, entry.message].filter(Boolean).join(': '),
          300,
        );
      })
      .filter(Boolean)
      .join('\n');
  }
  if (value instanceof Error) return text(`${value.name}: ${value.message}`);
  return text(value, 2_000);
}

function parseJsonArray(value) {
  if (Array.isArray(value)) return value;
  if (typeof value !== 'string') return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function normalizeSource(value, diagnostics = '') {
  const explicit = String(value || '').toLowerCase();
  if (explicit) return explicit;
  const probe = `${diagnostics}`.toLowerCase();
  if (/typecheck|compile|typescript|tsc|build|syntax|import/.test(probe)) return 'compiler';
  if (/runtime|uncaught|exception|console|network|apply/.test(probe)) return 'runtime';
  if (/visual|layout|overflow|contrast|screenshot|design/.test(probe)) return 'visual';
  if (/qa|interaction|acceptance|ui/.test(probe)) return 'qa';
  return 'unknown';
}

function normalizeAttempt(input, fallbackNumber = 1) {
  let entry;
  if (typeof input === 'string') {
    entry = { signature: input, rawSummary: input, diagnostics: '' };
  } else if (input instanceof Error) {
    entry = {
      errorSignature: hash(`error:${input.name}:${input.message}`),
      rawSummary: `${input.name}: ${input.message}`,
      diagnostics: input.message,
    };
  } else if (Array.isArray(input)) {
    entry = { diagnostics: input, rawSummary: summaryOf(input) };
  } else {
    entry = input && typeof input === 'object' ? input : {};
  }
  const rawDiagnostics =
    entry.diagnostics ?? entry.diagnostic ?? entry.error ?? entry.fullDiagnostics ?? '';
  const rawPatch = entry.patch ?? entry.actions ?? entry.diff ?? '';
  const diagnostics = canonical(rawDiagnostics);
  const suppliedSignature = text(entry.errorSignature ?? entry.signature, 300);
  const signature = suppliedSignature || hash(`${diagnostics}|${canonical(rawPatch)}`);
  const suppliedSummary = entry.rawSummary ?? entry.summary;
  const rawSummary = text(
    suppliedSummary ?? summaryOf(rawDiagnostics) ?? entry.message ?? signature,
    2_000,
  );
  const attemptNumber = Number(entry.attemptNumber);
  const timestamp = Number(entry.timestamp);
  return {
    attempt: {
      attemptNumber:
        Number.isFinite(attemptNumber) && attemptNumber > 0
          ? Math.trunc(attemptNumber)
          : fallbackNumber,
      modelId: text(entry.modelId ?? entry.providerModel ?? entry.model ?? 'unknown', 200) || 'unknown',
      modelTier: text(entry.modelTier ?? entry.tier ?? 'unknown', 50) || 'unknown',
      source: normalizeSource(entry.source, `${diagnostics} ${rawSummary}`),
      errorSignature: signature,
      rawSummary: rawSummary || signature,
      timestamp: Number.isFinite(timestamp) && timestamp > 0 ? timestamp : Date.now(),
    },
    signature,
    diagnostics,
    patch: canonical(rawPatch),
    tokensUsed: Math.max(0, Number(entry.tokensUsed ?? entry.tokens ?? 0) || 0),
    fullDiagnostics: exactText(entry.fullDiagnostics ?? summaryOf(rawDiagnostics), 20_000),
    turnDiff: text(entry.turnDiff ?? '', 60_000),
    affectedFiles: parseJsonArray(entry.affectedFiles)
      .filter((file) => file && typeof file.path === 'string')
      .map((file) => ({ path: file.path, content: String(file.content ?? '') }))
      .slice(0, 40),
    projectRules: parseJsonArray(entry.projectRules)
      .map((rule) => text(rule, 500))
      .filter(Boolean)
      .slice(0, 100),
    subtaskId: text(entry.subtaskId, 200),
    userObjective: text(entry.userObjective, 2_000),
  };
}

function positiveInteger(value, fallback) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : fallback;
}

function readProjectRules(workspaceRoot, rulesFile) {
  if (!workspaceRoot) return [];
  try {
    const file = path.resolve(workspaceRoot, rulesFile || '.kiln/rules.md');
    const body = fs.readFileSync(file, 'utf8');
    const parsed = parseRules(body);
    if (parsed.length) return parsed.slice(0, 100).map((rule) => rule.rule.slice(0, 500));
    return body
      .split(/\r?\n/)
      .map((line) => line.replace(/^\s*(?:[-*]|\d+\.)\s+/, '').trim())
      .filter((line) => line && !line.startsWith('#'))
      .slice(0, 100)
      .map((line) => line.slice(0, 500));
  } catch {
    return [];
  }
}

function copyFiles(files = []) {
  return files.map((file) => ({ path: file.path, content: String(file.content ?? '') }));
}

export class EscalationCircuitBreaker {
  constructor(options = {}) {
    const normalizedOptions =
      typeof options === 'number' ? { maxSubtaskIterations: options } : options || {};
    const merged = { ...DEFAULT_CIRCUIT_OPTIONS, ...normalizedOptions };
    this.maxRepeatedFailures = positiveInteger(
      merged.maxRepeatedFailures ?? merged.repeatThreshold,
      DEFAULT_CIRCUIT_OPTIONS.maxRepeatedFailures,
    );
    this.maxConsecutiveFailures = positiveInteger(
      merged.maxConsecutiveFailures ?? merged.failureThreshold,
      DEFAULT_CIRCUIT_OPTIONS.maxConsecutiveFailures,
    );
    this.maxTotalFailures = positiveInteger(
      merged.maxTotalFailures ??
        merged.totalThreshold ??
        merged.maxFailures ??
        merged.maxAttempts,
      DEFAULT_CIRCUIT_OPTIONS.maxTotalFailures,
    );
    const subtaskLimit = Number(merged.maxSubtaskIterations ?? merged.maxIterations);
    this.maxSubtaskIterations =
      Number.isFinite(subtaskLimit) && subtaskLimit > 0 ? Math.trunc(subtaskLimit) : null;
    const configuredTokenLimit = Number(merged.maxTokens ?? merged.tokenBudget);
    this.maxTokens =
      Number.isFinite(configuredTokenLimit) && configuredTokenLimit > 0
        ? configuredTokenLimit
        : null;
    const workspaceRoot = merged.workspaceRoot ?? merged.root;
    this.workspaceRoot = workspaceRoot ? path.resolve(workspaceRoot) : null;
    this.rulesFile = merged.rulesFile || DEFAULT_CIRCUIT_OPTIONS.rulesFile;
    this.configuredProjectRules = Array.isArray(merged.projectRules)
      ? merged.projectRules.map((rule) => text(rule, 500)).filter(Boolean)
      : null;
    this.reset();
    if (merged.subtaskId) this.subtaskId = text(merged.subtaskId, 200);
    if (merged.userObjective) this.userObjective = text(merged.userObjective, 2_000);
    if (merged.fullDiagnostics) this.fullDiagnostics = exactText(merged.fullDiagnostics, 20_000);
    if (merged.turnDiff) this.turnDiff = String(merged.turnDiff).slice(0, 60_000);
    if (merged.affectedFiles) this.affectedFiles = copyFiles(parseJsonArray(merged.affectedFiles));
    if (this.configuredProjectRules) this.projectRules = this.configuredProjectRules;
  }

  reset() {
    this._state = 'closed';
    this.totalFailures = 0;
    this.consecutiveFailures = 0;
    this.repeatedFailures = 0;
    this.lastSignature = '';
    this.tokensUsed = 0;
    this.escalations = 0;
    this.lastDecision = null;
    this.lastPacket = null;
    this.triggerReason = '';
    this.errorSignature = '';
    this.attempts = [];
    this.fullDiagnostics = '';
    this.turnDiff = '';
    this.affectedFiles = [];
    this.projectRules = [];
    this.subtaskId = '';
    this.userObjective = '';
    return this.snapshot();
  }

  get state() {
    return this._state;
  }

  get open() {
    return this._state === 'open';
  }

  get halted() {
    return this._state === 'open';
  }

  get shouldEscalate() {
    return this._state === 'open';
  }

  get canRetry() {
    return this._state !== 'open';
  }

  get attemptHistory() {
    return this.attempts.map((attempt) => ({ ...attempt }));
  }

  /** A short, serializable view without diagnostics or source text. */
  snapshot() {
    return {
      state: this._state,
      open: this._state === 'open',
      totalFailures: this.totalFailures,
      consecutiveFailures: this.consecutiveFailures,
      repeatedFailures: this.repeatedFailures,
      escalations: this.escalations,
      lastSignature: this.lastSignature,
      triggerReason: this.triggerReason,
      attemptCount: this.attempts.length,
      tokensUsed: this.tokensUsed,
      limits: {
        maxRepeatedFailures: this.maxRepeatedFailures,
        maxConsecutiveFailures: this.maxConsecutiveFailures,
        maxTotalFailures: this.maxTotalFailures,
        maxSubtaskIterations: this.maxSubtaskIterations,
        maxTokens: this.maxTokens,
      },
    };
  }

  /** True when the next drafting attempt must be replaced by escalation. */
  allowAttempt() {
    return this._state !== 'open';
  }

  /** Backwards-friendly aliases for callers that ask before scheduling work. */
  canAttempt() {
    return this.allowAttempt();
  }

  isOpen() {
    return this._state === 'open';
  }

  isHalted() {
    return this._state === 'open';
  }

  shouldTrip() {
    return this._state === 'open';
  }

  /**
   * Optional execute wrapper for callers that want the breaker to own the
   * failure/success boundary. It never retries; an open circuit fails fast.
   */
  async execute(operation, context = {}) {
    if (typeof operation !== 'function') throw new TypeError('execute requires a function');
    if (this._state === 'open') {
      const error = new Error('escalation circuit is open');
      error.name = 'EscalationCircuitOpenError';
      throw error;
    }
    try {
      const result = await operation();
      this.recordSuccess();
      return result;
    } catch (error) {
      this.recordAttempt(error, context);
      throw error;
    }
  }

  /**
   * Record a failed execute+verify cycle and keep the packet context attached
   * to the attempt. The raw string/Error forms remain supported for older
   * callers.
   */
  recordFailure(input) {
    if (this._state === 'open') {
      return {
        ...this.snapshot(),
        tripped: true,
        blocked: true,
        shouldEscalate: true,
        reasons: ['circuit-open'],
        reason: 'circuit-open',
        triggerReason: this.triggerReason,
        signature: this.lastSignature,
        packet: this.lastPacket,
        counted: false,
      };
    }

    const normalized = normalizeAttempt(input, this.totalFailures + 1);
    const attempt = normalized.attempt;
    this.totalFailures += 1;
    this.tokensUsed += normalized.tokensUsed;
    this.attempts.push({ ...attempt });
    this.errorSignature = normalized.signature;
    if (normalized.fullDiagnostics) this.fullDiagnostics = normalized.fullDiagnostics;
    if (normalized.turnDiff) this.turnDiff = normalized.turnDiff;
    if (normalized.affectedFiles.length) this.affectedFiles = normalized.affectedFiles;
    if (normalized.projectRules.length) this.projectRules = normalized.projectRules;
    if (normalized.subtaskId) this.subtaskId = normalized.subtaskId;
    if (normalized.userObjective) this.userObjective = normalized.userObjective;

    this.lastSignature = normalized.signature;
    this.repeatedFailures = this.attempts.filter(
      (entry) => entry.errorSignature === normalized.signature,
    ).length;
    this.consecutiveFailures += 1;

    const reasons = [];
    if (this.repeatedFailures >= this.maxRepeatedFailures) reasons.push('same-failure');
    if (this.consecutiveFailures >= this.maxConsecutiveFailures) {
      reasons.push('consecutive-failures');
    }
    if (this.totalFailures >= this.maxTotalFailures) reasons.push('total-failures');
    if (
      this.maxSubtaskIterations !== null &&
      (this.totalFailures >= this.maxSubtaskIterations ||
        attempt.attemptNumber >= this.maxSubtaskIterations)
    ) {
      reasons.push('max-subtask-iterations');
    }
    if (this.maxTokens !== null && this.tokensUsed >= this.maxTokens) reasons.push('token-budget');

    const tripped = reasons.length > 0;
    if (tripped) {
      this._state = 'open';
      this.escalations += 1;
      this.triggerReason = this.repeatedFailures >= this.maxRepeatedFailures
        ? 'repeated_signature'
        : 'max_subtask_iterations';
    }

    const decision = {
      ...this.snapshot(),
      tripped,
      blocked: tripped,
      shouldEscalate: tripped,
      reasons,
      reason: reasons[0] || '',
      triggerReason: this.triggerReason,
      signature: normalized.signature,
      attempt: { ...attempt },
      attemptHistory: this.attemptHistory,
      counted: true,
    };
    if (tripped) {
      decision.packet = this.buildEscalationPacket();
      this.lastPacket = decision.packet;
      // Keep the packet fields available directly on the decision as well as
      // under `.packet`; callers use both shapes.
      Object.assign(decision, decision.packet || {});
    }
    this.lastDecision = decision;
    return decision;
  }

  /**
   * The contract-shaped entry point. It records one attempt and returns the
   * decision; when the breaker trips the decision carries the packet.
   */
  recordAttempt(input, context) {
    const decision = this.recordFailure(input);
    if (decision.tripped && context && typeof context === 'object') {
      decision.packet = this.buildEscalationPacket(context);
      this.lastPacket = decision.packet;
      Object.assign(decision, decision.packet || {});
    }
    return decision;
  }

  /** Alias used by callers that treat the breaker as an observer. */
  record(input) {
    return this.recordFailure(input);
  }

  observe(input) {
    return this.recordFailure(input);
  }

  /**
   * Build the frontier-auditor packet. Callers may override any context field;
   * values collected from recorded attempts are used as defaults.
   */
  buildEscalationPacket(context = {}) {
    if (this._state !== 'open' && context.force !== true) return null;
    const mergedRules =
      Array.isArray(context.projectRules) && context.projectRules.length
        ? context.projectRules.map((rule) => text(rule, 500)).filter(Boolean)
        : this.projectRules.length
          ? this.projectRules
          : this.configuredProjectRules ||
            readProjectRules(this.workspaceRoot, this.rulesFile);
    const files = Array.isArray(context.affectedFiles)
      ? copyFiles(context.affectedFiles)
      : copyFiles(this.affectedFiles);
    return {
      subtaskId: text(context.subtaskId ?? this.subtaskId ?? 'run', 200) || 'run',
      userObjective: text(context.userObjective ?? this.userObjective, 2_000),
      triggerReason:
        context.triggerReason === 'repeated_signature' ||
        context.triggerReason === 'max_subtask_iterations'
          ? context.triggerReason
          : this.triggerReason || 'max_subtask_iterations',
      errorSignature: text(context.errorSignature ?? this.errorSignature ?? this.lastSignature, 300),
      attemptHistory: this.attemptHistory,
      fullDiagnostics: exactText(
        context.fullDiagnostics ?? this.fullDiagnostics,
        20_000,
      ),
      turnDiff: String(context.turnDiff ?? this.turnDiff ?? '').slice(0, 60_000),
      affectedFiles: files.slice(0, 40),
      projectRules: mergedRules.slice(0, 100),
    };
  }

  createEscalationPacket(context = {}) {
    return this.buildEscalationPacket(context);
  }

  getEscalationPacket(context = {}) {
    return this.buildEscalationPacket(context);
  }

  toPacket(context = {}) {
    return this.buildEscalationPacket(context);
  }

  escalate(context = {}) {
    return this.buildEscalationPacket(context);
  }

  /** A successful verification closes the circuit for this subtask. */
  recordSuccess() {
    this._state = 'closed';
    this.consecutiveFailures = 0;
    this.repeatedFailures = 0;
    this.lastSignature = '';
    this.triggerReason = '';
    this.attempts = [];
    this.fullDiagnostics = '';
    this.turnDiff = '';
    this.affectedFiles = [];
    this.subtaskId = '';
    this.userObjective = '';
    const decision = {
      ...this.snapshot(),
      tripped: false,
      blocked: false,
      shouldEscalate: false,
      reasons: ['success'],
      reason: 'success',
    };
    this.lastDecision = decision;
    return decision;
  }

  resetCircuit() {
    return this.reset();
  }

  /** Pass-through for an escalation that happened outside the breaker. */
  markEscalated() {
    this._state = 'open';
    this.escalations += 1;
    if (!this.triggerReason) this.triggerReason = 'max_subtask_iterations';
    return this.snapshot();
  }
}

export function createEscalationCircuitBreaker(options = {}) {
  return new EscalationCircuitBreaker(options);
}
