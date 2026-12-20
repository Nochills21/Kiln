#!/usr/bin/env node
/**
 * Start the managed local Kiln runtime (llama-server) on loopback.
 * Reads KILN_MANAGED_MODEL_PATH from the environment, or uses the pinned GGUF
 * downloaded by `npm run model:fetch-gguf`.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startManagedLlamaServer } from './managed-llama-server.mjs';
import { loadManifest, resolveModelDirs, modelStatus } from '../scripts/model-manager.mjs';

async function main() {
  const env = { ...process.env };
  const manifest = loadManifest();
  const dirs = resolveModelDirs(manifest, env);
  if (!env.KILN_MANAGED_MODEL_PATH && dirs.ggufPath) env.KILN_MANAGED_MODEL_PATH = dirs.ggufPath;
  const status = await modelStatus({ manifest, env });
  if (!status.gguf?.present && !env.KILN_MANAGED_MODEL_PATH) {
    console.error('Kiln model missing: run "npm run model:fetch-gguf" first.');
    process.exit(1);
  }
  if (!env.KILN_LLAMA_SERVER_PATH) {
    console.error('KILN_LLAMA_SERVER_PATH is not set. Install llama.cpp and point it at the llama-server executable.');
    process.exit(1);
  }
  const server = await startManagedLlamaServer({ env });
  console.log(`Kiln runtime ready: ${server.baseUrl} (model alias: ${server.alias}, pid ${server.pid})`);
  console.log('Set KILN_RUNTIME_URL=' + server.baseUrl + ' and KILN_RUNTIME_API_KEY=<the key printed by --verbose>');
  console.log('In this managed mode the API key is generated for the process lifetime; use the Worker/agent managed adapter for automatic auth.');
  const shutdown = async () => {
    await server.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error('runtime:serve failed:', error?.message || error);
    process.exit(1);
  });
}
