#!/usr/bin/env node
/**
 * Reset invariant checks for Kiln v0.0.1.
 *
 * Usage: node scripts/verify-reset.mjs <checkpoint|manifest|legacy|docs|brain>
 * Exits non-zero when a check fails and prints a decisive success token.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const PRE_RESET_TAG = 'pre-reset-v0.0.1-2026-12-20';

const legacyPaths = [
  'kiln_model', 'engine', 'experiments', 'teacher-gen', 'probe', 'android', 'desktop',
  'kiln-convio-research', 'screenshots',
  'model/corpus.json', 'model/weights.js', 'model/memory-vectors.js', 'model/aliases.json',
  'worker/engine-core.js', 'worker/runtime-engine.js', 'worker/retrieval.js', 'worker/fallback.js',
  'worker/embedding.js', 'worker/local-model.js', 'worker/personality.js', 'worker/reasoning.js',
  'worker/synthesis.js', 'public/embed-worker.js', 'public/model', 'public/vendor/transformers.min.js',
  'training/scratch', 'training/kiln_cpt', 'training/kiln_sft', 'training/kiln_code', 'training/kacf',
  'training/train', 'training/configs', 'training/scripts', 'training/export', 'training/benchmarks',
  // training/kaggle was repurposed in v0.0.4 for the Kaggle training notebook.
  'training/windows', 'training/tests',
];

const requiredDocs = [
  'README.md', 'CLAUDE.md', 'AGENTS.md',
  'docs/ARCHITECTURE.md', 'docs/MODEL_SELECTION.md', 'docs/MODEL_LICENSE_AUDIT.md',
  'docs/TRAINING_PLAN.md', 'docs/KILN_PERSONALITY.md', 'docs/PERFORMANCE.md',
  'docs/ROADMAP.md', 'docs/STATUS.md', 'docs/SECURITY_REVIEW.md', 'docs/TEST_REPORT.md',
  'docs/archive/LEGACY_RETRIEVAL.md',
];

const forbiddenDocs = [
  'KILN_MASTER_PLAN.md', 'TEST-REPORT.md', 'SECURITY-REVIEW.md',
  'LAUNCH-CHECKLIST.md', 'docs/kacf-architecture.md', 'docs/collective-intelligence.md',
  'docs/6b-low-resource-model-strategy.md',
];

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
}

function failList(label, items) {
  if (items.length) {
    console.error(`${label}: ${items.join(', ')}`);
    return false;
  }
  return true;
}

function checkCheckpoint() {
  let ok = true;
  try {
    const tagCommit = git(['rev-list', '-n', '1', PRE_RESET_TAG]);
    const mainCommit = git(['rev-parse', 'main']);
    if (tagCommit === mainCommit) {
      console.error('RESET CHECKPOINT FAIL: main still points at the pre-reset commit');
      return false;
    }
    console.log(`pre-reset tag ${PRE_RESET_TAG} -> ${tagCommit.slice(0, 12)}; main -> ${mainCommit.slice(0, 12)}`);
  } catch (error) {
    console.error(`RESET CHECKPOINT FAIL: tag ${PRE_RESET_TAG} not found (${error.message})`);
    ok = false;
  }
  if (ok) console.log('RESET CHECKPOINT OK');
  return ok;
}

async function checkManifest() {
  const { loadManifest } = await import('./model-manager.mjs');
  const manifest = loadManifest();
  const problems = [];
  if (manifest.base.id !== 'Qwen/Qwen3-14B-Base') problems.push('base is not Qwen/Qwen3-14B-Base');
  if (manifest.base.checkpointKind !== 'base') problems.push('base checkpoint is not marked as pretrained base');
  if (manifest.base.license !== 'Apache-2.0') problems.push('licence is not Apache-2.0');
  if (!/^[0-9a-f]{40}$/.test(manifest.base.revision)) problems.push('revision not pinned');
  if (!fs.existsSync(path.join(ROOT, 'model', 'LICENSE'))) problems.push('model/LICENSE missing');
  if (!fs.existsSync(path.join(ROOT, 'model', 'NOTICE'))) problems.push('model/NOTICE missing');
  if (!fs.existsSync(path.join(ROOT, 'model', 'QWEN_MODEL_CARD.md'))) problems.push('model card missing');
  if (!(manifest.inference?.gguf?.sha256 || '').match(/^[0-9a-f]{64}$/)) problems.push('GGUF hash missing');
  if (problems.length) {
    console.error(`MODEL MANIFEST FAIL: ${problems.join('; ')}`);
    return false;
  }
  console.log(`manifest: ${manifest.files.length} pinned files, revision ${manifest.base.revision.slice(0, 12)}, licence ${manifest.base.license}`);
  console.log('MODEL MANIFEST OK');
  return true;
}

function checkLegacy() {
  const present = legacyPaths.filter((entry) => fs.existsSync(path.join(ROOT, entry)));
  const ok = failList('LEGACY REMOVAL FAIL: still present', present);
  if (ok) {
    console.log(`legacy paths checked: ${legacyPaths.length}`);
    console.log('LEGACY REMOVAL OK');
  }
  return ok;
}

function checkDocs() {
  const missing = requiredDocs.filter((entry) => !fs.existsSync(path.join(ROOT, entry)));
  let ok = failList('DOCS FAIL: missing', missing);
  const obsolete = forbiddenDocs.filter((entry) => fs.existsSync(path.join(ROOT, entry)));
  if (!failList('DOCS FAIL: obsolete documents still present', obsolete)) ok = false;
  const docs = requiredDocs.map((entry) => path.join(ROOT, entry)).filter((entry) => fs.existsSync(entry));
  const empty = docs.filter((entry) => fs.readFileSync(entry, 'utf8').trim().length < 200);
  if (!failList('DOCS FAIL: too short', empty.map((entry) => path.relative(ROOT, entry)))) ok = false;
  if (!fs.existsSync(path.join(ROOT, 'model', 'README.md'))) {
    console.error('DOCS FAIL: model/README.md missing');
    ok = false;
  }
  if (ok) {
    console.log(`required docs present: ${requiredDocs.length}`);
    console.log('DOCS OK');
  }
  return ok;
}

function checkBrain() {
  const page = path.join(ROOT, 'brain', 'pages', 'base-model-qwen3-14b.md');
  if (!fs.existsSync(page)) {
    console.error('BRAIN FAIL: brain/pages/base-model-qwen3-14b.md missing');
    return false;
  }
  const text = fs.readFileSync(page, 'utf8');
  const problems = [];
  if (!text.includes('status: active')) problems.push('page not active');
  if (!text.includes('Qwen3-14B')) problems.push('no Qwen3-14B');
  if (!text.includes('Apache-2.0')) problems.push('no Apache-2.0');
  if (problems.length) {
    console.error(`BRAIN FAIL: ${problems.join('; ')}`);
    return false;
  }
  console.log('BRAIN OK');
  return true;
}

const checks = { checkpoint: checkCheckpoint, manifest: checkManifest, legacy: checkLegacy, docs: checkDocs, brain: checkBrain };
const name = process.argv[2];
if (!name || !checks[name]) {
  console.error(`Usage: node scripts/verify-reset.mjs <${Object.keys(checks).join('|')}>`);
  process.exit(2);
}
const ok = await checks[name]();
process.exit(ok ? 0 : 1);
