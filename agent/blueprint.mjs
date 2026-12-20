import { findFileConflicts, validateTaskGraph } from '../src/core/orchestration/dag-executor.mjs';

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

const MAX_TASKS = 24;
const MAX_TASK_TEXT = 2_000;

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

  const tasks = [];
  if (value.tasks !== undefined) {
    if (!Array.isArray(value.tasks) || !value.tasks.length) {
      errors.push('tasks must be a non-empty array when present');
    } else if (value.tasks.length > MAX_TASKS) {
      errors.push('tasks cannot contain more than ' + MAX_TASKS + ' entries');
    } else {
      const plannedPaths = new Set(files.map((file) => file.path));
      for (const [index, task] of value.tasks.entries()) {
        if (!isPlainObject(task)) {
          errors.push('tasks[' + index + '] must be an object');
          continue;
        }
        const id = typeof task.id === 'string' ? task.id.trim() : '';
        if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(id)) {
          errors.push('tasks[' + index + '].id must be a stable 1-64 character identifier');
          continue;
        }
        const title = typeof task.title === 'string' ? task.title.trim() : '';
        const contractSummary = typeof task.contractSummary === 'string' ? task.contractSummary.trim() : '';
        const instructions = typeof task.instructions === 'string' ? task.instructions.trim() : '';
        const targetFiles = Array.isArray(task.targetFiles)
          ? task.targetFiles.map((file) => typeof file === 'string' ? file.replace(/\\/g, '/') : '')
          : [];
        const dependsOn = Array.isArray(task.dependsOn)
          ? task.dependsOn.map((dependency) => typeof dependency === 'string' ? dependency.trim() : '')
          : null;
        const taskAcceptance = Array.isArray(task.acceptance)
          ? task.acceptance.filter((item) => typeof item === 'string' && item.trim()).map((item) => item.trim())
          : [];
        if (!title || !contractSummary || !instructions) {
          errors.push('tasks[' + index + '] needs title, contractSummary and instructions');
          continue;
        }
        if (title.length > MAX_TASK_TEXT || contractSummary.length > MAX_TASK_TEXT || instructions.length > MAX_TASK_TEXT) {
          errors.push('tasks[' + index + '] text fields cannot exceed ' + MAX_TASK_TEXT + ' characters');
          continue;
        }
        if (!targetFiles.length || targetFiles.some((file) => !isSafePath(file))) {
          errors.push('tasks[' + index + '].targetFiles must contain safe relative file paths');
          continue;
        }
        if (dependsOn === null || dependsOn.some((dependency) => !dependency)) {
          errors.push('tasks[' + index + '].dependsOn must be an array of task ids');
          continue;
        }
        if (!taskAcceptance.length || taskAcceptance.length > 12) {
          errors.push('tasks[' + index + '].acceptance must contain 1-12 observable criteria');
          continue;
        }
        const unknown = targetFiles.filter((file) => !plannedPaths.has(file));
        if (unknown.length) {
          errors.push('tasks[' + index + '] targets files not declared in files: ' + unknown.join(', '));
          continue;
        }
        tasks.push({
          id,
          title: title.slice(0, MAX_TASK_TEXT),
          targetFiles: [...new Set(targetFiles)],
          dependsOn,
          contractSummary: contractSummary.slice(0, MAX_TASK_TEXT),
          instructions: instructions.slice(0, MAX_TASK_TEXT),
          acceptance: taskAcceptance.slice(0, 12),
        });
      }

      if (tasks.length === value.tasks.length) {
        const duplicateOwners = findFileConflicts(tasks);
        for (const conflict of duplicateOwners) {
          errors.push('task file ownership overlaps for ' + conflict.file + ': ' + conflict.ids.join(', '));
        }
        const covered = new Set(tasks.flatMap((task) => task.targetFiles));
        const uncovered = files.filter((file) => !covered.has(file.path)).map((file) => file.path);
        if (uncovered.length) errors.push('tasks do not cover planned files: ' + uncovered.join(', '));
        const graph = validateTaskGraph(tasks, { serializeFileConflicts: false });
        for (const issue of graph.errors) errors.push(issue.code + ': ' + issue.message);
      }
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
      : { goal: value.goal.trim(), acceptance, files, tasks, contracts, dependencies },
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
export function orderSteps(files, classify = classifyBlueprintFile) {
  return files
    .map((file, index) => ({ file, index, rank: LAYER_RANK[classify(file.path)] ?? 4 }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((entry) => entry.file);
}

export function classifyBlueprintFile(file) {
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
  tasks: '{ id, title, targetFiles, dependsOn, contractSummary, instructions, acceptance }[] — optional dependency-aware execution plan; if supplied, every planned file must belong to exactly one task',
  dependencies: '{ add: string[], remove: string[] }',
};

const BUILD_LAYER_LABELS = {
  types: 'Shared types and contracts',
  logic: 'State, services and data logic',
  ui: 'Reusable UI components',
  page: 'Pages and routes',
  module: 'Supporting modules',
};

/**
 * Convert a sufficiently large flat blueprint into conservative staged work.
 *
 * This deliberately groups files by the existing types -> logic -> UI -> page
 * order. Each stage owns a disjoint write set and depends on the preceding
 * stage. It avoids guessing an import graph the planner did not provide.
 * Small or single-layer plans keep the original single builder call.
 */
export function createBlueprintBuildDAG(
  blueprint,
  { minFiles = 4, maxFilesPerNode = 4, maxNodes = 6 } = {},
) {
  if (!blueprint || !Array.isArray(blueprint.files) || blueprint.files.length < minFiles) {
    return null;
  }
  if (!Number.isInteger(maxFilesPerNode) || maxFilesPerNode < 1) {
    throw new RangeError('maxFilesPerNode must be a positive integer');
  }
  if (!Number.isInteger(maxNodes) || maxNodes < 2) {
    throw new RangeError('maxNodes must be at least 2');
  }

  const grouped = new Map();
  for (const file of orderSteps(blueprint.files)) {
    const layer = classifyBlueprintFile(file.path);
    if (!grouped.has(layer)) grouped.set(layer, []);
    grouped.get(layer).push(file);
  }
  if (grouped.size < 2) return null;

  const nodes = [];
  let previousId = null;
  for (const [layer, files] of grouped) {
    const chunks = [];
    for (let offset = 0; offset < files.length; offset += maxFilesPerNode) {
      chunks.push(files.slice(offset, offset + maxFilesPerNode));
    }
    for (let chunkIndex = 0; chunkIndex < chunks.length; chunkIndex += 1) {
      const owned = chunks[chunkIndex];
      const id = `phase-${layer}-${chunkIndex + 1}`;
      const targetFiles = owned.map((file) => file.path);
      const contracts = (blueprint.contracts || [])
        .filter((contract) => targetFiles.includes(contract.file))
        .map((contract) => `${contract.file}:\n${contract.code}`);
      const contractSummary = contracts.length
        ? contracts.join('\n\n').slice(0, 6_000)
        : 'No explicit code contract is declared for these files. Preserve the blueprint goal and acceptance criteria.';
      const fileInstructions = owned.map((file) =>
        `- ${file.action.toUpperCase()} ${file.path}: ${file.why || 'follow the blueprint'}`
      ).join('\n');
      nodes.push({
        id,
        title: `${BUILD_LAYER_LABELS[layer] || 'Supporting files'} — stage ${chunkIndex + 1}`,
        targetFiles,
        dependsOn: previousId ? [previousId] : [],
        contractSummary,
        instructions: [
          `Implement only the following planned files in this stage:`,
          fileInstructions,
          'Do not write to, patch, or delete files outside targetFiles.',
          'Use completed prerequisite stages as context and preserve their public contracts.',
        ].join('\n'),
      });
      previousId = id;
      if (nodes.length > maxNodes) return null;
    }
  }

  return {
    goal: blueprint.goal,
    nodes,
  };
}


export function blueprintBuildDAG(blueprint) {
  if (!blueprint || !Array.isArray(blueprint.tasks) || !blueprint.tasks.length) return null;
  return {
    goal: blueprint.goal,
    nodes: blueprint.tasks.map((task) => ({
      id: task.id,
      title: task.title,
      targetFiles: [...task.targetFiles],
      dependsOn: [...task.dependsOn],
      contractSummary: task.contractSummary,
      instructions: [
        task.instructions,
        'Task acceptance criteria:',
        ...task.acceptance.map((criterion) => '- ' + criterion),
      ].join('\n'),
    })),
  };
}

