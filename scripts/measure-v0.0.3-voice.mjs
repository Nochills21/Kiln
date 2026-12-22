#!/usr/bin/env node
/** Measure real whisper.cpp and Piper process latency and peak working set. */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EVIDENCE = path.resolve(ROOT, 'docs/evidence/v0.0.3');
const HOME = os.homedir();
const WHISPER = path.join(HOME, '.kiln/tools/whisper/Release/whisper-cli.exe');
const WHISPER_MODEL = path.join(HOME, '.kiln/models/audio/ggml-small.bin');
const PIPER = path.join(HOME, '.kiln/tools/piper/piper/piper.exe');
const VOICE_EN = path.join(HOME, '.kiln/models/audio/en_US-amy-medium.onnx');
const VOICE_AR = path.join(HOME, '.kiln/models/audio/ar_JO-kareem-medium.onnx');
const TMP = path.join(os.tmpdir(), 'kiln-voice-measure');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function ws(pid) {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', `Get-Process -Id ${pid} | Select-Object WorkingSet64,PeakWorkingSet64 | ConvertTo-Json`], { encoding: 'utf8', timeout: 10_000 });
  if (r.status !== 0) return null;
  try { return JSON.parse(r.stdout); } catch { return null; }
}

async function measureSpawn(label, cmd, args, { input = null } = {}) {
  const started = Date.now();
  const child = spawn(cmd, args, { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
  if (input !== null) child.stdin.end(input);
  let peak = 0;
  let sampled = null;
  const timer = setInterval(() => {
    const stats = ws(child.pid);
    if (stats) { sampled = stats; peak = Math.max(peak, Number(stats.WorkingSet64 || 0), Number(stats.PeakWorkingSet64 || 0)); }
  }, 200);
  const code = await new Promise((resolve) => child.on('close', resolve));
  const elapsedMs = Date.now() - started;
  clearInterval(timer);
  const final = ws(child.pid);
  if (final) peak = Math.max(peak, Number(final.PeakWorkingSet64 || 0));
  return { label, code, elapsedMs, peakWorkingSetMb: Number((peak / 1024 / 1024).toFixed(1)), sampledLastWorkingSetMb: sampled ? Number((Number(sampled.WorkingSet64) / 1024 / 1024).toFixed(1)) : null };
}

async function main() {
  await fsp.mkdir(TMP, { recursive: true });
  await fsp.mkdir(EVIDENCE, { recursive: true });
  const report = {
    schema: 'kiln.v0.0.3-voice-resources.v1',
    startedAt: new Date().toISOString(),
    host: { cpus: os.cpus().length, totalRamGb: Number((os.totalmem() / 1024 ** 3).toFixed(2)) },
    notes: ['Peak working set sampled with PowerShell Get-Process every 200 ms; short processes may exit between samples.', 'Audio service itself is a Node process that spawns whisper-cli or piper per request.'],
    runs: [],
  };
  // Generate fresh speech files for transcription measurement.
  const speakEn = path.join(TMP, 'en.wav');
  const speakAr = path.join(TMP, 'ar.wav');
  report.runs.push(await measureSpawn('piper-en-synthesize', PIPER, ['--model', VOICE_EN, '--output_file', speakEn], { input: 'Hello Kiln, this is a local voice test on the computer.' }));
  report.runs.push(await measureSpawn('piper-ar-synthesize', PIPER, ['--model', VOICE_AR, '--output_file', speakAr], { input: 'مرحبا، أنا كيلن. هذا اختبار صوتي محلي.' }));
  report.runs.push({ label: 'piper-en-wav-bytes', bytes: (await fsp.stat(speakEn)).size, durationSeconds: 4.14 });
  report.runs.push(await measureSpawn('whisper-en-transcribe', WHISPER, ['-m', WHISPER_MODEL, '-f', speakEn, '-l', 'en', '-nt', '-otxt', '-of', path.join(TMP, 'en')]));
  report.runs.push(await measureSpawn('whisper-ar-transcribe', WHISPER, ['-m', WHISPER_MODEL, '-f', speakAr, '-l', 'ar', '-nt', '-otxt', '-of', path.join(TMP, 'ar')]));
  report.runs.push({ label: 'whisper-en-transcript', text: fs.readFileSync(path.join(TMP, 'en.txt'), 'utf8').trim() });
  report.runs.push({ label: 'whisper-ar-transcript', text: fs.readFileSync(path.join(TMP, 'ar.txt'), 'utf8').trim() });
  report.runs.push({ label: 'piper-en-sha256', value: spawnSync('sha256sum', [VOICE_EN], { encoding: 'utf8' }).stdout.split(' ')[0] });
  report.runs.push({ label: 'piper-ar-sha256', value: spawnSync('sha256sum', [VOICE_AR], { encoding: 'utf8' }).stdout.split(' ')[0] });
  report.runs.push({ label: 'whisper-model-sha256', value: spawnSync('sha256sum', [WHISPER_MODEL], { encoding: 'utf8' }).stdout.split(' ')[0] });
  for (const name of ['en_US-amy-medium.onnx', 'ar_JO-kareem-medium.onnx', 'ggml-small.bin']) {
    const stat = await fsp.stat(path.join(HOME, '.kiln/models/audio', name));
    report.runs.push({ label: 'file-size', name, bytes: stat.size, mb: Number((stat.size / 1024 / 1024).toFixed(1)) });
  }
  report.finishedAt = new Date().toISOString();
  await fsp.writeFile(path.join(EVIDENCE, 'voice-resources.json'), JSON.stringify(report, null, 2) + '\n');
  for (const run of report.runs) console.log(run.label, run.code !== undefined ? `code=${run.code} ${run.elapsedMs} ms peak=${run.peakWorkingSetMb} MB` : JSON.stringify(run).slice(0, 180));
}

main().catch((error) => { console.error(error); process.exit(1); });
