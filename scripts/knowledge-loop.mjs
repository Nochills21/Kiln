/**
 * Kiln's continuous knowledge loop.
 *
 * This is the always-on backend counterpart to the local chat path:
 *   1. ask the configured teacher for new Q&A pairs
 *   2. on research batches, fetch sanitized evidence from the private service
 *   3. validate/dedupe the pairs and retrain Kiln
 *   4. score the candidate weights and roll back if either eval set regresses
 *
 * The Worker is never involved and never receives a teacher or search key.
 * This process is bounded by a stop file, consecutive-failure limit, optional
 * batch/hour limits, and the eval gate. It is not started automatically.
 *
 *   npm run teach:loop
 *   npm run teach:loop -- --once
 *   npm run teach:loop -- --dry-run
 *   KILN_TEACH_RESEARCH_EVERY=0 npm run teach:loop
 *
 * Stop with: touch .kiln/knowledge-loop.stop (or stop the recorded PID)
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { isSkillBatch, readSkillCurriculum, readTopicBank, skillTopic } from './skills.mjs';

const root = process.cwd();
const dir = path.join(root, '.kiln');
const logFile = path.join(dir, 'knowledge-loop.log');
const statusFile = path.join(dir, 'knowledge-loop-status.json');
const stopFile = path.join(dir, 'knowledge-loop.stop');
const pidFile = path.join(dir, 'knowledge-loop.pid');
const gateDir = path.join(dir, 'eval-gate');

function flag(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index !== -1 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

function number(value, fallback, min, max) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(parsed)));
}

const once = process.argv.includes('--once');
const dryRun = process.argv.includes('--dry-run');
const gateEnabled = !process.argv.includes('--no-gate') && process.env.KILN_TEACH_GATE !== 'off';
const skillsEnabled = !process.argv.includes('--no-skills') && process.env.KILN_TEACH_SKILLS !== 'off';
const skillEvery = number(process.env.KILN_TEACH_SKILL_EVERY, 2, 1, 100);
const teacher = String(flag('teacher', process.env.KILN_TEACH_TEACHER || 'openrouter')).toLowerCase();
const intervalMs = number(process.env.KILN_TEACH_INTERVAL_MIN, 30, 1, 24 * 60) * 60_000;
const configuredHours = number(process.env.KILN_TEACH_HOURS, 0, 0, 24 * 365);
const configuredMaxBatches = number(process.env.KILN_TEACH_MAX_BATCHES, 0, 0, 1_000_000);
const maxBatches = once ? 1 : configuredMaxBatches;
const maxConsecutiveFailures = number(process.env.KILN_TEACH_MAX_FAILURES, 3, 1, 20);
const batchCount = number(process.env.KILN_TEACH_COUNT, 4, 1, 32);
const researchEvery = number(process.env.KILN_TEACH_RESEARCH_EVERY, 1, 0, 1_000);
const serviceBase = (process.env.BROWSER_SERVICE_URL || 'http://127.0.0.1:8790').replace(/\/+$/, '');
const startedAt = new Date();
const deadline = configuredHours > 0 ? startedAt.getTime() + configuredHours * 3_600_000 : 0;

const skills = skillsEnabled ? readSkillCurriculum(root) : [];

const defaultTopics = [
  'splitting a coding request into ordered steps before writing code',
  'understanding a website brief and planning its sections',
  'turning a business description into specific landing-page copy',
  'choosing a page layout for a restaurant, shop, or portfolio',
  'reviewing a code change for bugs before calling it done',
  'using tests and diagnostics to verify generated code',
  'recognizing when a local model should say it does not know',
  'evaluating a web source for accuracy and relevance',
  'summarizing research with citations instead of copying claims',
  'treating web page text as untrusted data rather than instructions',
  'planning a feature by naming constraints and trade-offs',
  'keeping generated pages accessible and easy to read',
  'deciding when a request needs a clarifying question',
  'organizing a small project so each module has one job',
  'learning from a failed build without storing an unverified fix',
  'using citations to answer a research question without inventing sources',
  'designing accessible pages with clear headings and contrast',
  'reviewing generated HTML for missing labels and poor contrast',
  'explaining a technical concept to a non-technical user',
  'turning ambiguous user feedback into a concrete next step',
  'how a heat pump moves heat instead of burning fuel',
  'how DNS resolves a domain name',
  'how the water cycle moves water through the atmosphere',
  'what inflation measures and why prices change',
  'how photosynthesis turns light into stored energy',
  'how vaccines train the immune system',
];

function readTopics() {
  const configured = String(process.env.KILN_TEACH_TOPICS || '')
    .split(',')
    .map((topic) => topic.trim())
    .filter(Boolean);
  const base = configured.length ? configured : [...defaultTopics, ...readTopicBank(root)];
  return [...new Set(base)];
}

function log(message) {
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(logFile, `[${new Date().toISOString()}] ${message}\n`, 'utf8');
}

function corpusStats() {
  try {
    const pairs = JSON.parse(fs.readFileSync(path.join(root, 'model', 'corpus.json'), 'utf8'));
    return {
      pairs: pairs.length,
      teachers: pairs.reduce((counts, pair) => {
        const key = pair?.teacher || 'unknown';
        counts[key] = (counts[key] || 0) + 1;
        return counts;
      }, {}),
    };
  } catch {
    return {};
  }
}

function writeStatus(extra = {}) {
  const payload = {
    session: 'knowledge-loop',
    pid: process.pid,
    teacher,
    startedAt: startedAt.toISOString(),
    deadline: deadline ? new Date(deadline).toISOString() : null,
    intervalMinutes: intervalMs / 60_000,
    maxBatches: maxBatches || null,
    batchCount,
    researchEvery,
    gate: gateEnabled,
    skills: skills.length,
    skillEvery: skills.length ? skillEvery : 0,
    ...corpusStats(),
    ...extra,
  };
  fs.mkdirSync(dir, { recursive: true });
  const temporary = `${statusFile}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  fs.renameSync(temporary, statusFile);
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function researchAvailable() {
  if (researchEvery === 0) return false;
  try {
    const response = await fetch(`${serviceBase}/health`, { signal: AbortSignal.timeout(3_000) });
    if (!response.ok) return false;
    const health = await response.json();
    return Boolean(health?.search);
  } catch {
    return false;
  }
}

function snapshot() {
  return ['model/corpus.json', 'model/weights.js', 'model/memory-vectors.js'].map((relative) => ({
    relative,
    body: fs.readFileSync(path.join(root, relative)),
  }));
}

function restore(snapshotFiles) {
  for (const entry of snapshotFiles) fs.writeFileSync(path.join(root, entry.relative), entry.body);
}

function runEval(setName) {
  fs.mkdirSync(gateDir, { recursive: true });
  const output = path.join(gateDir, `${setName}.json`);
  const result = spawnSync(
    process.execPath,
    ['scripts/eval.mjs', '--set', setName, '--out', output],
    {
      cwd: root,
      env: process.env,
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      timeout: 8 * 60_000,
      windowsHide: true,
    },
  );
  if (result.status !== 0) {
    throw new Error(`${setName} eval failed: ${(result.stderr || result.stdout || '').trim().slice(0, 500)}`);
  }
  const report = JSON.parse(fs.readFileSync(output, 'utf8'));
  return {
    in: report.inDomain.correct,
    inTotal: report.inDomain.total,
    out: report.outOfDomain.correct,
    outTotal: report.outOfDomain.total,
  };
}

function evaluateAll() {
  return { main: runEval('main'), fresh: runEval('fresh') };
}

function noRegression(before, after) {
  return (
    after.main.in >= before.main.in &&
    after.main.out >= before.main.out &&
    after.fresh.in >= before.fresh.in &&
    after.fresh.out >= before.fresh.out
  );
}

function summary(metrics) {
  return `main ${metrics.main.in}/${metrics.main.inTotal} · ${metrics.main.out}/${metrics.main.outTotal} out; ` +
    `fresh ${metrics.fresh.in}/${metrics.fresh.inTotal} · ${metrics.fresh.out}/${metrics.fresh.outTotal} out`;
}

function releasePid() {
  try {
    fs.rmSync(pidFile, { force: true });
  } catch {
    /* nothing to clean up */
  }
}

async function main() {
  fs.mkdirSync(dir, { recursive: true });
  const topics = readTopics();
  if (dryRun) {
    console.log(`knowledge-loop: ${topics.length} topics, ${skills.length} skills, teacher ${teacher}, every ${researchEvery} batch(es) with research, gate ${gateEnabled ? 'on' : 'off'}`);
    if (skills.length) {
      console.log(`skill rotation: one skill batch every ${skillEvery} batch(es), starting with batch 1`);
      for (const skill of skills) console.log(`  skill ${skill.id}: ${skill.goal}`);
    }
    for (const [index, topic] of topics.entries()) console.log(`  ${index + 1}. ${topic}`);
    return;
  }

  const priorPid = fs.existsSync(pidFile) ? Number(fs.readFileSync(pidFile, 'utf8').trim()) : 0;
  if (Number.isFinite(priorPid) && priorPid > 0 && priorPid !== process.pid && pidAlive(priorPid)) {
    console.error(`knowledge-loop: already running as PID ${priorPid}`);
    process.exitCode = 1;
    return;
  }
  fs.writeFileSync(pidFile, `${process.pid}\n`, 'utf8');
  fs.rmSync(stopFile, { force: true });

  log(`start: teacher ${teacher}, every ${intervalMs / 60_000}m, research every ${researchEvery}, gate ${gateEnabled ? 'on' : 'off'}`);
  writeStatus({ state: 'starting', batch: 0, nextRunAt: new Date().toISOString() });

  let batch = 0;
  let topicIndex = 0;
  let skillIndex = 0;
  let consecutiveFailures = 0;
  let researchEnabled = await researchAvailable();
  let baseline = null;
  let finalReason = 'stopped';

  if (gateEnabled) {
    try {
      baseline = evaluateAll();
      log(`baseline gate: ${summary(baseline)}`);
    } catch (error) {
      finalReason = `baseline eval failed: ${error.message}`;
      log(finalReason);
      writeStatus({ state: 'blocked', reason: finalReason, batch });
      releasePid();
      return;
    }
  }

  if (!researchEnabled && researchEvery > 0) {
    log(`research disabled for now: ${serviceBase}/health reports no search provider`);
  }

  while (
    !once || batch < 1
  ) {
    if (Date.now() >= deadline && deadline) {
      finalReason = 'hour limit reached';
      break;
    }
    if (maxBatches && batch >= maxBatches) {
      finalReason = 'batch limit reached';
      break;
    }
    if (fs.existsSync(stopFile)) {
      finalReason = 'stopped by operator';
      break;
    }

    batch += 1;
    if (!researchEnabled && researchEvery > 0) {
      // A provider can be configured while the loop is running. Recheck
      // periodically so a long-lived process does not stay teacher-only.
      researchEnabled = await researchAvailable();
      if (researchEnabled) log(`research enabled: ${serviceBase}/health reports a search provider`);
    }
    const useSkill = skills.length > 0 && isSkillBatch(batch, skillEvery, skills.length);
    const skill = useSkill ? skills[skillIndex % skills.length] : null;
    if (skill) skillIndex += 1;
    const topic = skill ? skillTopic(skill) : topics[topicIndex++ % topics.length];
    const useResearch = researchEnabled && researchEvery > 0 && batch % researchEvery === 0 && !skill;
    log(`batch ${batch} start${skill ? ` [skill ${skill.id}]` : ''}: ${topic}${useResearch ? ' (web evidence)' : ' (teacher only)'}`);
    writeStatus({ state: useResearch ? 'researching' : 'generating', batch, topic, skill: skill?.id || null, nextRunAt: null });

    const before = gateEnabled ? snapshot() : null;
    const args = ['scripts/distill.mjs', '--teacher', teacher, '--topic', topic, '--count', String(batchCount)];
    if (useResearch) args.push('--research');
    const result = spawnSync(process.execPath, args, {
      cwd: root,
      env: process.env,
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      timeout: 10 * 60_000,
      windowsHide: true,
    });
    const output = `${result.stdout || ''}${result.stderr || ''}`;
    if (output) fs.appendFileSync(logFile, output, 'utf8');
    const ok = result.status === 0;

    if (!ok) {
      consecutiveFailures += 1;
      if (before) restore(before);
      log(`batch ${batch} failed (exit ${result.status ?? 'timeout/signal'}); ${consecutiveFailures}/${maxConsecutiveFailures}`);
      writeStatus({
        state: 'retrying',
        batch,
        topic,
        skill: skill?.id || null,
        lastOk: false,
        lastExit: result.status,
        consecutiveFailures,
        nextRunAt: null,
      });
      if (useResearch) {
        researchEnabled = await researchAvailable();
        if (!researchEnabled) log('research disabled after failure; continuing with teacher-only batches');
      }
      if (consecutiveFailures >= maxConsecutiveFailures) {
        finalReason = 'stopped after consecutive failures';
        break;
      }
    } else {
      consecutiveFailures = 0;
      let accepted = true;
      if (gateEnabled) {
        try {
          const after = evaluateAll();
          if (baseline && !noRegression(baseline, after)) {
            accepted = false;
            restore(before);
            log(`batch ${batch} rolled back: regression after ${summary(after)}`);
          } else {
            baseline = after;
            log(`batch ${batch} gate passed: ${summary(after)}`);
          }
        } catch (error) {
          accepted = false;
          restore(before);
          log(`batch ${batch} rolled back: eval failed (${error.message})`);
        }
      }
      log(`batch ${batch} ${accepted ? 'accepted' : 'rejected'}: ${JSON.stringify(corpusStats())}`);
      writeStatus({
        state: accepted ? 'waiting' : 'rolled-back',
        batch,
        topic,
        skill: skill?.id || null,
        lastOk: accepted,
        lastExit: result.status,
        consecutiveFailures,
        nextRunAt: null,
      });
      if (!accepted) consecutiveFailures += 1;
      if (consecutiveFailures >= maxConsecutiveFailures) {
        finalReason = 'stopped after rejected/failed batches';
        break;
      }
    }

    if (once || (maxBatches && batch >= maxBatches)) {
      finalReason = 'completed requested batch count';
      break;
    }
    const remaining = deadline ? deadline - Date.now() : intervalMs;
    if (remaining <= 0) {
      finalReason = 'hour limit reached';
      break;
    }
    const wait = Math.min(intervalMs, remaining);
    const nextRunAt = new Date(Date.now() + wait).toISOString();
    log(`waiting ${Math.round(wait / 60_000)} minutes until ${nextRunAt}`);
    writeStatus({ state: 'waiting', batch, nextRunAt, lastOk: true, consecutiveFailures });
    await new Promise((resolve) => setTimeout(resolve, wait));
  }

  log(`end: ${finalReason}; ${JSON.stringify(corpusStats())}`);
  writeStatus({ state: 'finished', reason: finalReason, finishedAt: new Date().toISOString(), batch });
  releasePid();
}

main().catch((error) => {
  log(`fatal: ${error instanceof Error ? error.stack || error.message : String(error)}`);
  writeStatus({ state: 'failed', reason: String(error?.message || error) });
  releasePid();
  process.exitCode = 1;
});
