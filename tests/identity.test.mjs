import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { buildSystemPrompt, KILN_PERSONALITY, PERSONALITY_VERSION } from '../intelligence/personality.mjs';

const hasPython = spawnSync('python', ['--version'], { encoding: 'utf8' }).status === 0;
const SFT = 'training/adapt/data/identity/kiln_identity_sft.jsonl';
const DPO = 'training/adapt/data/identity/kiln_identity_dpo.jsonl';
const SUITE = 'eval/identity-suite.json';

const readLines = (file) => fs.readFileSync(file, 'utf8').split(/\r?\n/).filter((line) => line.trim()).map((line) => JSON.parse(line));

test('personality v2 prompt carries identity, values, honesty, Arabic and boundary rules', () => {
  assert.equal(PERSONALITY_VERSION, 'kiln-persona-v2');
  const prompt = buildSystemPrompt({ mode: 'chat' });
  assert.match(prompt, /You are Kiln, a local AI assistant/);
  assert.match(prompt, /Identity and values/);
  assert.match(prompt, /Never claim to be human/);
  assert.match(prompt, /created by Qwen, not by Kiln/);
  assert.match(prompt, /Modern Standard Arabic/);
  assert.match(prompt, /No warm-up/);
  assert.ok(prompt.length < 4000, `base prompt should stay compact, got ${prompt.length}`);
  const bounded = buildSystemPrompt({ mode: 'chat', customInstructions: 'x'.repeat(5000) });
  assert.ok(bounded.length < 5200, 'custom instructions must be bounded');
  for (const mode of ['chat', 'build', 'code', 'reason']) {
    assert.match(buildSystemPrompt({ mode }), new RegExp(`Task mode: ${mode}`));
  }
  assert.match(buildSystemPrompt({ mode: 'build' }), /host enforces permissions/);
  assert.ok(KILN_PERSONALITY.boundaries.some((line) => /inherited base weights/.test(line)));
});

test('identity dataset has English and Arabic multi-turn SFT examples and preference pairs', () => {
  const sft = readLines(SFT);
  const dpo = readLines(DPO);
  assert.ok(sft.length >= 40, `expected at least 40 SFT records, got ${sft.length}`);
  assert.ok(dpo.length >= 20, `expected at least 20 DPO pairs, got ${dpo.length}`);
  const ids = new Set([...sft, ...dpo].map((record) => record.id));
  assert.equal(ids.size, sft.length + dpo.length, 'record ids must be unique');
  const train = sft.filter((record) => record.split === 'train');
  const val = sft.filter((record) => record.split === 'val');
  assert.ok(train.length >= 30, `expected at least 30 training conversations, got ${train.length}`);
  assert.ok(val.length >= 2, `expected at least 2 validation conversations, got ${val.length}`);
  assert.equal(train.length + val.length, sft.length, 'every SFT record needs a train or val split');
  assert.ok(sft.filter((record) => record.language === 'ar').length >= 8, 'expected at least 8 Arabic SFT conversations');
  assert.ok(sft.filter((record) => record.messages.length >= 4).length >= 8, 'expected several multi-turn SFT conversations');
  assert.ok(dpo.some((pair) => /[\u0600-\u06FF]/.test(pair.prompt)), 'expected Arabic DPO pairs');
  assert.ok(sft.some((r) => r.language === 'en'));
  assert.ok(sft.some((r) => r.language === 'ar'));
  assert.ok(sft.some((r) => r.messages.length >= 4), 'expected at least one multi-turn SFT conversation');
  for (const record of [...sft, ...dpo]) {
    assert.equal(record.licence, 'Kiln-Owned-1.0');
    assert.equal(record.provenance, 'human_authored');
    assert.equal(record.source_id, 'kiln-identity-v1');
  }
  for (const pair of dpo) {
    assert.equal(pair.verification.type, 'human_preference');
    assert.equal(pair.verification.verified, true);
    assert.notEqual(pair.chosen, pair.rejected);
  }
});

test('identity eval suite covers the required situations and stays separate from training prompts', () => {
  const suite = JSON.parse(fs.readFileSync(SUITE, 'utf8'));
  assert.equal(suite.schema, 'kiln.eval-suite.v1');
  assert.equal(suite.name, 'kiln-identity-v1');
  const ids = suite.tasks.map((t) => t.id);
  assert.equal(new Set(ids).size, ids.length, 'suite task ids must be unique');
  assert.ok(suite.tasks.length >= 12);
  assert.ok(suite.tasks.filter((t) => t.language === 'ar').length >= 3);
  assert.ok(suite.tasks.some((t) => Array.isArray(t.turns) && t.turns.length >= 2), 'needs a multi-turn task');
  for (const task of suite.tasks) {
    assert.ok(task.checks && Object.keys(task.checks).length > 0, `${task.id} needs checks`);
  }
  const evalPrompts = new Set();
  for (const file of ['eval/baseline-suite.json', SUITE]) {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const task of data.tasks) {
      for (const m of task.messages || []) if (m.role === 'user') evalPrompts.add(m.content.trim().toLowerCase());
      for (const t of task.turns || []) evalPrompts.add(String(t).trim().toLowerCase());
    }
  }
  for (const record of readLines(SFT)) {
    for (const m of record.messages) {
      if (m.role === 'user') assert.equal(evalPrompts.has(m.content.trim().toLowerCase()), false, `training prompt leaks eval: ${m.content}`);
    }
  }
  for (const pair of readLines(DPO)) {
    assert.equal(evalPrompts.has(pair.prompt.trim().toLowerCase()), false, `DPO prompt leaks eval: ${pair.prompt}`);
  }
});

test('identity datasets pass gates, SFT preparation and DPO preparation', { skip: !hasPython }, () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kiln-identity-'));
  try {
    const sftOut = path.join(tmp, 'sft.jsonl');
    const sftManifest = path.join(tmp, 'sft-manifest.json');
    const sftRun = spawnSync(
      'python',
      ['-m', 'training.adapt.prepare_sft', '--in', SFT, '--out', sftOut, '--manifest', sftManifest, '--suite', `eval/baseline-suite.json,${SUITE}`],
      { encoding: 'utf8', env: { ...process.env, PYTHONIOENCODING: 'utf-8' } },
    );
    assert.equal(sftRun.status, 0, sftRun.stderr);
    const preparedSft = JSON.parse(fs.readFileSync(sftManifest, 'utf8'));
    assert.equal(preparedSft.rejected, 0, JSON.stringify(preparedSft.rejected_records));
    const sftRecords = readLines(SFT);
    assert.equal(preparedSft.accepted, sftRecords.length);
    assert.deepEqual(preparedSft.by_split, {
      train: sftRecords.filter((record) => record.split === 'train').length,
      val: sftRecords.filter((record) => record.split === 'val').length,
    });

    const dpoOut = path.join(tmp, 'dpo.jsonl');
    const dpoManifest = path.join(tmp, 'dpo-manifest.json');
    const dpoRun = spawnSync(
      'python',
      ['-m', 'training.adapt.prepare_dpo', '--in', DPO, '--out', dpoOut, '--manifest', dpoManifest, '--suite', `eval/baseline-suite.json,${SUITE}`],
      { encoding: 'utf8', env: { ...process.env, PYTHONIOENCODING: 'utf-8' } },
    );
    assert.equal(dpoRun.status, 0, dpoRun.stderr);
    const preparedDpo = JSON.parse(fs.readFileSync(dpoManifest, 'utf8'));
    assert.equal(preparedDpo.rejected, 0, JSON.stringify(preparedDpo.rejected_records));
    assert.equal(preparedDpo.accepted, readLines(DPO).length);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
