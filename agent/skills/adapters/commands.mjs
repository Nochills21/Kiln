import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';

function abortError(signal) {
  return signal?.reason instanceof Error ? signal.reason : new Error('command execution aborted');
}

function validateArgs(args, commandName) {
  if (!Array.isArray(args)) throw new TypeError(`arguments for ${commandName} must be an array`);
  if (args.length > 64) throw new RangeError('command argument count exceeds 64');
  return args.map((value, index) => {
    if (typeof value !== 'string' || value.includes('\0') || Buffer.byteLength(value) > 8_192) {
      throw new TypeError(`argument ${index} for ${commandName} must be a string of at most 8192 bytes without NUL`);
    }
    return value;
  });
}

/**
 * Build explicit, host-owned terminal.run handlers.
 *
 * Every command is registered by a trusted host with an absolute executable
 * path. No shell is used. Commands run from one fixed workspace root, with
 * only explicitly allowlisted inherited environment variables.
 *
 * This is process-spawning policy, not an OS sandbox. A registered executable
 * can still access resources available to the Kiln process.
 */
export function createCommandCapabilityHandlers({
  root = process.cwd(),
  commands = {},
  maxRunMs = 15_000,
  maxOutputBytes = 256_000,
  killGraceMs = 250,
} = {}) {
  if (!Number.isInteger(maxRunMs) || maxRunMs < 1) throw new TypeError('maxRunMs must be a positive integer');
  if (!Number.isInteger(maxOutputBytes) || maxOutputBytes < 1) throw new TypeError('maxOutputBytes must be a positive integer');
  if (!Number.isInteger(killGraceMs) || killGraceMs < 0) throw new TypeError('killGraceMs must be a non-negative integer');
  if (!commands || typeof commands !== 'object' || Array.isArray(commands)) throw new TypeError('commands must be a named command map');

  const workspaceReady = fs.realpath(path.resolve(root)).then(async (cwd) => {
    const stat = await fs.stat(cwd);
    if (!stat.isDirectory()) throw new Error('command workspace root must be a directory');
    return cwd;
  });

  const registry = new Map();
  for (const [name, definition] of Object.entries(commands)) {
    if (!/^[a-z][a-z0-9-]{0,63}$/.test(name)) throw new TypeError(`invalid command name: ${name}`);
    if (!definition || typeof definition !== 'object' || Array.isArray(definition)) {
      throw new TypeError(`command ${name} must have a definition object`);
    }
    if (typeof definition.executable !== 'string' || !path.isAbsolute(definition.executable)) {
      throw new TypeError(`command ${name} requires an absolute executable path`);
    }
    if (definition.validateArgs !== undefined && typeof definition.validateArgs !== 'function') {
      throw new TypeError(`validateArgs for ${name} must be a function`);
    }
    const envAllowlist = definition.envAllowlist ?? [];
    if (!Array.isArray(envAllowlist) || envAllowlist.some((key) => typeof key !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key))) {
      throw new TypeError(`envAllowlist for ${name} must contain environment variable names`);
    }
    registry.set(name, Object.freeze({
      executable: definition.executable,
      validateArgs: definition.validateArgs,
      envAllowlist: Object.freeze([...new Set(envAllowlist)]),
    }));
  }

  async function run({ input, signal }) {
    if (signal?.aborted) throw abortError(signal);
    if (!input || typeof input.command !== 'string' || !registry.has(input.command)) {
      throw new Error('terminal.run requires an explicitly registered command name');
    }
    const definition = registry.get(input.command);
    const suppliedArgs = validateArgs(input.args ?? [], input.command);
    const args = definition.validateArgs
      ? definition.validateArgs(suppliedArgs)
      : (suppliedArgs.length === 0 ? [] : (() => { throw new Error(`command ${input.command} accepts no arguments`); })());
    const safeArgs = validateArgs(args, input.command);
    const cwd = await workspaceReady;
    if (signal?.aborted) throw abortError(signal);

    const executable = await fs.realpath(definition.executable);
    const executableStat = await fs.stat(executable);
    if (!executableStat.isFile()) throw new Error(`registered executable for ${input.command} is not a regular file`);

    const env = {};
    for (const key of definition.envAllowlist) {
      if (Object.hasOwn(process.env, key)) env[key] = process.env[key];
    }

    const startedAt = Date.now();
    return new Promise((resolve, reject) => {
      let child;
      let settled = false;
      let timedOut = false;
      let aborted = false;
      let outputLimited = false;
      let outputBytes = 0;
      let stdout = '';
      let stderr = '';
      let killTimer;
      let timeout;
      const cleanup = () => {
        clearTimeout(timeout);
        clearTimeout(killTimer);
        signal?.removeEventListener('abort', onAbort);
      };
      const sendSignal = (name) => {
        if (!child?.pid) return;
        try {
          if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, name);
          else child.kill(name);
        } catch {}
      };
      const terminate = () => {
        if (!child || child.exitCode !== null || child.signalCode !== null) return;
        sendSignal('SIGTERM');
        killTimer = setTimeout(() => sendSignal('SIGKILL'), killGraceMs);
        killTimer.unref?.();
      };
      const fail = (error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      };
      const onAbort = () => {
        aborted = true;
        terminate();
      };

      try {
        child = spawn(executable, safeArgs, {
          cwd,
          env,
          shell: false,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
          detached: process.platform !== 'win32',
        });
      } catch (error) {
        fail(error);
        return;
      }

      const collect = (target) => (chunk) => {
        if (settled) return;
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        outputBytes += buffer.length;
        const remaining = Math.max(0, maxOutputBytes - (Buffer.byteLength(stdout) + Buffer.byteLength(stderr)));
        if (remaining > 0) {
          const part = buffer.subarray(0, remaining).toString('utf8');
          if (target === 'stdout') stdout += part;
          else stderr += part;
        }
        if (outputBytes > maxOutputBytes) {
          outputLimited = true;
          terminate();
        }
      };
      child.stdout.on('data', collect('stdout'));
      child.stderr.on('data', collect('stderr'));
      child.once('error', fail);
      child.once('close', (code, closeSignal) => {
        if (settled) return;
        if (aborted) {
          fail(abortError(signal));
          return;
        }
        if (timedOut) {
          fail(new Error(`command ${input.command} timed out after ${maxRunMs}ms`));
          return;
        }
        if (outputLimited) {
          fail(new Error(`command ${input.command} exceeded the ${maxOutputBytes}-byte output limit`));
          return;
        }
        settled = true;
        cleanup();
        resolve({
          command: input.command,
          stdout,
          stderr,
          exitCode: code,
          signal: closeSignal,
          durationMs: Date.now() - startedAt,
        });
      });

      timeout = setTimeout(() => {
        timedOut = true;
        terminate();
      }, maxRunMs);
      timeout.unref?.();
      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
        if (signal.aborted) onAbort();
      }
    });
  }

  return Object.freeze({ 'terminal.run': run });
}
