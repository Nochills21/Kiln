import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  AudioError,
  audioStatus,
  isLoopbackUrl,
  resolveAudioConfig,
  synthesizeSpeech,
  transcribeWav,
} from '../audio/service.mjs';
import { createAudioHandler } from '../audio/server.mjs';
import worker from './test-worker.mjs';
import { AUTH_ENV, sessionCookie, withSession } from './test-auth.mjs';

const temp = () => mkdtemp(path.join(tmpdir(), 'kiln-audio-test-'));
const silent = { log() {}, error() {} };

function wavBytes() {
  const buffer = Buffer.alloc(64);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(56, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.write('data', 36, 'ascii');
  return buffer;
}

function fakeConfig(dir) {
  return {
    baseUrl: 'http://127.0.0.1:18081',
    whisperBin: path.join(dir, 'whisper-cli'),
    whisperModel: path.join(dir, 'ggml-small.bin'),
    piperBin: path.join(dir, 'piper'),
    piperVoice: path.join(dir, 'en_US-voice.onnx'),
    piperVoiceAr: '',
    token: '',
  };
}

test('audio manifest is local-only and does not claim a trained or cloned voice', async () => {
  const manifest = JSON.parse(await readFile(new URL('../audio/manifest.json', import.meta.url), 'utf8'));
  assert.equal(manifest.localOnly, true);
  assert.equal(manifest.cloudDependency, false);
  assert.equal(manifest.engines.stt.name, 'whisper.cpp');
  assert.equal(manifest.engines.stt.licence, 'MIT');
  assert.equal(manifest.engines.tts.name, 'Piper');
  assert.equal(manifest.engines.tts.licence, 'MIT');
  assert.equal(manifest.voiceProfile.cloned, false);
  assert.equal(manifest.voiceProfile.trained, false);
  assert.match(manifest.voiceProfile.description, /not a cloned/i);
  for (const candidate of [...manifest.engines.stt.candidates, ...manifest.engines.tts.candidates]) {
    assert.match(candidate.status, /not_selected|requires_local_install/);
    assert.equal(candidate.pinned, false);
  }
});

test('audio config accepts loopback only and rejects remote endpoints', () => {
  assert.equal(isLoopbackUrl('http://127.0.0.1:18081'), true);
  assert.equal(isLoopbackUrl('http://localhost:18081'), true);
  assert.equal(isLoopbackUrl('https://speech.example.com'), false);
  assert.equal(isLoopbackUrl('http://192.168.1.20:18081'), false);
  assert.equal(resolveAudioConfig({}).baseUrl, 'http://127.0.0.1:18081');
  assert.throws(
    () => resolveAudioConfig({ KILN_AUDIO_URL: 'https://cloud-tts.example.com' }),
    (error) => error instanceof AudioError && error.code === 'invalid_audio_url',
  );
});

test('audio status reports missing components honestly', () => {
  const status = audioStatus({ PATH: '' });
  assert.equal(status.available, false);
  assert.equal(status.stt.ok, false);
  assert.equal(status.tts.ok, false);
  assert.equal(status.localOnly, true);
  assert.match(status.message, /not installed/i);
  assert.match(status.message, /npm run audio:serve/);
  assert.match(status.stt.message, /KILN_WHISPER_BIN/);
  assert.match(status.tts.message, /KILN_PIPER_BIN/);
  assert.match(status.voiceProfile.note, /does not claim a uniquely trained voice/i);
});

test('audio status reports ready when binary and model files exist', async () => {
  const dir = await temp();
  try {
    for (const name of ['whisper-cli', 'ggml-small.bin', 'piper', 'en_US-voice.onnx']) {
      await writeFile(path.join(dir, name), 'stub');
    }
    const config = fakeConfig(dir);
    const status = audioStatus({
      PATH: '',
      KILN_WHISPER_BIN: config.whisperBin,
      KILN_WHISPER_MODEL: config.whisperModel,
      KILN_PIPER_BIN: config.piperBin,
      KILN_PIPER_VOICE: config.piperVoice,
    });
    assert.equal(status.available, true);
    assert.equal(status.stt.ok, true);
    assert.equal(status.tts.ok, true);
    assert.equal(status.tts.arabicReady, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('transcribeWav validates input, passes whisper.cpp flags and returns the transcript', async () => {
  const dir = await temp();
  try {
    const config = fakeConfig(dir);
    await assert.rejects(
      () => transcribeWav({ wav: Buffer.from('not a wav file at all, just text padding here.....'), config }),
      (error) => error instanceof AudioError && error.code === 'invalid_wav',
    );
    await assert.rejects(
      () => transcribeWav({ wav: wavBytes(), language: 'english', config }),
      (error) => error instanceof AudioError && error.code === 'invalid_language',
    );
    await assert.rejects(
      () => transcribeWav({ wav: wavBytes(), config: { whisperBin: 'whisper-cli', whisperModel: '' } }),
      (error) => error instanceof AudioError && error.code === 'audio_not_installed',
    );
    let seen = null;
    const run = async (bin, args) => {
      const inputPath = args[args.indexOf('-f') + 1];
      const outBase = args[args.indexOf('-of') + 1];
      seen = { bin, args, inputExists: existsSync(inputPath), input: await readFile(inputPath) };
      await writeFile(`${outBase}.txt`, '  مرحبا، أنا Kiln.  \n');
      return { code: 0, stdout: '', stderr: '' };
    };
    const result = await transcribeWav({ wav: wavBytes(), language: 'ar', config, run });
    assert.equal(result.text, 'مرحبا، أنا Kiln.');
    assert.equal(result.language, 'ar');
    assert.equal(seen.bin, config.whisperBin);
    assert.equal(seen.inputExists, true);
    assert.equal(seen.input.subarray(0, 4).toString('ascii'), 'RIFF');
    assert.deepEqual(seen.args.slice(0, 2), ['-m', config.whisperModel]);
    assert.equal(seen.args[seen.args.indexOf('-l') + 1], 'ar');
    assert.ok(seen.args.includes('-nt'));
    assert.ok(seen.args.includes('-otxt'));

    const failing = async () => ({ code: 2, stdout: '', stderr: 'model failed to load' });
    await assert.rejects(
      () => transcribeWav({ wav: wavBytes(), config, run: failing }),
      (error) => error instanceof AudioError && error.code === 'audio_failed' && /model failed/.test(error.message),
    );
    const missing = async () => {
      const error = new Error('spawn whisper-cli ENOENT');
      error.code = 'ENOENT';
      throw error;
    };
    await assert.rejects(
      () => transcribeWav({ wav: wavBytes(), config, run: missing }),
      (error) => error instanceof AudioError && error.code === 'audio_not_installed',
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('synthesizeSpeech validates text, uses Piper and returns WAV bytes', async () => {
  const dir = await temp();
  try {
    const config = fakeConfig(dir);
    await assert.rejects(
      () => synthesizeSpeech({ text: '   ', config }),
      (error) => error instanceof AudioError && error.code === 'invalid_text',
    );
    await assert.rejects(
      () => synthesizeSpeech({ text: 'a'.repeat(2001), config }),
      (error) => error instanceof AudioError && error.code === 'invalid_text',
    );
    await assert.rejects(
      () => synthesizeSpeech({ text: 'مرحبا', language: 'ar', config }),
      (error) => error instanceof AudioError && error.code === 'audio_not_installed' && /Arabic/i.test(error.message),
    );
    let seen = null;
    const run = async (bin, args, options) => {
      const outPath = args[args.indexOf('--output_file') + 1];
      seen = { bin, args, input: options.input };
      await writeFile(outPath, wavBytes());
      return { code: 0, stdout: '', stderr: '' };
    };
    const result = await synthesizeSpeech({ text: 'Hello from Kiln', language: 'en', config, run });
    assert.equal(result.contentType, 'audio/wav');
    assert.equal(result.voice, config.piperVoice);
    assert.equal(result.audio.subarray(0, 4).toString('ascii'), 'RIFF');
    assert.equal(seen.bin, config.piperBin);
    assert.equal(seen.input, 'Hello from Kiln');
    assert.equal(seen.args[seen.args.indexOf('--model') + 1], config.piperVoice);

    const arabicConfig = { ...config, piperVoiceAr: path.join(dir, 'ar_voice.onnx') };
    const arabic = await synthesizeSpeech({ text: 'مرحبا', language: 'ar', config: arabicConfig, run });
    assert.equal(arabic.voice, arabicConfig.piperVoiceAr);
    assert.equal(arabic.language, 'ar');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('audio HTTP handler serves health, requires token when set and validates speak input', async () => {
  const dir = await temp();
  const env = {
    KILN_AUDIO_TOKEN: 'local-secret',
    KILN_PIPER_BIN: fakeConfig(dir).piperBin,
  };
  const server = http.createServer(createAudioHandler({ env }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  const realFetch = globalThis.fetch;
  try {
    let response = await fetch(`${base}/health`);
    assert.equal(response.status, 401);
    response = await fetch(`${base}/health`, { headers: { 'x-kiln-audio-token': 'local-secret' } });
    assert.equal(response.status, 200);
    const health = await response.json();
    assert.equal(health.available, false);
    assert.equal(health.localOnly, true);

    response = await fetch(`${base}/speak`, {
      method: 'POST',
      headers: { 'x-kiln-audio-token': 'local-secret', 'content-type': 'application/json' },
      body: JSON.stringify({ text: '' }),
    });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, 'invalid_text');

    response = await fetch(`${base}/speak`, {
      method: 'POST',
      headers: { 'x-kiln-audio-token': 'local-secret', 'content-type': 'text/plain' },
      body: 'hello',
    });
    assert.equal(response.status, 415);

    response = await fetch(`${base}/nope`, { headers: { 'x-kiln-audio-token': 'local-secret' } });
    assert.equal(response.status, 404);
  } finally {
    globalThis.fetch = realFetch;
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

test('worker audio routes require sign-in and loopback proxy, and fail honestly without the service', async () => {
  const realFetch = globalThis.fetch;
  try {
    let response = await worker.fetch(new Request('https://kiln.test/api/audio/status'), AUTH_ENV);
    assert.equal(response.status, 401);

    const cookie = sessionCookie({ sub: 'audio-user-1', email: 'audio1@example.com' });
    const signed = (url, init = {}) =>
      withSession(new Request(url, init), cookie);

    globalThis.fetch = async () => {
      throw new TypeError('fetch failed');
    };
    response = await worker.fetch(signed('https://kiln.test/api/audio/status'), AUTH_ENV);
    assert.equal(response.status, 200);
    let body = await response.json();
    assert.equal(body.available, false);
    assert.equal(body.error, 'audio_unreachable');
    assert.match(body.message, /npm run audio:serve/);

    response = await worker.fetch(
      signed('https://kiln.test/api/audio/speak', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: 'Hi', language: 'en' }),
      }),
      AUTH_ENV,
    );
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error, 'audio_unreachable');

    const remoteEnv = { ...AUTH_ENV, KILN_AUDIO_URL: 'https://remote-tts.example.com' };
    const calls = [];
    globalThis.fetch = async (url, init) => {
      calls.push(String(url));
      return new Response('unexpected', { status: 500 });
    };
    response = await worker.fetch(withSession(new Request('https://kiln.test/api/audio/status'), cookie), remoteEnv);
    body = await response.json();
    assert.equal(body.error, 'invalid_audio_url');
    assert.equal(calls.length, 0, 'a remote audio URL must never be called');
    response = await worker.fetch(
      withSession(
        new Request('https://kiln.test/api/audio/speak', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ text: 'Hi' }),
        }),
        cookie,
      ),
      remoteEnv,
    );
    assert.equal(response.status, 503);
    assert.equal(calls.length, 0);

    const cookie2 = sessionCookie({ sub: 'audio-user-2', email: 'audio2@example.com' });
    const forwarded = [];
    globalThis.fetch = async (url, init = {}) => {
      forwarded.push({ url: String(url), init });
      if (String(url).endsWith('/health')) {
        return new Response(
          JSON.stringify({
            available: true,
            localOnly: true,
            stt: { ok: true },
            tts: { ok: true },
            message: 'Local speech service is ready.',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (String(url).endsWith('/transcribe')) {
        return new Response(JSON.stringify({ text: 'hello kiln', language: 'ar' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (String(url).endsWith('/speak')) {
        return new Response(wavBytes(), {
          status: 200,
          headers: { 'content-type': 'audio/wav', 'x-kiln-voice': 'en_US-voice' },
        });
      }
      throw new Error(`unexpected ${url}`);
    };
    const env = { ...AUTH_ENV, KILN_AUDIO_URL: 'http://127.0.0.1:18081', KILN_AUDIO_TOKEN: 'svc-token' };
    const auth = (url, init = {}) => withSession(new Request(url, init), cookie2);

    response = await worker.fetch(auth('https://kiln.test/api/audio/status'), env);
    body = await response.json();
    assert.equal(body.available, true);
    assert.equal(forwarded[0].url, 'http://127.0.0.1:18081/health');
    assert.equal(forwarded[0].init.headers['x-kiln-audio-token'], 'svc-token');

    response = await worker.fetch(
      auth('https://kiln.test/api/audio/transcribe', {
        method: 'POST',
        headers: { 'content-type': 'audio/wav', 'x-kiln-language': 'ar' },
        body: wavBytes(),
      }),
      env,
    );
    assert.equal(response.status, 200);
    body = await response.json();
    assert.equal(body.text, 'hello kiln');
    const transcribeCall = forwarded.find((entry) => entry.url.endsWith('/transcribe'));
    assert.equal(transcribeCall.init.headers['content-type'], 'audio/wav');
    assert.equal(transcribeCall.init.headers['x-kiln-language'], 'ar');
    assert.equal(Buffer.from(transcribeCall.init.body).subarray(0, 4).toString('ascii'), 'RIFF');

    response = await worker.fetch(
      auth('https://kiln.test/api/audio/speak', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: 'Hello', language: 'ar' }),
      }),
      env,
    );
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /audio\/wav/);
    assert.equal(response.headers.get('x-kiln-voice'), 'en_US-voice');
    const speakCall = forwarded.find((entry) => entry.url.endsWith('/speak'));
    assert.deepEqual(JSON.parse(speakCall.init.body), { text: 'Hello', language: 'ar' });

    const crossOrigin = await worker.fetch(
      new Request('https://kiln.test/api/audio/speak', {
        method: 'POST',
        headers: { origin: 'https://evil.example', 'content-type': 'application/json' },
        body: JSON.stringify({ text: 'Hello' }),
      }),
      env,
    );
    assert.equal(crossOrigin.status, 403);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('worker enforces the audio request limits before proxying', async () => {
  const realFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return new Response('{}', { status: 200 });
  };
  try {
    const cookie = sessionCookie({ sub: 'audio-user-3', email: 'audio3@example.com' });
    const env = { ...AUTH_ENV, KILN_AUDIO_URL: 'http://127.0.0.1:18081' };
    const auth = (url, init = {}) => withSession(new Request(url, init), cookie);
    let response = await worker.fetch(
      auth('https://kiln.test/api/audio/speak', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: 'x'.repeat(2001) }),
      }),
      env,
    );
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, 'invalid_text');
    assert.equal(calls.length, 0);

    response = await worker.fetch(
      auth('https://kiln.test/api/audio/transcribe', {
        method: 'POST',
        headers: { 'content-type': 'audio/wav' },
        body: '',
      }),
      env,
    );
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, 'invalid_wav');
    assert.equal(calls.length, 0);

    response = await worker.fetch(
      auth('https://kiln.test/api/audio/transcribe', {
        method: 'POST',
        headers: { 'content-type': 'audio/wav', 'content-length': String(25 * 1024 * 1024) },
        body: wavBytes(),
      }),
      env,
    );
    assert.equal(response.status, 413);
    assert.equal(calls.length, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});
