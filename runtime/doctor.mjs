#!/usr/bin/env node
/**
 * Runtime doctor: checks the llama-server binary, the pinned GGUF model and
 * the loopback port without starting the server or loading weights.
 *
 * Usage: node runtime/doctor.mjs [--json]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectManagedRuntime } from './managed-llama-server.mjs';
import { loadManifest, resolveModelDirs, modelStatus } from '../scripts/model-manager.mjs';

export async function doctorReport(env = process.env) {
  const manifest = loadManifest();
  const dirs = resolveModelDirs(manifest, env);
  const nextEnv = { ...env };
  if (!nextEnv.KILN_MANAGED_MODEL_PATH && dirs.ggufPath) nextEnv.KILN_MANAGED_MODEL_PATH = dirs.ggufPath;
  const storage = await modelStatus({ manifest, env });
  let managed;
  if (!fs.existsSync(path.join(dirs.ggufDir))) {
    // keep inspectManagedRuntime's own clear error for missing files
  }
  managed = await inspectManagedRuntime({ env: nextEnv });
  return {
    format: 'kiln-runtime-doctor-v1',
    ok: managed.ok,
    managed,
    storage: {
      model: storage.model,
      revision: storage.revision,
      license: storage.license,
      sourceDir: storage.sourceDir,
      sourceReady: storage.ready,
      ggufPath: storage.ggufPath,
      ggufPresent: Boolean(storage.gguf?.present),
    },
    hints: managed.ok
      ? ['Start the runtime with: npm run runtime:serve']
      : [
          'Set KILN_LLAMA_SERVER_PATH to a llama.cpp llama-server executable.',
          'Fetch the pinned model: npm run model:fetch-gguf (Q4_K_M, about 9 GB).',
          'Check that 127.0.0.1:' + (nextEnv.KILN_MANAGED_PORT || 18080) + ' is free.',
        ],
  };
}

async function main() {
  const json = process.argv.includes('--json');
  const report = await doctorReport();
  if (json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`Kiln runtime doctor: ${report.ok ? 'READY' : 'NOT READY'}`);
    for (const check of report.managed.checks || []) {
      console.log(`  [${check.ok ? 'ok' : 'FAIL'}] ${check.name}: ${check.detail}`);
    }
    console.log(`  model: ${report.storage.model} @ ${report.storage.revision.slice(0, 12)} (${report.storage.license})`);
    for (const hint of report.hints) console.log(`  hint: ${hint}`);
  }
  process.exit(report.ok ? 0 : 1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
