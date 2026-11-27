import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { findProbePage, parseProbeOutput, runtimeStage } from './runtime-probe.mjs';

/**
 * Verification stages, run in order: type check, bundler build, headless
 * runtime probe. The runtime stage is appended after a successful build when
 * the build creates the page, so verification cannot stop at tsc/build just
 * because dist/index.html did not exist when stages were detected.
 */

const TSC_RE = /^(.+?)\((\d+),(\d+)\):\s+error\s+(TS\d+):\s+(.+)$/gm;
const ANSI_RE = /\u001b\[[0-9;]*m/g;
const VITE_HEADER_RE = /^\s*\[([^\]\n]+)\]\s+(.+?)\s*$/;
const VITE_LOCATION_RE = /[\u256d\u250c]─\[\s*(.+?):(\d+):(\d+)\s*\]/;
const VITE_FILE_RE = /^\s*file:\s*(.+?):(\d+):(\d+)\s*$/;

/** Parse compiler and Vite/Rolldown output into diagnostics a debugger can slice. */
export function parseDiagnostics(stage, output) {
  const text = String(output);
  const found = [];
  for (const match of text.matchAll(TSC_RE)) {
    found.push({
      stage,
      file: match[1].replace(/\\/g, '/'),
      line: Number(match[2]),
      column: Number(match[3]),
      code: match[4],
      message: match[5].trim(),
    });
  }

  // Vite reports "[CODE] message" followed by a boxed "file:line:column".
  let pending = null;
  for (const line of text.split(/\r?\n/)) {
    const header = line.match(VITE_HEADER_RE);
    if (header) {
      pending = { code: header[1].trim(), message: header[2].trim() };
      continue;
    }
    if (!pending) continue;
    const location = line.match(VITE_LOCATION_RE) || line.match(VITE_FILE_RE);
    if (!location) continue;
    found.push({
      stage,
      file: location[1].trim().replace(/\\/g, '/'),
      line: Number(location[2]),
      column: Number(location[3]),
      code: pending.code,
      message: pending.message,
    });
    pending = null;
  }

  const seen = new Set();
  return found.filter((entry) => {
    const key = `${entry.file}:${entry.line}:${entry.column}:${entry.code}:${entry.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** What this project can actually check. */
export function detectStages(root) {
  const stages = [];
  if (fs.existsSync(path.join(root, 'tsconfig.json'))) {
    stages.push({
      name: 'typecheck',
      command: 'npx',
      args: ['tsc', '--noEmit', '--pretty', 'false'],
      shell: true,
      timeoutMs: 180000,
    });
  }
  const packagePath = path.join(root, 'package.json');
  if (fs.existsSync(packagePath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(packagePath, 'utf8'));
      if (pkg.scripts?.build && !/wrangler deploy --dry-run/.test(pkg.scripts.build)) {
        stages.push({ name: 'build', command: 'npm', args: ['run', 'build'], shell: true, timeoutMs: 300000 });
      }
    } catch {
      // An unreadable package.json is the build stage's problem to report, not ours.
    }
  }
  // Built app present -> probe it for real browser failures. This is the
  // third stage when typecheck and build are both configured.
  const page = findProbePage(root);
  if (page) stages.push(runtimeStage(page));

  // Explicit extra command remains available after the runtime stage.
  const runtime = process.env.KILN_RUNTIME_CHECK;
  if (runtime) {
    stages.push({ name: 'runtime-check', command: runtime, args: [], shell: true, timeoutMs: 120000 });
  }

  return stages;
}

/** Run every stage, stopping at the first failure. */
export function runVerification({ root = '.', stages = detectStages(root), env = process.env } = {}) {
  const stageList = [...stages];
  const results = [];
  for (let index = 0; index < stageList.length; index += 1) {
    const stage = stageList[index];
    const started = Date.now();
    const run = spawnSync(stage.command, stage.args || [], {
      cwd: root,
      encoding: 'utf8',
      timeout: stage.timeoutMs ?? 180000,
      // Only stages that need a shell get one: a shell would split a Windows
      // execPath containing spaces ("C:\Program Files\nodejs\node.exe").
      shell: stage.shell === true,
      env,
    });
    const output = `${run.stdout || ''}${run.stderr || ''}`.replace(ANSI_RE, '').trim();
    const missing = Boolean(run.error && run.error.code === 'ENOENT');
    const diagnostics =
      stage.kind === 'runtime' ? parseProbeOutput(stage, output) : parseDiagnostics(stage.name, output);
    if (stage.kind === 'runtime' && !missing && run.status !== 0 && !diagnostics.length) {
      diagnostics.push({
        stage: stage.name,
        file: stage.args[1] || '',
        line: 1,
        column: 1,
        code: 'RUNTIME_PROBE',
        message: output.split('\n').slice(-3).join(' ').slice(0, 500) || `probe exited ${run.status}`,
      });
    }
    // A build tool that failed without a recognized format still reaches the
    // debugger with the tail of its output instead of an empty diagnostic list.
    if (stage.kind !== 'runtime' && !missing && run.status !== 0 && !diagnostics.length) {
      diagnostics.push({
        stage: stage.name,
        file: '',
        line: 1,
        column: 1,
        code: 'STAGE_FAILED',
        message:
          output
            .split('\n')
            .filter(Boolean)
            .slice(-6)
            .join(' ')
            .trim()
            .slice(0, 500) || `stage exited ${run.status}`,
      });
    }
    // The probe's JSON summary is machine output, not a compiler log; keep it
    // out of the human-facing stage output.
    const display =
      stage.kind === 'runtime'
        ? output
            .split('\n')
            .filter((line) => !line.trim().startsWith('{'))
            .join('\n')
            .trim()
        : output;
    const result = {
      name: stage.name,
      kind: stage.kind,
      ok: !missing && run.status === 0,
      skipped: missing,
      exitCode: run.status,
      ms: Date.now() - started,
      output: display.slice(0, 8000),
      diagnostics,
    };
    if (missing) result.reason = `${stage.command} not found`;
    results.push(result);
    if (!result.ok) break;

    // The first verification often detects stages before the build has
    // produced its page. Once the build succeeds, resolve the page and append
    // the runtime stage so it still runs immediately after build.
    if (stage.name === 'build' && !stageList.some((candidate) => candidate.kind === 'runtime')) {
      const page = findProbePage(root);
      if (page) stageList.push(runtimeStage(page));
    }
  }

  return {
    ok: stageList.length > 0 && results.every((result) => result.ok),
    configured: stageList.length,
    stages: results,
    skipped: results.filter((result) => result.skipped).map((result) => result.name),
  };
}

/** Bounded recovery loop: at most `maxAttempts`, with repeat-error signalling. */
export function shouldEscalate(history, diagnostics) {
  const signature = diagnostics
    .slice(0, 4)
    .map((entry) => `${entry.file}:${entry.line}:${entry.code}`)
    .join('|');
  if (!signature) return false;
  return history.filter((seen) => seen === signature).length >= 1;
}

export function signatureOf(diagnostics) {
  return diagnostics
    .slice(0, 4)
    .map((entry) => `${entry.file}:${entry.line}:${entry.code}`)
    .join('|');
}
