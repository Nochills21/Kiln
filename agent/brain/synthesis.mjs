import { compactDiagnostics } from './context.mjs';
import { defectCounts, normalizeUIDefects, uiDefectsToDiagnostics } from './ui-defects.mjs';

/**
 * The speaking phase.
 *
 * A run's final message must be derived from what actually happened: which
 * stages ran, which were skipped, which plan items landed, which acceptance
 * criteria have no deterministic check, and what remains broken. It never
 * inherits a model's optimism, and it cannot claim a check that did not run.
 */

export function synthesize({
  brief,
  perception,
  policy,
  blueprint,
  applied = [],
  verification = null,
  acceptance = null,
  qa = null,
  diagnostics = [],
  builtBy = [],
  design = null,
  uiDefects = [],
  checkpoints = null,
  trace = null,
} = {}) {
  const stages = Array.isArray(verification?.stages) ? verification.stages : [];
  const passed = stages.filter((stage) => stage.ok && !stage.skipped);
  const skipped = stages.filter((stage) => stage.skipped);
  const failed = !verification?.ok;

  const acceptanceDiagnostics = Array.isArray(acceptance?.diagnostics) ? acceptance.diagnostics : [];
  const normalizedUiDefects = normalizeUIDefects(uiDefects.length ? uiDefects : qa?.defects || []);
  const uiCounts = defectCounts(normalizedUiDefects);
  const qaUnavailable = qa?.status === 'UNAVAILABLE';
  const ok =
    Boolean(verification?.ok) &&
    acceptanceDiagnostics.length === 0 &&
    (!qa || qa.ok === true || qaUnavailable);

  const changes = (Array.isArray(applied) ? applied : [])
    .filter((entry) => entry && entry.ok && entry.path && entry.type !== 'verify')
    .map((entry) => ({ type: entry.type, path: entry.path, hunks: entry.hunks ?? null }));
  const touched = [...new Set(changes.map((change) => change.path))];

  const verified = [];
  for (const stage of passed) {
    verified.push(`${stage.name} passed${stage.ms ? ` (${stage.ms}ms)` : ''}`);
  }
  if (acceptance?.ran === true && !acceptanceDiagnostics.length && stages.length) {
    verified.push('the plan landed: every planned file action and contract checked out');
  }
  if (design) verified.push(`design contract applied: ${design.archetype?.label || design.archetype?.id || 'UI direction'}`);
  if (qa && qa.ok === true) {
    const tested = Array.isArray(qa.viewports)
      ? qa.viewports.map((viewport) => viewport.id).filter(Boolean).join(' + ')
      : '';
    verified.push(`browser QA passed${tested ? ` across ${tested}` : ''}`);
    if (Number.isFinite(qa.score)) verified.push(`visual critique average ${Number(qa.score).toFixed(1)}/10`);
  }

  // `gaps` are checks that should have run and did not; they downgrade the
  // status. Acceptance criteria with no automated check are reported, but a
  // green typecheck/build/runtime/QA gate is still a verified local result.
  const gaps = [];
  for (const stage of skipped) gaps.push(`${stage.name} was skipped (${stage.reason || 'unavailable'})`);
  if (!stages.length) gaps.push('no verification stage was configured, so nothing was verified');
  if (qa === null) gaps.push('browser QA was not run');
  else if (qaUnavailable) gaps.push(`browser UI QA was unavailable: ${qa.reasons?.[0] || qa.message || 'browser could not run'}`);
  else if (qa && qa.ok !== true) gaps.push('browser UI QA did not pass');
  if (qa?.visual?.status === 'FAILED') {
    gaps.push(`visual critique failed: ${qa.visual.reason || 'the configured vision model did not return a critique'}`);
  }

  const unverified = [...gaps];
  if (qa?.visual?.status === 'SKIPPED' && qa.visual.reason) {
    unverified.push(`visual critique skipped: ${qa.visual.reason}`);
  }
  for (const criterion of blueprint?.acceptance || []) {
    unverified.push(`acceptance criterion has no deterministic check: ${criterion}`);
  }
  for (const question of perception?.questions || []) unverified.push(`unanswered: ${question}`);

  const blockers = compactDiagnostics(
    [
      ...(Array.isArray(diagnostics) ? diagnostics : []),
      ...acceptanceDiagnostics,
      ...uiDefectsToDiagnostics(normalizedUiDefects),
    ],
    { limit: 8 },
  );

  const goal = blueprint?.goal || perception?.brief || String(brief || '').slice(0, 160) || 'the requested change';
  const status = !ok ? 'failed' : gaps.length ? 'partial' : 'verified';
  const headline =
    status === 'verified'
      ? `Verified: ${goal}`
      : status === 'partial'
        ? `Applied and locally checked: ${goal}`
        : `Not verified: ${goal}`;

  const nextSteps = [];
  if (!ok) {
    if (blockers.length) {
      nextSteps.push(`Fix the first reported cause: ${blockers[0].code} in ${blockers[0].file || 'the project'}.`);
    }
    if (verification && !stages.length) {
      nextSteps.push('Add a typecheck or build script so the agent has a real gate to verify against.');
    }
    nextSteps.push('Re-run once the failing stage is green; the run keeps its checkpoints for comparison.');
  } else {
    if (qa === null) nextSteps.push('Open the preview and exercise the changed flow; browser QA was not part of this run.');
    if (perception?.questions?.length) nextSteps.push(`Confirm the assumption: ${perception.questions[0]}`);
  }
  if (!changes.length && ok) nextSteps.push('No files were written; the workspace already satisfied the plan.');

  const section = (title, items) =>
    items.length ? `${title}\n${items.map((item) => `- ${item}`).join('\n')}` : '';

  const text = [
    headline,
    section('Changes', [
      ...changes.map((change) => `${change.type} ${change.path}${change.hunks ? ` (${change.hunks} hunk${change.hunks === 1 ? '' : 's'})` : ''}`),
    ]),
    section('Built by', builtBy.map((tier) => `${tier} builder`)),
    design
      ? section('Design', [
          `${design.archetype?.label || design.archetype?.id || 'Unspecified'} (${design.source || 'unspecified'} source)`,
          `tokens, type scale, ${design.layout?.spacing?.length || 0}-step spacing rhythm, responsive layout and component states are part of the run contract`,
        ])
      : '',
    section('UI QA', [
      normalizedUiDefects.length
        ? `${uiCounts.BLOCKER} blocker, ${uiCounts.MAJOR} major, ${uiCounts.MINOR} minor defects`
        : '',
      qa?.status === 'UNAVAILABLE' ? 'browser verification was unavailable; static checks remain the only evidence' : '',
      Number.isFinite(qa?.score) ? `visual critique ${Number(qa.score).toFixed(1)}/10` : '',
    ]),
    section('Verified', verified),
    section('Not verified', unverified),
    section('Assumptions', perception?.assumptions || []),
    section('Blocked by', blockers.map((entry) => `${entry.file || '(project)'}:${entry.line} ${entry.code} ${entry.message}`)),
    section('Next', nextSteps),
  ]
    .filter(Boolean)
    .join('\n\n');

  return {
    status,
    headline,
    goal,
    changes,
    touched,
    verified,
    unverified,
    blockers,
    assumptions: perception?.assumptions || [],
    nextSteps,
    text,
    ui: {
      defects: normalizedUiDefects.length,
      counts: uiCounts,
      status: qa?.status || null,
      score: Number.isFinite(qa?.score) ? qa.score : null,
      viewports: Array.isArray(qa?.viewports) ? qa.viewports.map((viewport) => viewport.id).filter(Boolean) : [],
      artifacts: Array.isArray(qa?.artifacts) ? qa.artifacts : [],
    },
    evidence: {
      effort: policy?.tier || null,
      models: policy ? { planner: policy.planner, builder: policy.builder, debugger: policy.debugger } : null,
      builtBy: builtBy.length ? builtBy : null,
      design: design ? { archetype: design.archetype?.id || null, source: design.source || null } : null,
      stagesRun: passed.map((stage) => stage.name),
      stagesSkipped: skipped.map((stage) => stage.name),
      qa: qa ? qa.ok === true : null,
      qaStatus: qa?.status || null,
      uiDefects: normalizedUiDefects.length,
      checkpoint: checkpoints?.before?.id || null,
      events: trace?.summary?.().events ?? null,
    },
  };
}
