/**
 * The planner contract. Nemotron Ultra emits one `<kiln_blueprint>` block of
 * strict JSON; nothing downstream ever parses prose.
 *
 *   <kiln_blueprint>
 *   {
 *     "goal": "...",
 *     "acceptance": ["..."],
 *     "files": [{ "path": "src/types.ts", "action": "create", "why": "..." }],
 *     "contracts": [{ "file": "src/types.ts", "code": "export interface ..." }],
 *     "dependencies": { "add": ["zod"], "remove": [] }
 *   }
 *   </kiln_blueprint>
 */

export const BLUEPRINT_OPEN = '<kiln_blueprint>';
export const BLUEPRINT_CLOSE = '</kiln_blueprint>';

const ACTIONS = new Set(['create', 'modify', 'delete']);
const PLACEHOLDER = /(\/\/\s*TODO|\.\.\.\s*(?:rest|remaining)|implement\s+later|your code here)/i;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isSafePath(value) {
  if (typeof value !== 'string' || !value.trim()) return false;
  if (path_isAbsolute(value)) return false;
  return !value.split(/[\\/]/).includes('..');
}

function path_isAbsolute(value) {
  return /^([A-Za-z]:[\\/]|\\\\|\/)/.test(value);
}

/** Validate and normalize a parsed blueprint. Returns human-readable errors. */
export function validateBlueprint(value) {
  const errors = [];
  if (!isPlainObject(value)) return { ok: false, blueprint: null, errors: ['blueprint is not an object'] };

  if (typeof value.goal !== 'string' || !value.goal.trim()) errors.push('goal must be a non-empty string');

  const acceptance = Array.isArray(value.acceptance) ? value.acceptance.filter((item) => typeof item === 'string' && item.trim()) : [];
  if (!acceptance.length) errors.push('acceptance must list at least one testable criterion');

  const files = [];
  if (!Array.isArray(value.files) || !value.files.length) {
    errors.push('files must be a non-empty array');
  } else {
    for (const [index, file] of value.files.entries()) {
      if (!isPlainObject(file)) {
        errors.push(`files[${index}] is not an object`);
        continue;
      }
      if (!isSafePath(file.path)) {
        errors.push(`files[${index}].path must be a relative path inside the project`);
        continue;
      }
      if (!ACTIONS.has(file.action)) {
        errors.push(`files[${index}].action must be create, modify or delete`);
        continue;
      }
      files.push({
        path: file.path.replace(/\\/g, '/'),
        action: file.action,
        why: typeof file.why === 'string' ? file.why : '',
      });
    }
    const seen = new Set();
    for (const file of files) {
      if (seen.has(file.path)) errors.push(`duplicate file entry: ${file.path}`);
      seen.add(file.path);
    }
  }

  const contracts = [];
  if (value.contracts !== undefined && !Array.isArray(value.contracts)) {
    errors.push('contracts must be an array when present');
  } else {
    for (const [index, contract] of (value.contracts || []).entries()) {
      if (!isPlainObject(contract) || !isSafePath(contract.file) || typeof contract.code !== 'string' || !contract.code.trim()) {
        errors.push(`contracts[${index}] needs a relative file and complete code`);
        continue;
      }
      if (PLACEHOLDER.test(contract.code)) {
        errors.push(`contracts[${index}] (${contract.file}) contains a placeholder; contracts must be complete`);
        continue;
      }
      contracts.push({ file: contract.file.replace(/\\/g, '/'), code: contract.code });
    }
  }

  const dependencies = { add: [], remove: [] };
  if (value.dependencies !== undefined) {
    if (!isPlainObject(value.dependencies)) {
      errors.push('dependencies must be an object');
    } else {
      for (const key of ['add', 'remove']) {
        const list = value.dependencies[key];
        if (list === undefined) continue;
        if (!Array.isArray(list) || list.some((item) => typeof item !== 'string' || !item.trim())) {
          errors.push(`dependencies.${key} must be an array of package names`);
          continue;
        }
        dependencies[key] = list.map((item) => item.trim());
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    blueprint: errors.length
      ? null
      : { goal: value.goal.trim(), acceptance, files, contracts, dependencies },
  };
}

/** Extract the JSON block and validate it. Never guesses at missing fields. */
export function parseBlueprint(text) {
  if (typeof text !== 'string') return { ok: false, blueprint: null, errors: ['planner returned no text'] };
  const start = text.indexOf(BLUEPRINT_OPEN);
  if (start === -1) return { ok: false, blueprint: null, errors: [`missing ${BLUEPRINT_OPEN}`] };
  const end = text.indexOf(BLUEPRINT_CLOSE, start);
  if (end === -1) return { ok: false, blueprint: null, errors: [`missing ${BLUEPRINT_CLOSE}`] };
  const body = text.slice(start + BLUEPRINT_OPEN.length, end).trim();
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch (error) {
    return { ok: false, blueprint: null, errors: [`blueprint is not valid JSON: ${error.message}`] };
  }
  return validateBlueprint(parsed);
}

const LAYER_RANK = { types: 0, logic: 1, ui: 2, page: 3, module: 4 };

/**
 * Dependency order for execution: contracts, then state/server, then
 * components, then pages. Stable within a layer so the plan's intent survives.
 */
export function orderSteps(files, classify = defaultClassify) {
  return files
    .map((file, index) => ({ file, index, rank: LAYER_RANK[classify(file.path)] ?? 4 }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((entry) => entry.file);
}

function defaultClassify(file) {
  const normalized = file.replace(/\\/g, '/');
  if (/(^|\/)(types?|schemas?)(\/|\.)/.test(normalized) || /\.d\.ts$/.test(normalized)) return 'types';
  if (/(^|\/)(hooks|store|state|server|api|services?)\//.test(normalized)) return 'logic';
  if (/(^|\/)(components?|ui)\//.test(normalized)) return 'ui';
  if (/(^|\/)(pages?|routes?|app|views)\//.test(normalized)) return 'page';
  return 'module';
}

/** The planner's prompt-facing schema, kept next to the validator. */
export const BLUEPRINT_SCHEMA = {
  goal: 'string — one sentence, the user-visible outcome',
  acceptance: 'string[] — at least one observable check',
  'files[]': '{ path: string (relative), action: "create" | "modify" | "delete", why: string }',
  'contracts[]': '{ file: string, code: string } — complete shared types/API shapes, no placeholders',
  dependencies: '{ add: string[], remove: string[] }',
};
