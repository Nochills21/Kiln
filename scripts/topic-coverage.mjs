/**
 * Reports how much of the chat and web/app topic banks has been spent.
 *
 *   node scripts/topic-coverage.mjs
 *   node scripts/topic-coverage.mjs --out docs/topic-coverage.md
 *
 * The banks are every topic in model/topics-web.json, model/topics-app.json and
 * model/topics-chat.json crossed with their context lists. An instance counts
 * as covered when any grower's resume state records it, regardless of how many
 * pairs that call produced. Web keeps its original keys; app and chat keys are
 * prefixed so the same topic text cannot collide across banks.
 *
 * State counts are not corpus counts: authored lesson files are appended by
 * `grow-corpus --from`, which writes no topic state. The report reconciles the
 * two so a smaller state total next to a larger corpus is explained, not
 * mistaken for lost pairs.
 */

import fs from 'node:fs';
import path from 'node:path';
import { DOMAINS, DOMAIN_ORDER, readBank, summarizeCorpus } from './domains.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const STATE_DIR = process.env.KILN_STATE_DIR
  ? path.resolve(ROOT, process.env.KILN_STATE_DIR)
  : path.join(ROOT, '.kiln');
const CORPUS = process.env.KILN_CORPUS
  ? path.resolve(ROOT, process.env.KILN_CORPUS)
  : path.join(ROOT, 'model', 'corpus.json');
const LESSONS_DIR = path.join(ROOT, 'model', 'lessons');

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index !== -1 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const target = Math.max(1, Number(arg('target', 20_000)) || 20_000);
const bankFiles = DOMAIN_ORDER.map((domain) => `model/${DOMAINS[domain].bank}`);

function readState() {
  const done = {};
  const failures = new Set();
  const files = [];
  for (const file of fs.readdirSync(STATE_DIR)) {
    if (!file.startsWith('grow-') || !file.endsWith('.json')) continue;
    try {
      const saved = JSON.parse(fs.readFileSync(path.join(STATE_DIR, file), 'utf8'));
      files.push(file);
      for (const [instance, count] of Object.entries(saved.done || {})) {
        // A negative value is an old failure marker, not coverage.
        if (Number(count) < 0) {
          failures.add(instance);
          continue;
        }
        // The same instance may be recorded by more than one source; keep the
        // best yield rather than counting it twice.
        done[instance] = Math.max(done[instance] ?? 0, Number(count) || 0);
      }
    } catch {
      /* an unreadable state file is reported by name, not fatal */
    }
  }
  return { done, failures, files };
}

const { done, files, failures } = readState();

const normalize = (value) => String(value).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * Prompts authored in model/lessons. `grow-corpus --from` appends these pairs
 * without touching .kiln/grow-*.json, so they are invisible to the state
 * totals and have to be counted against the corpus instead.
 */
function authoredPrompts() {
  const prompts = new Set();
  try {
    for (const file of fs.readdirSync(LESSONS_DIR).filter((entry) => entry.endsWith('.json'))) {
      try {
        const body = JSON.parse(fs.readFileSync(path.join(LESSONS_DIR, file), 'utf8'));
        const pairs = Array.isArray(body) ? body : body?.pairs || [];
        for (const pair of pairs) {
          if (pair?.prompt) prompts.add(normalize(pair.prompt));
        }
      } catch {
        /* a malformed lesson file must not break the report */
      }
    }
  } catch {
    /* no authored lessons yet */
  }
  return prompts;
}

const corpus = JSON.parse(fs.readFileSync(CORPUS, 'utf8'));
const corpusSummary = summarizeCorpus(corpus);
const authored = authoredPrompts();
const authoredPairs = corpus.filter((pair) => authored.has(normalize(pair.prompt))).length;

const domainStats = {};
const rows = [];
for (const domain of DOMAIN_ORDER) {
  const topics = readBank(ROOT, domain);
  const contexts = DOMAINS[domain].contexts;
  let coveredInstances = 0;
  let pairsRecorded = 0;
  for (const topic of topics) {
    let covered = 0;
    let yield_ = 0;
    for (const context of contexts) {
      const key = `${DOMAINS[domain].prefix}${topic}${context}`;
      if (Object.prototype.hasOwnProperty.call(done, key)) {
        covered += 1;
        yield_ += done[key];
      }
    }
    coveredInstances += covered;
    pairsRecorded += yield_;
    rows.push({ domain, topic, covered, total: contexts.length, uncovered: contexts.length - covered, yield: yield_ });
  }
  domainStats[domain] = {
    topics: topics.length,
    contexts: contexts.length,
    instances: topics.length * contexts.length,
    covered: coveredInstances,
    uncovered: topics.length * contexts.length - coveredInstances,
    pairsRecorded,
    meanYield: coveredInstances ? pairsRecorded / coveredInstances : 0,
  };
}

const totalInstances = Object.values(domainStats).reduce((sum, value) => sum + value.instances, 0);
const coveredInstances = Object.values(domainStats).reduce((sum, value) => sum + value.covered, 0);
const uncoveredInstances = totalInstances - coveredInstances;
const pairsRecorded = Object.values(domainStats).reduce((sum, value) => sum + value.pairsRecorded, 0);
const meanYield = coveredInstances ? pairsRecorded / coveredInstances : 0;
const remainderPairs = corpus.length - pairsRecorded - authoredPairs;
const gap = Math.max(0, target - corpus.length);
const instancesForGap = meanYield ? Math.ceil(gap / meanYield) : Infinity;

const buckets = [
  { label: 'fully covered', test: (row) => row.covered === row.total },
  { label: 'three-quarters or more', test: (row) => row.covered / row.total >= 0.75 && row.covered < row.total },
  { label: 'one-quarter to three-quarters', test: (row) => row.covered / row.total >= 0.25 && row.covered / row.total < 0.75 },
  { label: 'under one-quarter', test: (row) => row.covered > 0 && row.covered / row.total < 0.25 },
  { label: 'untouched', test: (row) => row.covered === 0 },
];

const sorted = [...rows].sort(
  (left, right) =>
    DOMAIN_ORDER.indexOf(left.domain) - DOMAIN_ORDER.indexOf(right.domain) ||
    right.covered - left.covered ||
    left.topic.localeCompare(right.topic),
);

const percent = (value) => `${(value * 100).toFixed(1)}%`;

const lines = [];
lines.push('# Topic coverage: chat and web/app development');
lines.push('');
lines.push(`Generated from ${files.join(', ') || 'no state files'} against ${bankFiles.join(', ')}.`);
lines.push('');
lines.push('## Bank coverage');
lines.push('');
lines.push('| Domain | Topics | Contexts | Instances | Covered | Uncovered | Pairs recorded | Mean yield |');
lines.push('|---|---:|---:|---:|---:|---:|---:|---:|');
for (const domain of DOMAIN_ORDER) {
  const value = domainStats[domain];
  lines.push(
    `| ${domain} | ${value.topics} | ${value.contexts} | ${value.instances} | ${value.covered} ` +
      `(${percent(value.covered / value.instances)}) | ${value.uncovered} | ${value.pairsRecorded} | ` +
      `${value.meanYield.toFixed(2)} |`,
  );
}
lines.push(
  `| **All** | ${DOMAIN_ORDER.reduce((sum, domain) => sum + domainStats[domain].topics, 0)} | | ` +
    `${totalInstances} | ${coveredInstances} (${percent(coveredInstances / totalInstances)}) | ` +
    `${uncoveredInstances} | ${pairsRecorded} | ${meanYield.toFixed(2)} |`,
);
lines.push('');
lines.push(`Corpus now: **${corpus.length} / ${target}**; gap ${gap}.`);
lines.push(
  `Instances needed to close the gap at the current yield: ` +
    `${Number.isFinite(instancesForGap) ? instancesForGap : 'n/a'} (${uncoveredInstances} available).`,
);
lines.push('');
lines.push('## Corpus domain mix');
lines.push('');
lines.push('| Domain | Pairs | Share |');
lines.push('|---|---:|---:|');
lines.push(`| Web | ${corpusSummary.counts.web} | ${percent(corpusSummary.shares.web)} |`);
lines.push(`| App | ${corpusSummary.counts.app} | ${percent(corpusSummary.shares.app)} |`);
lines.push(`| **Web/app** | **${corpusSummary.build}** | **${percent(corpusSummary.shares.build)}** |`);
lines.push(`| Chat | ${corpusSummary.chat} | ${percent(corpusSummary.shares.chat)} |`);
lines.push('');
lines.push(
  `${corpusSummary.explicit} pairs carry an explicit domain; ${corpusSummary.inferred} earlier pairs ` +
    'are classified with the build-vocabulary heuristic.',
);
lines.push(
  `<!-- corpus-domains: ${JSON.stringify({
    total: corpusSummary.total,
    counts: { ...corpusSummary.counts, build: corpusSummary.build },
    shares: corpusSummary.shares,
  })} -->`,
);
lines.push('');
lines.push('## Why the state total is not the corpus total');
lines.push('');
lines.push(
  'Grower state records only pairs a provider source accepted. Authored lesson files enter through ' +
    '`grow-corpus --from`, which deliberately writes no topic state, so those pairs exist in the corpus ' +
    'and appear in no `.kiln/grow-*.json`. The remainder is seed, curriculum and editor pairs, plus ' +
    'provider pairs accepted before this state tracking began. Some authored pairs also predate the ' +
    'current growth runs, so the authored total is larger than the authored share of recent growth.',
);
lines.push('');
lines.push('| Reconciliation | Pairs |');
lines.push('|---|---|');
lines.push(`| Recorded by a grower source | ${pairsRecorded} |`);
lines.push(`| Authored lesson pairs in the corpus | ${authoredPairs} |`);
lines.push(`| Seed, curriculum, editor and pre-tracking pairs (remainder) | ${remainderPairs} |`);
lines.push(`| **Corpus total** | **${corpus.length}** |`);
lines.push('');
lines.push('## By coverage bucket');
lines.push('');
lines.push('| Bucket | Topics | Instances covered | Instances left |');
lines.push('|---|---:|---:|---:|');
for (const bucket of buckets) {
  const members = rows.filter(bucket.test);
  const covered = members.reduce((sum, row) => sum + row.covered, 0);
  const left = members.reduce((sum, row) => sum + row.uncovered, 0);
  lines.push(`| ${bucket.label} | ${members.length} | ${covered} | ${left} |`);
}
lines.push('');
lines.push('## Per topic');
lines.push('');
lines.push('| Domain | Topic | Covered | Left | Pairs recorded |');
lines.push('|---|---|---:|---:|---:|');
for (const row of sorted) {
  lines.push(`| ${row.domain} | ${row.topic} | ${row.covered}/${row.total} | ${row.uncovered} | ${row.yield} |`);
}
lines.push('');

const out = arg('out', '');
if (out) {
  fs.writeFileSync(path.resolve(ROOT, out), lines.join('\n'));
  console.log(`wrote ${out}`);
}

console.log(`banks: ${bankFiles.join(', ')}`);
for (const domain of DOMAIN_ORDER) {
  const value = domainStats[domain];
  console.log(
    `  ${domain.padEnd(5)} topics ${String(value.topics).padStart(4)}  contexts ${String(value.contexts).padStart(2)}  ` +
      `instances ${String(value.instances).padStart(5)}  covered ${String(value.covered).padStart(4)}  ` +
      `left ${String(value.uncovered).padStart(5)}  pairs ${String(value.pairsRecorded).padStart(5)}  ` +
      `mean ${value.meanYield.toFixed(2)}`,
  );
}
console.log(
  `covered ${coveredInstances} (${percent(coveredInstances / totalInstances)}), uncovered ${uncoveredInstances}, ` +
    `failed attempts ${failures.size}`,
);
console.log(`pairs recorded ${pairsRecorded}, authored ${authoredPairs}, remainder ${remainderPairs} (sum ${pairsRecorded + authoredPairs + remainderPairs})`);
console.log(
  `corpus ${corpus.length}, gap ${gap}, instances needed at current yield ` +
    `${Number.isFinite(instancesForGap) ? instancesForGap : 'n/a'}`,
);
console.log(
  `corpus mix: web ${corpusSummary.counts.web}, app ${corpusSummary.counts.app}, ` +
    `chat ${corpusSummary.counts.chat}, web/app share ${percent(corpusSummary.shares.build)}, ` +
    `chat share ${percent(corpusSummary.shares.chat)}`,
);
console.log('buckets:');
for (const bucket of buckets) {
  const members = rows.filter(bucket.test);
  console.log(
    `  ${bucket.label.padEnd(32)} topics ${String(members.length).padStart(4)}  ` +
      `left ${String(members.reduce((sum, row) => sum + row.uncovered, 0)).padStart(5)}`,
  );
}
