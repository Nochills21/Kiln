import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  loadSkillLibrary,
  selectSkillContext,
  skillLibrarySummary,
} from './registry.mjs';

function rootOptions(options = {}) {
  return typeof options.root === 'string' && options.root.trim()
    ? { root: options.root }
    : {};
}

/** Return machine-readable SkillForge diagnostics without executing skill code. */
export function runSkillCommand(argv = [], options = {}) {
  const [command, ...args] = argv;
  const roots = rootOptions(options);

  if (command === 'list') {
    const result = skillLibrarySummary(roots);
    return {
      ok: true,
      command,
      available: result.available,
      skills: result.skills,
      warnings: result.warnings,
    };
  }

  if (command === 'validate') {
    const library = loadSkillLibrary({ ...roots, allowUnclassified: true });
    const byClassification = {};
    for (const skill of library.skills) {
      byClassification[skill.classification] = (byClassification[skill.classification] || 0) + 1;
    }
    return {
      ok: library.warnings.length === 0,
      command,
      validPackages: library.skills.length,
      byClassification,
      warnings: library.warnings,
      note: 'Validation inspects package metadata and instructions only; non-native skills are not activated.',
    };
  }

  if (command === 'select') {
    const brief = args.join(' ').trim();
    if (!brief) {
      return { ok: false, command, error: 'Provide a task brief: skills select <task brief>' };
    }
    const result = selectSkillContext({ ...roots, brief });
    return {
      ok: true,
      command,
      brief,
      available: result.available,
      matched: result.matched,
      selected: result.selected,
      workflow: result.workflow,
      contextChars: result.context.length,
      warnings: result.warnings,
    };
  }

  return {
    ok: false,
    command: command || null,
    error: 'Unknown command. Use: list, validate, or select <task brief>.',
  };
}

export function main(argv = process.argv.slice(2), options = {}) {
  const result = runSkillCommand(argv, options);
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  if (!result.ok) process.exitCode = 2;
  return result;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
