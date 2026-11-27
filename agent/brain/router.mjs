/**
 * Effort and model routing.
 *
 * The router is a pure function of perception plus what the adapters can
 * actually provide. It decides, in code, how much the run is worth: which
 * model plans, which model repairs, how many attempts and replans are budgeted,
 * and how much context each prompt may carry. A model never chooses its own
 * retry limit or its own escalation.
 *
 * Tiers:
 *   fast     one obvious, low-risk change with a small search space
 *   standard the default for a feature or a focused multi-file change
 *   deep     high-risk, cross-cutting or architectural work
 */

export const TIERS = ['fast', 'standard', 'deep'];

const POLICIES = {
  fast: {
    tier: 'fast',
    planner: 'fast',
    builder: 'fast',
    debugger: 'fast',
    maxAttempts: 2,
    // Even a cheap run may change strategy once; otherwise the loop guard's
    // only available response is to keep trying the same idea.
    maxReplans: 1,
    maxModelCalls: 8,
    context: {
      repoMapChars: 6_000,
      fileChars: 6_000,
      filesChars: 12_000,
      memoryChars: 2_000,
      promptChars: 24_000,
      slices: 2,
    },
  },
  standard: {
    tier: 'standard',
    planner: 'strong',
    builder: 'fast',
    debugger: 'fast',
    maxAttempts: 3,
    maxReplans: 1,
    maxModelCalls: 12,
    context: {
      repoMapChars: 12_000,
      fileChars: 8_000,
      filesChars: 24_000,
      memoryChars: 4_000,
      promptChars: 60_000,
      slices: 4,
    },
  },
  deep: {
    tier: 'deep',
    planner: 'strong',
    // The strong builder costs materially more, so deep work builds with the
    // fast model unless the operator explicitly opts in (`--strong-builder`).
    builder: 'fast',
    debugger: 'strong',
    maxAttempts: 4,
    maxReplans: 2,
    maxModelCalls: 20,
    context: {
      repoMapChars: 16_000,
      fileChars: 10_000,
      filesChars: 32_000,
      memoryChars: 6_000,
      promptChars: 80_000,
      slices: 6,
    },
  },
};

const VERIFY = Object.freeze({
  conformance: true,
  regression: true,
  imports: true,
  runtime: true,
});

function uiPolicy(perception, tier) {
  const ui = perception?.ui;
  if (!ui?.isUi || perception?.intent === 'explain') {
    return {
      mode: 'none',
      design: 'none',
      playwright: 'none',
      viewports: [],
      routes: ['/'],
      qualityThreshold: 7,
      maxMajor: 1,
      interactionLimit: 0,
      maxRepairCycles: 0,
    };
  }
  if (tier === 'fast') {
    return {
      mode: 'light',
      design: 'light',
      playwright: 'light',
      viewports: [{ id: 'desktop', width: 1440, height: 900 }],
      routes: ['/'],
      qualityThreshold: 7,
      maxMajor: 1,
      interactionLimit: 2,
      maxRepairCycles: 1,
    };
  }
  return {
    mode: 'full',
    design: 'full',
    playwright: 'full',
    viewports: [
      { id: 'desktop', width: 1440, height: 900 },
      { id: 'mobile', width: 390, height: 844, isMobile: true, hasTouch: true },
    ],
    routes: ['/'],
    qualityThreshold: 7,
    maxMajor: 1,
    interactionLimit: 6,
    maxRepairCycles: 2,
  };
}

function chooseTier(perception) {
  if (!perception) return { tier: 'standard', reason: 'no perception available' };
  if (perception.risk === 'high') {
    return { tier: 'deep', reason: `high risk: ${(perception.riskTerms || []).join(', ') || 'flagged'}` };
  }
  if (perception.intent === 'refactor') return { tier: 'deep', reason: 'refactor crosses existing contracts' };
  if (perception.ui?.greenfield) return { tier: 'deep', reason: 'greenfield UI needs the full design and multi-viewport QA policy' };
  if (perception.ui?.polish || perception.ui?.visualBug) {
    return { tier: 'deep', reason: 'UI polish or a visual bug needs the full design and multi-viewport QA policy' };
  }
  if (perception.scope === 'multi') return { tier: 'deep', reason: 'multi-file scope' };
  if (perception.complexity >= 0.6) return { tier: 'deep', reason: `complexity ${perception.complexity}` };
  // `fast` needs a concrete target. A one-word fix brief with no file and no
  // symptom is ambiguous, not small, so it takes the standard path.
  const concrete = Boolean(perception.signals?.files?.length) || perception.scope === 'single';
  if (
    concrete &&
    perception.risk === 'low' &&
    perception.intent !== 'build' &&
    perception.scope === 'single' &&
    perception.complexity < 0.4
  ) {
    return { tier: 'fast', reason: 'single low-risk change' };
  }
  if (
    concrete &&
    perception.risk === 'low' &&
    perception.intent === 'fix' &&
    perception.scope !== 'multi' &&
    perception.complexity < 0.35
  ) {
    return { tier: 'fast', reason: 'focused low-risk fix' };
  }
  return { tier: 'standard', reason: 'default for a focused change' };
}

function applyCapabilities(policy, capabilities) {
  const notes = [];
  const strong = capabilities?.strong !== false;
  const fast = capabilities?.fast !== false;
  const next = { ...policy, context: { ...policy.context }, verify: { ...VERIFY }, notes };

  if (policy.planner === 'strong' && !strong) {
    next.planner = fast ? 'fast' : 'none';
    notes.push('strong planner unavailable; planned with the fast tier');
  }
  if (policy.debugger === 'strong' && !strong) {
    next.debugger = fast ? 'fast' : 'none';
    notes.push('strong debugger unavailable; repaired with the fast tier');
  }
  if (policy.builder === 'strong' && !strong) {
    next.builder = fast ? 'fast' : 'none';
    notes.push('strong builder unavailable; built with the fast tier');
  }
  if (policy.planner === 'fast' && !fast) {
    next.planner = strong ? 'strong' : 'none';
  }
  return next;
}

function clampBudget(policy, overrides = {}) {
  const next = {
    ...policy,
    context: { ...policy.context },
    verify: { ...policy.verify },
    ui: policy.ui
      ? { ...policy.ui, viewports: policy.ui.viewports.map((viewport) => ({ ...viewport })) }
      : { mode: 'none', design: 'none', playwright: 'none', viewports: [], routes: ['/'], qualityThreshold: 7, maxMajor: 1, interactionLimit: 0, maxRepairCycles: 0 },
    notes: [...(policy.notes || [])],
  };
  if (Number.isInteger(overrides.maxAttempts) && overrides.maxAttempts >= 0) {
    next.maxAttempts = overrides.maxAttempts;
  }
  if (Number.isInteger(overrides.maxReplans) && overrides.maxReplans >= 0) {
    next.maxReplans = overrides.maxReplans;
  }
  if (Number.isInteger(overrides.maxModelCalls) && overrides.maxModelCalls > 0) {
    next.maxModelCalls = overrides.maxModelCalls;
  }
  for (const key of Object.keys(next.context)) {
    if (Number.isInteger(overrides[key]) && overrides[key] > 0) next.context[key] = overrides[key];
  }
  if (typeof overrides.verify === 'object' && overrides.verify) {
    Object.assign(next.verify, overrides.verify);
  }
  // UI verification is an execution policy, not a model choice. An operator
  // can disable it or tune its thresholds without changing the code pipeline.
  if (overrides.ui === false) {
    next.ui = { ...next.ui, mode: 'none', design: 'none', playwright: 'none', interactionLimit: 0, maxRepairCycles: 0 };
  }
  if (Number.isFinite(overrides.visualThreshold) && overrides.visualThreshold > 0) {
    next.ui.qualityThreshold = Math.min(10, Math.max(1, Number(overrides.visualThreshold)));
  }
  if (Array.isArray(overrides.viewports) && overrides.viewports.length) {
    const presets = {
      desktop: { id: 'desktop', width: 1440, height: 900 },
      tablet: { id: 'tablet', width: 820, height: 1180, isMobile: true, hasTouch: true },
      mobile: { id: 'mobile', width: 390, height: 844, isMobile: true, hasTouch: true },
    };
    const requested = overrides.viewports.map((id) => presets[id]).filter(Boolean);
    if (requested.length) next.ui.viewports = requested; else next.ui.viewports = [];
  }
  if (Number.isInteger(overrides.interactionLimit) && overrides.interactionLimit >= 0) {
    next.ui.interactionLimit = overrides.interactionLimit;
  }
  return next;
}

/**
 * Route one brief. `effort` is an explicit operator override, never a model
 * suggestion. `capabilities` describes what the injected adapters can do, so a
 * missing strong provider degrades the plan instead of failing the run.
 */
export function route(perception, { effort, capabilities, overrides = {} } = {}) {
  if (effort !== undefined && !TIERS.includes(effort)) {
    throw new Error(`unknown effort: ${effort} (expected ${TIERS.join(', ')})`);
  }
  const chosen = effort
    ? { tier: effort, reason: `operator override: ${effort}` }
    : chooseTier(perception);
  const policy = applyCapabilities(POLICIES[chosen.tier], capabilities);
  policy.ui = uiPolicy(perception, chosen.tier);
  policy.reason = chosen.reason;
  policy.requestedTier = chosen.tier;
  if (overrides.strongBuilder === true && policy.builder !== 'strong') {
    if (capabilities?.strong === false) {
      policy.notes.push('strong builder requested but unavailable; built with the fast tier');
    } else {
      policy.builder = 'strong';
      policy.notes.push('strong builder enabled by operator');
    }
  }
  // Escalation reads this flag, so an opt-in must survive a mid-run tier change.
  policy.strongBuilder = policy.builder === 'strong';
  if (policy.tier === 'deep' && !policy.strongBuilder && capabilities?.strong !== false) {
    policy.notes.push('deep work builds with the fast model by default; opt in with --strong-builder');
  }
  if (policy.planner === 'none') {
    throw new Error('no planner model is available: configure the fast or strong provider');
  }
  return clampBudget(policy, overrides);
}

/**
 * Raise model capability after a stuck run — not the number of tries.
 *
 * Attempts and replans were chosen when the run started; escalating them here
 * would make the bound a function of how badly the run is going. Escalation
 * changes the model and the context budget, and the loop guard supplies a new
 * strategy. That keeps `maxAttempts` a real cap.
 */
export function escalate(policy, reason) {
  const index = TIERS.indexOf(policy.tier);
  const nextTier = TIERS[Math.min(TIERS.length - 1, index + 1)];
  const base = POLICIES[nextTier];
  const next = {
    ...base,
    context: {
      ...base.context,
      promptChars: Math.max(policy.context.promptChars, base.context.promptChars),
      repoMapChars: Math.max(policy.context.repoMapChars, base.context.repoMapChars),
    },
    verify: { ...(policy.verify || VERIFY) },
    ui: policy.ui
      ? {
          ...policy.ui,
          viewports: policy.ui.viewports.map((viewport) => ({ ...viewport })),
          ...(nextTier !== policy.tier && policy.ui.playwright !== 'none'
            ? {
                mode: 'full',
                design: 'full',
                playwright: 'full',
                viewports: [
                  { id: 'desktop', width: 1440, height: 900, isMobile: false, hasTouch: false },
                  { id: 'mobile', width: 390, height: 844, isMobile: true, hasTouch: true },
                ],
                interactionLimit: Math.max(policy.ui.interactionLimit || 0, 6),
                maxRepairCycles: Math.max(policy.ui.maxRepairCycles || 0, 2),
              }
            : {}),
        }
      : uiPolicy({ ui: { isUi: false } }, nextTier),
    notes: [...(policy.notes || [])],
    reason: `escalated from ${policy.tier}: ${reason}`,
    requestedTier: policy.requestedTier,
    tier: nextTier,
    builder: policy.strongBuilder ? 'strong' : base.builder,
    strongBuilder: policy.strongBuilder === true,
    maxAttempts: policy.maxAttempts,
    maxReplans: policy.maxReplans,
    maxModelCalls: Math.max(policy.maxModelCalls, base.maxModelCalls),
    escalated: true,
  };
  if (nextTier === policy.tier) {
    next.notes.push('already at the highest effort tier; changing strategy instead of adding budget');
  } else {
    next.notes.push(`effort raised to ${nextTier}`);
  }
  return next;
}

/** Model-facing policy summary. */
export function policyBrief(policy) {
  if (!policy) return '';
  return [
    `effort: ${policy.tier} (${policy.reason})`,
    `models: planner=${policy.planner}, builder=${policy.builder}, debugger=${policy.debugger}`,
    `ui: design=${policy.ui?.design || 'none'}, playwright=${policy.ui?.playwright || 'none'}, viewports=${
      policy.ui?.viewports?.map((viewport) => viewport.id).join('+') || 'none'
    }, quality=${policy.ui?.qualityThreshold ?? 'n/a'}, repairs=${policy.ui?.maxRepairCycles ?? 0}`,
    `budgets: attempts=${policy.maxAttempts}, replans=${policy.maxReplans}, model calls=${policy.maxModelCalls}`,
    policy.notes?.length ? `notes: ${policy.notes.join('; ')}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}
