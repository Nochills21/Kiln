/**
 * Daily growth runner: keeps the corpus moving toward 20,000 without a
 * human starting it each morning.
 *
 *   node scripts/grow-daily.mjs                 # loop until target or stop file
 *   node scripts/grow-daily.mjs --once          # one pass, for tests and ops
 *   node scripts/grow-daily.mjs --max-cycles 2  # bounded loop
 *
 * One pass is `scripts/grow-all.mjs`, which tries Workers AI, then OpenRouter,
 * then any authored lessons. grow-all exits 3 when every provider reported
 * quota. When that happens this runner sleeps until the next UTC reset (plus a
 * buffer so Cloudflare has actually rolled the allocation) and tries again.
 * When a pass still made pairs, it runs another pass immediately, because a
 * per-run neuron budget can leave daily quota unspent.
 *
 *   Stop file   .kiln/grow.stop   create it to stop after the current pass
 *   Log         .kiln/grow-daily.log
 *   State       .kiln/grow-daily.json   cycles, last result, next wake
 *   Lock        .kiln/grow-daily.lock   one runner per project
 *
 * The corpus is the source of truth for progress, and grow-corpus resumes its
 * per-topic state, so killing this process loses nothing: start it again and
 * the next pass continues where the corpus left off. The lock is reclaimed
 * when its recorded pid is dead.
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..');

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index !== -1 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}
function numArg(name, fallback) {
  const value = Number(arg(name, fallback));
  return Number.isFinite(value) ? value : fallback;
}
function flag(name) {
  return process.argv.includes(`--${name}`);
}

/**
 * Milliseconds until the next daily reset window: the next UTC `hourUtc`, plus
 * a buffer so a retry does not race the provider's own clock. Once today's
 * window has passed, the next one is tomorrow.
 */
export function nextResetDelay(now, hourUtc = 0, bufferMinutes = 5) {
  const base = new Date(now);
  base.setUTCHours(hourUtc, 0, 0, 0);
  let ready = base.getTime() + bufferMinutes * 60_000;
  if (ready <= now.getTime()) {
    const tomorrow = new Date(base);
    tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
    ready = tomorrow.getTime() + bufferMinutes * 60_000;
  }
  return ready - now.getTime();
}

export function corpusSize(root = ROOT) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, 'model', 'corpus.json'), 'utf8')).length;
  } catch {
    return 0;
  }
}

function readPid(file) {
  try {
    const pid = Number(fs.readFileSync(file, 'utf8').trim());
    return Number.isInteger(pid) && pid > 0 ? pid : 0;
  } catch {
    return 0;
  }
}

function alive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function main() {
  const target = Math.max(1, numArg('target', 20_000));
  const resetHour = Math.min(23, Math.max(0, numArg('reset-hour', 0)));
  const bufferMinutes = Math.max(0, numArg('reset-buffer-min', 5));
  const retryDelayMin = Math.max(1, numArg('retry-delay-min', 5));
  const failureLimit = Math.max(1, numArg('failure-limit', 3));
  const maxCycles = Math.max(0, numArg('max-cycles', 0));
  const once = flag('once');
  const finalizeTarget = !flag('no-finalize');
  const maxNeurons = arg('max-neurons', '');
  const budgetArgs = maxNeurons ? ['--max-neurons', String(maxNeurons)] : [];

  const stopFile = path.resolve(ROOT, arg('stop-file', '.kiln/grow.stop'));
  const logFile = path.resolve(ROOT, arg('log', '.kiln/grow-daily.log'));
  const stateFile = path.resolve(ROOT, arg('state', '.kiln/grow-daily.json'));
  const lockFile = path.resolve(ROOT, arg('lock', '.kiln/grow-daily.lock'));

  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  fs.mkdirSync(path.dirname(stateFile), { recursive: true });

  function log(line) {
    const text = `${new Date().toISOString()} ${line}`;
    console.log(text);
    try {
      fs.appendFileSync(logFile, `${text}\n`);
    } catch {
      /* logging must not stop the run */
    }
  }

  // One runner per project. A lock left by a killed process is reclaimed.
  const held = readPid(lockFile);
  if (held && held !== process.pid && alive(held)) {
    log(`another daily runner is already running (pid ${held}); exiting`);
    return 4;
  }
  fs.writeFileSync(lockFile, String(process.pid));
  const release = () => {
    try {
      if (readPid(lockFile) === process.pid) fs.unlinkSync(lockFile);
    } catch {
      /* already gone */
    }
  };
  process.on('exit', release);
  process.on('SIGINT', () => {
    log('interrupted; exiting');
    process.exit(130);
  });
  process.on('SIGTERM', () => {
    log('terminated; exiting');
    process.exit(143);
  });

  let state = {};
  try {
    state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  } catch {
    state = {};
  }
  function saveState(patch) {
    state = { ...state, ...patch, updatedAt: new Date().toISOString() };
    try {
      fs.writeFileSync(stateFile, `${JSON.stringify(state, null, 2)}\n`);
    } catch {
      /* state is observability, not correctness */
    }
  }

  function runNode(args) {
    log(`run: node ${args.join(' ')}`);
    return new Promise((resolve) => {
      const child = spawn(process.execPath, args, {
        cwd: ROOT,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const tee = (chunk) => {
        const text = chunk.toString();
        process.stdout.write(text);
        try {
          fs.appendFileSync(logFile, text);
        } catch {
          /* keep going */
        }
      };
      child.stdout.on('data', tee);
      child.stderr.on('data', tee);
      child.on('error', (error) => {
        log(`could not start node ${args.join(' ')}: ${error.message}`);
        resolve(1);
      });
      child.on('close', (code) => resolve(code ?? 1));
    });
  }

  function runGrowAll() {
    return runNode(['scripts/grow-all.mjs', '--target', String(target), ...budgetArgs]);
  }

  /** The corpus is only usable once weights and vectors describe the new tail. */
  async function finalize() {
    if (!finalizeTarget) {
      log('target reached; --no-finalize is set, so artifacts were not rebuilt');
      return 0;
    }
    log('target reached; rebuilding weights and memory vectors');
    const train = await runNode(['scripts/train.mjs']);
    if (train !== 0) {
      log(`train failed with exit ${train}; the corpus is grown but weights are stale`);
      return 1;
    }
    const embed = await runNode(['scripts/embed-memory.mjs']);
    if (embed !== 0) {
      log(`embed failed with exit ${embed}; the corpus is grown but vectors are stale`);
      return 1;
    }
    log('target reached; weights and memory vectors rebuilt');
    return 0;
  }

  /** Sleep, but notice a stop file within half a minute. */
  async function wait(ms, reason) {
    log(`${reason}; sleeping ${(ms / 3_600_000).toFixed(2)}h until ${new Date(Date.now() + ms).toISOString()}`);
    saveState({ nextWakeAt: new Date(Date.now() + ms).toISOString() });
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (fs.existsSync(stopFile)) return false;
      await new Promise((resolve) => setTimeout(resolve, Math.min(30_000, Math.max(50, end - Date.now()))));
    }
    saveState({ nextWakeAt: null });
    return true;
  }

  function stopped() {
    if (!fs.existsSync(stopFile)) return false;
    log('stop file present; exiting cleanly');
    return true;
  }

  saveState({ pid: process.pid, target, startedAt: state.startedAt || new Date().toISOString() });
  log(`daily runner started: corpus ${corpusSize()}/${target}, reset ${resetHour}:00 UTC +${bufferMinutes}m`);

  let cycle = Number(state.cycles) || 0;
  let failures = 0;

  while (true) {
    if (stopped()) return 0;
    const before = corpusSize();
    if (before >= target) {
      log(`target reached: ${before}/${target}`);
      saveState({ nextWakeAt: null, finishedAt: new Date().toISOString() });
      return finalize();
    }

    cycle += 1;
    const code = await runGrowAll();
    const after = corpusSize();
    const gained = after - before;
    saveState({ cycles: cycle, lastExit: code, lastGain: gained, corpus: after });
    log(`pass ${cycle} exit ${code}: corpus ${before} -> ${after} (+${gained})`);

    if (after >= target) {
      log(`target reached: ${after}/${target}`);
      saveState({ nextWakeAt: null, finishedAt: new Date().toISOString() });
      return finalize();
    }
    if (stopped()) return 0;
    if (once) {
      const delay = nextResetDelay(new Date(), resetHour, bufferMinutes);
      log(`single pass requested; exiting (next reset window in ${(delay / 3_600_000).toFixed(2)}h)`);
      return 0;
    }
    if (maxCycles && cycle >= maxCycles) {
      log(`cycle limit ${maxCycles} reached; exiting`);
      return 0;
    }

    if (code === 3) {
      // Every provider reported quota, so nothing can be gained before reset.
      failures = 0;
      if (!(await wait(nextResetDelay(new Date(), resetHour, bufferMinutes), 'all sources out of quota'))) {
        return 0;
      }
      continue;
    }

    if (gained > 0) {
      // Quota remains somewhere: a neuron budget stop leaves the rest of the
      // day's allocation unspent, so another pass is worth it right now.
      failures = 0;
      continue;
    }

    if (code === 0) {
      // Nothing gained and no quota verdict: the sources finished without
      // reaching the target. Waiting for the reset is the only non-spinning
      // move; the next pass resumes from the corpus.
      if (!(await wait(nextResetDelay(new Date(), resetHour, bufferMinutes), 'no pairs gained'))) {
        return 0;
      }
      continue;
    }

    failures += 1;
    saveState({ failures });
    if (failures >= failureLimit) {
      log(`${failures} consecutive failures with no progress (last exit ${code}); exiting for a human`);
      return 1;
    }
    if (!(await wait(retryDelayMin * 60_000, `pass failed with exit ${code}`))) {
      return 0;
    }
  }
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  main()
    .then((code) => process.exit(code))
    .catch((error) => {
      console.error(error);
      process.exit(1);
    });
}
