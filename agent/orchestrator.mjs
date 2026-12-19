import fs from 'node:fs';
import path from 'node:path';
import { blueprintBuildDAG, parseBlueprint, orderSteps } from './blueprint.mjs';
import { applyActions, parseActions } from './patch.mjs';
import { signatureOf } from './verify.mjs';
import { createMachine, TransitionError } from './brain/machine.mjs';
import { perceive } from './brain/perception.mjs';
import { route, escalate } from './brain/router.mjs';
import { compactDiagnostics } from './brain/context.mjs';
import { createWorkspaceIndex } from './brain/workspace.mjs';
import { createLoopGuard } from './brain/loop-guard.mjs';
import { createEscalationCircuitBreaker } from '../src/core/orchestration/circuit-breaker.mjs';
import { DAGError, TaskDAGExecutor, validateBuildDAG } from '../src/core/orchestration/dag-executor.mjs';
import { ProjectRulesMemory } from '../src/core/memory/project-rules.mjs';
import { runAcceptanceChecks } from './brain/acceptance.mjs';
import { lessonFromRun } from './brain/memory.mjs';
import { createReasoningFrame } from './brain/reasoning.mjs';
import { synthesize } from './brain/synthesis.mjs';
import { createTrace } from './brain/trace.mjs';
import {
  createDesignBrief,
  createProjectKnowledgeStore,
  lintDesign,
  validateDesignBrief,
} from './brain/design.mjs';
import {
  defectCounts,
  defectsFromUIReport,
  gateUIDefects,
  isUIUnavailable,
  normalizeUIDefects,
  uiDefectsToDiagnostics,
} from './brain/ui-defects.mjs';
import { selectionFromTelemetry } from './brain/preview-telemetry.mjs';
import { createSkillRegistry } from './skills/registry.mjs';
import { createSkillExecutionContext } from './skills/execution-context.mjs';
import { decideAdaptiveEscalation } from './brain/adaptive-escalation.mjs';

/**
 * The cognitive runtime: perceive -> route -> recall -> plan -> execute ->
 * verify -> heal | re-plan -> synthesize -> done | failed.
 *
 * The orchestrator owns the state machine, the bounds and the evidence; the
 * models are injected and own judgement inside a phase the machine already
 * entered. Nothing here imports a provider SDK, reads a key, or asks a prompt
 * to enforce its own retry limit:
 *
 *   const kiln = createOrchestrator({ planner, builder, debugger, verify, root });
 *   const run = await kiln.run('Add a checkout page with card validation');
 *
 * Every option that existed before still works. New options are additive:
 * `effort`, `capabilities`, `perception`, `index`, `lessonStore`, `trace`,
 * `traceFile`, `maxModelCalls`, `checks`, `onPhase`, `onVerification`,
 * `staticGate`, `turnDiff`, `circuitBreaker`.
 */

export const PHASES = ['plan', 'execute', 'verify', 'heal', 'done', 'failed'];

class BudgetError extends Error {
  constructor(message) {
    super(message);
    this.name = 'BudgetError';
  }
}

export function validateNodeActionScope(actions, node) {
  const normalize = (value) => String(value || '').replace(/\\/g, '/').replace(/^\.\//, '');
  const targets = new Set((Array.isArray(node?.targetFiles) ? node.targetFiles : []).map(normalize));
  const fileActions = (Array.isArray(actions) ? actions : []).filter(
    (action) => action?.type === 'file_write' || action?.type === 'file_patch',
  );
  const errors = [];
  if (!targets.size) errors.push({ code: 'BUILD_NODE_NO_TARGETS', message: 'build node has no target files' });
  if (!fileActions.length) {
    errors.push({ code: 'BUILD_NODE_NO_FILE_ACTION', message: 'builder returned no file_write or file_patch action for this task' });
  }
  const touched = new Set();
  for (const action of fileActions) {
    const file = normalize(action.path);
    if (!file || !targets.has(file)) {
      errors.push({
        code: 'BUILD_NODE_OUT_OF_SCOPE',
        path: action.path || '',
        message: 'builder action targets a file outside this node: ' + (action.path || '(missing path)'),
      });
      continue;
    }
    touched.add(file);
  }
  for (const file of targets) {
    if (!touched.has(file)) {
      errors.push({
        code: 'BUILD_NODE_TARGET_NOT_TOUCHED',
        path: file,
        message: 'builder did not emit a file action for its assigned target: ' + file,
      });
    }
  }
  return { ok: errors.length === 0, errors };
}

function collectDiagnostics(verification) {
  const all = [];
  for (const stage of verification?.stages || []) all.push(...(stage.diagnostics || []));
  return all;
}

function failureSourceFor(diagnostics = []) {
  const value = diagnostics
    .map((entry) => `${entry?.stage || ''} ${entry?.code || ''} ${entry?.message || ''}`)
    .join(' ')
    .toLowerCase();
  if (/typecheck|compile|typescript|tsc|build|syntax|import|static/.test(value)) return 'compiler';
  if (/runtime|uncaught|exception|console|network|apply|execute/.test(value)) return 'runtime';
  if (/visual|layout|overflow|contrast|screenshot|design/.test(value)) return 'visual';
  if (/qa|interaction|acceptance|ui/.test(value)) return 'qa';
  return 'unknown';
}

function fullDiagnosticsFor(diagnostics = []) {
  return diagnostics
    .map((entry) => {
      const location = [entry?.file, entry?.line].filter(Boolean).join(':');
      return [entry?.severity, entry?.stage, entry?.code, location, entry?.message]
        .filter(Boolean)
        .join(' · ');
    })
    .join('\n')
    .slice(0, 20_000);
}

function affectedFilesFor(root, paths = []) {
  const base = path.resolve(root);
  const seen = new Set();
  const files = [];
  for (const relative of paths) {
    const clean = String(relative || '').replace(/^[/\\]+/, '');
    if (!clean || seen.has(clean)) continue;
    const absolute = path.resolve(base, clean);
    if (absolute !== base && !absolute.startsWith(`${base}${path.sep}`)) continue;
    try {
      const content = fs.readFileSync(absolute, 'utf8');
      seen.add(clean);
      files.push({ path: clean, content: content.slice(0, 20_000) });
      if (files.length >= 20) break;
    } catch {
      // Deleted or binary files are not useful packet context.
    }
  }
  return files;
}

function uniqueDiagnostics(list) {
  const seen = new Set();
  const out = [];
  for (const entry of list) {
    if (!entry) continue;
    const key = `${entry.stage || ''}:${entry.file || ''}:${entry.line || 1}:${entry.code || ''}:${entry.message || ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
  }
  return out;
}

function failedApply(results = []) {
  return results
    .filter((entry) => !entry.ok)
    .map((entry) => ({
      stage: 'apply',
      file: entry.path || '',
      line: 1,
      column: 1,
      code: 'APPLY_FAILED',
      message: entry.error || 'action could not be applied',
    }));
}

function successfulPaths(results = []) {
  return [...new Set(results.filter((entry) => entry.ok && entry.path).map((entry) => entry.path))];
}

/** Read the lines around each failure, capped, for the debugger prompt. */
export function readSlices(diagnostics, { root = '.', context = 12 } = {}) {
  const slices = [];
  const seen = new Set();
  const base = path.resolve(root);

  for (const diagnostic of diagnostics) {
    if (!diagnostic?.file || seen.has(diagnostic.file)) continue;
    const absolute = path.resolve(base, diagnostic.file);
    if (!absolute.startsWith(base + path.sep) || !fs.existsSync(absolute)) continue;
    const source = fs.readFileSync(absolute, 'utf8').split('\n');
    const around = diagnostic.line || 1;
    const from = Math.max(1, around - context);
    const to = Math.min(source.length, around + context);
    seen.add(diagnostic.file);
    slices.push({
      file: diagnostic.file,
      from,
      to,
      body: source
        .slice(from - 1, to)
        .map((line, index) => `${from + index}: ${line}`)
        .join('\n'),
    });
    if (slices.length >= 4) break;
  }
  return slices;
}

export function createOrchestrator(options) {
  const {
    planner,
    builder,
    debugger: debuggerAgent,
    verify,
    qa,
    uiqa,
    memory,
    onFailure,
    previewUrl,
    previewTelemetry = null,
    selection = null,
    designBrief: designBriefOption = null,
    designStore: designStoreOption = null,
    uiQaEnabled = true,
    visualThreshold,
    viewports,
    interactionLimit,
    headed = false,
    apply = applyActions,
    checkpoint,
    turnDiff,
    snapshots,
    staticGate,
    circuitBreaker: circuitBreakerOption = null,
    read = readSlices,
    maxAttempts,
    maxReplans,
    maxModelCalls,
    maxAdaptiveEscalations = 1,
    onEvent = () => {},
    onPhase = () => {},
    onVerification = () => {},
    root = '.',
    effort,
    capabilities,
    strongBuilder,
    perception: perceptionOverride,
    index: indexOption,
    lessonStore,
    trace: traceOption,
    traceFile,
    maxPhases = 60,
    checks,
    buildDag = null,
    buildConcurrency,
    skillRegistry: skillRegistryOption = null,
    skillPermissionGrants = [],
    skillPermissionDenials = [],
    skillCapabilityBroker: skillCapabilityBrokerOption = null,
  } = options;

  if (typeof planner !== 'function') throw new Error('planner is required');
  if (typeof builder !== 'function') throw new Error('builder is required');
  if (typeof verify !== 'function') throw new Error('verify is required');

  const checkpointFn =
    checkpoint || (snapshots ? (label) => snapshots.commit(label) : async () => null);

  async function run(brief) {
    const states = [];
    const events = [];
    const checkpointLog = [];
    const verificationLog = [];
    let dagRun = null;
    const trace =
      traceOption ||
      createTrace({ persist: typeof traceFile === 'string' ? traceFile : traceFile ? true : null });
    const machine = createMachine({ maxPhases });
    // Durable corrections are part of the prompt contract, not a second
    // retrieval system: the same short rules block is offered to planning,
    // building and repair for this run.
    const projectRules = new ProjectRulesMemory({ cwd: root }).prompt({
      query: String(brief || ''),
      maxChars: 1_200,
    });

    const emit = (type, data = {}) => {
      const event = { type, ...data };
      events.push(event);
      onEvent(event);
    };
    const startPhase = (state) => {
      machine.start(state);
      states.push(state);
      emit('state', { state });
      onPhase(state);
    };
    const enterPhase = (state) => {
      machine.enter(state);
      states.push(state);
      emit('state', { state });
      onPhase(state);
    };
    const mark = async (label, info = {}) => {
      const result = await checkpointFn(label, { ...info, turnId: trace.id });
      const entry = {
        label,
        id: result?.id ?? null,
        backend: result?.backend ?? null,
        turnId: trace.id,
        commitSha: result?.commitSha ?? null,
        treeSha: result?.treeSha ?? null,
        filesChangedCount: result?.filesChangedCount ?? null,
      };
      checkpointLog.push(entry);
      emit('checkpoint', entry);
      return result;
    };

    // ---- keep every mutable fact above `conclude` ------------------------
    let before = null;
    let lastAfter = null;
    let policy = null;
    let lastEscalation = null;
    let blueprint = null;
    let planText = '';
    let reasoningFrame = null;
    let verification = null;
    let acceptance = { ran: false, conformance: [], regression: [], imports: [], diagnostics: [] };
    let qaReport = null;
    let uiReport = null;
    let uiDefects = [];
    let staticUi = { defects: [], ok: true };
    let designBrief = designBriefOption;
    let designKnowledge = designStoreOption;
    let diagnostics = [];
    let applied = [];
    let staticVerification = null;
    let lastTurnDiff = null;
    const builtBy = new Set();
    const checkpointState = () => ({ before, after: lastAfter, entries: checkpointLog });

    startPhase('perceive');
    const telemetryDigest = previewTelemetry?.digest?.({
      max: 1_800,
    }) || (typeof previewTelemetry === 'string' ? previewTelemetry.slice(0, 1_800) : '');
    const basePerception = perceptionOverride || perceive(brief, {
      selection: selectionFromTelemetry(previewTelemetry) || selection,
      telemetry: previewTelemetry?.summary?.() || null,
    });
    const perception = {
      ...basePerception,
      selection: basePerception.selection || selectionFromTelemetry(previewTelemetry) || selection || null,
      telemetry: basePerception.telemetry || previewTelemetry?.summary?.() || null,
      ui: basePerception.ui || { isUi: false, greenfield: false, polish: false, visualBug: false, target: null },
    };
    // Skills are selected from local metadata first; only the small, relevant
    // instruction set is loaded. Skill text is advisory and is never executed.
    let skillSelection = { skills: [], chars: 0, candidates: 0 };
    try {
      const registry = skillRegistryOption || createSkillRegistry({ root });
      skillSelection = registry.select(brief, { limit: 5, maxTotalChars: 12_000 });
    } catch (error) {
      trace.record('skills-unavailable', { message: error instanceof Error ? error.message : String(error) });
    }
    const skillContexts = Object.freeze(skillSelection.skills.map((skill) => {
      const persistedGrants = skillCapabilityBrokerOption?.getGrantedCapabilities?.(skill.id);
      const context = createSkillExecutionContext(skill, {
        grants: Array.isArray(persistedGrants) ? persistedGrants : skillPermissionGrants,
        denied: skillPermissionDenials,
      });
      return Object.freeze({
        id: skill.id,
        context,
        broker: skillCapabilityBrokerOption?.forSkill?.({ skillId: skill.id, permissions: context }) || null,
      });
    }));
    const skillContextById = new Map(skillContexts.map((entry) => [entry.id, entry.context]));
    const skillGuidance = skillSelection.skills.map((skill) =>
      [
        `### ${skill.metadata.name} (${skill.id})`,
        `Description: ${skill.metadata.description}`,
        `Capability policy: ${JSON.stringify(skillContextById.get(skill.id))}`,
        skill.instructions,
      ].join('\n'),
    ).join('\n\n');
    emit('skills', {
      selected: skillSelection.skills.map((skill) => ({ id: skill.id, score: skill.score })),
      candidates: skillSelection.candidates,
      chars: skillSelection.chars,
      permissions: skillContexts.map(({ id, context }) => ({ id, allowed: context.allowedCapabilities, denied: context.deniedCapabilities })),
    });
    trace.record('skills', {
      selected: skillSelection.skills.map((skill) => skill.id),
      candidates: skillSelection.candidates,
      chars: skillSelection.chars,
      permissions: skillContexts.map(({ id, context }) => ({ id, allowed: context.allowedCapabilities, denied: context.deniedCapabilities })),
    });

    const perceptionEvent = {
      intent: perception.intent,
      scope: perception.scope,
      risk: perception.risk,
      complexity: perception.complexity,
      assumptions: perception.assumptions,
      questions: perception.questions,
      ui: perception.ui,
      selection: perception.selection
        ? {
            tag: perception.selection.tag,
            role: perception.selection.role,
            name: perception.selection.name,
            selector: perception.selection.selector,
          }
        : null,
    };
    trace.record('perception', perceptionEvent);
    emit('perception', perceptionEvent);

    enterPhase('route');
    try {
      policy = route(perception, {
        effort,
        capabilities,
        overrides: {
          maxAttempts,
          maxReplans,
          maxModelCalls,
          strongBuilder: strongBuilder === true,
          ...(checks ? { verify: checks } : {}),
          ...(uiQaEnabled === false ? { ui: false } : {}),
          ...(Number.isFinite(visualThreshold) ? { visualThreshold } : {}),
          ...(Array.isArray(viewports) ? { viewports } : {}),
          ...(Number.isInteger(interactionLimit) ? { interactionLimit } : {}),
        },
      });
    } catch (error) {
      diagnostics = [
        {
          stage: 'route',
          file: '',
          line: 1,
          column: 1,
          code: 'ROUTING_FAILED',
          message: error instanceof Error ? error.message : String(error),
        },
      ];
    }
    if (policy) {
      emit('route', {
        tier: policy.tier,
        reason: policy.reason,
        planner: policy.planner,
        builder: policy.builder,
        debugger: policy.debugger,
        maxAttempts: policy.maxAttempts,
        maxReplans: policy.maxReplans,
        notes: policy.notes,
        ui: policy.ui,
      });
      trace.record('route', policy);
    }

    // ---- workspace grounding --------------------------------------------
    let index = indexOption || null;
    if (!index) {
      try {
        index = createWorkspaceIndex(root);
      } catch (error) {
        index = null;
        trace.record('workspace-unavailable', {
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
    if (index) {
      emit('workspace', { files: index.size, truncated: index.truncated });
      trace.record('workspace', { files: index.size, truncated: index.truncated });
    }
    // The AST skeleton is the compact structural view the models receive in
    // place of a fresh regex scan: exports and imports only, under the run's
    // repo-map budget. Null means the grammars were unavailable and the
    // adapter falls back to its regex repo map.
    let repoMapSkeleton = null;
    const repoSkeleton = async (maxChars = 12_000) => {
      if (!index || typeof index.repoSkeleton !== 'function') return null;
      try {
        const text = await index.repoSkeleton({ maxChars });
        if (text) repoMapSkeleton = text;
        return text;
      } catch {
        return null;
      }
    };
    const beforeSurface = index ? index.exportSurface() : {};
    // The index sees the same live selection as perception, so "fix this card"
    // ranks the owning component before the planner chooses files.
    let focusFiles = [];
    if (index) {
      index.attachRuntime?.({ selection: perception.selection, telemetry: perception.telemetry });
      focusFiles = index.focusFiles?.({ limit: 6 }) || [];
      if (focusFiles.length) trace.record('workspace-focus', { files: focusFiles });
    }

    // ---- design contract -------------------------------------------------
    if (policy && policy.ui?.design !== 'none') {
      try {
        designKnowledge = designKnowledge || createProjectKnowledgeStore({ root });
        const existing = designBriefOption || designKnowledge.designBrief();
        // Tier 1 is a lint/telemetry pass: reuse the active project brief when
        // one exists, but do not invent and persist a new visual direction for
        // a one-line edit. Tier 2 owns the full DesignArchitect pass.
        if (policy.ui.design === 'full' || designBriefOption) {
          const next = createDesignBrief({
            brief,
            perception,
            existing,
            greenfield: perception.ui?.greenfield,
          });
          const checked = validateDesignBrief(next);
          if (!checked.ok) throw new Error(checked.errors.join(', '));
          designBrief = next;
          if (policy.ui.design === 'full' || !existing) designKnowledge.saveDesignBrief(next);
        } else if (existing) {
          const checked = validateDesignBrief(existing);
          if (!checked.ok) throw new Error(checked.errors.join(', '));
          designBrief = existing;
        }
        if (designBrief) {
          const active = designBrief;
          emit('design', {
            archetype: active.archetype.id,
            source: active.source,
            reused: active.archetype.reused,
            tokens: Object.keys(active.tokens).length,
          });
          trace.record('design', {
            archetype: active.archetype.id,
            source: active.source,
            reused: active.archetype.reused,
            contrast: active.contrast.map((pair) => `${pair.foreground}/${pair.background}:${pair.ratio}`),
          });
        }
      } catch (error) {
        trace.record('design-error', {
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }

    // ---- recall ----------------------------------------------------------
    if (policy) enterPhase('recall');
    const recall = async ({ diagnostics: failureDiagnostics = [], blueprint: current = null } = {}) => {
      let matches = [];
      if (memory) {
        try {
          matches = (await memory.recall({ brief, blueprint: current, diagnostics: failureDiagnostics })) || [];
        } catch {
          // A memory outage is not a build failure; plan without recalled patterns.
        }
      }
      let lessons = [];
      if (lessonStore && failureDiagnostics.length) {
        try {
          lessons = lessonStore.recall({ diagnostics: failureDiagnostics });
        } catch {
          lessons = [];
        }
      }
      return { matches, lessons };
    };
    let recalled = await recall({ diagnostics: [] });
    emit('recall', { patterns: recalled.matches.length, lessons: recalled.lessons.length });
    trace.record('recall', { patterns: recalled.matches.length, lessons: recalled.lessons.length });

    let replans = 0;

    /**
     * Finish the run: synthesize from evidence, then enter done or failed.
     * Safe to call from any active phase.
     */
    const conclude = (outcome) => {
      if (machine.state !== 'synthesize') {
        try {
          enterPhase('synthesize');
        } catch (error) {
          if (!(error instanceof TransitionError)) throw error;
        }
      }
      const synthesis = synthesize({
        brief,
        perception,
        policy,
        blueprint: outcome.blueprint ?? blueprint,
        applied: outcome.applied ?? applied,
        verification: outcome.verification ?? verification,
        acceptance,
        qa: outcome.qa ?? qaReport,
        diagnostics: outcome.diagnostics ?? diagnostics,
        builtBy: [...builtBy],
        design: designBrief,
        projectRules,
        skills: skillSelection.skills.map(({ id, metadata }) => ({ id, metadata, permissionContext: skillContextById.get(id) })),
        skillContexts,
        skillGuidance,
        uiDefects,
        checkpoints: checkpointState(),
        trace,
      });
      trace.record('synthesis', { status: synthesis.status, headline: synthesis.headline });
      const verificationEvents = trace.events.filter((event) => event.type === 'verify');
      const finalVerification = verificationEvents.at(-1)?.data || null;
      trace.record('run-outcome', {
        runId: trace.id,
        ok: outcome.ok === true,
        reason: outcome.reason || '',
        attempts: outcome.attempts ?? 0,
        replans,
        verificationCount: verificationEvents.length,
        finalVerificationPassed: finalVerification?.passed === true,
        acceptancePassed: acceptance.diagnostics.length === 0,
        uiPassed: !uiQaEnabled || (uiReport?.ok === true || Boolean(uiReport && isUIUnavailable(uiReport))),
      });
      emit('synthesis', { status: synthesis.status, headline: synthesis.headline, text: synthesis.text });
      enterPhase(outcome.ok ? 'done' : 'failed');
      return {
        ...outcome,
        states,
        events,
        builtBy: [...builtBy],
        checkpoints: checkpointState(),
        staticVerification,
        turnDiff: lastTurnDiff,
        escalation: lastEscalation,
        verifications: verificationLog,
        dag: dagRun,
        perception,
        policy,
        design: designBrief,
        projectRules,
        skills: skillSelection.skills.map(({ id, metadata }) => ({ id, metadata, permissionContext: skillContextById.get(id) })),
        skillContexts,
        skillGuidance,
        ui: { report: uiReport, defects: uiDefects, static: staticUi },
        synthesis,
        trace: { id: trace.id, file: trace.file, events: trace.events, summary: trace.summary() },
        acceptance,
      };
    };

    if (!policy) {
      return conclude({
        ok: false,
        reason: 'routing failed',
        errors: diagnostics.map((entry) => entry.message),
        attempts: 0,
        blueprint: null,
      });
    }

    // ---- model budget ----------------------------------------------------
    const budget = { calls: 0, limit: policy.maxModelCalls };
    const modelUsage = new Map();
    async function ask(kind, invoke) {
      if (budget.calls >= budget.limit) {
        throw new BudgetError(`model call budget exhausted (${budget.limit}) before ${kind}`);
      }
            budget.calls += 1;
      const started = Date.now();
      const modelTier = policy[kind] || null;
      // One retry for a thrown provider error; never for a budget refusal.
      for (let attempt = 0; ; attempt += 1) {
        try {
          const output = await invoke();
          const text = String(output?.text ?? output ?? '');
          if (kind === 'builder' && modelTier) builtBy.add(modelTier);
          const providerModel =
            typeof output?.model === 'string' && output.model.trim()
              ? output.model.trim()
              : typeof output?.providerModel === 'string' && output.providerModel.trim()
                ? output.providerModel.trim()
                : null;
          const actualTier =
            typeof output?.tier === 'string' && output.tier.trim()
              ? output.tier.trim()
              : modelTier || null;
          modelUsage.set(kind, { tier: actualTier, model: providerModel });

          const record = {
            kind,
            model: modelTier,
            modelTier: actualTier,
            providerModel,
            ms: Date.now() - started,
            chars: text.length,
          };
          trace.record('model', record);
          emit('model', record);
          return output;
        } catch (error) {
          const transient = attempt === 0 && !(error instanceof BudgetError);
          trace.record('model-error', {
            kind,
            ms: Date.now() - started,
            retrying: transient,
            message: error instanceof Error ? error.message : String(error),
          });
          if (!transient) throw error;
        }
      }
    }

    // ---- planning --------------------------------------------------------
    // planOnce is called before the execute loop is initialized; keep the
    // re-plan counter in this outer scope so the first reasoning frame never
    // reads a later temporal-dead-zone binding.
    let preflight = { ok: true, errors: [], warnings: [] };

    async function planOnce({ failureDiagnostics = [], directives = '', current = null, isReplan = false } = {}) {
      enterPhase('plan');
      recalled = await recall({ diagnostics: failureDiagnostics, blueprint: current });
      const repoMap = await repoSkeleton(policy.context?.repoMapChars ?? 12_000);
      reasoningFrame = createReasoningFrame({ brief, perception, policy, repoMap, focusFiles, diagnostics: failureDiagnostics, directives, attempt: replans });
      let output;
      try {
        output = await ask('planner', () =>
          planner({
            brief,
            memory: recalled.matches,
            lessons: recalled.lessons,
            perception,
            policy,
            blueprint: current,
            diagnostics: failureDiagnostics,
            directives,
            design: designBrief,
            projectRules,
        skills: skillSelection.skills.map(({ id, metadata }) => ({ id, metadata, permissionContext: skillContextById.get(id) })),
        skillContexts,
        skillGuidance,
            reasoningFrame,
            telemetryDigest,
            uiDefects,
            focusFiles,
            repoMap,
            isReplan,
          }),
        );
      } catch (error) {
        return { error: error instanceof Error ? error.message : String(error) };
      }
      planText = String(output?.text ?? output ?? '');
      let parsed = parseBlueprint(planText);
      if (!parsed.ok) return { error: 'invalid blueprint', errors: parsed.errors };

      let checked = index ? index.preflight(parsed.blueprint) : { ok: true, errors: [], warnings: [] };
      if (!checked.ok) {
        // One grounded repair: the planner is told exactly which paths failed
        // and gets one chance to correct them before the run is abandoned.
        emit('plan-rejected', { issues: checked.errors });
        trace.record('plan-rejected', { issues: checked.errors });
        try {
          output = await ask('planner', () =>
            planner({
              brief,
              memory: recalled.matches,
              lessons: recalled.lessons,
              perception,
              policy,
              blueprint: parsed.blueprint,
              diagnostics: checked.errors,
              design: designBrief,
        projectRules,
        skills: skillSelection.skills.map(({ id, metadata }) => ({ id, metadata, permissionContext: skillContextById.get(id) })),
        skillContexts,
        skillGuidance,
              reasoningFrame,
              telemetryDigest,
              uiDefects,
              focusFiles,
              repoMap,
              reasoningFrame,
              directives: [
                directives,
                'The previous plan named paths that do not match the workspace. Return a plan whose actions are possible against the repository map.',
              ]
                .filter(Boolean)
                .join('\n'),
              isReplan: true,
            }),
          );
        } catch (error) {
          return { error: error instanceof Error ? error.message : String(error) };
        }
        planText = String(output?.text ?? output ?? '');
        parsed = parseBlueprint(planText);
        if (!parsed.ok) return { error: 'invalid re-plan', errors: parsed.errors };
        checked = index ? index.preflight(parsed.blueprint) : { ok: true, errors: [], warnings: [] };
        if (!checked.ok) {
          return {
            error: 'blueprint rejected by workspace pre-flight',
            errors: checked.errors.map((entry) => `${entry.code}: ${entry.message}`),
          };
        }
      }
      return { blueprint: parsed.blueprint, warnings: checked.warnings };
    }

    let planned = await planOnce();
    if (planned.error) {
      return conclude({
        ok: false,
        reason: planned.error,
        errors: planned.errors || [],
        attempts: 0,
        blueprint: null,
      });
    }
    blueprint = planned.blueprint;
    preflight = { ok: true, errors: [], warnings: planned.warnings || [] };
    if (preflight.warnings.length) {
      emit('plan-warning', { warnings: preflight.warnings });
      trace.record('plan-warning', { warnings: preflight.warnings });
    }
    emit('blueprint', { blueprint, plan: planText });
    trace.record('plan', {
      goal: blueprint.goal.slice(0, 200),
      files: blueprint.files.length,
      tasks: blueprint.tasks?.length || 0,
      acceptance: blueprint.acceptance.length,
      replan: false,
    });

    // ---- execute / verify / heal ----------------------------------------
    let attempt = 0;
    let escalationCount = 0;
    let dagBuilt = false;
    let lastSignature = '';
    let repeats = 0;
    let applyFailed = false;
    let lastActions = '';
    let lastAppliedActions = '';
    let firstFailure = null;
    let lastTurnTouched = [];
    let uiRepairCycles = 0;
    let lastUiDefectCount = 0;
    let phase = 'execute';
    const guard = createLoopGuard();
    const breaker =
      circuitBreakerOption ||
      createEscalationCircuitBreaker({
        maxRepeatedFailures: 2,
        maxConsecutiveFailures: 4,
        maxTotalFailures: 6,
        workspaceRoot: root,
        rulesFile: '.kiln/rules.md',
      });

    const forceFrontier = (current, reason) => {
      const next = current.escalated ? current : escalate(current, reason);
      return next.debugger === 'strong' ? next : { ...next, debugger: 'strong' };
    };
    const stopForOpenCircuit = (boundary) => {
      if (!lastEscalation && breaker.lastPacket) lastEscalation = breaker.lastPacket;
      trace.record('circuit-block', { boundary, attempt });
      emit('circuit-block', { boundary, attempt });
      return conclude({
        ok: false,
        reason: 'circuit open',
        attempts: attempt,
        blueprint,
        diagnostics,
        verification,
        qa: qaReport,
        applied,
      });
    };

    const applyActionsAndTrack = async (text, sourceLabel) => {
      const result = await apply(text, { root });
      applied.push(...result.results);
      applyFailed = !result.ok;
      lastTurnTouched = successfulPaths(result.results);
      lastAppliedActions = text;
      if (index && lastTurnTouched.length) index.refresh(lastTurnTouched);
      trace.record('apply', {
        source: sourceLabel,
        ok: result.ok,
        touched: lastTurnTouched,
        failed: result.results.filter((entry) => !entry.ok).length,
      });
      return result;
    };

    try {
      for (;;) {
        if (phase === 'execute') {
          enterPhase('execute');
          if (!breaker.allowAttempt()) return stopForOpenCircuit('builder');
          if (!before) before = await mark('before-execute', { attempt, blueprint });
          // A BuildDAG is the structural multi-file build: its nodes run in
          // dependency waves, so independent nodes build together and a node
          // waits for its prerequisites. It owns the first execute turn only;
          // re-plans and repairs keep the existing single-turn builder path.
          const dagSpec =
            typeof buildDag === 'function'
              ? buildDag({ blueprint, brief, attempt, policy })
              : buildDag || blueprintBuildDAG(blueprint);
          if (dagSpec && Array.isArray(dagSpec.nodes) && !dagBuilt) {
            dagBuilt = true;
            const buildCheck = validateBuildDAG(dagSpec);
            if (!buildCheck.ok) {
              emit('build-dag-rejected', { errors: buildCheck.errors });
              trace.record('build-dag-rejected', { errors: buildCheck.errors });
              return conclude({
                ok: false,
                reason: 'build DAG invalid',
                errors: buildCheck.errors.map((entry) => `${entry.code}: ${entry.message}`),
                attempts: attempt,
                blueprint,
                diagnostics,
              });
            }
            const executor = new TaskDAGExecutor({
              maxConcurrency: buildConcurrency ?? policy.maxConcurrency ?? 4,
            });
            let built;
            try {
              built = await executor.execute(dagSpec, {
                executeTask: async (node) => {
                  const turn = await ask('builder', () =>
                    builder({
                      brief,
                      blueprint,
                      attempt,
                      diagnostics,
                      perception,
                      policy,
                      design: designBrief,
                      projectRules,
        skills: skillSelection.skills.map(({ id, metadata }) => ({ id, metadata, permissionContext: skillContextById.get(id) })),
        skillContexts,
        skillGuidance,
                      reasoningFrame,
                      telemetryDigest,
                      uiDefects,
                      focusFiles,
                      memory: recalled.matches,
                      lessons: recalled.lessons,
                      steps: orderSteps(blueprint.files),
                      repoMap: repoMapSkeleton,
                      node,
                      dag: dagSpec,
                    }),
                  );
                  const text = String(turn?.text ?? turn ?? '');
                  const scope = validateNodeActionScope(parseActions(text), node);
                  const result = scope.ok
                    ? await apply(text, { root })
                    : {
                        ok: false,
                        results: scope.errors.map((entry) => ({
                          type: 'scope',
                          path: entry.path || '',
                          ok: false,
                          code: entry.code,
                          error: entry.message,
                        })),
                        packages: [],
                        touched: [],
                      };
                  trace.record('apply', {
                    source: `builder:${node.id}`,
                    ok: result.ok,
                    touched: successfulPaths(result.results),
                    failed: result.results.filter((entry) => !entry.ok).length,
                    scopeRejected: !scope.ok,
                  });
                  return { text, applied: result };
                },
              });
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error);
              emit('build-dag-failed', { message });
              trace.record('build-dag-failed', { message });
              return conclude({
                ok: false,
                reason: error instanceof DAGError ? 'build DAG invalid' : 'multi-file build failed',
                errors: error instanceof DAGError ? error.errors.map((entry) => `${entry.code}: ${entry.message}`) : [message],
                attempts: attempt,
                blueprint,
                diagnostics,
              });
            }
            const nodeRuns = built.completed.map((id) => built.results[id]?.value).filter(Boolean);
            const nodeResults = nodeRuns.flatMap((entry) => entry.applied.results);
            applied.push(...nodeResults);
            applyFailed = nodeResults.some((entry) => !entry.ok);
            lastTurnTouched = successfulPaths(nodeResults);
            if (index && lastTurnTouched.length) index.refresh(lastTurnTouched);
            lastAppliedActions = nodeRuns.map((entry) => entry.text).join('\n');
            const nodeFailures = built.failedResults.map((record) => ({
              stage: 'execute',
              file: record.task?.targetFiles?.[0] || '',
              line: 1,
              column: 1,
              code: record.error?.code || 'BUILD_NODE_FAILED',
              message: record.error?.message || `build node "${record.id}" failed`,
            }));
            diagnostics = [...failedApply(nodeResults), ...nodeFailures];
            dagRun = {
              goal: built.goal,
              waves: built.waves.map((wave) => [...wave]),
              completed: [...built.completed],
              failed: [...built.failed],
              skipped: [...built.skipped],
              durationMs: built.durationMs,
            };
            emit('build-dag', dagRun);
            trace.record('build-dag', dagRun);
            phase = 'verify';
            continue;
          }
          let turn;
          try {
            turn = await ask('builder', () =>
              builder({
                brief,
                blueprint,
                attempt,
                diagnostics,
                perception,
                policy,
                design: designBrief,
        projectRules,
        skills: skillSelection.skills.map(({ id, metadata }) => ({ id, metadata, permissionContext: skillContextById.get(id) })),
        skillContexts,
        skillGuidance,
                reasoningFrame,
                telemetryDigest,
                uiDefects,
                focusFiles,
                memory: recalled.matches,
                lessons: recalled.lessons,
                steps: orderSteps(blueprint.files),
                repoMap: repoMapSkeleton,
              }),
            );
          } catch (error) {
            diagnostics = [
              {
                stage: 'execute',
                file: '',
                line: 1,
                column: 1,
                code: error instanceof BudgetError ? 'MODEL_BUDGET' : 'MODEL_ERROR',
                message: error instanceof Error ? error.message : String(error),
              },
            ];
            return conclude({ ok: false, reason: 'builder failed', attempts: attempt, blueprint, diagnostics });
          }
          lastActions = String(turn?.text ?? turn ?? '');
          const result = await applyActionsAndTrack(lastActions, 'builder');
          diagnostics = applyFailed ? failedApply(result.results) : [];
          phase = 'verify';
          continue;
        }

        if (phase === 'verify') {
          enterPhase('verify');
          staticVerification = null;
          if (typeof staticGate === 'function') {
            try {
              staticVerification = await staticGate({
                root,
                files: [...lastTurnTouched],
                attempt,
                diagnostics,
                blueprint,
              });
            } catch (error) {
              staticVerification = null;
              const message = error instanceof Error ? error.message : String(error);
              trace.record('static-verify-error', { message });
              emit('static-verify', { attempt, status: 'ERROR', error: message });
            }
            if (staticVerification) {
              const staticPassed =
                staticVerification.status === 'PASSED' ||
                (staticVerification.status == null &&
                  (staticVerification.passed === true || staticVerification.ok === true));
              const staticStatus = staticPassed
                ? 'PASSED'
                : staticVerification.status === 'INCOMPLETE'
                  ? 'INCOMPLETE'
                  : 'FAILED';
              const staticEvent = {
                attempt,
                ok: staticPassed,
                status: staticStatus,
                durationMs: staticVerification.durationMs,
                diagnostics: staticVerification.diagnostics?.length || 0,
                totalRawErrors:
                  staticVerification.totalRawErrors ?? staticVerification.diagnostics?.length ?? 0,
                skippedTools: staticVerification.skippedTools || [],
                uncheckedFiles: staticVerification.uncheckedFiles?.length || 0,
              };
              trace.record('static-verify', staticEvent);
              emit('static-verify', staticEvent);
            }
          }

          const staticFailed =
            staticVerification &&
            (staticVerification.status === 'FAILED' ||
              (staticVerification.status == null &&
                (staticVerification.passed === false || staticVerification.ok === false)));
          if (staticFailed) {
            // Fast local failure: do not spend the build/browser budget on code
            // that already has a syntax, import or type error.
            const staticDiagnostics = (staticVerification.diagnostics || []).map((entry) => ({
              stage: 'static',
              file: entry.file,
              line: entry.line,
              column: entry.col ?? entry.column,
              code: entry.code,
              message: entry.tool ? `[${entry.tool}] ${entry.message}` : entry.message,
            }));
            verification = {
              ok: false,
              configured: 1,
              stages: [
                {
                  name: 'static',
                  ok: false,
                  skipped: false,
                  ms: staticVerification.durationMs,
                  diagnostics: staticDiagnostics,
                },
              ],
              diagnostics: staticDiagnostics,
              static: true,
              staticFeedback: staticVerification.formattedPromptBlock || '',
              status: 'FAILED',
              durationMs: staticVerification.durationMs,
            };
          } else {
            verification = await verify({ brief, blueprint, attempt, policy, perception, diagnostics });
          }
          const verificationRecord = {
            attempt,
            verification,
            static: Boolean(staticFailed),
          };
          verificationLog.push(verificationRecord);
          try {
            onVerification(verificationRecord);
          } catch (error) {
            trace.record('verification-listener-error', {
              message: error instanceof Error ? error.message : String(error),
            });
          }
          const turnTouched = [...lastTurnTouched];
          if (index) index.refresh(turnTouched);
          acceptance = index
            ? runAcceptanceChecks({
                blueprint,
                index,
                beforeSurface,
                touched: turnTouched,
                enabled: policy.verify,
              })
            : { ran: false, conformance: [], regression: [], imports: [], diagnostics: [] };

          staticUi = { defects: [], ok: true };
          if (policy.ui?.design !== 'none') {
            const linted = lintDesign({ root, index, paths: turnTouched.length ? turnTouched : null });
            const staticUiGate = gateUIDefects(linted.defects, {
              status: 'PASSED',
              threshold: null,
              maxMajor: Number.isInteger(policy.ui.maxMajor) ? policy.ui.maxMajor : 1,
            });
            staticUi = { ...linted, ...staticUiGate };
            trace.record('design-lint', {
              files: linted.files.length,
              defects: linted.defects.length,
              counts: staticUiGate.counts,
              ok: staticUiGate.ok,
            });
            if (linted.defects.length) emit('ui-defects', { attempt, source: 'design-linter', defects: linted.defects });
          }

          const localGreen =
            verification?.ok === true &&
            !applyFailed &&
            acceptance.diagnostics.length === 0 &&
            staticUi.ok !== false;

          qaReport = null;
          uiReport = null;
          uiDefects = [...(staticUi.defects || [])];
          let qaDiagnostics = [];
          const useUiQa = localGreen && policy.ui?.playwright !== 'none' && typeof uiqa === 'function';
          if (useUiQa) {
            emit('ui-qa', { attempt, previewUrl, policy: policy.ui });
            const started = Date.now();
            try {
              uiReport = await uiqa({
                brief,
                blueprint,
                attempt,
                previewUrl,
                policy: { ...policy, headed },
                perception,
                design: designBrief,
        projectRules,
        skills: skillSelection.skills.map(({ id, metadata }) => ({ id, metadata, permissionContext: skillContextById.get(id) })),
        skillContexts,
        skillGuidance,
                telemetry: previewTelemetry,
              });
            } catch (error) {
              uiReport = {
                ok: false,
                status: 'UNAVAILABLE',
                unavailable: true,
                reasons: [error instanceof Error ? error.message : String(error)],
                defects: [],
                diagnostics: [
                  {
                    code: 'UI_QA_UNAVAILABLE',
                    stage: 'ui',
                    message: error instanceof Error ? error.message : String(error),
                  },
                ],
              };
            }
            const reportDefects = normalizeUIDefects(defectsFromUIReport(uiReport));
            const gate = gateUIDefects(reportDefects, {
              status: uiReport.status || (uiReport.ok ? 'PASSED' : 'FAILED'),
              score: uiReport.score ?? uiReport.visual?.average ?? null,
              threshold: policy.ui.qualityThreshold,
              maxMajor: policy.ui.maxMajor,
              reasons: uiReport.reasons || [],
            });
            uiReport = { ...uiReport, ...gate, defects: gate.defects, durationMs: uiReport.durationMs || Date.now() - started };
            uiDefects = [...uiDefects, ...gate.defects];
            qaReport = uiReport;
            qaDiagnostics = uiDefectsToDiagnostics(uiReport.defects);
            if (designKnowledge && typeof designKnowledge.saveUIReport === 'function') {
              try {
                designKnowledge.saveUIReport(uiReport);
              } catch {
                // UI history is useful evidence, not a build gate.
              }
            }
            const uiTrace = {
              attempt,
              status: uiReport.status,
              counts: uiReport.counts,
              score: uiReport.score,
              viewports: uiReport.viewports?.map((viewport) => viewport.id || viewport) || [],
              interactions: uiReport.interactionSummary || null,
              artifacts: uiReport.artifacts?.length || 0,
              durationMs: uiReport.durationMs,
            };
            trace.record('ui-qa', uiTrace);
            emit('ui-qa-result', uiTrace);
          } else if (localGreen && typeof qa === 'function') {
            emit('qa', { attempt, previewUrl });
            try {
              qaReport = await qa({ brief, blueprint, attempt, previewUrl, policy, perception });
            } catch (error) {
              qaReport = {
                ok: false,
                diagnostics: [
                  {
                    code: 'QA_GATE_FAILED',
                    stage: 'qa',
                    message: error instanceof Error ? error.message : String(error),
                  },
                ],
              };
            }
            qaDiagnostics = (qaReport?.diagnostics || []).map((entry, position) => ({
              stage: entry.stage || 'qa',
              file: entry.url || entry.file || 'preview',
              line: entry.line || 1,
              column: entry.column || 1,
              code: entry.code || 'QA_FAILED',
              message: entry.message || `QA failed (${position + 1})`,
            }));
          }
          const uiUnavailable = Boolean(uiReport && isUIUnavailable(uiReport));
          const passed = localGreen && (uiReport ? uiReport.ok === true || uiUnavailable : !qaReport || qaReport.ok === true);
          trace.record('verify', {
            attempt,
            ok: verification?.ok === true,
            static: staticVerification
              ? staticVerification.passed === true || staticVerification.ok === true
                ? 'PASSED'
                : 'FAILED'
              : null,
            staticMs: staticVerification?.durationMs ?? null,
            stages: (verification?.stages || []).map((stage) => ({
              name: stage.name,
              ok: stage.ok,
              skipped: stage.skipped,
              diagnostics: stage.diagnostics?.length || 0,
            })),
            acceptance: acceptance.diagnostics.length,
            designLint: staticUi.defects?.length || 0,
            qa: qaReport ? qaReport.ok === true : null,
            qaStatus: qaReport?.status || null,
            uiDefects: uiDefects.length,
            uiDefectsBefore: lastUiDefectCount,
            visualScore: uiReport?.score ?? null,
            viewports: uiReport?.viewports?.map((viewport) => viewport.id || viewport) || [],
            passed,
          });
          lastUiDefectCount = uiDefects.length;
          const failureDiagnostics = passed
            ? []
            : uniqueDiagnostics([
                ...(applyFailed ? diagnostics : []),
                ...collectDiagnostics(verification),
                ...acceptance.diagnostics,
                ...uiDefectsToDiagnostics(staticUi.defects || []),
                ...qaDiagnostics,
              ]);

          lastAfter = await mark(passed ? 'after-verify:ok' : 'after-verify:failed', {
            attempt,
            diagnostics: compactDiagnostics(failureDiagnostics),
          });

          if (typeof turnDiff === 'function' && before?.id) {
            try {
              const diff = await turnDiff({
                turnId: trace.id,
                baseCheckpointId: before.id,
                attempt,
              });
              if (diff) {
                lastTurnDiff = diff;
                const diffEvent = {
                  turnId: trace.id,
                  baseCheckpointId: diff.baseCheckpointId,
                  changedFiles: diff.changedFiles,
                  truncated: diff.truncated === true,
                  chars: diff.unifiedDiff?.length || 0,
                };
                trace.record('turn-diff', diffEvent);
                emit('turn-diff', diffEvent);
              }
            } catch (error) {
              trace.record('turn-diff-error', {
                message: error instanceof Error ? error.message : String(error),
              });
            }
          }

          if (passed) {
            breaker.recordSuccess();
            if (lessonStore && (attempt > 0 || firstFailure?.length)) {
              try {
                lessonStore.record(
                  lessonFromRun({
                    diagnostics: firstFailure || [],
                    files: [...new Set(applied.filter((entry) => entry.ok && entry.path).map((entry) => entry.path))],
                    patch: lastAppliedActions,
                    runId: trace.id,
                    verification: {
                      source: 'kiln-orchestrator',
                      ok: verification?.ok === true,
                      acceptancePassed: acceptance.ran === true && acceptance.diagnostics.length === 0,
                      uiPassed: passed === true,
                    },
                  }),
                );
              } catch (error) {
                trace.record('lesson-error', {
                  message: error instanceof Error ? error.message : String(error),
                });
              }
            }
            return conclude({
              ok: true,
              attempts: attempt,
              blueprint,
              diagnostics: [],
              verification,
              qa: qaReport,
              applied,
            });
          }

          if (!firstFailure) firstFailure = failureDiagnostics;
          diagnostics = failureDiagnostics;
          if (!verification?.ok && !turnTouched.length) {
            diagnostics = uniqueDiagnostics([
              {
                stage: 'execute',
                file: '',
                line: 1,
                column: 1,
                code: 'NO_ACTIONS',
                message: 'the turn applied no file actions; nothing in the workspace changed',
              },
              ...diagnostics,
            ]);
          }

          const signature = signatureOf(diagnostics);
          repeats = signature && signature === lastSignature ? repeats + 1 : 1;
          lastSignature = signature;

          const guardResult = guard.observe({
            actions: lastActions,
            diagnostics,
            applied: turnTouched.length,
            surface: index ? index.exportSurface() : null,
            visualDefects: uiDefects,
          });
          if (guardResult.stuck) {
            trace.record('loop', {
              reasons: guardResult.reasons,
              identical: guardResult.identical,
              signatureRepeats: guardResult.signatureRepeats,
              visualRepeats: guardResult.visualRepeats,
            });
            emit('loop', { reasons: guardResult.reasons, directive: guardResult.directive });
          }

          const builderUsage = modelUsage.get('builder') || {};
          // An identical action stream should get one bounded strategy change
          // before the breaker counts the same unchanged failure again. Other
          // repeated failures, including same diagnostics without repeated
          // actions, continue to trip the breaker at its normal threshold.
          const deferBreakerForLoopShift =
            guardResult.reasons.includes('identical-actions') && replans < policy.maxReplans;
          const breakerDecision = deferBreakerForLoopShift
            ? { counted: true, tripped: false, shouldEscalate: false, deferred: true }
            : breaker.recordAttempt({
                signature,
                diagnostics,
                patch: lastAppliedActions,
                attemptNumber: attempt + 1,
                modelId: builderUsage.model || 'unknown',
                modelTier: builderUsage.tier || policy.builder || 'unknown',
                source: failureSourceFor(failureDiagnostics),
                rawSummary: failureDiagnostics[0]?.message || signature,
                timestamp: Date.now(),
                fullDiagnostics: fullDiagnosticsFor(failureDiagnostics),
                turnDiff: lastTurnDiff?.unifiedDiff || '',
                affectedFiles: affectedFilesFor(root, [
                  ...lastTurnTouched,
                  ...(lastTurnDiff?.changedFiles || []).map((entry) => entry.path),
                ]),
                subtaskId: trace.id,
                userObjective: brief,
              });
          if (deferBreakerForLoopShift) {
            trace.record('circuit-breaker-deferred', {
              reason: 'identical-actions',
              replansRemaining: policy.maxReplans - replans,
            });
          }
          if (breakerDecision.counted === false) {
            if (breakerDecision.packet) lastEscalation = breakerDecision.packet;
            return stopForOpenCircuit('verify');
          }
          if (breakerDecision.tripped) {
            if (breakerDecision.packet) lastEscalation = breakerDecision.packet;
            policy = forceFrontier(policy, 'circuit open');
            trace.record('circuit-breaker', {
              state: breakerDecision.state,
              reasons: breakerDecision.reasons,
              triggerReason: breakerDecision.triggerReason,
              failures: breakerDecision.totalFailures,
              signature: breakerDecision.signature,
              packet: breakerDecision.packet
                ? {
                    subtaskId: breakerDecision.packet.subtaskId,
                    triggerReason: breakerDecision.packet.triggerReason,
                    attempts: breakerDecision.packet.attemptHistory.length,
                    affectedFiles: breakerDecision.packet.affectedFiles.length,
                    rules: breakerDecision.packet.projectRules.length,
                    diagnosticsChars: breakerDecision.packet.fullDiagnostics.length,
                    turnDiffChars: breakerDecision.packet.turnDiff.length,
                  }
                : null,
            });
            emit('circuit-breaker', {
              state: breakerDecision.state,
              reasons: breakerDecision.reasons,
              triggerReason: breakerDecision.triggerReason,
              failures: breakerDecision.totalFailures,
              packet: breakerDecision.packet || null,
            });
          }

          // The teacher queue is fed only after the second failure, never on the
          // first repair, so a fast local fix does not create research noise.
          if (typeof onFailure === 'function' && attempt >= 1) {
            try {
              await onFailure({ brief, blueprint, attempt, diagnostics, verification, qa: qaReport });
            } catch {
              // A queue outage must not block the user's build.
            }
          }

          const uiGateFailed =
            staticUi.ok === false ||
            Boolean(uiReport && uiReport.ok !== true && !uiUnavailable);
          if (uiGateFailed) {
            uiRepairCycles += 1;
            const uiRepairLimit = Number.isInteger(policy.ui?.maxRepairCycles)
              ? policy.ui.maxRepairCycles
              : 2;
            const traceCounts = defectCounts(uiDefects);
            trace.record('ui-repair', {
              cycle: uiRepairCycles,
              limit: uiRepairLimit,
              defects: uiDefects.length,
              blockers: traceCounts.BLOCKER,
              majors: traceCounts.MAJOR,
            });
            if (uiRepairCycles > uiRepairLimit) {
              // A Tier 1 run that cannot clear its visual gate escalates instead
              // of stopping with a fast-policy budget. The next verify gets the
              // full desktop+mobile policy and one more repair attempt.
              if (policy.tier === 'fast' && policy.ui?.mode !== 'full') {
                policy = escalate(policy, 'Tier 1 UI verifier did not clear its gate');
                policy.maxAttempts = Math.max(policy.maxAttempts, attempt + 1);
                try {
                  const next = createDesignBrief({
                    brief,
                    perception,
                    existing: designBrief,
                    greenfield: perception.ui?.greenfield,
                  });
                  const checked = validateDesignBrief(next);
                  if (!checked.ok) throw new Error(checked.errors.join(', '));
                  designBrief = next;
                  designKnowledge = designKnowledge || createProjectKnowledgeStore({ root });
                  designKnowledge.saveDesignBrief(next);
                  trace.record('design-escalation', {
                    archetype: next.archetype.id,
                    source: next.source,
                    reused: next.archetype.reused,
                  });
                } catch (error) {
                  trace.record('design-error', {
                    message: error instanceof Error ? error.message : String(error),
                  });
                }
                trace.record('ui-escalation', {
                  tier: policy.tier,
                  mode: policy.ui.mode,
                  viewports: policy.ui.viewports.map((entry) => entry.id),
                  attempts: policy.maxAttempts,
                });
              } else {
                return conclude({
                  ok: false,
                  reason: 'UI repair cycles exhausted',
                  attempts: attempt,
                  blueprint,
                  diagnostics,
                  verification,
                  qa: qaReport,
                  applied,
                });
              }
            }
          }

          if (attempt >= policy.maxAttempts) {
            return conclude({
              ok: false,
              reason: 'attempts exhausted',
              attempts: attempt,
              blueprint,
              diagnostics,
              verification,
              qa: qaReport,
              applied,
            });
          }

          const adaptiveDecision = decideAdaptiveEscalation({
            tier: policy.tier,
            source: failureSourceFor(failureDiagnostics),
            diagnostics: failureDiagnostics,
            repeats,
            guardStuck: guardResult.stuck,
            attemptsRemaining: Math.max(0, policy.maxAttempts - attempt),
            replansRemaining: Math.max(0, policy.maxReplans - replans),
            modelCallsRemaining: Math.max(0, budget.limit - budget.calls),
            escalationsUsed: escalationCount,
            maxEscalations: maxAdaptiveEscalations,
          });
          const wantsStrategyChange =
            adaptiveDecision.strategyChange || breakerDecision.shouldEscalate;
          if (
            wantsStrategyChange &&
            !breakerDecision.shouldEscalate &&
            !breakerDecision.tripped &&
            replans < policy.maxReplans
          ) {
            replans += 1;
            guard.resetStrategy();
            const previousTier = policy.tier;
            if (adaptiveDecision.escalate) {
              policy = escalate(
                policy,
                guardResult.directive ? guardResult.reasons.join(', ') : 'verification evidence justified escalation',
              );
              escalationCount += 1;
              // Escalation may unlock the bounded higher-tier call allowance.
              // The original tier cap is never exceeded.
              budget.limit = Math.max(budget.limit, policy.maxModelCalls);
            }
            const escalationEvent = {
              replans,
              escalationCount,
              escalated: adaptiveDecision.escalate,
              classification: adaptiveDecision.classification,
              reason: adaptiveDecision.reason,
              previousTier,
              tier: policy.tier,
              modelCallsRemaining: Math.max(0, budget.limit - budget.calls),
              reasons: guardResult.reasons,
            };
            trace.record('adaptive-escalation', escalationEvent);
            emit('adaptive-escalation', escalationEvent);
            trace.record('replan', { replans, tier: policy.tier, reasons: guardResult.reasons });
            const directives = [
              guardResult.directive,
              'Your previous plan did not pass verification. Change the approach, not the wording.',
            ]
              .filter(Boolean)
              .join('\n');
            const replanned = await planOnce({
              failureDiagnostics: diagnostics,
              directives,
              current: blueprint,
              isReplan: true,
            });
            if (replanned.error) {
              return conclude({
                ok: false,
                reason: replanned.error,
                errors: replanned.errors || [],
                attempts: attempt,
                blueprint,
                diagnostics,
                verification,
                applied,
              });
            }
            blueprint = replanned.blueprint;
            emit('blueprint', { blueprint, plan: planText, replan: true });
            lastSignature = '';
            repeats = 0;
            phase = 'execute';
            continue;
          }

          attempt += 1;
          let slices = [];
          if (index) {
            const seen = new Set();
            for (const entry of diagnostics) {
              if (!entry.file || seen.has(entry.file)) continue;
              const slice = index.slice(entry.file, { line: entry.line || 1 });
              if (!slice) continue;
              seen.add(entry.file);
              slices.push(slice);
              if (slices.length >= policy.context.slices) break;
            }
          }
          if (!slices.length) slices = await read(diagnostics, { root });

          enterPhase('heal');
          if (!breaker.allowAttempt()) {
            if (!lastEscalation) return stopForOpenCircuit('debugger');
            policy = forceFrontier(policy, 'circuit open');
          }
          recalled = await recall({ diagnostics, blueprint });
          let healed;
          try {
            healed = await ask('debugger', () =>
              debuggerAgent({
                brief,
                blueprint,
                diagnostics,
                slices,
                attempt,
                perception,
                policy,
                design: designBrief,
                projectRules,
        skills: skillSelection.skills.map(({ id, metadata }) => ({ id, metadata, permissionContext: skillContextById.get(id) })),
        skillContexts,
        skillGuidance,
                escalation: lastEscalation,
                escalationPacket: lastEscalation,
                telemetryDigest,
                uiDefects,
                focusFiles,
                turnDiff: lastTurnDiff?.unifiedDiff || '',
                staticFeedback: staticVerification?.formattedPromptBlock || '',
                repoMap: repoMapSkeleton,
                memory: recalled.matches,
                lessons: recalled.lessons,
                directive: guardResult.directive,
                escalated: Boolean(policy.escalated) || Boolean(lastEscalation),
              }),
            );
          } catch (error) {
            return conclude({
              ok: false,
              reason: 'debugger failed',
              attempts: attempt,
              blueprint,
              diagnostics,
              verification,
              applied,
            });
          }
          lastActions = String(healed?.text ?? healed ?? '');
          const patched = await applyActionsAndTrack(lastActions, 'debugger');
          if (!patched.ok) diagnostics = failedApply(patched.results);
          phase = 'verify';
          continue;
        }

        throw new Error(`unknown phase: ${phase}`);
      }
    } catch (error) {
      trace.record('run-error', { message: error instanceof Error ? error.message : String(error) });
      diagnostics = uniqueDiagnostics([
        ...diagnostics,
        {
          stage: 'runtime',
          file: '',
          line: 1,
          column: 1,
          code: error instanceof TransitionError ? 'STATE_MACHINE' : 'RUNTIME_FAILURE',
          message: error instanceof Error ? error.message : String(error),
        },
      ]);
      return conclude({
        ok: false,
        reason: 'runtime failure',
        attempts: attempt,
        blueprint,
        diagnostics,
        verification,
        applied,
      });
    }
  }

  return { run };
}
