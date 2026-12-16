/**
 * Scores the answer-generation path after retrieval.
 *
 *   node scripts/eval-answer-quality.mjs
 *   node scripts/eval-answer-quality.mjs --out eval/results/answer-quality.json
 *
 * Retrieval accuracy is covered by scripts/eval.mjs. These cases check the
 * reply itself: whether it answers every part, obeys explicit length and list
 * requests, stays on the resolved context, keeps evidence, and abstains when
 * there is no grounded answer.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntimeEngine } from '../worker/runtime-engine.js';
import { behaviorReply } from '../worker/behavior.js';
import { combineReplies, resolveFollowUp, splitPrompt } from '../worker/thinking.js';
import { reasoningReply } from '../worker/reasoning.js';
import { toolReply } from '../worker/tools.js';
import { countSentences, summarizeAnswerQuality, validateAnswerQualitySet } from '../agent/brain/answer-quality.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const readJson = (relative) => JSON.parse(fs.readFileSync(path.join(ROOT, relative), 'utf8'));
const arg = (name, fallback) => {
  const index = process.argv.indexOf(`--${name}`);
  return index !== -1 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
};

const setPath = arg('set', 'eval/answer-quality.json');
const set = readJson(setPath);
validateAnswerQualitySet(set);
const setBytes = fs.readFileSync(path.join(ROOT, setPath));
const evalHash = crypto.createHash('sha256').update(setBytes).digest('hex');
const runtimeFiles = [
  'scripts/eval-answer-quality.mjs',
  'agent/brain/answer-quality.mjs',
  'worker/runtime-engine.js',
  'worker/engine-core.js',
  'worker/behavior.js',
  'worker/thinking.js',
  'worker/reasoning.js',
  'worker/tools.js',
  'model/rerank.js',
];
const runtimeHashes = Object.fromEntries(runtimeFiles.map((relative) => [
  relative,
  crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, relative))).digest('hex'),
]));
const runtimeHash = crypto.createHash('sha256')
  .update(Object.entries(runtimeHashes).map(([file, hash]) => `${file}:${hash}`).join('\\n'))
  .digest('hex');
const weights = (await import(pathToFileURL(path.join(ROOT, 'model/weights.js')).href)).default;
const engine = createRuntimeEngine(weights);

function computedLike(tool) {
  const text = tool.answer;
  return {
    mode: 'computed',
    score: 1,
    source: null,
    chunks: [text],
    tokens: text.split(/\s+/).filter(Boolean),
    tool: tool.tool,
  };
}

function answerPart(prompt) {
  const tool = toolReply(prompt) || reasoningReply(prompt);
  return tool ? computedLike(tool) : engine.createReply({ messages: [{ role: 'user', content: prompt }] });
}

function textOf(reply) {
  return (reply?.chunks || []).join('').trim();
}

function answerCase(item) {
  const messages = [
    ...(item.context || []).map((content) => ({ role: 'user', content })),
    { role: 'user', content: item.prompt },
  ];
  const followUp = resolveFollowUp(messages);
  const query = followUp?.query || item.prompt;
  const parts = followUp ? [] : splitPrompt(item.prompt);
  const behaviour = behaviorReply(item.prompt);
  let reply = behaviour || answerPart(query);
  if (!behaviour && parts.length >= 2) {
    const combined = combineReplies(parts.map((part) => answerPart(part)), { allowPartial: true });
    if (combined) reply = combined;
  }
  return { reply, followUp, query, text: textOf(reply) };
}

function hasBulletShape(text) {
  return String(text)
    .split(/\n+/)
    .filter((line) => /^(?:[-*]|\d+\.)\s+\S/.test(line.trim())).length >= 2;
}

function hasMarkdownTable(text) {
  const lines = String(text)
    .split(/\n+/)
    .map((line) => line.trim())
    .filter((line) => /^\|.*\|$/.test(line));
  return lines.length >= 3 && lines.some((line) => /^\|\s*---/.test(line));
}

function hasWorkedExampleShape(text) {
  return /example from the evidence/i.test(text) || /```[\s\S]*?```/.test(text);
}

function scoreCase(item) {
  const { reply, text, followUp } = answerCase(item);
  const lower = text.toLowerCase();
  const failures = [];
  for (const group of item.groups || []) {
    if (!group.some((term) => lower.includes(String(term).toLowerCase()))) {
      failures.push(`missing one of: ${group.join(' | ')}`);
    }
  }
  for (const term of item.forbid || []) {
    if (lower.includes(String(term).toLowerCase())) failures.push(`forbidden: ${term}`);
  }
  if (item.mode && reply?.mode !== item.mode) failures.push(`mode ${reply?.mode} != ${item.mode}`);
  if (item.maxWords && text.split(/\s+/).filter(Boolean).length > item.maxWords) {
    failures.push(`over ${item.maxWords} words`);
  }
  if (item.maxSentences && countSentences(text) > item.maxSentences) {
    failures.push(`over ${item.maxSentences} sentence(s)`);
  }
  if (item.format === 'bullets' && !hasBulletShape(text)) failures.push('not rendered as a list');
  if (item.table === true && !hasMarkdownTable(text)) failures.push('requested table was not rendered');
  if (item.table === false && hasMarkdownTable(text)) failures.push('rendered a table without aligned evidence');
  if (item.example === true && !hasWorkedExampleShape(text)) failures.push('requested example was not rendered');
  if (item.limitation === 'table' && !/could not build a grounded table/i.test(text)) {
    failures.push('missing table limitation note');
  }
  if (item.limitation === 'example' && !/could not build a worked example/i.test(text)) {
    failures.push('missing example limitation note');
  }
  if (item.conflict && !/disagrees on this point|unresolved disagreement/i.test(text)) {
    failures.push('conflicting sources were not disclosed');
  }
  if (item.partial && !/could not find/i.test(text)) failures.push('missing part was not disclosed');
  if (item.evidence) {
    const claims = reply?.why?.claims;
    if (!reply?.source && !(reply?.synthesis?.sources || []).length && reply?.mode !== 'combined') {
      failures.push('no traceable source');
    }
    if (Number(claims?.unsupported) > 0) failures.push(`${claims.unsupported} unsupported claim(s)`);
  }
  if (item.context && !item.contextSwitch && !followUp) failures.push('context was not resolved');
  if (item.contextSwitch && followUp) failures.push('an unrelated full question was treated as a follow-up');
  return {
    id: item.id,
    kind: item.kind,
    pass: failures.length === 0,
    failures,
    mode: reply?.mode,
    source: reply?.source || null,
    synthesisSources: Array.isArray(reply?.synthesis?.sources) ? reply.synthesis.sources : [],
    conflicts: Number(reply?.why?.evidence?.conflicts) || 0,
    words: text.split(/\s+/).filter(Boolean).length,
    sentences: countSentences(text),
    text,
  };
}

const results = set.cases.map(scoreCase);
const summary = summarizeAnswerQuality(results);
const passed = summary.passed;
for (const result of results) {
  console.log(`${result.pass ? 'PASS' : 'FAIL'} ${result.id} (${result.kind}) — ${result.words} words, ${result.sentences} sentences, ${result.mode}`);
  for (const failure of result.failures) console.log(`  - ${failure}`);
}
console.log(`\nanswer quality: ${passed}/${results.length} (${(summary.passRate * 100).toFixed(1)}%)`);
for (const group of summary.byKind) {
  console.log(`  ${group.kind}: ${group.passed}/${group.total} (${(group.passRate * 100).toFixed(1)}%)`);
}

const out = arg('out', '');
if (out) {
  const target = path.resolve(ROOT, out);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temporary = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(
    temporary,
    `${JSON.stringify(
      {
        schemaVersion: 2,
        at: new Date().toISOString(),
        nodeVersion: process.version,
        weightSet: 'model/weights.js',
        weightsHash: crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, 'model/weights.js'))).digest('hex'),
        runtimeHash,
        runtimeHashes,
        evalFile: setPath,
        evalHash,
        passed,
        total: results.length,
        summary,
        results,
      },
      null,
      2,
    )}\n`,
  );
  fs.renameSync(temporary, target);
  console.log(`wrote ${out}`);
}
process.exitCode = passed === results.length ? 0 : 1;
