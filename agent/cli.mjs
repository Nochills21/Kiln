#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { buildRepoMap } from './repo-map.mjs';
import { createBlueprintBuildDAG } from './blueprint.mjs';
import { applyActions, parseActions } from './patch.mjs';
import { detectStages, runVerification } from './verify.mjs';
import { buildRecord, readFailures, recordFailure, summarize } from './failures.mjs';
import { createSnapshots } from './snapshots.mjs';
import { StaticVerificationGate } from '../src/core/verification/static-verification.mjs';
import { createDryRunAdapter } from './adapters/dry-run.mjs';
import { createModelAdapters } from './adapters/models.mjs';
import { inspectManagedRuntime, startManagedLlamaServer } from './runtime/managed-llama-server.mjs';
import { createOrchestrator } from './orchestrator.mjs';
import { createMemoryRecall } from './planning-memory.mjs';
import {
  createBrowserServiceClient,
  createFailureQueue,
  createLivePreviewTelemetry,
  createQAGate,
  createUIVerificationGate,
} from './qa-client.mjs';
import { createPreviewTelemetry, readPreviewTelemetryFile } from './brain/preview-telemetry.mjs';
import { createLessonStore } from './brain/memory.mjs';
import { createTrace } from './brain/trace.mjs';
import { createResourceProfile, planInferenceBudget, validateModelCatalog } from './brain/resources.mjs';
import { selectModelsFromBenchmark } from './brain/model-selection.mjs';
import { readCollectivePreference, setCollectivePreference } from './brain/collective-preferences.mjs';

/**
 * node agent/cli.mjs map <root> [--chars N]
 * node agent/cli.mjs actions <root> <actions.txt>
 * node agent/cli.mjs verify <root>
 * node agent/cli.mjs run <root> --adapter dry-run --turns <file> [--brief "…"]
 * node agent/cli.mjs run <root> --adapter live --brief "…" [--max-attempts N]
 * node agent/cli.mjs run <root> --adapter local --brief "…" [--max-attempts N]
 * node agent/cli.mjs run <root> --adapter managed --brief "…" [--max-attempts N]
 * node agent/cli.mjs runtime doctor
 * node agent/cli.mjs failures <failures.jsonl>
 * node agent/cli.mjs lessons <root> [list | rate <lesson-id> helpful|harmful|neutral [reason]]
 * node agent/cli.mjs snapshots <root> [commit <label> | list | diff <id> | restore <id>]
 */

const [command, target = '.', ...rest] = process.argv.slice(2);

function flag(name, fallback) {
  const index = process.argv.indexOf(name);
  return index === -1 ? fallback : process.argv[index + 1];
}

function usage() {
  console.log(`kiln agent
  map <root> [--chars N]     print the budgeted repo map
  actions <root> <file>      apply an action stream to <root>
  verify <root>              run the configured verification stages
  run <root> --adapter dry-run --turns <file>
                             plan, build, verify and repair with scripted turns
  run <root> --adapter live --brief "…"
                             use hosted DeepSeek/Nemotron inference
  run <root> --adapter local --brief "…"
                             use a local OpenAI-compatible model server
                             (requires KILN_LOCAL_MODEL; default Ollama URL)
                             optional KILN_LOCAL_FAST_MODEL and
                             KILN_LOCAL_STRONG_MODEL select separate tiers
  run <root> --adapter kacf --brief "…"
                             run a native KACF checkpoint via PyTorch stdio
                             (requires KILN_KACF_CHECKPOINT; no model server)
                             --effort fast|standard|deep  override model routing
                             --strong-builder  spend on the strong builder; the
                                               default deep run builds fast
                             --preview <url>   run browser UI QA and recall fixes
                             --selection <file> selected-element context from the live preview
                             --telemetry <file> JSON/JSONL preview telemetry from the bridge
                             --preview-session <id> live telemetry session (default workspace)
                             --no-ui-qa        skip the design/Playwright UI gate
                             --visual-threshold <1-10> fail below this visual critique average
                             --viewports <list> desktop,mobile (comma separated)
                             --interaction-limit <n> bounded interactive smoke probes
                             --headed          run the QA browser visibly for debugging
                             --trace <file>    persist the run trace as JSONL
                             --no-checkpoints  skip workspace snapshots
  resources <root> [--effort fast|standard|deep] [--complexity easy|standard|hard]\n  select-models <benchmark-report.json> [--resources <report.json>] [--min-tasks N]\n                             rank measured local models; abstains without evidence\n  failures <file>            summarize a failures.jsonl
  collective <root> [status|on|off]  manage collective learning contributions\n  lessons <root> list        list active verified lessons
  lessons <root> rate <id> helpful|harmful|neutral [reason]
                             rate a lesson after observing its reuse outcome`);
}

switch (command) {
  case 'runtime': {
    const [action = 'doctor'] = rest;
    if (action !== 'doctor') {
      console.error('runtime accepts doctor');
      process.exitCode = 2;
      break;
    }
    const report = await inspectManagedRuntime();
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = report.ok ? 0 : 1;
    break;
  }
  case 'select-models': {
    try {
      const benchmark = JSON.parse(fs.readFileSync(target, 'utf8'));
      const resourcesPath = flag('--resources', null);
      const resourceReport = resourcesPath ? JSON.parse(fs.readFileSync(resourcesPath, 'utf8')) : null;
      const minTasks = Number(flag('--min-tasks', '3'));
      if (!Number.isInteger(minTasks) || minTasks < 1 || minTasks > 100) throw new RangeError('--min-tasks must be an integer from 1 to 100');
      const selection = selectModelsFromBenchmark(benchmark, { minTasks, resourcePlan: resourceReport?.plan || resourceReport || null });
      console.log(JSON.stringify(selection, null, 2));
      if (!selection.recommendedModel) process.exitCode = 1;
    } catch (error) {
      console.error('Model selection failed: ' + error.message);
      process.exitCode = 2;
    }
    break;
  }
  case 'resources': {
    const profile = createResourceProfile();
    let models = [];
    const catalogText = process.env.KILN_LOCAL_MODEL_CATALOG;
    if (catalogText) {
      try {
        models = validateModelCatalog(JSON.parse(catalogText));
      } catch (error) {
        console.error(`Invalid KILN_LOCAL_MODEL_CATALOG: ${error.message}`);
        process.exitCode = 2;
        break;
      }
    }
    const report = {
      profile,
      plan: planInferenceBudget({
        profile,
        effort: flag('--effort', 'standard'),
        complexity: flag('--complexity', 'standard'),
        models,
      }),
    };
    console.log(JSON.stringify(report, null, 2));
    break;
  }
  case 'map': {
    const map = buildRepoMap(target, { maxChars: Number(flag('--chars', 12000)) });
    process.stdout.write(`${map.text}\n`);
    break;
  }
  case 'actions': {
    const file = rest[0];
    if (!file) {
      usage();
      process.exitCode = 2;
      break;
    }
    const result = applyActions(fs.readFileSync(file, 'utf8'), { root: target });
    console.log(JSON.stringify({ ok: result.ok, touched: result.touched, packages: result.packages, results: result.results }, null, 2));
    process.exitCode = result.ok ? 0 : 1;
    break;
  }
  case 'verify': {
    const stages = detectStages(target);
    const run = runVerification({ root: target, stages });
    for (const stage of run.stages) {
      console.log(`${stage.ok ? 'pass' : stage.skipped ? 'skip' : 'FAIL'}  ${stage.name}  ${stage.ms}ms`);
      for (const diagnostic of stage.diagnostics) {
        console.log(`  ${diagnostic.file}:${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.message}`);
      }
      if (!stage.ok && stage.output) console.log(stage.output.split('\n').slice(0, 20).join('\n'));
    }
    if (!run.configured) console.log('no verification stages configured (not a pass)');
    process.exitCode = run.ok ? 0 : 1;
    break;
  }
  case 'run': {
    const adapterName = flag('--adapter', 'dry-run');
    if (!['dry-run', 'live', 'local', 'kacf', 'managed'].includes(adapterName)) {
      console.error(`unknown adapter: ${adapterName} (use dry-run, live, local, kacf or managed)`);
      process.exitCode = 2;
      break;
    }
    // Leave the attempt budget to the router unless the operator overrides it:
    // a fixed 3 here would silently cancel the fast/deep policy for every run.
    const attemptsFlag = flag('--max-attempts', null);
    const maxAttempts = attemptsFlag === null ? undefined : Number(attemptsFlag);
    if (maxAttempts !== undefined && (!Number.isInteger(maxAttempts) || maxAttempts < 0)) {
      console.error('--max-attempts must be a non-negative integer');
      process.exitCode = 2;
      break;
    }

    let adapter;
    let brief;
    if (adapterName === 'dry-run') {
      const turnsFile = flag('--turns');
      if (!turnsFile) {
        console.error('run needs --turns <script.json> for the dry-run adapter');
        process.exitCode = 2;
        break;
      }
      let script;
      try {
        script = JSON.parse(fs.readFileSync(turnsFile, 'utf8'));
      } catch (error) {
        console.error(`could not read turns: ${error.message}`);
        process.exitCode = 2;
        break;
      }
      brief = flag('--brief', script.brief);
      if (!brief) {
        console.error('run needs --brief or a "brief" in the turns file');
        process.exitCode = 2;
        break;
      }
      try {
        adapter = createDryRunAdapter(script);
      } catch (error) {
        console.error(`invalid dry-run turns: ${error.message}`);
        process.exitCode = 2;
        break;
      }
    } else if (adapterName === 'managed') {
      brief = flag('--brief');
      if (!brief) {
        console.error('run needs --brief when using the managed adapter');
        process.exitCode = 2;
        break;
      }
      // Start the server only after CLI validation, immediately before orchestration.
    } else {
      brief = flag('--brief');
      if (!brief) {
        console.error(`run needs --brief when using the ${adapterName} adapter`);
        process.exitCode = 2;
        break;
      }
      try {
        adapter = createModelAdapters({ root: target, mode: adapterName });
      } catch (error) {
        console.error(`${adapterName} adapter unavailable: ${error.message}`);
        process.exitCode = 2;
        break;
      }
    }

    const effort = flag('--effort', null) ?? null;
    if (effort !== null && !['fast', 'standard', 'deep'].includes(effort)) {
      console.error('--effort must be fast, standard or deep');
      process.exitCode = 2;
      break;
    }

    // Every verification run is kept so the first failure is visible in the
    // report even when the final run is green.
    const verifications = [];
    const verify = async () =>
      runVerification({ root: target, stages: detectStages(target) });

    // Optional browser-backed checks: QA, verified-fix recall and the teacher
    // queue. Without --preview the run stays local and needs no service.
    const previewUrl = flag('--preview', null) ?? null;
    const uiQaEnabled = !process.argv.includes('--no-ui-qa');
    const headed = process.argv.includes('--headed');
    let qa = null;
    let uiqa = null;
    let memory = null;
    let failureQueue = null;
    let previewTelemetry = null;
    let previewTelemetryFeed = null;
    let browserClient = null;
    let selection = null;
    if (previewUrl) {
      browserClient = createBrowserServiceClient();
      memory = createMemoryRecall({ client: browserClient });
      qa = createQAGate({ client: browserClient, previewUrl });
      uiqa = createUIVerificationGate({ client: browserClient });
      failureQueue = createFailureQueue({ client: browserClient });
    }
    const telemetryFile = flag('--telemetry', null);
    if (telemetryFile) {
      try {
        previewTelemetry = readPreviewTelemetryFile(telemetryFile, createPreviewTelemetry());
      } catch (error) {
        console.error(`could not read preview telemetry: ${error.message}`);
        process.exitCode = 2;
        break;
      }
    }
    if (previewUrl) {
      previewTelemetry ||= createPreviewTelemetry();
      previewTelemetryFeed = createLivePreviewTelemetry({
        client: browserClient,
        receiver: previewTelemetry,
        sessionId: flag('--preview-session', 'workspace'),
      });
      await previewTelemetryFeed.ready;
    }
    const selectionFile = flag('--selection', null);
    if (selectionFile) {
      try {
        const parsed = JSON.parse(fs.readFileSync(selectionFile, 'utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('expected one selected-element object');
        selection = parsed;
      } catch (error) {
        console.error(`could not read selected element: ${error.message}`);
        process.exitCode = 2;
        break;
      }
    }
    if (previewTelemetry && !selection) selection = previewTelemetry.selection;

    const thresholdValue = flag('--visual-threshold', null);
    const visualThreshold = thresholdValue === null ? undefined : Number(thresholdValue);
    if (
      visualThreshold !== undefined &&
      (!Number.isFinite(visualThreshold) || visualThreshold < 1 || visualThreshold > 10)
    ) {
      console.error('--visual-threshold must be a number from 1 to 10');
      process.exitCode = 2;
      break;
    }
    const viewportValue = flag('--viewports', null);
    const viewports = viewportValue
      ? viewportValue.split(',').map((entry) => entry.trim()).filter(Boolean)
      : undefined;
    if (viewports && viewports.some((entry) => !['desktop', 'tablet', 'mobile'].includes(entry))) {
      console.error('--viewports accepts desktop, tablet and mobile');
      process.exitCode = 2;
      break;
    }
    const interactionValue = flag('--interaction-limit', null);
    const interactionLimit = interactionValue === null ? undefined : Number(interactionValue);
    if (interactionLimit !== undefined && (!Number.isInteger(interactionLimit) || interactionLimit < 0)) {
      console.error('--interaction-limit must be a non-negative integer');
      process.exitCode = 2;
      break;
    }

    const strongBuilder = process.argv.includes('--strong-builder');
    const lessonStore = createLessonStore({ root: target });
    const traceFlag = flag('--trace', null) ?? null;
    const trace = traceFlag ? createTrace({ persist: traceFlag === 'auto' ? null : traceFlag }) : undefined;

    let snapshots = null;
    let checkpoint = null;
    let turnDiff = null;
    if (!process.argv.includes('--no-checkpoints')) {
      try {
        snapshots = createSnapshots(target);
      } catch (error) {
        // The facade normally chooses CAS itself; this covers a git install
        // that is present but cannot initialize its private repository.
        console.error(`git checkpoints unavailable: ${error.message}`);
        snapshots = createSnapshots(target, { backend: 'cas' });
      }
      checkpoint = (label, info = {}) => {
        const goal = info.blueprint?.goal;
        const prefix = String(label).startsWith('before')
          ? 'Before'
          : String(label).startsWith('after')
            ? 'After'
            : 'Checkpoint';
        const meta = snapshots.checkpoint({
          turnId: info.turnId,
          label: goal ? `${prefix}: ${goal}` : label,
        });
        return { ...meta, backend: snapshots.backend === 'git' ? 'shadow-git' : 'cas' };
      };
      turnDiff = (context) => snapshots.diffTurn(context);
    }
    // The default 1.5s budget is a latency target for an interactive turn. A
    // loaded machine or CI runner may need longer just to start tsc, so allow
    // an explicit override for tests and constrained runners.
    const staticBudgetMs = Number(process.env.KILN_STATIC_BUDGET_MS) || undefined;
    const staticGate = new StaticVerificationGate({ root: target, budgetMs: staticBudgetMs });

    let run;
    let managedRuntime = null;
    try {
      if (adapterName === 'managed') {
        managedRuntime = await startManagedLlamaServer();
        const managedEnv = {
          ...process.env,
          KILN_LOCAL_MODEL: managedRuntime.alias,
          KILN_LOCAL_FAST_MODEL: managedRuntime.alias,
          KILN_LOCAL_STRONG_MODEL: managedRuntime.alias,
          KILN_LOCAL_MODEL_BASE_URL: managedRuntime.baseUrl,
          KILN_LOCAL_API_KEY: managedRuntime.apiKey,
        };
        adapter = createModelAdapters({ root: target, mode: 'local', env: managedEnv });
        console.log('managed local model ready: ' + managedRuntime.alias);
      }
      run = await createOrchestrator({
        root: target,
        planner: adapter.planner,
        builder: adapter.builder,
        debugger: adapter.debugger,
        // Large, multi-layer blueprints are built in bounded dependency stages.
        // Small edits retain the original single-builder-turn path.
        buildDag: ({ blueprint }) => createBlueprintBuildDAG(blueprint),
        verify,
        qa,
        uiqa,
        memory,
        lessonStore,
        trace,
        snapshots,
        checkpoint,
        turnDiff,
        staticGate: (context) => staticGate.check(context),
        previewUrl,
        previewTelemetry,
        selection,
        effort: effort || undefined,
        strongBuilder,
        uiQaEnabled,
        visualThreshold,
        viewports,
        interactionLimit,
        headed,
        maxAttempts,
        onVerification: ({ verification: checked }) => {
          verifications.push(checked);
        },
        onFailure: async (failure) => {
          recordFailure(
            path.join(target, '.kiln', 'failures'),
            buildRecord({
              brief: failure.brief,
              blueprint: failure.blueprint,
              attempt: failure.attempt,
              diagnostics: failure.diagnostics,
              outcome: 'failed',
            }),
          );
          if (failureQueue) await failureQueue(failure);
        },
      }).run(brief);
    } catch (error) {
      previewTelemetryFeed?.stop();
      adapter?.close?.();
      console.error(`agent run failed: ${error.message}`);
      process.exitCode = 1;
      break;
    } finally {
      if (managedRuntime) await managedRuntime.stop();
    }
    previewTelemetryFeed?.stop();
    adapter?.close?.();

    for (const [index, verification] of verifications.entries()) {
      console.log(`verification ${index + 1} ${verification.ok ? '(pass)' : '(fail)'}`);
      for (const stage of verification.stages) {
        console.log(`${stage.ok ? 'pass' : stage.skipped ? 'skip' : 'FAIL'}  ${stage.name}  ${stage.ms}ms`);
        for (const diagnostic of stage.diagnostics) {
          console.log(
            `  ${diagnostic.file || '(stage)'}:${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.message}`,
          );
        }
      }
    }
    console.log(`effort: ${run.policy?.tier || 'n/a'} (${run.policy?.reason || 'n/a'})`);
    if (run.design) {
      console.log(`design: ${run.design.archetype?.label || run.design.archetype?.id || 'n/a'} (${run.design.source || 'n/a'})`);
    }
    if (run.ui?.report) {
      console.log(
        `ui-qa: ${run.ui.report.status || 'n/a'} ${JSON.stringify(run.ui.report.counts || {})}${
          Number.isFinite(run.ui.report.score) ? ` score ${Number(run.ui.report.score).toFixed(1)}/10` : ''
        }`,
      );
    }
    const builderNames = { fast: adapter.models?.builder, strong: adapter.models?.builderStrong };
    const builtBy = run.builtBy || [];
    console.log(
      `builder: ${builtBy.length ? builtBy.map((tier) => (builderNames[tier] ? `${tier} (${builderNames[tier]})` : tier)).join(' -> ') : 'none'}`,
    );
    console.log(`states: ${run.states.join(' -> ')}`);
    console.log(`\n${run.synthesis?.text || ''}`);
    if (run.trace?.file) console.log(`trace: ${run.trace.file}`);
    if (run.checkpoints?.before?.id) console.log(`checkpoint: ${run.checkpoints.before.id}`);
    if (run.staticVerification) {
      const staticResult = run.staticVerification;
      const skippedTools = staticResult.skippedTools || [];
      const skippedNote = skippedTools.length
        ? ` skipped: ${skippedTools.map((entry) => `${entry.tool} (${entry.reason})`).join(', ')}`
        : '';
      console.log(
        `static: ${staticResult.passed ? 'PASSED' : 'FAILED'} ${staticResult.durationMs}ms (${staticResult.totalRawErrors} errors, ${staticResult.diagnostics?.length || 0} shown)${skippedNote}`,
      );
    }
    if (run.turnDiff?.changedFiles?.length) {
      console.log(
        `turn diff: ${run.turnDiff.changedFiles.length} file${run.turnDiff.changedFiles.length === 1 ? '' : 's'}${run.turnDiff.truncated ? ' (truncated)' : ''}`,
      );
    }
    console.log(
      `result: ${JSON.stringify({
        ok: run.ok,
        attempts: run.attempts,
        states: run.states,
        builtBy: run.builtBy,
        design: run.design
          ? {
              archetype: run.design.archetype?.id || null,
              source: run.design.source || null,
              reused: run.design.archetype?.reused === true,
            }
          : null,
        ui: run.ui?.report
          ? {
              status: run.ui.report.status,
              counts: run.ui.report.counts,
              score: run.ui.report.score,
              defects: run.ui.report.defects?.length || 0,
              viewports: run.ui.report.viewports,
            }
          : null,
        applied: run.applied,
        skippedTools: run.staticVerification?.skippedTools || [],
        verifications: verifications.map((verification) => ({
          ok: verification.ok,
          stages: verification.stages.map((stage) => ({
            name: stage.name,
            ok: stage.ok,
            skipped: stage.skipped,
            diagnostics: stage.diagnostics,
          })),
        })),
      })}`,
    );
    process.exitCode = run.ok ? 0 : 1;
    break;
  }
  case 'collective': {
    const [action = 'status'] = rest;
    if (action === 'status') console.log(JSON.stringify(readCollectivePreference(target), null, 2));
    else if (action === 'on' || action === 'off') console.log(JSON.stringify(setCollectivePreference(target, action === 'on'), null, 2));
    else { console.error('collective accepts status, on or off'); process.exitCode = 2; }
    break;
  }
  case 'lessons': {
    const [action = 'list', lessonId, outcome, ...reasonParts] = rest;
    const store = createLessonStore({ root: target });
    if (action === 'list') {
      const lessons = store.all().filter((entry) => entry.kind === 'lesson' && !store.isSuperseded(entry.id));
      console.log(JSON.stringify({ stats: store.stats(), lessons: lessons.map(({ id, at, signatureKey, rootCause, fixPattern, files, patchDigest }) => ({ id, at, signatureKey, rootCause, fixPattern, files, patchDigest })) }, null, 2));
    } else if (action === 'rate') {
      if (!lessonId || !['helpful', 'harmful', 'neutral'].includes(outcome)) {
        console.error('lessons rate needs <lesson-id> helpful|harmful|neutral [reason]');
        process.exitCode = 2;
        break;
      }
      console.log(JSON.stringify(store.feedback(lessonId, { outcome, reason: reasonParts.join(' ') }), null, 2));
    } else {
      usage();
      process.exitCode = 2;
    }
    break;
  }
  case 'failures': {
    const file = target;
    const records = readFailures(file);
    console.log(JSON.stringify(summarize(records), null, 2));
    break;
  }
  case 'snapshots': {
    const [action = 'list', argument] = rest;
    const store = createSnapshots(target);
    if (action === 'commit') console.log(JSON.stringify(store.commit(argument || 'manual'), null, 2));
    else if (action === 'diff') console.log(JSON.stringify(store.diff(argument), null, 2));
    else if (action === 'restore') console.log(JSON.stringify(store.restore(argument), null, 2));
    else if (action === 'list') console.log(JSON.stringify(store.list(), null, 2));
    else {
      usage();
      process.exitCode = 2;
    }
    break;
  }
  case 'parse': {
    const file = rest[0];
    if (!file) {
      usage();
      process.exitCode = 2;
      break;
    }
    console.log(JSON.stringify(parseActions(fs.readFileSync(file, 'utf8')), null, 2));
    break;
  }
  default:
    usage();
    process.exitCode = command ? 2 : 0;
}
