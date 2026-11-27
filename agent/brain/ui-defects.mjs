import crypto from 'node:crypto';
import { compactDiagnostics } from './context.mjs';

/**
 * One defect vocabulary for every UI source.
 *
 * Static lint, live preview telemetry, layout geometry, interaction probing and
 * visual critique all produce the same record. The repair loop and synthesis
 * consume that record, so a broken mobile control is not represented five
 * different ways depending on which detector found it.
 */

export const UI_SEVERITIES = Object.freeze(['BLOCKER', 'MAJOR', 'MINOR']);
export const UI_SOURCES = Object.freeze([
  'design-linter',
  'preview-telemetry',
  'layout-auditor',
  'interaction-prober',
  'visual-critic',
  'accessibility',
  'runtime',
  'console',
  'network',
  'layout',
  'interaction',
  'visual-critique',
]);

const SEVERITY_RANK = { BLOCKER: 3, MAJOR: 2, MINOR: 1 };

function hash(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex').slice(0, 12);
}

function text(value, limit = 500) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, limit);
}

function severityOf(value) {
  const normalized = String(value || '').toUpperCase();
  return UI_SEVERITIES.includes(normalized) ? normalized : 'MAJOR';
}

function sourceOf(value) {
  const normalized = String(value || '').toLowerCase();
  return UI_SOURCES.includes(normalized) ? normalized : 'layout-auditor';
}

/**
 * Normalize one detector finding. An id is stable for the same defect identity,
 * which is what lets a repair round prove the exact same visual bug survived.
 */
export function createUIDefect(value = {}) {
  const severity = severityOf(value.severity);
  const source = sourceOf(value.source);
  const category = text(value.category || 'ui-defect', 80).toUpperCase().replace(/[^A-Z0-9_-]+/g, '_');
  const viewport = text(value.viewport || 'all', 40);
  const route = text(value.route || '/', 200);
  const selector = text(value.selector || value.file || '', 300);
  const identity = [category, selector, viewport, route, text(value.evidence, 240)].join('|');
  const defect = {
    id: value.id || `ui-${hash(identity)}`,
    source,
    severity,
    category,
    viewport,
    route,
    selector,
    aria_context: text(value.aria_context || value.ariaContext || '', 300),
    evidence: text(value.evidence || value.message || '', 700),
    expected: text(value.expected || '', 500),
    suggested_fix: text(value.suggested_fix || value.suggestedFix || '', 700),
    artifact_id: value.artifact_id ? text(value.artifact_id, 100) : null,
    file: text(value.file || '', 300) || null,
    line: Number.isFinite(value.line) && value.line > 0 ? Math.trunc(value.line) : 1,
  };
  return defect;
}

/** Identity used for repeated-defect detection; evidence is deliberately absent. */
export function defectKey(defect) {
  const entry = createUIDefect(defect);
  return [entry.category, entry.selector, entry.viewport, entry.route].join('|');
}

export function normalizeUIDefects(defects = []) {
  const seen = new Set();
  const out = [];
  for (const value of Array.isArray(defects) ? defects : []) {
    if (!value) continue;
    const defect = createUIDefect(value);
    if (seen.has(defect.id)) continue;
    seen.add(defect.id);
    out.push(defect);
  }
  return out;
}

export function sortUIDefects(defects = []) {
  return normalizeUIDefects(defects).sort(
    (left, right) =>
      (SEVERITY_RANK[right.severity] || 0) - (SEVERITY_RANK[left.severity] || 0) ||
      left.category.localeCompare(right.category) ||
      left.selector.localeCompare(right.selector),
  );
}

export function defectCounts(defects = []) {
  const counts = { BLOCKER: 0, MAJOR: 0, MINOR: 0 };
  for (const defect of normalizeUIDefects(defects)) counts[defect.severity] += 1;
  return counts;
}

/** True when a report says the browser itself could not run. */
export function isUIUnavailable(report = {}) {
  return report?.status === 'UNAVAILABLE' || report?.unavailable === true;
}

/**
 * Completion rule. Any blocker fails; two or more majors fail; a configured
 * visual average below the threshold fails. Unavailable is never a pass.
 */
export function gateUIDefects(
  defects = [],
  {
    status = 'PASSED',
    score = null,
    threshold = 7,
    maxMajor = 1,
    reasons = [],
  } = {},
) {
  const normalized = sortUIDefects(defects);
  const counts = defectCounts(normalized);
  const unavailable = status === 'UNAVAILABLE';
  const scoreFailed =
    Number.isFinite(score) && Number.isFinite(threshold) && Number(score) < Number(threshold);
  const failed =
    !unavailable && (counts.BLOCKER > 0 || counts.MAJOR > maxMajor || scoreFailed);
  const gapReasons = [...reasons];
  if (unavailable && !gapReasons.length) gapReasons.push('UI browser verification was unavailable.');
  if (scoreFailed) {
    gapReasons.push(`Visual critique average ${Number(score).toFixed(1)} is below ${Number(threshold).toFixed(1)}.`);
  }
  return {
    ok: !unavailable && !failed,
    status: unavailable ? 'UNAVAILABLE' : failed ? 'FAILED' : 'PASSED',
    counts,
    defects: normalized,
    score: Number.isFinite(score) ? Number(score) : null,
    threshold: Number.isFinite(threshold) ? Number(threshold) : null,
    reasons: gapReasons,
  };
}

/** Convert the browser service's report into the agent's defect vocabulary. */
export function defectsFromUIReport(report = {}) {
  return normalizeUIDefects(report.defects || report.diagnostics || []);
}

/**
 * UI defects enter the existing heal path as diagnostics, while retaining the
 * original structured record for strategy shifting and the final report.
 */
export function uiDefectsToDiagnostics(defects = []) {
  return sortUIDefects(defects).map((defect) => ({
    stage: 'ui',
    file: defect.file || defect.selector || 'preview',
    line: defect.line || 1,
    column: 1,
    code: `UI_${defect.category}`,
    message: [
      `${defect.severity}${defect.viewport !== 'all' ? ` · ${defect.viewport}` : ''}`,
      defect.evidence,
      defect.expected ? `Expected: ${defect.expected}` : '',
      defect.suggested_fix ? `Fix: ${defect.suggested_fix}` : '',
    ]
      .filter(Boolean)
      .join(' · '),
    severity: defect.severity,
    category: defect.category,
    selector: defect.selector,
    viewport: defect.viewport,
    route: defect.route,
    source: defect.source,
    defect_id: defect.id,
    artifact_id: defect.artifact_id,
    suggested_fix: defect.suggested_fix,
  }));
}

/** A compact prompt section; never a raw DOM or screenshot dump. */
export function uiDefectsPrompt(defects = [], { limit = 8, maxChars = 4_000 } = {}) {
  const entries = sortUIDefects(defects).slice(0, limit);
  if (!entries.length) return '';
  const lines = entries.map(
    (defect) =>
      `- [${defect.severity}] ${defect.category} ${defect.viewport} ${defect.selector || '(page)'}: ${defect.evidence}${
        defect.suggested_fix ? ` Fix: ${defect.suggested_fix}` : ''
      }`,
  );
  return `UI defects found by local verification:\n${lines.join('\n')}`.slice(0, maxChars);
}

/** Bounded defect summary for the final report and trace. */
export function uiDefectsSummary(defects = [], { limit = 8 } = {}) {
  return compactDiagnostics(uiDefectsToDiagnostics(defects), { limit }).map((entry) => ({
    code: entry.code,
    file: entry.file,
    message: entry.message,
    severity: entry.severity,
    selector: entry.selector,
    viewport: entry.viewport,
  }));
}
