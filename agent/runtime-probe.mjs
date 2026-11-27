import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

/**
 * Runtime verification stage.
 *
 * The probe serves a built page over loopback and loads it in an isolated
 * headless Chromium process, so it reports real browser failures:
 *   RUNTIME_THROWN              an uncaught exception reached the page
 *   RUNTIME_UNHANDLED_REJECTION a promise rejected with no handler
 *   RUNTIME_CONSOLE             console.error was called
 *   RUNTIME_BLANK_ROOT          the render root is missing or empty
 *   RUNTIME_PROBE               the probe itself could not run or timed out
 *
 * Diagnostics use the same { stage, file, line, column, code, message } shape
 * as the type checker, so the debugger consumes them unchanged.
 */

export const DEFAULT_ROOT_SELECTOR = '#root, #app, #__next, [data-root]';
export const PROBE_RUNNER = path.join(import.meta.dirname, 'probe-runner.mjs');

export function runtimeStage(page, { rootSelector = DEFAULT_ROOT_SELECTOR, settleMs = 100, timeoutMs = 30000 } = {}) {
  return {
    name: 'runtime',
    kind: 'runtime',
    command: process.execPath,
    args: [
      PROBE_RUNNER,
      path.resolve(page),
      '--root',
      rootSelector,
      '--settle',
      String(settleMs),
      '--timeout',
      String(timeoutMs),
    ],
    // The runner's own watchdog is the primary bound; this is the hard
    // backstop if the child never exits after its watchdog fires.
    timeoutMs: timeoutMs + 5000,
  };
}

/** Parse the probe runner's JSON line into debugger-shaped diagnostics. */
export function parseProbeOutput(stage, output) {
  const lines = String(output || '').split('\n').reverse();
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!Array.isArray(parsed.diagnostics)) continue;
    return parsed.diagnostics.map((diagnostic) => ({
      stage: stage?.name || 'runtime',
      file: diagnostic.file,
      line: diagnostic.line || 1,
      column: diagnostic.column || 1,
      code: diagnostic.code,
      message: diagnostic.message,
    }));
  }
  return [];
}

/** Locate a built page in the usual output directories. */
export function findProbePage(root) {
  const explicit = process.env.KILN_PROBE_PAGE;
  if (explicit && fs.existsSync(explicit)) return path.resolve(explicit);
  for (const candidate of ['dist/index.html', 'build/index.html', 'out/index.html']) {
    const absolute = path.resolve(root, candidate);
    if (fs.existsSync(absolute)) return absolute;
  }
  return null;
}

/** Run the probe directly (used by tests and by explicit callers). */
export function probePage(page, options = {}) {
  const stage = runtimeStage(page, options);
  const run = spawnSync(stage.command, stage.args, {
    encoding: 'utf8',
    timeout: stage.timeoutMs,
    maxBuffer: 4 * 1024 * 1024,
  });
  if (run.error) {
    return {
      ok: false,
      diagnostics: [
        {
          stage: 'runtime',
          file: path.resolve(page),
          line: 1,
          column: 1,
          code: 'RUNTIME_PROBE',
          message: run.error.message,
        },
      ],
    };
  }
  const diagnostics = parseProbeOutput(stage, `${run.stdout || ''}\n${run.stderr || ''}`);
  if (!diagnostics.length && run.status !== 0) {
    const tail = `${run.stderr || ''}${run.stdout || ''}`.trim().split('\n').slice(-3).join(' ');
    diagnostics.push({
      stage: 'runtime',
      file: path.resolve(page),
      line: 1,
      column: 1,
      code: 'RUNTIME_PROBE',
      message: (tail || `probe exited ${run.status}`).slice(0, 500),
    });
  }
  return { ok: run.status === 0 && diagnostics.length === 0, diagnostics };
}
