/**
 * Independently verifies the corpus against the growth goal.
 *
 *   node scripts/verify-corpus-goal.mjs --target 20000 --min-domain-share 0.3
 *
 * This is deliberately stricter than a count: it re-applies the importer's
 * prompt and answer rules to every pair, rejects exact and Jaccard-0.8 prompt
 * duplicates, and measures the chat and web/app shares from the corpus itself.
 * It prints a success marker only after every assertion passes.
 */

import fs from 'node:fs';
import path from 'node:path';
import { summarizeCorpus } from './domains.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const CORPUS = process.env.KILN_CORPUS
  ? path.resolve(ROOT, process.env.KILN_CORPUS)
  : path.join(ROOT, 'model', 'corpus.json');
const NEAR_DUPLICATE = 0.8;

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index !== -1 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const target = Math.max(1, Number(arg('target', 20_000)) || 20_000);
const minimumShare = Math.min(0.49, Math.max(0, Number(arg('min-domain-share', 0.3)) || 0));

const normalize = (value) => String(value).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const tokenSet = (value) => new Set(normalize(value).split(' ').filter(Boolean));

function problem(pair) {
  if (!pair || typeof pair !== 'object' || Array.isArray(pair)) return 'not an object';
  if (typeof pair.prompt !== 'string' || typeof pair.answer !== 'string') return 'prompt and answer must be strings';
  const prompt = pair.prompt.trim();
  const answer = pair.answer.trim();
  if (!prompt || !answer) return 'empty prompt or answer';
  if (prompt.length < 12) return 'prompt is too short';
  if (prompt.length > 240) return 'prompt is too long';
  if (answer.length < 20) return 'answer is too short';
  if (answer.length > 1200) return 'answer is too long';
  if (normalize(prompt) === normalize(answer)) return 'prompt and answer are identical';
  // Pairs grown after domains were introduced must follow the strict importer
  // rule. Earlier seed and authored pairs include valid imperatives such as
  // "Write a cold email..." and short questions, so they are grandfathered.
  if (pair.domain) {
    if (!['web', 'app', 'chat'].includes(pair.domain)) return 'unknown domain';
    if (!prompt.endsWith('?') || prompt.split(/\s+/).length < 5) {
      return 'generated prompt is not a complete question';
    }
  }
  return null;
}

const STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'to', 'for', 'in', 'on', 'of', 'with', 'at', 'by', 'from',
  'is', 'are', 'was', 'were', 'be', 'been', 'do', 'does', 'did', 'can', 'should', 'would', 'could',
  'i', 'my', 'me', 'we', 'our', 'you', 'your', 'it', 'its', 'this', 'that', 'these', 'those',
  'how', 'what', 'why', 'when', 'where', 'which', 'who', 'not', 'no', 'so', 'if', 'as', 'than',
]);

const corpus = JSON.parse(fs.readFileSync(CORPUS, 'utf8'));
const failures = [];
if (!Array.isArray(corpus)) {
  console.error('corpus goal failed: corpus is not an array');
  process.exit(1);
}

let invalid = 0;
for (let index = 0; index < corpus.length; index += 1) {
  const issue = problem(corpus[index]);
  if (issue) {
    invalid += 1;
    if (failures.length < 12) failures.push(`pair ${index}: ${issue}`);
  }
}
if (invalid) failures.push(`${invalid} pair(s) violate the corpus rules`);

const exact = new Map();
const docs = [];
for (let index = 0; index < corpus.length; index += 1) {
  const prompt = corpus[index]?.prompt;
  if (typeof prompt !== 'string') continue;
  const key = normalize(prompt);
  if (exact.has(key)) {
    if (failures.length < 12) failures.push(`pair ${index}: exact duplicate of pair ${exact.get(key)}`);
  } else {
    exact.set(key, index);
  }
  docs.push({ index, tokens: tokenSet(prompt) });
}

if (exact.size !== corpus.length) failures.push(`${corpus.length - exact.size} exact duplicate prompt(s)`);

// Candidate generation from content tokens; the final comparison uses the full
// token sets, so stopword filtering only limits candidates, not the verdict.
const postings = new Map();
for (const doc of docs) {
  for (const token of doc.tokens) {
    if (STOPWORDS.has(token)) continue;
    if (!postings.has(token)) postings.set(token, []);
    postings.get(token).push(doc.index);
  }
}

const byIndex = new Map(docs.map((doc) => [doc.index, doc]));
let nearDuplicate = 0;
for (const doc of docs) {
  const counts = new Map();
  for (const token of doc.tokens) {
    if (STOPWORDS.has(token)) continue;
    const list = postings.get(token);
    if (!list || list.length > 2_000) continue;
    for (const other of list) {
      if (other === doc.index) continue;
      counts.set(other, (counts.get(other) || 0) + 1);
    }
  }
  for (const [other, sharedContent] of counts) {
    if (other < doc.index || sharedContent < 1) continue;
    const otherDoc = byIndex.get(other);
    if (!otherDoc) continue;
    const shared = [...doc.tokens].filter((token) => otherDoc.tokens.has(token)).length;
    if (shared < NEAR_DUPLICATE * Math.max(doc.tokens.size, otherDoc.tokens.size)) continue;
    const union = doc.tokens.size + otherDoc.tokens.size - shared;
    const jaccard = union ? shared / union : 0;
    if (jaccard >= NEAR_DUPLICATE) {
      nearDuplicate += 1;
      if (nearDuplicate <= 5) {
        failures.push(
          `pair ${other} is a near-duplicate of pair ${doc.index} (Jaccard ${jaccard.toFixed(2)}): ` +
            `"${corpus[other].prompt.slice(0, 80)}"`,
        );
      }
    }
  }
}
if (nearDuplicate > 5) failures.push(`${nearDuplicate} near-duplicate prompt pair(s) total`);

const summary = summarizeCorpus(corpus);
const percent = (value) => `${(value * 100).toFixed(1)}%`;
if (corpus.length < target) {
  failures.push(`corpus has ${corpus.length} pairs; target is ${target}`);
}
if (summary.shares.chat < minimumShare) {
  failures.push(`chat share ${percent(summary.shares.chat)} is below ${percent(minimumShare)}`);
}
if (summary.shares.build < minimumShare) {
  failures.push(`web/app share ${percent(summary.shares.build)} is below ${percent(minimumShare)}`);
}

if (failures.length) {
  console.error('corpus goal failed:');
  for (const failure of failures) console.error(`  - ${failure}`);
  console.error(
    `measured ${corpus.length} pairs: web ${summary.counts.web}, app ${summary.counts.app}, ` +
      `chat ${summary.counts.chat}, explicit domains ${summary.explicit}, inferred ${summary.inferred}`,
  );
  process.exit(1);
}

console.log(
  `corpus goal passed: ${corpus.length} valid pairs, ${summary.chat} chat (${percent(summary.shares.chat)}), ` +
    `${summary.build} web/app (${percent(summary.shares.build)}), no duplicate prompts at Jaccard ${NEAR_DUPLICATE}.`,
);
