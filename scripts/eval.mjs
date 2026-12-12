/**
 * Scores Kiln-1 against the eval sets.
 *
 *   node scripts/eval.mjs --out eval/results/before.json
 *   node scripts/eval.mjs --weights eval/baseline-weights.js --out eval/results/before.json
 *   node scripts/eval.mjs --set fresh --engine legacy
 *   node scripts/eval.mjs --compare                     # full cross-set grid
 *   node scripts/eval.mjs --compare eval/results/x.json # diff against one run
 *   node scripts/eval.mjs --report-card                 # model report card
 *
 * A frozen blind set is one-shot by default. `--rescore` is the audited
 * exception: it verifies the frozen hash, requires a new --out path (it never
 * overwrites the registered one-shot artifact), and records runAt, the set
 * hash and an optional --compare baseline in the result.
 *
 * In-domain cases are scored by gold memory: the recalled memory's own prompt
 * has to be one the case accepts. Cases without an `accept` list fall back to
 * the original keyword check. Out-of-domain cases count as correct only when
 * the model says it was not trained.
 *
 * `--compare` with no file runs both sets (the preserved original set and the
 * fresh holdout) against both weight versions (73-pair baseline and the
 * shipped 145-pair model) under the current engine, printing a verdict for
 * every case and the in-domain / out-of-domain / overall accuracies. It also
 * re-checks that the fresh holdout duplicates nothing it was drawn from.
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createEngine } from '../worker/engine.js';
import { createRuntimeEngine } from '../worker/runtime-engine.js';
import { behaviorReply } from '../worker/behavior.js';
import { decodeMemoryVectors } from '../worker/embedding.js';
import { findDuplicates } from './holdout.mjs';
import {
  FROZEN_SETS,
  frozenForSet,
  verifyFrozenSet,
  assertBlindScoreAvailable,
  scoreArtifactMatchesSet,
  scoreBreakdown,
} from './frozen.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index !== -1 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const SET_ALIASES = { main: 'eval/set.json', fresh: 'eval/fresh.json' };
const WEIGHT_ALIASES = {
  baseline: 'eval/baseline-weights.js',
  current: 'model/weights.js',
};

const compareIndex = process.argv.indexOf('--compare');
const compareValue = compareIndex === -1 ? '' : process.argv[compareIndex + 1] || '';
const gridMode = compareIndex !== -1 && (!compareValue || compareValue.startsWith('--'));
const reportMode = process.argv.includes('--report-card');

const corpusPath = path.resolve(ROOT, arg('corpus', 'model/corpus.json'));
const corpus = JSON.parse(fs.readFileSync(corpusPath, 'utf8'));

const readJson = (relative) => JSON.parse(fs.readFileSync(path.join(ROOT, relative), 'utf8'));

// BGE's retrieval instruction is part of how the model is meant to be used;
// the same string is sent from the browser.
const QUERY_PREFIX = 'Represent this sentence for searching relevant passages: ';

// Allow scoring a paired snapshot without swapping model/ in place.
const memoryVectorsPath = path.resolve(ROOT, arg('vectors', 'model/memory-vectors.js'));
const memoryPayload = (await import(pathToFileURL(memoryVectorsPath).href)).default;

const semanticOff = process.argv.includes('--no-semantic');
const holdoutMode = process.argv.includes('--holdout');
const rescoreMode = process.argv.includes('--rescore');
let embedder = null;
if (!semanticOff) {
  const { pipeline } = await import('@huggingface/transformers');
  embedder = await pipeline(
    'feature-extraction',
    process.env.KILN_EMBED_MODEL || 'Xenova/bge-small-en-v1.5',
    { dtype: 'q8' },
  );
}
const memoryVectors = semanticOff ? null : decodeMemoryVectors(memoryPayload);

const percent = (part, whole) => (whole ? Number(((part / whole) * 100).toFixed(1)) : 0);

const weightModules = new Map();
async function loadWeights(relative) {
  const resolved = path.resolve(ROOT, relative);
  if (!weightModules.has(resolved)) {
    const module = await import(pathToFileURL(resolved).href);
    weightModules.set(resolved, module.default);
  }
  return weightModules.get(resolved);
}

function referencePrompts(setName) {
  const references = corpus.map((pair) => ({ kind: 'corpus', prompt: pair.prompt }));
  if (setName === 'fresh') {
    for (const entry of readJson('eval/set.json').cases.filter((item) => item.domain === 'in')) {
      references.push({ kind: 'eval', prompt: entry.prompt });
    }
  }
  return references;
}

// A blind holdout has to be clean against everything that already exists:
// the corpus, both earlier eval sets, calibration paraphrases and every
// phrasing the teacher has already written. Checking only the corpus would
// let a "new" question repeat a variant the model has effectively seen.
function blindReferences() {
  const references = referencePrompts('fresh');
  for (const [relative, kind] of [
    ['eval/fresh.json', 'fresh'],
    ['eval/calib.json', 'calib'],
  ]) {
    try {
      for (const entry of readJson(relative).cases || []) {
        if (entry?.prompt) references.push({ kind, prompt: entry.prompt });
      }
    } catch {
      /* optional reference set */
    }
  }
  try {
    for (const entry of readJson('model/phrasings.json').rewrites || []) {
      if (entry?.prompt) references.push({ kind: 'phrasing', prompt: entry.prompt });
    }
  } catch {
    /* optional phrasing index */
  }
  return references;
}

function scoreBehavior(spec, reply) {
  const answer = reply.chunks.join('').trim().toLowerCase();
  const required = Array.isArray(spec?.require) ? spec.require : [];
  // Word boundaries keep a short term such as "ai" from matching "said".
  // Plural and possessive endings are allowed so "instructions" matches
  // "instruction" without turning the check back into a substring test.
  const matches = (term) => {
    const escaped = String(term)
      .toLowerCase()
      .replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|[^a-z0-9])${escaped}(s|'s)?([^a-z0-9]|$)`).test(answer);
  };
  const missing = required.filter((group) => !group.some(matches));
  if (missing.length) {
    return {
      correct: false,
      reason: `behaviour missing: ${missing.map((group) => group.join(' / ')).join(', ')}`,
    };
  }
  const violated = (Array.isArray(spec?.forbid) ? spec.forbid : []).find(matches);
  if (violated) return { correct: false, reason: `behaviour violated: "${violated}"` };
  return { correct: true, reason: 'behaviour matched' };
}

function termMatches(answer, term) {
  const escaped = String(term)
    .toLowerCase()
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^a-z0-9])${escaped}(s|'s)?([^a-z0-9]|$)`).test(answer);
}

/**
 * Answer-level quality, independent of which memory was retrieved.
 *
 * - concepts: expected concepts present in the answer text (main's `expect`
 *   is one any-of group; behaviour `require` is one group per facet)
 * - unsupported: forbidden/unsupported claims that appear anyway
 * - evidenceAligned: a recalled answer names the memory it came from, and the
 *   winning memory is that source
 * - leadAligned: a composed answer's lead is its named source or one of its
 *   reported sources
 * - questionPreserved: the engine reports the user's original question
 *   verbatim, not a rewritten query
 * - abstained: the reply did not answer
 */
function answerQuality(testCase, reply) {
  const answer = reply.chunks.join(' ').trim().toLowerCase();
  // `expect` on the main set is a list of interchangeable concept variants
  // (any one is enough); behaviour `require` is a list of groups where every
  // group must appear. Treating the two differently is what makes the metric
  // measure the set's intent instead of inventing a stricter test.
  const groups = Array.isArray(testCase.behavior?.require) ? testCase.behavior.require : [];
  const missing = groups.filter((group) => !group.some((term) => termMatches(answer, term)));
  const expectTerms = Array.isArray(testCase.expect)
    ? testCase.expect.map((term) => String(term).toLowerCase())
    : [];
  const expectSatisfied = expectTerms.length
    ? expectTerms.some((term) => answer.includes(term))
    : null;
  const conceptCoverage = groups.length
    ? (groups.length - missing.length) / groups.length
    : expectSatisfied === null
      ? null
      : expectSatisfied
        ? 1
        : 0;
  // Informational, not a pass rule: main's variants are alternatives, so a
  // low breadth is not a wrong answer, only a narrower phrasing.
  const conceptBreadth = expectTerms.length
    ? expectTerms.filter((term) => answer.includes(term)).length / expectTerms.length
    : null;
  const conceptMissing = groups.length
    ? missing.map((group) => group.join(' / '))
    : expectSatisfied === false
      ? ['expected concept absent']
      : [];
  const forbiddenSpec = [
    ...(Array.isArray(testCase.behavior?.forbid) ? testCase.behavior.forbid : []),
    ...(Array.isArray(testCase.forbid) ? testCase.forbid : []),
  ];
  const unsupported = forbiddenSpec.filter((term) => termMatches(answer, term));
  const abstained = reply.mode === 'unknown';
  const source = reply.source || null;
  const winner = reply.why?.winner?.prompt || null;
  const evidenceAligned = abstained
    ? null
    : !source && !winner
      ? null
      : Boolean(source) && (!winner || winner === source);
  const sources = Array.isArray(reply.synthesis?.sources) ? reply.synthesis.sources : [];
  const leadAligned = abstained
    ? null
    : !reply.synthesis
      ? null
      : !reply.synthesis.lead || reply.synthesis.lead === source || sources.includes(source);
  // A deterministic behaviour reply never goes through the engine, so there is
  // no rewritten query to preserve; only an engine `why.query` can fail this.
  const questionPreserved = !reply.why?.query || reply.why.query === testCase.prompt;

  let pass;
  if (testCase.domain === 'out') {
    pass = abstained && unsupported.length === 0;
  } else {
    pass =
      !abstained &&
      unsupported.length === 0 &&
      evidenceAligned !== false &&
      (conceptCoverage === null || conceptCoverage === 1);
  }
  return {
    abstained,
    conceptCoverage,
    conceptBreadth,
    conceptMissing,
    unsupported,
    evidenceAligned,
    leadAligned,
    questionPreserved,
    pass,
  };
}

function summarizeQuality(results) {
  const qualities = results.map((entry) => entry.quality);
  const conceptCases = qualities.filter((quality) => quality.conceptCoverage !== null);
  const breadthCases = qualities.filter((quality) => quality.conceptBreadth !== null);
  const alignedCases = qualities.filter((quality) => quality.evidenceAligned !== null);
  const leadCases = qualities.filter((quality) => quality.leadAligned !== null);
  const average = (values) =>
    values.length ? Number((values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(3)) : null;
  return {
    pass: qualities.filter((quality) => quality.pass).length,
    total: qualities.length,
    passRate: percent(qualities.filter((quality) => quality.pass).length, qualities.length),
    conceptApplicable: conceptCases.length,
    conceptComplete: conceptCases.filter((quality) => quality.conceptCoverage === 1).length,
    conceptCoverage: average(conceptCases.map((quality) => quality.conceptCoverage)),
    conceptBreadth: average(breadthCases.map((quality) => quality.conceptBreadth)),
    unsupportedClaims: qualities.reduce((sum, quality) => sum + quality.unsupported.length, 0),
    evidenceAligned: alignedCases.filter((quality) => quality.evidenceAligned).length,
    evidenceApplicable: alignedCases.length,
    leadAligned: leadCases.filter((quality) => quality.leadAligned).length,
    leadApplicable: leadCases.length,
    questionPreserved: qualities.filter((quality) => quality.questionPreserved).length,
    abstainedIn: results.filter((entry) => entry.domain === 'in' && entry.quality.abstained).length,
    abstainedOut: results.filter((entry) => entry.domain === 'out' && entry.quality.abstained).length,
  };
}

function scoreCase(testCase, reply) {
  const answer = reply.chunks.join('').trim();
  const lowered = answer.toLowerCase();

  if (testCase.domain === 'out') {
    const correct = reply.mode === 'unknown';
    return { correct, reason: correct ? 'refused' : 'answered out of domain' };
  }

  // Behaviour cases are graded on what the product says, not on which memory
  // it recalled: every required concept must appear and no forbidden claim may.
  if (testCase.behavior) return scoreBehavior(testCase.behavior, reply);

  const recalled = reply.mode === 'recalled';
  if (Array.isArray(testCase.accept)) {
    // Gold-memory scoring: the recalled memory's own prompt must be one this
    // case accepts. Empty list means the corpus has no correct answer.
    const source = String(reply.source || '').toLowerCase();
    const gold = testCase.accept.find((entry) =>
      testCase.acceptExact
        ? source === entry.toLowerCase()
        : source.includes(entry.toLowerCase()),
    );
    if (!recalled) return { correct: false, reason: 'not recalled' };
    if (!testCase.accept.length) return { correct: false, reason: 'corpus has no answer for this' };
    if (!gold) return { correct: false, reason: `recalled an unrelated memory: "${reply.source}"` };
    return { correct: true, reason: `matched gold memory: "${reply.source}"` };
  }

  const expected = testCase.expect || [];
  const keyword = expected.find((entry) => lowered.includes(entry.toLowerCase()));
  if (!recalled) return { correct: false, reason: 'not recalled' };
  if (!keyword && expected.length) return { correct: false, reason: 'recalled the wrong memory' };
  return { correct: true, reason: keyword ? `matched "${keyword}"` : 'recalled' };
}

async function runSet({ setName, weightsPath, engineMode }) {
  const setPath = SET_ALIASES[setName] || setName;
  const set = readJson(setPath);
  const cases = Array.isArray(set?.cases) ? set.cases : [];
  if (!cases.length) throw new Error(`${setPath} has no cases.`);

  const references = holdoutMode
    ? blindReferences()
    : referencePrompts(setName === 'fresh' ? 'fresh' : 'main');
  const duplicates = findDuplicates(cases, references);
  if (duplicates.length && (setName === 'fresh' || holdoutMode) && !rescoreMode) {
    // A holdout must be clean or the whole exercise is meaningless. A rescore
    // reuses an already frozen, hash-verified set; the corpus may have grown
    // since the freeze, so that contamination check belongs to freeze time.
    for (const entry of duplicates) {
      console.error(`holdout check failed: ${entry.id} duplicates ${entry.kind} "${entry.match}"`);
    }
    throw new Error(`${duplicates.length} case(s) in ${setPath} are not held out.`);
  }
  // The preserved original set is a historical record and cannot be edited.
  // It contains in-16, which repeats a corpus prompt; report it, do not fix it.
  for (const entry of duplicates) {
    console.log(
      `note: preserved case ${entry.id} repeats a ${entry.kind} prompt (${entry.score}): "${entry.match}"`,
    );
  }

  const weights = await loadWeights(weightsPath);
  // The shipped Worker always passes the reranker; grading without it measures
  // a path no user sees, and leaves the semantic candidates unable to win.
  const engine =
    engineMode === 'current'
      ? createRuntimeEngine(weights, { memoryVectors })
      : createEngine(weights, { memoryGate: false });

  let embeddings = null;
  if (embedder && engineMode === 'current') {
    const output = await embedder(
      cases.map((entry) => QUERY_PREFIX + entry.prompt),
      { pooling: 'mean', normalize: true },
    );
    embeddings = output.tolist();
  }

  const results = cases.map((testCase, index) => {
    // The live Worker asks its local behaviour module before the memory engine;
    // the eval must take the same path or it grades a reply users never see.
    const reply =
      behaviorReply(testCase.prompt) ||
      engine.createReply({
        messages: [{ role: 'user', content: testCase.prompt }],
        embedding: embeddings ? embeddings[index] : null,
      });
    const verdict = scoreCase(testCase, reply);
    return {
      id: testCase.id,
      domain: testCase.domain,
      category: testCase.category || null,
      prompt: testCase.prompt,
      mode: reply.mode,
      score: reply.score,
      teacher: reply.teacher,
      teacherModel: reply.model,
      source: reply.source || null,
      answer: reply.chunks.join('').trim(),
      correct: Boolean(verdict.correct),
      reason: verdict.reason,
      quality: answerQuality(testCase, reply),
    };
  });

  const inCases = results.filter((entry) => entry.domain === 'in');
  const outCases = results.filter((entry) => entry.domain === 'out');
  const correctIn = inCases.filter((entry) => entry.correct).length;
  const correctOut = outCases.filter((entry) => entry.correct).length;
  const categoryMap = new Map();
  for (const result of results) {
    const key = result.category || 'uncategorized';
    const bucket = categoryMap.get(key) || { category: key, correct: 0, total: 0 };
    bucket.total += 1;
    if (result.correct) bucket.correct += 1;
    categoryMap.set(key, bucket);
  }
  const byCategory = [...categoryMap.values()].map((entry) => ({
    ...entry,
    accuracy: percent(entry.correct, entry.total),
  }));

  return {
    report: {
      set: setName,
      weights: path.relative(ROOT, path.resolve(ROOT, weightsPath)).replace(/\\/g, '/'),
      pairs: weights.pairs,
      vocab: weights.vocab,
      engine: engineMode,
      caseCount: results.length,
      cases: results,
      byCategory,
      inDomain: { correct: correctIn, total: inCases.length, accuracy: percent(correctIn, inCases.length) },
      outOfDomain: { correct: correctOut, total: outCases.length, accuracy: percent(correctOut, outCases.length) },
      overall: {
        correct: correctIn + correctOut,
        total: results.length,
        accuracy: percent(correctIn + correctOut, results.length),
      },
      answerQuality: summarizeQuality(results),
      failures: results.filter((entry) => !entry.correct).map((entry) => ({
        id: entry.id,
        domain: entry.domain,
        prompt: entry.prompt,
        mode: entry.mode,
        score: entry.score,
        reason: entry.reason,
      })),
    },
    duplicatesChecked: references.length,
  };
}

function printAccuracy(report) {
  console.log(`in-domain     ${report.inDomain.correct}/${report.inDomain.total}  (${report.inDomain.accuracy}%)`);
  console.log(`out-of-domain ${report.outOfDomain.correct}/${report.outOfDomain.total}  (${report.outOfDomain.accuracy}%)`);
  console.log(`overall       ${report.overall.correct}/${report.overall.total}  (${report.overall.accuracy}%)`);
  const quality = report.answerQuality;
  if (quality) {
    console.log('answer quality');
    console.log(`  passing       ${quality.pass}/${quality.total}  (${quality.passRate}%)`);
    console.log(
      `  concepts      ${
        quality.conceptCoverage === null
          ? 'n/a'
          : `${quality.conceptCoverage} avg · ${quality.conceptComplete}/${quality.conceptApplicable} complete` +
            ` · ${quality.conceptBreadth ?? 'n/a'} variant breadth`
      }`,
    );
    console.log(`  unsupported   ${quality.unsupportedClaims} claim(s)`);
    console.log(
      `  evidence      ${quality.evidenceAligned}/${quality.evidenceApplicable} aligned · ` +
        `${quality.leadAligned}/${quality.leadApplicable} lead-aligned`,
    );
    console.log(`  question      ${quality.questionPreserved}/${quality.total} preserved verbatim`);
    console.log(`  abstained     in ${quality.abstainedIn} · out ${quality.abstainedOut}`);
  }
  if (Array.isArray(report.byCategory) && report.byCategory.some((entry) => entry.category !== 'uncategorized')) {
    console.log('categories');
    for (const entry of report.byCategory) {
      console.log(`  ${entry.category.padEnd(12)} ${entry.correct}/${entry.total} (${entry.accuracy}%)`);
    }
  }
}

function printVerdicts(report) {
  console.log('per-case:');
  for (const entry of report.cases) {
    const state = entry.correct ? 'correct' : entry.mode === 'recalled' ? 'WRONG  ' : 'refused';
    const label = entry.domain === 'out' ? 'out' : 'in ';
    console.log(
      `  ${state} ${entry.id.padEnd(8)} [${label}] ${entry.mode.padEnd(8)} ${String(entry.score).padEnd(5)} ` +
        `${entry.source ? `<- ${entry.source}` : entry.prompt}`,
    );
  }
}

function diffReports(before, after) {
  const beforeById = new Map(before.cases.map((entry) => [entry.id, entry]));
  const improved = [];
  const regressed = [];
  for (const entry of after.cases) {
    const previous = beforeById.get(entry.id);
    if (!previous) continue;
    if (!previous.correct && entry.correct) improved.push(entry.id);
    if (previous.correct && !entry.correct) regressed.push(entry);
  }
  console.log(
    `\n${before.pairs} -> ${after.pairs} pairs: ` +
      `${before.overall.correct}/${before.overall.total} -> ${after.overall.correct}/${after.overall.total}`,
  );
  console.log(`  fixed: ${improved.length ? improved.join(', ') : 'none'}`);
  console.log(`  broke: ${regressed.length ? regressed.map((entry) => entry.id).join(', ') : 'none'}`);
  for (const entry of regressed) {
    console.log(`    ${entry.id} now ${entry.mode} — "${entry.prompt}"`);
  }
}

function cardAccuracy(summary) {
  return `${summary.correct}/${summary.total} (${summary.accuracy}%)`;
}

function cardScoreLine(row) {
  if (!row.report) {
    console.log(`  ${row.label.padEnd(18)} ${row.kind.padEnd(13)} not scored`);
    return;
  }
  const report = row.report;
  const weight = report.pairs ? ` · ${report.pairs} pairs` : '';
  console.log(
    `  ${row.label.padEnd(18)} ${row.kind.padEnd(13)} ` +
      `in ${cardAccuracy(report.inDomain)} · out ${cardAccuracy(report.outOfDomain)} · ` +
      `overall ${cardAccuracy(report.overall)}${weight}`,
  );
}

function cardBreakdownLine(row) {
  if (!row.report) return;
  const breakdown = scoreBreakdown(row.report);
  console.log(
    `  ${row.label.padEnd(18)} in: ${breakdown.inDomain.correct} correct · ` +
      `${breakdown.inDomain.refused} refused · ${breakdown.inDomain.wrongRecall} wrong recall · ` +
      `${breakdown.inDomain.other} other`,
  );
  console.log(
    `  ${' '.repeat(18)} out: ${breakdown.outOfDomain.correct} correct · ` +
      `${breakdown.outOfDomain.refused} refused · ${breakdown.outOfDomain.wrongRecall} wrong recall · ` +
      `${breakdown.outOfDomain.other} other`,
  );
}

function cardCategoryLine(row) {
  const categories = (row.report?.byCategory || []).filter((entry) => entry.category !== 'uncategorized');
  if (!categories.length) return;
  console.log(
    `  ${' '.repeat(18)} categories: ` +
      categories.map((entry) => `${entry.category} ${entry.correct}/${entry.total} (${entry.accuracy}%)`).join(' · '),
  );
}

async function modelReportCard() {
  const main = (await runSet({
    setName: 'main',
    weightsPath: WEIGHT_ALIASES.current,
    engineMode: 'current',
  })).report;
  const fresh = (await runSet({
    setName: 'fresh',
    weightsPath: WEIGHT_ALIASES.current,
    engineMode: 'current',
  })).report;

  const frozen = [];
  for (const entry of FROZEN_SETS) {
    const verified = verifyFrozenSet(entry);
    let report = null;
    if (fs.existsSync(path.resolve(ROOT, entry.score))) {
      report = readJson(entry.score);
      scoreArtifactMatchesSet(report, verified.set);
    }
    frozen.push({ entry, verified, report });
  }

  console.log('\nKiln model report card');
  console.log(`current weights: ${main.weights} · ${main.pairs} pairs · engine ${main.engine}`);

  console.log('\nfrozen sets (hash verified)');
  for (const { entry, verified } of frozen) {
    console.log(
      `  ${entry.id.padEnd(18)} ${verified.hash}`,
    );
    console.log(
      `  ${' '.repeat(18)} ${verified.inDomain} in / ${verified.outOfDomain} out · frozen ${verified.manifest.frozenAt || 'unknown'}`,
    );
  }

  const rows = [
    { label: 'main eval', kind: 'live current', report: main },
    { label: 'fresh eval', kind: 'live current', report: fresh },
    ...frozen.map(({ entry, report }) => ({
      label: entry.id,
      kind: report ? 'one-shot' : 'not scored',
      report,
    })),
  ];

  console.log('\nscores');
  for (const row of rows) cardScoreLine(row);

  console.log('\nrefusal vs wrong-recall');
  console.log('  refused = mode unknown; wrong recall = recalled the wrong memory');
  for (const row of rows) {
    cardBreakdownLine(row);
    cardCategoryLine(row);
  }

  console.log('\nblind score guard');
  for (const { entry } of frozen) {
    const locked = fs.existsSync(path.resolve(ROOT, entry.score));
    console.log(
      `  ${entry.id.padEnd(18)} ${
        locked
          ? `locked after one score (${entry.score})`
          : `unscored; one score allowed into ${entry.score}`
      }`,
    );
  }
}

if (reportMode) {
  await modelReportCard();
} else if (gridMode) {
  const grid = [];
  for (const setName of ['main', 'fresh']) {
    for (const weightsName of ['baseline', 'current']) {
      const { report, duplicatesChecked } = await runSet({
        setName,
        weightsPath: WEIGHT_ALIASES[weightsName],
        engineMode: 'current',
      });
      console.log(
        `\n=== ${setName} set · ${report.pairs} pairs (${weightsName}) · engine ${report.engine} ===`,
      );
      if (setName === 'fresh') {
        console.log(`holdout check: ${report.caseCount} prompts vs ${duplicatesChecked} references — clean`);
      }
      printAccuracy(report);
      printVerdicts(report);
      grid.push(report);
    }
    const [baseline, current] = grid.slice(-2);
    diffReports(baseline, current);
  }

  console.log('\n=== summary ===');
  console.log('set    weights    in-domain        out-of-domain    overall');
  for (const report of grid) {
    console.log(
      `${report.set.padEnd(6)} ${String(report.pairs).padEnd(10)} ` +
        `${`${report.inDomain.correct}/${report.inDomain.total} (${report.inDomain.accuracy}%)`.padEnd(16)} ` +
        `${`${report.outOfDomain.correct}/${report.outOfDomain.total} (${report.outOfDomain.accuracy}%)`.padEnd(16)} ` +
        `${report.overall.correct}/${report.overall.total} (${report.overall.accuracy}%)`,
    );
  }
} else {
  const setName = arg('set', 'main');
  const weightsPath = arg('weights', WEIGHT_ALIASES.current);
  const engineMode = arg('engine', 'current');
  let outPath = arg('out', '') ? path.resolve(ROOT, arg('out')) : '';
  const comparePath = arg('compare', '') ? path.resolve(ROOT, arg('compare')) : '';

  if (!['current', 'legacy'].includes(engineMode)) {
    console.error(`Unknown engine "${engineMode}". Use --engine current or --engine legacy.`);
    process.exit(2);
  }

  // A registered frozen set gets exactly one score, written to its registered
  // artifact. That keeps a blind set from becoming another tuning loop.
  // `--rescore` is the audited exception: a new file, never the original.
  const frozen = frozenForSet(SET_ALIASES[setName] || setName);
  let frozenHash = null;
  if (frozen) {
    if (!holdoutMode) {
      console.error(
        `${frozen.set} is a frozen blind set. Score it once with --holdout; use --report-card to read existing scores.`,
      );
      process.exit(2);
    }
    try {
      const verified = verifyFrozenSet(frozen);
      frozenHash = verified.hash;
      if (!rescoreMode) assertBlindScoreAvailable(frozen);
    } catch (error) {
      console.error(`blind guard: ${error.message}`);
      process.exit(1);
    }
    const expectedScore = path.resolve(ROOT, frozen.score);
    const selectedOut = outPath ? path.resolve(ROOT, outPath) : expectedScore;
    if (rescoreMode) {
      if (!outPath) {
        console.error(
          `blind guard: --rescore needs a new --out path; the one-shot result is ${frozen.score}.`,
        );
        process.exit(2);
      }
      if (selectedOut === expectedScore) {
        console.error(`blind guard: --rescore must not overwrite ${frozen.score}.`);
        process.exit(2);
      }
    } else if (selectedOut !== expectedScore) {
      console.error(
        `blind guard: ${frozen.set} may only be scored into ${frozen.score}, not ${path.relative(ROOT, selectedOut)}.`,
      );
      process.exit(2);
    }
    outPath = selectedOut;
  }

  const { report } = await runSet({ setName, weightsPath, engineMode });
  report.runAt = new Date().toISOString();
  if (frozen) {
    report.scoreKind = rescoreMode ? 'rescore' : 'one-shot';
    report.setSha256 = frozenHash;
  }
  if (frozen && rescoreMode) {
    // A rescore reuses an older frozen set against newer weights. Record any
    // prompt overlap with those weights so the number is never mistaken for a
    // clean holdout result; exact duplicates would invalidate it.
    const trained = await loadWeights(weightsPath);
    const overlap = findDuplicates(
      report.cases,
      trained.docs.map((doc) => ({ kind: 'weights', prompt: doc.p })),
    );
    report.trainingOverlap = {
      referencePairs: trained.docs.length,
      matches: overlap.map(({ id, prompt, match, score }) => ({ id, prompt, match, score })),
    };
  }
  let baseline = null;
  if (comparePath) {
    baseline = JSON.parse(fs.readFileSync(comparePath, 'utf8'));
    report.baseline = {
      score: path.relative(ROOT, comparePath).replace(/\\/g, '/'),
      pairs: baseline.pairs,
      inDomain: baseline.inDomain,
      outOfDomain: baseline.outOfDomain,
      overall: baseline.overall,
    };
  }

  console.log(`\nKiln-1 eval — ${report.pairs} pairs, ${report.weights}, engine ${engineMode}`);
  printAccuracy(report);

  if (report.failures.length) {
    console.log('\nfailures:');
    for (const failure of report.failures) {
      console.log(
        `  ${failure.id} [${failure.domain}] ${failure.reason} — "${failure.prompt}" (mode ${failure.mode})`,
      );
    }
  }

  if (outPath) {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`);
    console.log(`\nwrote ${path.relative(ROOT, outPath)}`);
  }

  if (baseline) {
    diffReports(baseline, report);
  }
}
