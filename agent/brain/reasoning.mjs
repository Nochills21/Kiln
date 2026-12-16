/**
 * Bounded reasoning frame for the coding agent.
 *
 * This is a deterministic control contract, not hidden chain-of-thought:
 * it records the task, available evidence, ordered work stages and hard limits
 * that the model must respect. It never invents repository facts or executes
 * tools.
 */
const MAX_BRIEF = 1_200;
const MAX_EVIDENCE = 12;
const MAX_DIRECTIVES = 1_000;
const MAX_FRAME_CHARS = 3_200;

function clean(value, max) {
  return String(value ?? '').replace(/\u0000/g, '').trim().slice(0, max);
}

function safeRelativePath(file) {
  return Boolean(file)
    && !file.startsWith('/')
    && !/^[A-Za-z]:/.test(file)
    && !file.includes('\\\\')
    && !file.includes('\\u0000')
    && file.split('/').every((part) => part && part !== '.' && part !== '..');
}

function evidencePaths(focusFiles, repoMap) {
  const paths = [];
  const seen = new Set();
  for (const entry of Array.isArray(focusFiles) ? focusFiles : []) {
    const value = typeof entry === 'string' ? entry : entry?.path;
    const file = clean(value, 240);
    if (!safeRelativePath(file) || seen.has(file)) continue;
    seen.add(file);
    paths.push({ path: file, source: 'workspace-focus' });
    if (paths.length >= MAX_EVIDENCE) return paths;
  }
  // The map is evidence only as a bounded source of candidate paths. Do not
  // parse arbitrary prose into claims about file contents.
  if (!paths.length && typeof repoMap === 'string') {
    for (const match of repoMap.matchAll(/(?:^|\n)\s*[-*]?\s*([\w./-]+\.[A-Za-z0-9]+)(?=\s|$)/g)) {
      const file = clean(match[1], 240);
      if (!file || file.startsWith('../') || file.includes('/../') || seen.has(file)) continue;
      seen.add(file);
      paths.push({ path: file, source: 'repository-map' });
      if (paths.length >= MAX_EVIDENCE) break;
    }
  }
  return paths;
}

export function createReasoningFrame({
  brief,
  perception = {},
  policy = {},
  repoMap = '',
  focusFiles = [],
  diagnostics = [],
  directives = '',
  attempt = 0,
} = {}) {
  const risk = ['low', 'medium', 'high'].includes(perception.risk) ? perception.risk : 'unknown';
  const complexity = ['low', 'medium', 'high'].includes(perception.complexity)
    ? perception.complexity : 'unknown';
  const evidence = evidencePaths(focusFiles, repoMap);
  const failures = (Array.isArray(diagnostics) ? diagnostics : [])
    .slice(0, 8)
    .map((item) => ({
      code: clean(item?.code || 'DIAGNOSTIC', 80),
      file: clean(item?.file || '', 180),
      message: clean(item?.message || '', 220),
    }));
  const frame = {
    version: 1,
    goal: clean(brief, MAX_BRIEF),
    task: clean(perception.intent || perception.scope || 'software-change', 100),
    risk,
    complexity,
    effort: clean(policy.tier || 'standard', 20),
    attempt: Math.max(0, Math.min(20, Number.isInteger(attempt) ? attempt : 0)),
    evidence,
    failures,
    directives: clean(directives, MAX_DIRECTIVES),
    stages: [
      { id: 'understand', objective: 'Restate the requested outcome and acceptance conditions; identify ambiguity rather than guessing.' },
      { id: 'inspect', objective: 'Use only supplied workspace evidence; inspect relevant existing contracts before proposing edits.' },
      { id: 'plan', objective: 'Choose the smallest coherent file set and explain dependencies through the blueprint.' },
      { id: 'implement', objective: 'Make bounded changes that preserve unrelated behavior and existing public interfaces.' },
      { id: 'verify', objective: 'Treat executable checks and observed diagnostics as evidence; do not claim success without them.' },
      { id: 'recover', objective: 'If verification fails, classify the failure, make one targeted repair, and re-run the relevant checks.' },
    ],
    limits: {
      maxEvidenceFiles: MAX_EVIDENCE,
      maxFailureRecords: 8,
      noInventedPaths: true,
      noUnverifiedClaims: true,
      noUnboundedRetries: true,
      modelMustNotExecuteTools: true,
    },
  };
  return Object.freeze({
    ...frame,
    evidence: Object.freeze(evidence.map((entry) => Object.freeze(entry))),
    failures: Object.freeze(failures.map((entry) => Object.freeze(entry))),
    stages: Object.freeze(frame.stages.map((entry) => Object.freeze(entry))),
    limits: Object.freeze(frame.limits),
  });
}

export function reasoningFramePrompt(frame, { maxChars = MAX_FRAME_CHARS } = {}) {
  if (!frame || frame.version !== 1 || !Array.isArray(frame.stages)) return '';
  const lines = [
    'Bounded reasoning contract (control checklist, not a request to reveal private chain-of-thought):',
    `Goal: ${clean(frame.goal, MAX_BRIEF)}`,
    `Task/risk/complexity/effort: ${frame.task} / ${frame.risk} / ${frame.complexity} / ${frame.effort}`,
    'Work stages:',
    ...frame.stages.map((stage, index) => `${index + 1}. ${stage.id}: ${stage.objective}`),
    'Grounded candidate files:',
    ...(frame.evidence.length ? frame.evidence.map((entry) => `- ${entry.path} [${entry.source}]`) : ['- No focused files supplied; inspect the repository map and avoid guessing paths.']),
    'Hard limits: do not invent paths or APIs; do not claim checks passed unless they ran; keep retries bounded.',
  ];
  if (frame.failures.length) {
    lines.push('Observed failures:', ...frame.failures.map((item) => `- ${item.code} ${item.file}: ${item.message}`));
  }
  if (frame.directives) lines.push(`Current strategy directive: ${frame.directives}`);
  return lines.join('\n').slice(0, Math.max(400, Math.min(MAX_FRAME_CHARS, maxChars)));
}
