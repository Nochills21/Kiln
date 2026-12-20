import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import { loadManifest } from '../scripts/model-manager.mjs';

const hasPython = spawnSync('python', ['--version'], { encoding: 'utf8' }).status === 0;

test('dataset registry is licence-clean and excludes the legacy corpus', () => {
  const registry = JSON.parse(fs.readFileSync('training/adapt/manifests/datasets.json', 'utf8'));
  assert.equal(registry.schema, 'kiln.dataset-registry.v1');
  const allowed = new Set(registry.allowed_licences);
  assert.ok(allowed.has('Apache-2.0'));
  assert.ok(!allowed.has('Llama-3.1-Community'));
  for (const source of registry.sources) {
    assert.ok(source.id && source.domain && source.licence, `source ${source.id} missing fields`);
    assert.ok(allowed.has(source.licence), `source ${source.id} licence not allowed: ${source.licence}`);
    assert.ok(registry.domains.includes(source.domain), `source ${source.id} domain not allowed`);
    const approved = source.status === 'approved';
    if (approved) {
      assert.equal(source.provenance, 'human_authored', `only reviewed in-repo authored sources may be approved: ${source.id}`);
      assert.ok(source.revision && source.revision !== 'unpinned', `approved source ${source.id} needs a pinned revision`);
    } else {
      assert.equal(source.status, 'candidate', `source ${source.id} has an unknown status`);
    }
  }
  assert.ok(registry.excluded.some((entry) => entry.id === 'kiln-legacy-retrieval-corpus'));
});

test('training config pins the same base checkpoint as model/manifest.json', () => {
  const manifest = loadManifest();
  const config = JSON.parse(fs.readFileSync('training/adapt/configs/qwen3-14b-lora.json', 'utf8'));
  assert.equal(config.base.id, manifest.base.id);
  assert.equal(config.base.revision, manifest.base.revision);
  assert.equal(config.base.licence, 'Apache-2.0');
  assert.ok(config.lora.r > 0);
  assert.ok(config.training.gradient_accumulation_steps >= 1);
});

const hasTrainingDeps = hasPython && spawnSync('python', ['-c', 'import pytest, pydantic'], { encoding: 'utf8' }).status === 0;

test('adaptation pipeline tests pass (python unittest, standard library only)', { skip: !hasPython }, () => {
  const result = spawnSync('python', ['-m', 'unittest', 'training.adapt.tests.test_adapt'], {
    encoding: 'utf8',
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  });
  assert.equal(result.status, 0, `unittest failed:\n${result.stdout}\n${result.stderr}`);
  assert.match(result.stderr, /OK/);
});

test('salvaged guards tests pass when pytest and pydantic are installed', { skip: !hasTrainingDeps }, () => {
  const result = spawnSync('python', ['-m', 'unittest', 'discover', '-s', 'training/adapt/tests', '-t', '.'], {
    encoding: 'utf8',
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  });
  assert.equal(result.status, 0, `unittest discover failed:\n${result.stdout}\n${result.stderr}`);
  assert.match(result.stderr, /OK/);
});

test('SFT trainer dry-run prints the pinned plan without downloading weights', { skip: !hasPython }, () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kiln-sft-'));
  const data = path.join(tmp, 'sft.jsonl');
  fs.writeFileSync(data, JSON.stringify({ id: '1', messages: [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'hello' }], train_on: ['assistant'] }) + '\n');
  try {
    const result = spawnSync('python', ['-m', 'training.adapt.train_sft', '--data', data, '--output', path.join(tmp, 'out'), '--dry-run'], {
      encoding: 'utf8',
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    });
    assert.equal(result.status, 0, result.stderr);
    const plan = JSON.parse(result.stdout);
    assert.equal(plan.method, 'qlora');
    assert.equal(plan.assistant_only_loss, true);
    assert.equal(plan.safe_loading.use_safetensors, true);
    assert.equal(plan.revision.length, 40);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
