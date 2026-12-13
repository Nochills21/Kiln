#!/usr/bin/env node
/**
 * Start the private CPU fallback sidecar.
 *
 * This launches an already-installed llama.cpp `llama-server`; it never downloads
 * a model and never binds beyond loopback. The browser service is the only
 * caller. Point KILN_FALLBACK_MODEL at the local GGUF and run:
 *
 *   KILN_FALLBACK_MODEL=probe/grounded-30/models/Qwen3-0.6B-Q4_K_M.gguf \
 *     npm run fallback:sidecar
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createLocalRuntimePlan, detectNodeDeviceProfile } from '../src/core/local-ai/device-profile.mjs';

const HOST = process.env.KILN_FALLBACK_HOST || '127.0.0.1';
const PORT = Number(process.env.KILN_FALLBACK_PORT || 8791);
const MODEL = process.env.KILN_FALLBACK_MODEL || '';
const LLAMA_SERVER = process.env.KILN_LLAMA_SERVER || 'llama-server';
const deviceProfile = detectNodeDeviceProfile({
  batterySaver: /^(?:1|true|yes|on)$/i.test(String(process.env.KILN_BATTERY_SAVER || '')),
});
const runtimePlan = createLocalRuntimePlan(deviceProfile, {
  threads: process.env.KILN_FALLBACK_THREADS,
  contextTokens: process.env.KILN_FALLBACK_CONTEXT,
});
const THREADS = runtimePlan.threads;
const CONTEXT = runtimePlan.contextTokens;
const HEALTH_TIMEOUT_MS = Number(process.env.KILN_FALLBACK_HEALTH_TIMEOUT_MS || 30_000);

if (!['127.0.0.1', 'localhost', '::1'].includes(HOST)) {
  console.error('KILN_FALLBACK_HOST must be a loopback address; the sidecar is private.');
  process.exit(1);
}
if (!MODEL) {
  console.error('KILN_FALLBACK_MODEL is required (path to a local GGUF; no download is attempted).');
  process.exit(1);
}
if (!fs.existsSync(MODEL)) {
  console.error(`KILN_FALLBACK_MODEL does not exist: ${MODEL}`);
  process.exit(1);
}

const args = [
  '--model', MODEL,
  '--host', HOST,
  '--port', String(PORT),
  '--ctx-size', String(CONTEXT),
  '--threads', String(THREADS),
  '--parallel', '1',
  '--no-webui',
  '--jinja',
  '--reasoning-budget', '0',
];

console.log(`Local runtime budget: tier=${runtimePlan.tier}, model=${runtimePlan.recommendedModel?.id || 'retrieval/tools only'}, modelBudgetMiB=${Math.round(runtimePlan.modelMemoryBudgetBytes / (1024 ** 2))}, context=${CONTEXT}, threads=${THREADS}`);
if (runtimePlan.contextWasCapped) console.warn('KILN_FALLBACK_CONTEXT was capped to the device-safe context budget.');
if (runtimePlan.threadsWereCapped) console.warn('KILN_FALLBACK_THREADS was capped to the device-safe CPU budget.');
console.log(`Starting local fallback sidecar on http://${HOST}:${PORT}`);
const child = spawn(LLAMA_SERVER, args, {
  stdio: ['ignore', 'inherit', 'inherit'],
  env: process.env,
});

let stopping = false;
const stop = (signal) => {
  if (stopping) return;
  stopping = true;
  if (!child.killed) child.kill(signal);
};
process.on('SIGINT', () => stop('SIGTERM'));
process.on('SIGTERM', () => stop('SIGTERM'));
process.on('exit', () => {
  if (!child.killed) child.kill('SIGKILL');
});

child.on('error', (error) => {
  console.error(`Could not start ${LLAMA_SERVER}: ${error.message}`);
  process.exit(1);
});
child.on('exit', (code, signal) => {
  if (stopping) process.exit(0);
  console.error(`Fallback sidecar exited (${signal || code || 0}).`);
  process.exit(code === 0 ? 0 : 1);
});

const deadline = Date.now() + HEALTH_TIMEOUT_MS;
while (Date.now() < deadline) {
  await new Promise((resolve) => setTimeout(resolve, 500));
  if (child.exitCode !== null) break;
  try {
    const response = await fetch(`http://${HOST}:${PORT}/health`, {
      signal: AbortSignal.timeout(1_000),
    });
    if (response.ok) {
      console.log(`Local fallback sidecar is ready at http://${HOST}:${PORT}`);
      process.exitCode = 0;
      break;
    }
  } catch {
    // The server is still loading the model.
  }
}
if (!child.exitCode && Date.now() >= deadline) {
  console.error('Local fallback sidecar did not become healthy in time.');
  stop('SIGTERM');
  process.exit(1);
}
