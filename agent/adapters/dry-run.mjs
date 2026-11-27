/**
 * Dry-run adapter: deterministic planner/builder/debugger turns with no model
 * key and no network access.
 *
 * The script is plain data, so the orchestrator exercises the same apply and
 * verification path a provider would:
 *
 *   {
 *     "planner": "<kiln_blueprint>…</kiln_blueprint>",
 *     "builder": "<file_patch …>…</file_patch>",
 *     "debugger": ["<file_write …>…</file_write>"]
 *   }
 *
 * A value may also be a function of the turn context, or an array of turns to
 * use in order (the last turn repeats). Only the model side is simulated;
 * verification still runs the project's real commands.
 */

function turnAt(source, index, context) {
  const value = Array.isArray(source)
    ? source.length
      ? source[Math.min(index, source.length - 1)]
      : ''
    : source;
  return typeof value === 'function' ? value(context) : String(value ?? '');
}

export function createDryRunAdapter(script) {
  if (!script || typeof script !== 'object' || Array.isArray(script)) {
    throw new Error('dry-run adapter needs a script object');
  }
  if (script.planner === undefined || script.planner === null) {
    throw new Error('dry-run script needs a planner turn');
  }

  let plannerTurns = 0;
  let builderTurns = 0;
  let debuggerTurns = 0;

  return {
    kind: 'dry-run',
    planner: async (context) => turnAt(script.planner, plannerTurns++, context),
    builder: async (context) => turnAt(script.builder ?? '', builderTurns++, context),
    debugger: async (context) => turnAt(script.debugger ?? '', debuggerTurns++, context),
  };
}
