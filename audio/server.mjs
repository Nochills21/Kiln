/**
 * Kiln's loopback speech service. Binds only to 127.0.0.1 and exposes:
 *   GET  /health
 *   POST /transcribe  (audio/wav body, x-kiln-language: auto|en|ar)
 *   POST /speak       ({ text, language })
 *
 * Run with: npm run audio:serve
 */

import http from 'node:http';
import { pathToFileURL } from 'node:url';
import {
  AudioError,
  DEFAULT_AUDIO_PORT,
  MAX_WAV_BYTES,
  audioStatus,
  resolveAudioConfig,
  synthesizeSpeech,
  transcribeWav,
} from './service.mjs';

function sendJson(response, status, body) {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload),
  });
  response.end(payload);
}

function readBody(request, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let failed = false;
    request.on('data', (chunk) => {
      if (failed) return;
      size += chunk.length;
      if (size > limit) {
        failed = true;
        reject(new AudioError('too_large', `Request body is limited to ${limit} bytes.`, 413));
        request.resume();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (!failed) resolve(Buffer.concat(chunks));
    });
    request.on('error', (error) => {
      if (!failed) reject(error);
    });
  });
}

export function createAudioHandler({ env = process.env, run } = {}) {
  return async (request, response) => {
    try {
      const token = String(env.KILN_AUDIO_TOKEN || '').trim();
      if (token && request.headers['x-kiln-audio-token'] !== token) {
        sendJson(response, 401, { error: 'unauthorized', message: 'Missing or wrong audio service token.' });
        return;
      }
      const url = new URL(request.url || '/', 'http://127.0.0.1');
      if (request.method === 'GET' && url.pathname === '/health') {
        sendJson(response, 200, audioStatus(env));
        return;
      }
      const config = resolveAudioConfig(env);
      if (request.method === 'POST' && url.pathname === '/transcribe') {
        const body = await readBody(request, MAX_WAV_BYTES + 1024);
        const language = String(request.headers['x-kiln-language'] || 'auto').toLowerCase();
        const result = await transcribeWav({ wav: body, language, config, run });
        sendJson(response, 200, result);
        return;
      }
      if (request.method === 'POST' && url.pathname === '/speak') {
        if (!String(request.headers['content-type'] || '').includes('application/json')) {
          sendJson(response, 415, { error: 'unsupported_media_type', message: 'Send JSON.' });
          return;
        }
        const body = await readBody(request, 64 * 1024);
        let value;
        try {
          value = JSON.parse(body.toString('utf8'));
        } catch {
          throw new AudioError('bad_json', 'Request body must be JSON.', 400);
        }
        const result = await synthesizeSpeech({
          text: value?.text,
          language: value?.language,
          config,
          run,
        });
        response.writeHead(200, {
          'content-type': result.contentType,
          'cache-control': 'no-store',
          'content-length': result.audio.length,
          'x-kiln-voice': result.voice,
        });
        response.end(result.audio);
        return;
      }
      sendJson(response, 404, { error: 'not_found', message: 'Unknown audio route.' });
    } catch (error) {
      if (error instanceof AudioError) {
        sendJson(response, error.status, { error: error.code, message: error.message });
        return;
      }
      sendJson(response, 500, {
        error: 'audio_failed',
        message: `Audio service error: ${error?.message || 'unknown error'}`,
      });
    }
  };
}

export function startAudioServer({ env = process.env } = {}) {
  const port = Number(env.KILN_AUDIO_PORT || DEFAULT_AUDIO_PORT);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new AudioError('invalid_port', 'KILN_AUDIO_PORT must be a port number.', 400);
  }
  const server = http.createServer(createAudioHandler({ env }));
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const status = audioStatus(env);
      resolve({ server, port, status });
    });
  });
}

const isDirectRun =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  if (process.argv.includes('--check')) {
    console.log(JSON.stringify(audioStatus(process.env), null, 2));
    process.exit(0);
  }
  startAudioServer()
    .then(({ server, port, status }) => {
      console.log(`Kiln audio service on http://127.0.0.1:${port}`);
      console.log(`  speech to text: ${status.stt.ok ? 'ready' : status.stt.message}`);
      console.log(`  speech output:  ${status.tts.ok ? 'ready' : status.tts.message}`);
      const stop = () => server.close(() => process.exit(0));
      process.on('SIGINT', stop);
      process.on('SIGTERM', stop);
    })
    .catch((error) => {
      console.error(error?.message || error);
      process.exit(1);
    });
}
