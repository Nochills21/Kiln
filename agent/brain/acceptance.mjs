import { importDiagnostics } from './workspace.mjs';

/**
 * Verification beyond "the compiler exited 0".
 *
 * Three deterministic checks close the gap between a plausible diff and the
 * plan that was approved:
 *   1. conformance — every planned create/modify/delete actually landed, and a
 *      contract's exported identifiers exist in the file it describes;
 *   2. regression — a rewrite may not silently drop exports the file had
 *      before the run (the "blind full-file rewrite" failure);
 *   3. imports — a new relative import must resolve to a real file.
 *
 * All three emit the same diagnostic shape as tsc and the runtime probe, so the
 * existing heal loop consumes them unchanged.
 */

function diagnostic(overrides) {
  return {
    stage: overrides.stage || 'verify',
    file: overrides.file || '',
    line: overrides.line || 1,
    column: overrides.column || 1,
    code: overrides.code || 'ACCEPTANCE_FAILED',
    message: String(overrides.message || '').slice(0, 500),
  };
}

const CONTRACT_NAME_RE =
  /export\s+(?:default\s+)?(?:async\s+)?(?:interface|type|class|const|let|var|function|enum)\s+([A-Za-z_$][\w$]*)/g;
const CONTRACT_LIST_RE = /export\s+(?:type\s+)?\{([^}]*)\}/g;

/** Names a contract promises. Empty means the contract is prose-only. */
export function contractNames(code) {
  const names = new Set();
  for (const match of String(code || '').matchAll(CONTRACT_NAME_RE)) names.add(match[1]);
  for (const match of String(code || '').matchAll(CONTRACT_LIST_RE)) {
    for (const part of match[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/).pop();
      if (name) names.add(name);
    }
  }
  return [...names];
}

function containsWord(source, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`\\b${escaped}\\b`).test(source);
}

/** Every planned file action must have landed. */
export function checkPlanConformance({ blueprint, index }) {
  const diagnostics = [];
  if (!blueprint || !index) return diagnostics;

  for (const file of blueprint.files || []) {
    const record = index.get(file.path);
    if (file.action === 'create' && !record) {
      diagnostics.push(
        diagnostic({
          code: 'PLAN_FILE_NOT_CREATED',
          file: file.path,
          message: `${file.path} was planned as a new file but does not exist after the build`,
        }),
      );
    }
    if (file.action === 'modify' && !record) {
      diagnostics.push(
        diagnostic({
          code: 'PLAN_FILE_MISSING',
          file: file.path,
          message: `${file.path} was planned to change but is missing after the build`,
        }),
      );
    }
    if (file.action === 'delete' && record) {
      diagnostics.push(
        diagnostic({
          code: 'PLAN_FILE_NOT_DELETED',
          file: file.path,
          message: `${file.path} was planned for deletion but still exists`,
        }),
      );
    }
  }

  for (const contract of blueprint.contracts || []) {
    if (!index.get(contract.file)) continue; // Unplanned contract targets are a planning warning, not a build failure.
    const source = index.read(contract.file) || '';
    const names = contractNames(contract.code);
    if (!names.length) continue;
    const missing = names.filter((name) => !containsWord(source, name));
    if (missing.length) {
      diagnostics.push(
        diagnostic({
          code: 'CONTRACT_INCOMPLETE',
          file: contract.file,
          message: `contract promises ${missing.join(', ')} but ${contract.file} does not define ${
            missing.length === 1 ? 'it' : 'them'
          }`,
        }),
      );
    }
  }

  return diagnostics;
}

/** Exports that existed before a rewrite and are gone after it. */
export function checkExportRegression({ before = {}, after = {}, blueprint } = {}) {
  const diagnostics = [];
  const deleted = new Set(
    (blueprint?.files || []).filter((file) => file.action === 'delete').map((file) => file.path),
  );
  for (const [file, previous] of Object.entries(before)) {
    if (deleted.has(file)) continue;
    const current = after[file];
    if (!Array.isArray(current)) continue; // File removed by an unplanned delete; conformance owns that.
    const missing = (previous || []).filter((name) => !current.includes(name));
    if (!missing.length) continue;
    diagnostics.push(
      diagnostic({
        code: 'REGRESSION_DROPPED_EXPORT',
        file,
        message: `rewrite dropped ${missing.join(', ')} from ${file}; restore it or plan the removal explicitly`,
      }),
    );
  }
  return diagnostics;
}

/** Relative imports that do not resolve, or name an export the target lacks. */
export function checkImports({ index, paths } = {}) {
  if (!index) return [];
  return importDiagnostics(index, Array.isArray(paths) ? paths : undefined);
}

/**
 * Run the post-build checks in one place. `index` must already be refreshed for
 * the touched paths.
 */
export function runAcceptanceChecks({ blueprint, index, beforeSurface, touched, enabled = {} } = {}) {
  const conformance = enabled.conformance === false ? [] : checkPlanConformance({ blueprint, index });
  const regression =
    enabled.regression === false
      ? []
      : checkExportRegression({
          before: beforeSurface,
          after: index ? index.exportSurface() : {},
          blueprint,
        });
  const imports = enabled.imports === false ? [] : checkImports({ index, paths: touched });
  return {
    // `ran` records that these checks actually executed. Synthesis may claim the
    // plan landed only when this is true; an absent index is not a pass.
    ran: enabled.conformance !== false,
    conformance,
    regression,
    imports,
    diagnostics: [...conformance, ...regression, ...imports],
  };
}
