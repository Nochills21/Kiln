'use strict';

/**
 * Kiln's own model, running on this computer.
 *
 * Starts llama.cpp's `llama-server` (MIT) on 127.0.0.1 with Kiln's GGUF model,
 * using the GPU through Vulkan, and talks to it from the Electron main process.
 * The renderer never sees the port or the per-launch API key; it only gets
 * tokens back over IPC. Nothing leaves the machine.
 *
 * Layout under the app's user-data folder (%APPDATA%\Kiln on Windows):
 *   runtime\…\llama-server(.exe)   installed by desktop/scripts/install-local.ps1
 *   models\*.gguf                  the newest file is used (or KILN_MODEL)
 */

const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

const SERVER_NAMES = process.platform === 'win32' ? ['llama-server.exe'] : ['llama-server'];

function paths(userData) {
  return { runtimeDir: path.join(userData, 'runtime'), modelsDir: path.join(userData, 'models') };
}

/** Breadth-first search a few levels deep: release zips nest their binaries. */
function findServer(runtimeDir, depth = 3) {
  if (process.env.KILN_LLAMA_SERVER && fs.existsSync(process.env.KILN_LLAMA_SERVER)) return process.env.KILN_LLAMA_SERVER;
  let level = [runtimeDir];
  for (let i = 0; i <= depth && level.length; i += 1) {
    const next = [];
    for (const dir of level) {
      let entries = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isFile() && SERVER_NAMES.includes(entry.name)) return full;
        if (entry.isDirectory()) next.push(full);
      }
    }
    level = next;
  }
  return null;
}

function findModel(modelsDir) {
  if (process.env.KILN_MODEL && fs.existsSync(process.env.KILN_MODEL)) return process.env.KILN_MODEL;
  let files = [];
  try {
    files = fs.readdirSync(modelsDir).filter((name) => name.toLowerCase().endsWith('.gguf'));
  } catch {
    return null;
  }
  const newest = files
    .map((name) => ({ name, mtime: fs.statSync(path.join(modelsDir, name)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime)[0];
  return newest ? path.join(modelsDir, newest.name) : null;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Start llama-server and wait until it answers /health.
 * Resolves to { port, model, stop(), log() }.
 */
async function start({ server, model, contextSize = 8192, gpuLayers = 99, timeoutMs = 120_000, extraArgs = [] }) {
  const port = await freePort();
  const apiKey = crypto.randomBytes(24).toString('hex');
  const args = [
    '-m', model,
    '--host', '127.0.0.1',
    '--port', String(port),
    '--api-key', apiKey,
    '-c', String(contextSize),
    '-ngl', String(gpuLayers),
    '--jinja', // use the chat template stored in Kiln's GGUF
    ...extraArgs,
  ];
  const child = spawn(server, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const lines = [];
  const keep = (chunk) => {
    for (const line of String(chunk).split(/\r?\n/)) if (line.trim()) lines.push(line);
    if (lines.length > 200) lines.splice(0, lines.length - 200);
  };
  child.stdout.on('data', keep);
  child.stderr.on('data', keep);
  let exited = null;
  child.on('exit', (code) => {
    exited = code ?? 'signal';
  });

  const stop = () => {
    if (exited === null) child.kill();
  };
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (exited !== null) {
      throw new Error(`llama-server exited (${exited}): ${lines.slice(-5).join(' | ')}`);
    }
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`, { headers: { authorization: `Bearer ${apiKey}` } });
      if (response.ok) return { port, apiKey, model, stop, log: () => lines.slice() };
    } catch {
      // not listening yet
    }
    await sleep(250);
  }
  stop();
  throw new Error(`llama-server did not become ready in ${Math.round(timeoutMs / 1000)}s`);
}

/**
 * Stream a chat completion. Calls onToken(text) for each piece and resolves to
 * the full reply. `messages` are { role, content } objects.
 */
async function chat(runtime, messages, { onToken = () => {}, signal, maxTokens = 512, temperature = 0.3 } = {}) {
  const response = await fetch(`http://127.0.0.1:${runtime.port}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${runtime.apiKey}` },
    body: JSON.stringify({ messages, stream: true, max_tokens: maxTokens, temperature }),
    signal,
  });
  if (!response.ok || !response.body) throw new Error(`local model error ${response.status}`);
  const decoder = new TextDecoder();
  let buffer = '';
  let reply = '';
  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true });
    let end;
    while ((end = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, end).trim();
      buffer = buffer.slice(end + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') return reply;
      try {
        const piece = JSON.parse(data).choices?.[0]?.delta?.content;
        if (piece) {
          reply += piece;
          onToken(piece);
        }
      } catch {
        // ignore keep-alive or malformed lines
      }
    }
  }
  return reply;
}

module.exports = { paths, findServer, findModel, freePort, start, chat };
