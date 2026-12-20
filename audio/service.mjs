/**
 * Local speech service logic for Kiln.
 *
 * Wraps whisper.cpp (speech to text) and Piper (text to speech) through
 * explicit CLI invocations. Nothing here contacts a cloud service. Missing
 * components produce clear, actionable errors instead of silent fallbacks.
 */

import { spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MAX_WAV_BYTES = 20 * 1024 * 1024;
export const MAX_SPEAK_CHARS = 2000;
export const COMMAND_TIMEOUT_MS = 60_000;
export const DEFAULT_AUDIO_PORT = 18081;
export const DEFAULT_AUDIO_URL = `http://127.0.0.1:${DEFAULT_AUDIO_PORT}`;

export const INSTALL_HINT =
  'Install whisper.cpp and Piper, then set KILN_WHISPER_BIN, KILN_WHISPER_MODEL, KILN_PIPER_BIN and KILN_PIPER_VOICE. Start the service with "npm run audio:serve".';

export class AudioError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'AudioError';
    this.code = code;
    this.status = status;
  }
}

export function isLoopbackUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:') return false;
    const host = url.hostname.replace(/^\[|\]$/g, '');
    return host === '127.0.0.1' || host === 'localhost' || host === '::1';
  } catch {
    return false;
  }
}

export function resolveAudioConfig(env = process.env) {
  const configuredUrl = String(env.KILN_AUDIO_URL || DEFAULT_AUDIO_URL).trim();
  if (!isLoopbackUrl(configuredUrl)) {
    throw new AudioError(
      'invalid_audio_url',
      'KILN_AUDIO_URL must be a loopback http address such as http://127.0.0.1:18081.',
      400,
    );
  }
  return {
    baseUrl: configuredUrl.replace(/\/$/, ''),
    whisperBin: String(env.KILN_WHISPER_BIN || 'whisper-cli').trim(),
    whisperModel: String(env.KILN_WHISPER_MODEL || '').trim(),
    piperBin: String(env.KILN_PIPER_BIN || 'piper').trim(),
    piperVoice: String(env.KILN_PIPER_VOICE || '').trim(),
    piperVoiceAr: String(env.KILN_PIPER_VOICE_AR || '').trim(),
    token: String(env.KILN_AUDIO_TOKEN || '').trim(),
  };
}

function isFile(value) {
  try {
    return Boolean(value) && statSync(value).isFile();
  } catch {
    return false;
  }
}

/** Find an executable by path or on PATH without spawning a shell. */
export function findExecutable(name, env = process.env) {
  if (!name) return null;
  if (path.isAbsolute(name) || name.includes('/') || name.includes('\\')) {
    return isFile(name) ? name : null;
  }
  const dirs = String(env.PATH || env.Path || '')
    .split(path.delimiter)
    .filter(Boolean);
  const suffixes = process.platform === 'win32' ? ['', '.exe', '.cmd', '.bat'] : [''];
  for (const dir of dirs) {
    for (const suffix of suffixes) {
      const candidate = path.join(dir, `${name}${suffix}`);
      if (isFile(candidate)) return candidate;
    }
  }
  return null;
}

export function audioStatus(env = process.env) {
  const config = resolveAudioConfig(env);
  const whisperFound = findExecutable(config.whisperBin, env);
  const whisperModelOk = isFile(config.whisperModel);
  const piperFound = findExecutable(config.piperBin, env);
  const voiceOk = isFile(config.piperVoice);
  const voiceArOk = isFile(config.piperVoiceAr);

  const stt = {
    ok: Boolean(whisperFound && whisperModelOk),
    engine: 'whisper.cpp',
    binary: config.whisperBin,
    model: config.whisperModel || null,
    message: !whisperFound
      ? `whisper.cpp binary "${config.whisperBin}" was not found. Set KILN_WHISPER_BIN.`
      : !whisperModelOk
        ? `whisper.cpp model is not set or missing. Set KILN_WHISPER_MODEL to a ggml model file.`
        : 'Speech recognition is ready.',
  };
  const tts = {
    ok: Boolean(piperFound && voiceOk),
    engine: 'Piper',
    binary: config.piperBin,
    voice: config.piperVoice || null,
    arabicVoice: config.piperVoiceAr || null,
    arabicReady: Boolean(piperFound && voiceArOk),
    message: !piperFound
      ? `Piper binary "${config.piperBin}" was not found. Set KILN_PIPER_BIN.`
      : !voiceOk
        ? 'Piper voice is not set or missing. Set KILN_PIPER_VOICE to an .onnx voice file.'
        : 'Speech synthesis is ready.',
  };
  const available = stt.ok || tts.ok;
  return {
    available,
    stt,
    tts,
    voiceProfile: {
      id: 'kiln-default-voice-v1',
      cloned: false,
      trained: false,
      note: 'Unmodified licensed Piper voice; Kiln does not claim a uniquely trained voice.',
    },
    localOnly: true,
    message: available
      ? 'Local speech service is ready.'
      : `Speech components are not installed. ${INSTALL_HINT}`,
  };
}

/** Default command runner: spawn without a shell, bounded output, hard timeout. */
export function runCommand(file, args, { input = null, timeoutMs = COMMAND_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(file, args, { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (error) {
      reject(error);
      return;
    }
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // ignore
      }
      finish(resolve, { code: 124, stdout, stderr: `${stderr}\nTimed out after ${timeoutMs} ms.` });
    }, timeoutMs);
    child.stdout.on('data', (chunk) => {
      if (stdout.length < 65536) stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      if (stderr.length < 16384) stderr += chunk.toString();
    });
    child.on('error', (error) => finish(reject, error));
    child.on('close', (code) => finish(resolve, { code: code ?? 1, stdout, stderr }));
    if (input !== null) child.stdin.end(input);
    else child.stdin.end();
  });
}

function assertWav(wav) {
  if (!Buffer.isBuffer(wav) && !(wav instanceof Uint8Array)) {
    throw new AudioError('invalid_wav', 'Audio upload must be WAV bytes.', 400);
  }
  const buffer = Buffer.from(wav);
  if (buffer.byteLength > MAX_WAV_BYTES) {
    throw new AudioError('too_large', 'Audio upload is larger than 20 MB.', 413);
  }
  if (
    buffer.byteLength < 45 ||
    buffer.toString('ascii', 0, 4) !== 'RIFF' ||
    buffer.toString('ascii', 8, 12) !== 'WAVE'
  ) {
    throw new AudioError('invalid_wav', 'Audio upload must be a RIFF/WAVE file.', 400);
  }
  return buffer;
}

function tail(text, size = 240) {
  const clean = String(text || '').trim().replace(/\s+/g, ' ');
  return clean.length > size ? clean.slice(-size) : clean;
}

async function runTool(run, file, args, options, label) {
  try {
    return await run(file, args, options);
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new AudioError('audio_not_installed', `${label} binary was not found. ${INSTALL_HINT}`, 503);
    }
    throw new AudioError('audio_failed', `${label} could not start: ${error?.message || 'unknown error'}`, 503);
  }
}

export async function transcribeWav({ wav, language = 'auto', config, run = runCommand }) {
  const buffer = assertWav(wav);
  const lang = language === 'auto' || /^[a-z]{2}$/.test(String(language)) ? language : null;
  if (!lang) throw new AudioError('invalid_language', 'Language must be "auto" or a two-letter code.', 400);
  if (!config?.whisperBin || !config?.whisperModel) {
    throw new AudioError('audio_not_installed', `whisper.cpp is not configured. ${INSTALL_HINT}`, 503);
  }
  const dir = await mkdtemp(path.join(tmpdir(), 'kiln-audio-'));
  try {
    const wavPath = path.join(dir, 'input.wav');
    const outBase = path.join(dir, 'transcript');
    await writeFile(wavPath, buffer);
    const result = await runTool(
      run,
      config.whisperBin,
      ['-m', config.whisperModel, '-f', wavPath, '-l', lang, '-nt', '-otxt', '-of', outBase],
      { timeoutMs: COMMAND_TIMEOUT_MS },
      'whisper.cpp',
    );
    if (result.code === 124) {
      throw new AudioError('audio_timeout', 'Speech recognition timed out. Try a shorter recording.', 504);
    }
    if (result.code !== 0) {
      const detail = tail(result.stderr);
      throw new AudioError(
        'audio_failed',
        `Speech recognition failed${detail ? `: ${detail}` : '.'}`,
        502,
      );
    }
    let text = '';
    try {
      text = (await readFile(`${outBase}.txt`, 'utf8')).trim();
    } catch {
      text = String(result.stdout || '').trim();
    }
    return { text, language: lang };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function synthesizeSpeech({ text, language = 'en', config, run = runCommand }) {
  const clean = String(text ?? '').trim();
  if (!clean) throw new AudioError('invalid_text', 'Text to speak is empty.', 400);
  if (clean.length > MAX_SPEAK_CHARS) {
    throw new AudioError('invalid_text', `Text to speak is limited to ${MAX_SPEAK_CHARS} characters.`, 400);
  }
  const lang = /^[a-z]{2}$/.test(String(language)) ? language : 'en';
  if (!config?.piperBin) {
    throw new AudioError('audio_not_installed', `Piper is not configured. ${INSTALL_HINT}`, 503);
  }
  const voice = lang === 'ar' ? config?.piperVoiceAr : config?.piperVoice;
  if (!voice) {
    if (lang === 'ar') {
      throw new AudioError(
        'audio_not_installed',
        'No Arabic voice is configured. Set KILN_PIPER_VOICE_AR to a licensed Arabic Piper voice; text-only replies stay available.',
        503,
      );
    }
    throw new AudioError('audio_not_installed', `Piper is not configured. ${INSTALL_HINT}`, 503);
  }
  const dir = await mkdtemp(path.join(tmpdir(), 'kiln-voice-'));
  try {
    const outPath = path.join(dir, 'reply.wav');
    const result = await runTool(
      run,
      config.piperBin,
      ['--model', voice, '--output_file', outPath],
      { input: clean, timeoutMs: COMMAND_TIMEOUT_MS },
      'Piper',
    );
    if (result.code === 124) {
      throw new AudioError('audio_timeout', 'Speech synthesis timed out.', 504);
    }
    if (result.code !== 0) {
      const detail = tail(result.stderr);
      throw new AudioError('audio_failed', `Speech synthesis failed${detail ? `: ${detail}` : '.'}`, 502);
    }
    const audio = await readFile(outPath);
    return { audio, contentType: 'audio/wav', voice, language: lang };
  } catch (error) {
    if (error instanceof AudioError) throw error;
    throw new AudioError('audio_failed', `Speech synthesis failed: ${error?.message || 'unknown error'}`, 502);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

export function audioServiceInfo() {
  return {
    name: 'kiln-audio',
    entry: fileURLToPath(import.meta.url),
    localOnly: true,
  };
}
