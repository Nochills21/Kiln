/**
 * Frozen-set verification and blind-score guards.
 *
 * A frozen set is only trustworthy if its bytes still match the hash recorded
 * before it was scored. This module is shared by the eval guard and the model
 * report card so both commands fail on the same condition and use the same
 * registry of one-shot score artifacts.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const ROOT = path.resolve(import.meta.dirname, '..');

export const FROZEN_SETS = [
  {
    id: 'blind-holdout',
    label: 'Blind holdout',
    set: 'eval/blind-holdout.json',
    manifest: 'eval/blind-holdout.freeze.json',
    score: 'eval/results/blind-once.json',
  },
  {
    id: 'blind-aliases',
    label: 'Blind aliases holdout',
    set: 'eval/blind-aliases.json',
    manifest: 'eval/blind-aliases.freeze.json',
    score: 'eval/results/alias-blind.json',
  },
  {
    id: 'blind-240',
    label: 'Blind 240 mixed holdout',
    set: 'eval/blind-240.json',
    manifest: 'eval/blind-240.freeze.json',
    score: 'eval/results/blind-240.json',
  },
];

const absolute = (file) => path.resolve(ROOT, file);
const repositoryPath = (file) => path.relative(ROOT, absolute(file)).replace(/\\/g, '/');

export function readJson(file) {
  return JSON.parse(fs.readFileSync(absolute(file), 'utf8'));
}

export function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(absolute(file))).digest('hex');
}

export function frozenForSet(setPath) {
  const resolved = absolute(setPath);
  return FROZEN_SETS.find((entry) => absolute(entry.set) === resolved) || null;
}

/**
 * Verify a frozen set against its manifest. Returns the parsed set, manifest,
 * and hash so callers can print the evidence they actually checked.
 */
export function verifyFrozenSet(entryOrPath) {
  const entry =
    typeof entryOrPath === 'string' ? frozenForSet(entryOrPath) : entryOrPath;
  if (!entry) throw new Error(`No frozen-set manifest is registered for ${entryOrPath}.`);

  const setPath = absolute(entry.set);
  const manifestPath = absolute(entry.manifest);
  if (!fs.existsSync(setPath)) throw new Error(`Missing frozen set: ${entry.set}`);
  if (!fs.existsSync(manifestPath)) throw new Error(`Missing freeze manifest: ${entry.manifest}`);

  const manifest = readJson(entry.manifest);
  const hash = sha256File(entry.set);
  if (!manifest.sha256 || manifest.sha256 !== hash) {
    throw new Error(
      `Frozen-set hash mismatch for ${entry.set}\n  expected ${manifest.sha256 || '(missing)'}\n  actual   ${hash}`,
    );
  }

  const declaredHoldout = manifest.holdout ? repositoryPath(manifest.holdout) : '';
  if (declaredHoldout !== repositoryPath(entry.set)) {
    throw new Error(
      `Freeze manifest ${entry.manifest} names ${declaredHoldout || '(no holdout)'}, expected ${repositoryPath(entry.set)}.`,
    );
  }

  const set = readJson(entry.set);
  const cases = Array.isArray(set.cases) ? set.cases : [];
  const inDomain = cases.filter((testCase) => testCase.domain === 'in').length;
  const outOfDomain = cases.filter((testCase) => testCase.domain === 'out').length;
  const declaredIn = manifest.composition?.inDomain;
  const declaredOut = manifest.composition?.outOfDomain;
  if (Number.isFinite(declaredIn) && declaredIn !== inDomain) {
    throw new Error(`${entry.set} has ${inDomain} in-domain cases, manifest declares ${declaredIn}.`);
  }
  if (Number.isFinite(declaredOut) && declaredOut !== outOfDomain) {
    throw new Error(`${entry.set} has ${outOfDomain} out-of-domain cases, manifest declares ${declaredOut}.`);
  }

  return { entry, manifest, set, hash, inDomain, outOfDomain };
}

/**
 * The blind set may be scored once, into its registered artifact. Once that
 * artifact exists, this guard refuses another score so the set cannot become a
 * tuning loop. The report card reads the artifact without calling the model.
 */
export function assertBlindScoreAvailable(entry) {
  const scorePath = absolute(entry.score);
  if (fs.existsSync(scorePath)) {
    throw new Error(
      `${entry.id} has already been scored at ${repositoryPath(entry.score)}. ` +
        'Refusing to score a frozen blind set twice. Use `npm run report:card` to read the one-shot result.',
    );
  }
}

/**
 * A saved score is only usable if it was produced from the same questions as
 * the verified frozen set. The set hash protects the questions; this protects
 * the association between a result file and those questions.
 */
export function scoreArtifactMatchesSet(report, set) {
  if (!Array.isArray(report?.cases)) throw new Error('Score artifact has no cases array.');
  const expected = new Map(set.cases.map((testCase) => [testCase.id, testCase]));
  if (report.cases.length !== expected.size) {
    throw new Error(
      `Score artifact has ${report.cases.length} cases, frozen set has ${expected.size}.`,
    );
  }
  for (const result of report.cases) {
    const testCase = expected.get(result.id);
    if (!testCase) throw new Error(`Score artifact contains unknown case ${result.id}.`);
    if (result.prompt !== testCase.prompt || result.domain !== testCase.domain) {
      throw new Error(`Score artifact case ${result.id} does not match the frozen set.`);
    }
  }
  return true;
}

/**
 * Split each domain into correct, refusal, wrong recall, and other failures.
 * "refused" counts every mode-unknown answer: in-domain that is a missed
 * answer; out-of-domain it is the correct behavior. "wrongRecall" is a
 * recalled memory that did not satisfy the case. Other modes stay separate.
 * This lets a report show an out-of-domain set's refusals even when they are
 * all correct.
 */
export function scoreBreakdown(report) {
  const summarize = (domain) => {
    const cases = (report?.cases || []).filter((testCase) => testCase.domain === domain);
    const failures = cases.filter((testCase) => !testCase.correct);
    const refused = cases.filter((testCase) => testCase.mode === 'unknown').length;
    const wrongRecall = failures.filter((testCase) => testCase.mode === 'recalled').length;
    const other = failures.filter(
      (testCase) => testCase.mode !== 'unknown' && testCase.mode !== 'recalled',
    ).length;
    return {
      total: cases.length,
      correct: cases.length - failures.length,
      refused,
      wrongRecall,
      other,
    };
  };
  return { inDomain: summarize('in'), outOfDomain: summarize('out') };
}
