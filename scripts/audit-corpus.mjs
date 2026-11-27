import fs from 'node:fs';
import path from 'node:path';
import { summarizeCorpus } from './domains.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const corpus = JSON.parse(fs.readFileSync(path.join(ROOT, 'model/corpus.json'), 'utf8'));
const normalize = (value) => String(value).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const wordSet = (value) => new Set(normalize(value).split(' ').filter(Boolean));
const jaccard = (left, right) => {
  let shared = 0;
  for (const word of left) if (right.has(word)) shared += 1;
  const union = left.size + right.size - shared;
  return union ? shared / union : 0;
};

const STOPWORDS = new Set(`a an the and or but to for in on of with at by from is are was were be been
do does did can should would could i my me we our you your it its this that these those how what why
when where which who not no so if as than`.split(/\s+/));

const docs = corpus.map((pair, index) => ({
  index,
  prompt: pair.prompt,
  words: wordSet(pair.prompt),
  content: [...wordSet(pair.prompt)].filter((word) => !STOPWORDS.has(word)),
  domain: pair.domain || '(none)',
  teacher: pair.teacher || '(none)',
}));

// Exact prompt duplicates.
const exact = new Map();
for (const doc of docs) {
  const key = normalize(doc.prompt);
  if (!exact.has(key)) exact.set(key, []);
  exact.get(key).push(doc.index);
}
const exactGroups = [...exact.values()].filter((group) => group.length > 1);

// Candidate blocking on shared content words, then exact Jaccard. Pairs are
// collected once (other < doc.index is skipped) and clustered with union-find.
const postings = new Map();
for (const doc of docs) {
  for (const token of doc.content) {
    if (!postings.has(token)) postings.set(token, []);
    postings.get(token).push(doc.index);
  }
}
const pairs = [];
for (const doc of docs) {
  const counts = new Map();
  for (const token of doc.content) {
    const list = postings.get(token);
    if (!list || list.length > 2000) continue;
    for (const other of list) {
      if (other < doc.index) continue;
      counts.set(other, (counts.get(other) || 0) + 1);
    }
  }
  for (const [other, sharedContent] of counts) {
    if (other === doc.index || sharedContent < 1) continue;
    const otherDoc = docs[other];
    // Shared content is a lower bound only when content tokens equal words;
    // calculate the real Jaccard from the full word sets.
    const shared = [...doc.words].filter((word) => otherDoc.words.has(word)).length;
    const union = doc.words.size + otherDoc.words.size - shared;
    const score = union ? shared / union : 0;
    if (score >= 0.6) pairs.push({ a: doc.index, b: other, score });
  }
}
pairs.sort((left, right) => right.score - left.score);

function clustersAt(threshold) {
  const parent = new Map();
  const find = (value) => {
    if (!parent.has(value)) parent.set(value, value);
    let root = value;
    while (parent.get(root) !== root) root = parent.get(root);
    parent.set(value, root);
    return root;
  };
  const union = (left, right) => {
    const a = find(left);
    const b = find(right);
    if (a !== b) parent.set(a, b);
  };
  const selected = pairs.filter((pair) => pair.score >= threshold);
  for (const pair of selected) union(pair.a, pair.b);
  const groups = new Map();
  for (const pair of selected) {
    for (const index of [pair.a, pair.b]) {
      const root = find(index);
      if (!groups.has(root)) groups.set(root, new Set());
      groups.get(root).add(index);
    }
  }
  const clusters = [...groups.values()]
    .map((set) => [...set].sort((a, b) => a - b))
    .filter((group) => group.length > 1)
    .sort((left, right) => right.length - left.length);
  return { pairs: selected.length, clusters, clusteredPairs: clusters.reduce((sum, g) => sum + g.length, 0) };
}

const near = Object.fromEntries([0.9, 0.8, 0.75, 0.7, 0.6].map((t) => [t, clustersAt(t)]));
const answerWords = corpus.map((pair) => wordSet(pair.answer));
const answerNormalized = corpus.map((pair) => normalize(pair.answer));
for (const [threshold, data] of Object.entries(near)) {
  const selected = pairs.filter((pair) => pair.score >= Number(threshold));
  data.identicalAnswerPairs = selected.filter(
    (pair) => answerNormalized[pair.a] === answerNormalized[pair.b],
  ).length;
  data.nearAnswerPairs = selected.filter(
    (pair) => jaccard(answerWords[pair.a], answerWords[pair.b]) >= 0.8,
  ).length;
  data.sameDomainPairs = selected.filter(
    (pair) => (corpus[pair.a].domain || '(none)') === (corpus[pair.b].domain || '(none)'),
  ).length;
}

// Cleanup preview: within each near-duplicate cluster, keep one pair per
// distinct answer. This preserves template siblings that answer different
// subjects and removes only the same-answer repeats.
function cleanupPreview(threshold, extraRemove = []) {
  const remove = new Set(extraRemove);
  const samples = [];
  for (const cluster of near[threshold].clusters) {
    const byAnswer = new Map();
    for (const index of cluster) {
      const key = answerNormalized[index];
      if (!byAnswer.has(key)) byAnswer.set(key, []);
      byAnswer.get(key).push(index);
    }
    for (const group of byAnswer.values()) {
      if (group.length < 2) continue;
      for (const index of group.slice(1)) remove.add(index);
      if (samples.length < 5) {
        samples.push({
          keep: group[0],
          remove: group.slice(1),
          prompts: group.map((index) => corpus[index].prompt),
          answer: corpus[group[0]].answer.slice(0, 180),
        });
      }
    }
  }
  const kept = corpus.filter((_, index) => !remove.has(index));
  const removedByDomain = { '(none)': 0, web: 0, app: 0, chat: 0 };
  for (const index of remove) removedByDomain[corpus[index].domain || '(none)'] += 1;
  return {
    threshold,
    removed: remove.size,
    kept: kept.length,
    extraRemoved: extraRemove.length,
    removedByDomain,
    projected: summarizeCorpus(kept),
    samples,
  };
}

// Exact duplicate answers are a different signal: repeated boilerplate answers
// for distinct prompts.
const answerMap = new Map();
corpus.forEach((pair, index) => {
  const key = normalize(pair.answer);
  if (!answerMap.has(key)) answerMap.set(key, []);
  answerMap.get(key).push(index);
});
const answerGroups = [...answerMap.values()]
  .filter((group) => group.length > 1)
  .sort((left, right) => right.length - left.length);

// Eval and blind-set contamination.
const SETS = {
  main: 'eval/set.json',
  fresh: 'eval/fresh.json',
  calib: 'eval/calib.json',
  blindHoldout: 'eval/blind-holdout.json',
  blindAliases: 'eval/blind-aliases.json',
  blind240: 'eval/blind-240.json',
};
const evalRows = [];
for (const [name, relative] of Object.entries(SETS)) {
  const payload = JSON.parse(fs.readFileSync(path.join(ROOT, relative), 'utf8'));
  for (const testCase of payload.cases || []) {
    if (typeof testCase.prompt !== 'string') continue;
    evalRows.push({
      set: name,
      id: testCase.id || `${name}:${evalRows.length}`,
      prompt: testCase.prompt,
      words: wordSet(testCase.prompt),
    });
  }
}
const exactEval = new Map(evalRows.map((row) => [normalize(row.prompt), row]));
const contamination = [];
for (const doc of docs) {
  const exactRow = exactEval.get(normalize(doc.prompt));
  if (exactRow) contamination.push({ ...exactRow, corpus: doc.index, score: 1, kind: 'exact' });
  for (const row of evalRows) {
    if (row.prompt === doc.prompt) continue;
    const score = jaccard(doc.words, row.words);
    if (score >= 0.7) contamination.push({ ...row, corpus: doc.index, score, kind: 'near' });
  }
}
contamination.sort((left, right) => right.score - left.score);
const contaminationBySet = {};
for (const name of Object.keys(SETS)) {
  const rows = contamination.filter((row) => row.set === name);
  contaminationBySet[name] = {
    exact: rows.filter((row) => row.kind === 'exact').length,
    near07: rows.length,
    near08: rows.filter((row) => row.score >= 0.8).length,
    worst: rows.slice(0, 5).map((row) => ({
      corpus: row.corpus,
      corpusPrompt: corpus[row.corpus].prompt,
      evalId: row.id,
      evalPrompt: row.prompt,
      score: Number(row.score.toFixed(3)),
      kind: row.kind,
    })),
  };
}

// Domain and teacher distribution.
const summary = summarizeCorpus(corpus);
const explicitDomain = {};
const domainTeacher = {};
const slices = [];
const sliceSize = 5000;
for (let start = 0; start < corpus.length; start += sliceSize) {
  const slice = corpus.slice(start, start + sliceSize);
  const counts = { '(none)': 0, web: 0, app: 0, chat: 0 };
  for (const pair of slice) counts[pair.domain || '(none)'] += 1;
  slices.push({ start, end: start + slice.length, counts });
}
for (const pair of corpus) {
  const domain = pair.domain || '(none)';
  explicitDomain[domain] = (explicitDomain[domain] || 0) + 1;
  const teacher = pair.teacher || '(none)';
  if (!domainTeacher[teacher]) domainTeacher[teacher] = {};
  domainTeacher[teacher][domain] = (domainTeacher[teacher][domain] || 0) + 1;
}

const report = {
  total: corpus.length,
  summary,
  exactPromptDuplicates: {
    groups: exactGroups.length,
    pairs: exactGroups.reduce((sum, group) => sum + group.length, 0),
    examples: exactGroups.slice(0, 5).map((group) => ({
      count: group.length,
      prompts: group.slice(0, 3).map((index) => corpus[index].prompt),
    })),
  },
  nearDuplicatePrompts: Object.fromEntries(
    Object.entries(near).map(([threshold, data]) => [
      threshold,
      {
        pairs: data.pairs,
        clusters: data.clusters.length,
        clusteredPairs: data.clusteredPairs,
        identicalAnswerPairs: data.identicalAnswerPairs,
        nearAnswerPairs: data.nearAnswerPairs,
        sameDomainPairs: data.sameDomainPairs,
        largest: data.clusters.slice(0, 5).map((group) => ({
          size: group.length,
          items: group.slice(0, 6).map((index) => ({
            index,
            prompt: corpus[index].prompt,
            domain: corpus[index].domain || '(none)',
            teacher: corpus[index].teacher || '(none)',
          })),
        })),
      },
    ]),
  ),
  topNearPairs: pairs.slice(0, 15).map((pair) => ({
    score: Number(pair.score.toFixed(3)),
    identicalAnswer: answerNormalized[pair.a] === answerNormalized[pair.b],
    a: { index: pair.a, prompt: corpus[pair.a].prompt, domain: corpus[pair.a].domain || '(none)' },
    b: { index: pair.b, prompt: corpus[pair.b].prompt, domain: corpus[pair.b].domain || '(none)' },
  })),
  cleanupPreview: {
    [0.75]: cleanupPreview(
      0.75,
      contamination.filter((row) => row.set.startsWith('blind')).map((row) => row.corpus),
    ),
    [0.7]: cleanupPreview(
      0.7,
      contamination.filter((row) => row.set.startsWith('blind')).map((row) => row.corpus),
    ),
  },
  templateHotspots: {
    clustersAt075: near[0.75].clusters.length,
    clusters5Plus: near[0.75].clusters.filter((group) => group.length >= 5).length,
    clusters6Plus: near[0.75].clusters.filter((group) => group.length >= 6).length,
    pairsIn5Plus: near[0.75].clusters
      .filter((group) => group.length >= 5)
      .reduce((sum, group) => sum + group.length, 0),
  },
  exactAnswerDuplicates: {
    groups: answerGroups.length,
    pairs: answerGroups.reduce((sum, group) => sum + group.length, 0),
    largest: answerGroups.slice(0, 5).map((group) => ({
      count: group.length,
      answer: corpus[group[0]].answer.slice(0, 160),
      prompts: group.slice(0, 4).map((index) => corpus[index].prompt),
    })),
  },
  evalContamination: contaminationBySet,
  contaminationTotals: {
    exact: contamination.filter((row) => row.kind === 'exact').length,
    near08: contamination.filter((row) => row.score >= 0.8).length,
    near07: contamination.length,
    blindOnly: contamination.filter((row) => row.set.startsWith('blind')).length,
  },
  domain: {
    summary,
    explicit: explicitDomain,
    slices,
    byTeacher: domainTeacher,
  },
  provenance: {
    rewriteOf: corpus.filter((pair) => pair.rewriteOf).length,
    paraphrasedBy: corpus.filter((pair) => pair.paraphrasedBy).length,
    derivedFrom: corpus.filter((pair) => pair.derivedFrom).length,
    rewriteSourcesInEval: corpus
      .filter((pair) => pair.rewriteOf && exactEval.has(normalize(pair.rewriteOf)))
      .map((pair) => ({ source: pair.rewriteOf, eval: exactEval.get(normalize(pair.rewriteOf)) })),
    rewriteSourcesInCorpus: corpus
      .map((pair, index) => ({ pair, index }))
      .filter(({ pair }) => pair.rewriteOf)
      .map(({ pair, index }) => {
        const source = corpus.findIndex((other) => other.prompt === pair.rewriteOf);
        return {
          rewrite: index,
          rewritePrompt: pair.prompt,
          source,
          sourcePrompt: source >= 0 ? corpus[source].prompt : null,
          sameAnswer: source >= 0 && normalize(corpus[source].answer) === normalize(pair.answer),
        };
      }),
  },
};

fs.mkdirSync(path.join(ROOT, '.kiln'), { recursive: true });
fs.writeFileSync(path.join(ROOT, '.kiln/corpus-audit.json'), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
