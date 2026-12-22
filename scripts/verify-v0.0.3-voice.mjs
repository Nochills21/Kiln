#!/usr/bin/env node
/**
 * v0.0.3 local voice verification using real Piper and whisper.cpp.
 *
 * Service phase (requires `npm run audio:serve` with the KILN_* audio env):
 *   - GET /health reports whisper.cpp and Piper ready
 *   - Piper speaks English -> whisper.cpp transcribes English
 *   - Piper speaks Arabic -> whisper.cpp transcribes Arabic
 *   - measures latency and WAV size for each step
 *
 * Browser phase (requires `npm run dev` on 8788 and the audio service):
 *   - audio status reaches the studio controls
 *   - Mic records through a virtual microphone (Chromium fake media device
 *     playing the generated TTS WAV), stops, transcribes and fills #input
 *   - Listen / Pause voice / Stop voice controls play and cancel real audio
 *     on a deterministic builder reply
 *
 * Results go to docs/evidence/v0.0.3/voice-report.json; WAV files and
 * screenshots stay in docs/evidence/v0.0.3/.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const AUDIO = process.env.KILN_AUDIO_URL || 'http://127.0.0.1:18081';
const APP = process.env.KILN_APP_URL || 'http://127.0.0.1:8788';
const EVIDENCE = path.resolve(ROOT, process.env.KILN_EVIDENCE_DIR || 'docs/evidence/v0.0.3');

const report = {
  schema: 'kiln.v0.0.3-voice-report.v1',
  startedAt: new Date().toISOString(),
  audioUrl: AUDIO,
  appUrl: APP,
  checks: [],
  results: {},
  screenshots: [],
  notes: [],
};

function check(name, ok, detail = '') {
  report.checks.push({ name, ok: Boolean(ok), detail: String(detail).slice(0, 2000) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${String(detail).slice(0, 180)}` : ''}`);
}

async function readWavInfo(bytes) {
  if (bytes.length < 44 || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('not a RIFF/WAVE file');
  }
  const channels = bytes.readUInt16LE(22);
  const sampleRate = bytes.readUInt32LE(24);
  const bits = bytes.readUInt16LE(34);
  // Find the data chunk (Piper may add chunks before data).
  let offset = 12;
  let dataSize = 0;
  while (offset + 8 <= bytes.length) {
    const id = bytes.toString('ascii', offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);
    if (id === 'data') { dataSize = size; break; }
    offset += 8 + size + (size % 2);
  }
  const durationSeconds = dataSize ? dataSize / (channels * (bits / 8) * sampleRate) : 0;
  return { bytes: bytes.length, channels, sampleRate, bits, durationSeconds: Number(durationSeconds.toFixed(2)) };
}

async function speak(text, language) {
  const started = Date.now();
  const response = await fetch(`${AUDIO}/speak`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text, language }),
  });
  const ms = Date.now() - started;
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(`speak ${language} failed: HTTP ${response.status} ${body.slice(0, 200)}`);
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  return { bytes, ms, voice: response.headers.get('x-kiln-voice') || '' };
}

async function transcribe(wavBytes, language) {
  const started = Date.now();
  const response = await fetch(`${AUDIO}/transcribe`, {
    method: 'POST',
    headers: { 'content-type': 'audio/wav', 'x-kiln-language': language },
    body: wavBytes,
  });
  const ms = Date.now() - started;
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`transcribe ${language} failed: HTTP ${response.status} ${JSON.stringify(body).slice(0, 200)}`);
  return { text: String(body.text || ''), ms };
}

function normalizeWords(text) {
  return String(text || '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
}

function wordOverlap(expected, actual) {
  const want = new Set(normalizeWords(expected).split(' ').filter((w) => w.length > 2));
  const got = new Set(normalizeWords(actual).split(' ').filter((w) => w.length > 2));
  const hits = [...want].filter((w) => got.has(w));
  return { hits, ratio: want.size ? Number((hits.length / want.size).toFixed(2)) : 0 };
}

async function servicePhase() {
  const health = await fetch(`${AUDIO}/health`).then((r) => r.json());
  report.results.health = health;
  check('audio service health reports whisper.cpp ready', health?.stt?.ok === true, health?.stt?.message);
  check('audio service health reports Piper ready', health?.tts?.ok === true, health?.tts?.message);
  check('audio service health reports the Arabic voice ready', health?.tts?.arabicReady === true, String(health?.tts?.arabicVoice));

  const enText = 'Hello Kiln, this is a local voice test on the computer.';
  const enSpeech = await speak(enText, 'en');
  const enInfo = await readWavInfo(enSpeech.bytes);
  await fsp.writeFile(path.join(EVIDENCE, 'voice-en.wav'), enSpeech.bytes);
  report.results.ttsEnglish = { text: enText, ms: enSpeech.ms, voice: enSpeech.voice, wav: enInfo };
  check('Piper generates an English WAV with audio', enInfo.durationSeconds > 0.5, JSON.stringify(enInfo));
  const enTranscript = await transcribe(enSpeech.bytes, 'en');
  const enOverlap = wordOverlap(enText, enTranscript.text);
  report.results.sttEnglish = { ...enTranscript, overlap: enOverlap };
  check('whisper.cpp transcribes English speech to text', enTranscript.text.length > 0 && enOverlap.hits.length >= 3, `${enTranscript.ms} ms: "${enTranscript.text}"`);

  const arText = 'مرحبا، أنا كيلن. هذا اختبار صوتي محلي.';
  const arSpeech = await speak(arText, 'ar');
  const arInfo = await readWavInfo(arSpeech.bytes);
  await fsp.writeFile(path.join(EVIDENCE, 'voice-ar.wav'), arSpeech.bytes);
  report.results.ttsArabic = { text: arText, ms: arSpeech.ms, voice: arSpeech.voice, wav: arInfo };
  check('Piper generates an Arabic WAV with audio', arInfo.durationSeconds > 0.5, JSON.stringify(arInfo));
  const arTranscript = await transcribe(arSpeech.bytes, 'ar');
  const arOverlap = wordOverlap(arText, arTranscript.text);
  report.results.sttArabic = { ...arTranscript, overlap: arOverlap };
  const arabicUseful = /[\u0600-\u06FF]/.test(arTranscript.text) && (arOverlap.hits.length >= 1 || arTranscript.text.split(/\s+/).length >= 2);
  check('whisper.cpp transcribes Arabic speech to Arabic text', arabicUseful, `${arTranscript.ms} ms: "${arTranscript.text}"`);
  report.notes.push('Default voices are unmodified licensed Piper voices (en_US-amy-medium, ar_JO-kareem-medium). They are not cloned or trained for Kiln.');
  report.notes.push('Arabic speech recognition quality is lower than English for a small multilingual model; the raw transcript comes from whisper.cpp.');
}

const LAUNCH_ARGS = [
  '--disable-dev-shm-usage',
  '--no-first-run',
  '--disable-background-networking',
  '--disable-site-isolation-trials',
  '--use-fake-ui-for-media-stream',
  '--use-fake-device-for-media-stream',
  '--autoplay-policy=no-user-gesture-required',
];

async function launchBrowser(fakeMicFile) {
  const args = [...LAUNCH_ARGS, `--use-file-for-fake-audio-capture=${fakeMicFile}`];
  const attempts = [];
  for (const channel of [...new Set([process.env.KILN_BROWSER_CHANNEL, 'chrome', 'msedge'].filter(Boolean))]) {
    try {
      return await chromium.launch({ channel, headless: true, timeout: 30_000, args });
    } catch (error) {
      attempts.push(`${channel}: ${String(error?.message || error).split('\n')[0]}`);
    }
  }
  try {
    return await chromium.launch({ headless: true, timeout: 30_000, args });
  } catch (error) {
    attempts.push(`bundled: ${String(error?.message || error).split('\n')[0]}`);
    throw new Error(`No browser available. ${attempts.join(' | ')}`);
  }
}

async function browserPhase() {
  const fakeMic = path.join(EVIDENCE, 'voice-en.wav');
  const browser = await launchBrowser(fakeMic);
  const context = await browser.newContext({ viewport: { width: 1440, height: 950 }, permissions: ['microphone'] });
  const page = await context.newPage();
  const consoleErrors = [];
  page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error' && !/Failed to load resource.*(503|500)/.test(message.text())) consoleErrors.push(`console: ${message.text()}`);
  });
  async function shot(name) {
    const file = path.join(EVIDENCE, `${name}.png`);
    await page.screenshot({ path: file });
    report.screenshots.push(path.relative(ROOT, file).replace(/\\/g, '/'));
  }
  try {
    await page.goto(`${APP}/app`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await page.waitForSelector('#input', { timeout: 30_000 });
    await page.waitForFunction(() => {
      const mic = document.getElementById('micBtn');
      return mic && mic.getAttribute('aria-disabled') === 'false';
    }, null, { timeout: 30_000 });
    check('studio audio controls report the local speech service ready', true, 'micBtn aria-disabled=false');
    check('Speak replies control is enabled', await page.getAttribute('#speakBtn', 'aria-disabled') === 'false');

    // Mic: record via the virtual microphone, stop, transcribe into #input.
    await page.click('#micBtn');
    await page.waitForFunction(() => document.getElementById('micBtn')?.textContent?.trim() === 'Stop mic', null, { timeout: 10_000 });
    await page.waitForTimeout(7000);
    const recordStart = Date.now();
    await page.click('#micBtn');
    await page.waitForFunction(() => (document.getElementById('input')?.value || '').trim().length > 0, null, { timeout: 120_000, polling: 500 });
    const transcript = await page.inputValue('#input');
    report.results.browserMic = { transcript, msAfterStop: Date.now() - recordStart };
    check('browser mic record -> local transcription fills the editable input', transcript.trim().length > 0, `"${transcript.trim().slice(0, 200)}"`);
    await shot('11-voice-transcript');
    await page.fill('#input', '');

    // Listen / pause / stop on a deterministic builder reply (no model wait).
    await page.fill('#input', 'Build a landing page for a bakery called Crumb and Crust.');
    await page.press('#input', 'Enter');
    await page.waitForSelector('.page-preview iframe', { timeout: 30_000 });
    await page.waitForSelector('.msg-assistant [data-speak]', { timeout: 30_000 });
    check('assistant reply shows an enabled Listen button', await page.getAttribute('.msg-assistant [data-speak]', 'aria-disabled') === 'false');
    const speakStart = Date.now();
    await page.locator('.msg-assistant [data-speak]').last().click();
    await page.waitForSelector('.msg-assistant [data-stop-speak]', { timeout: 60_000 });
    report.results.browserSpeak = { requestMs: Date.now() - speakStart };
    check('Listen generates local speech and enters playback state', true, `Stop voice visible after ${Date.now() - speakStart} ms`);
    await shot('12-voice-playback');
    await page.locator('.msg-assistant [data-speak]').last().click(); // Pause voice
    await page.waitForFunction(() => [...document.querySelectorAll('.msg-assistant [data-speak]')].some((el) => el.textContent.includes('Resume voice')), null, { timeout: 15_000 });
    check('Pause voice pauses playback without dropping the reply', true);
    await page.locator('.msg-assistant [data-stop-speak]').last().click();
    await page.waitForFunction(() => !document.querySelector('.msg-assistant [data-stop-speak]'), null, { timeout: 15_000 });
    check('Stop voice cancels playback and restores the Listen control', true);

    await page.click('#speakBtn');
    const speakOn = await page.textContent('#speakBtn');
    check('Speak replies toggle turns on', /Speak replies: on/.test(speakOn || ''), speakOn || '');
    await page.click('#speakBtn');

    check('no browser console errors in the voice phase', consoleErrors.length === 0, consoleErrors.join(' | '));
  } catch (error) {
    check('browser voice phase completed without an unexpected error', false, String(error?.message || error));
    try { await shot('99-voice-browser-error'); } catch { /* ignore */ }
  } finally {
    await context.close();
    await browser.close();
  }
}

async function main() {
  await fsp.mkdir(EVIDENCE, { recursive: true });
  try {
    await servicePhase();
  } catch (error) {
    check('audio service phase ran', false, String(error?.message || error));
  }
  if (process.env.KILN_SKIP_VOICE_BROWSER === '1') {
    report.notes.push('Browser voice phase skipped by KILN_SKIP_VOICE_BROWSER=1.');
  } else {
    try {
      const appUp = await fetch(`${APP}/api/status`).then((r) => r.ok).catch(() => false);
      if (!appUp) throw new Error(`dev server not reachable at ${APP}`);
      await browserPhase();
    } catch (error) {
      check('browser voice phase ran', false, String(error?.message || error));
    }
  }
  report.finishedAt = new Date().toISOString();
  report.ok = report.checks.every((entry) => entry.ok);
  await fsp.writeFile(path.join(EVIDENCE, 'voice-report.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(`\nVoice verification: ${report.checks.filter((c) => c.ok).length}/${report.checks.length} checks passed`);
  process.exit(report.ok ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
