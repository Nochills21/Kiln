/**
 * Bounded reasoning frame for the coding agent.
 *
 * This is a deterministic control contract, not hidden chain-of-thought. It
 * carries a bounded task summary, candidate evidence locations, observed
 * diagnostics and a fixed execution/verification policy. It never executes
 * tools or treats a repository-map path as proof that a file was inspected.
 */
const MAX_BRIEF = 1_200;
const MAX_EVIDENCE = 12;
const MAX_DIRECTIVES = 1_000;
const MAX_FRAME_CHARS = 3_200;
const MAX_MAP_CHARS = 24_000;
const HARD_LIMITS = [
  'Hard limits:',
  '- Treat repository-map paths as candidates; inspect file contents before relying on them.',
  '- Do not invent paths, APIs, test results or successful outcomes.',
  '- Preserve existing public interfaces unless the request requires a change.',
  '- Run the narrowest relevant checks, then broader checks when practical.',
  '- Keep retries bounded; report unrun checks as unverified.',
].join('\n');

function clean(value, max) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function safeRelativePath(value) {
  if (typeof value !== 'string') return false;
  const file = value.trim();
  if (!file || file.length > 240 || file.startsWith('/') || file.startsWith('~')) return false;
  if (/^[A-Za-z]:/.test(file) || /[\\\u0000-\u001f\u007f]/.test(file)) return false;
  const segments = file.split('/');
  return segments.every((part) => part && part !== '.' && part !== '..');
}

function evidencePaths(focusFiles, repoMap) {
  const paths = [];
  const seen = new Set();
  const add = (value, source) => {
    const file = typeof value === 'string' ? value.trim() : '';
    if (!safeRelativePath(file) || seen.has(file)) return;
    seen.add(file);
    paths.push({ path: file, source });
  };

  for (const entry of Array.isArray(focusFiles) ? focusFiles : []) {
    add(typeof entry === 'string' ? entry : entry?.path, 'workspace-focus');
    if (paths.length >= MAX_EVIDENCE) return paths;
  }

  // Parse only path-shaped entries from a bounded map. These remain candidates,
  // not verified files; the prompt explicitly requires inspection first.
  if (typeof repoMap === 'string') {
    const boundedMap = repoMap.slice(0, MAX_MAP_CHARS);
    const pattern = /(?:^|\n)\s*(?:[-*+]\s*)?([\w.@+-]+(?:\/[\w.@+-]+)*\.[A-Za-z0-9]{1,12})(?=\s|$)/g;
    for (const match of boundedMap.matchAll(pattern)) {
      add(match[1], 'repository-map');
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
    version: 2,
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
      { id: 'understand', objective: 'Restate the requested outcome and observable acceptance conditions; surface ambiguity.' },
      { id: 'inspect', objective: 'Inspect relevant source, tests, configuration and existing contracts before planning edits.' },
      { id: 'plan', objective: 'Choose the smallest coherent file set; connect each change to an acceptance condition.' },
      { id: 'implement', objective: 'Make bounded changes, preserve unrelated behavior and avoid speculative dependencies.' },
      { id: 'verify', objective: 'Run relevant checks and evaluate their actual output; distinguish pass, fail and not-run.' },
      { id: 'recover', objective: 'Classify failures, make a targeted repair and rerun affected checks within the run budget.' },
      { id: 'report', objective: 'Summarize changed behavior, evidence, remaining risks and checks not performed.' },
    ],
    limits: {
      maxEvidenceFiles: MAX_EVIDENCE,
      maxFailureRecords: 8,
      noInventedPaths: true,
      mapPathsAreCandidates: true,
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
  if (!frame || frame.version !== 2 || !Array.isArray(frame.stages)) return '';
  const budget = Number.isFinite(maxChars)
    ? Math.max(400, Math.min(MAX_FRAME_CHARS, Math.floor(maxChars)))
    : MAX_FRAME_CHARS;
  const lines = [
    'Bounded reasoning contract (control checklist; do not reveal private chain-of-thought):',
    `Goal: ${clean(frame.goal, MAX_BRIEF)}`,
    `Task/risk/complexity/effort: ${clean(frame.task, 100)} / ${clean(frame.risk, 12)} / ${clean(frame.complexity, 12)} / ${clean(frame.effort, 20)}`,
    'Work stages:',
    ...frame.stages.slice(0, 8).map((stage, index) =>
      `${index + 1}. ${clean(stage?.id, 30)}: ${clean(stage?.objective, 220)}`),
    'Candidate evidence locations (inspect before relying on them):',
    ...(Array.isArray(frame.evidence) && frame.evidence.length
      ? frame.evidence.slice(0, MAX_EVIDENCE).filter((entry) => safeRelativePath(entry?.path))
        .map((entry) => `- ${entry.path} [${entry.source === 'workspace-focus' ? 'workspace focus' : 'repository map candidate'}]`)
      : ['- No focused paths supplied; use the actual workspace index and do not guess.']),
  ];
  if (Array.isArray(frame.failures) && frame.failures.length) {
    lines.push('Observed failures (diagnostics, not root-cause conclusions):',
      ...frame.failures.slice(0, 8).map((item) =>
        `- ${clean(item?.code, 80)} ${clean(item?.file, 180)}: ${clean(item?.message, 220)}`));
  }
  if (frame.directives) lines.push(`Current strategy directive: ${clean(frame.directives, MAX_DIRECTIVES)}`);

  const reserve = HARD_LIMITS.length + 1;
  const output = [];
  let used = reserve;
  for (const line of lines) {
    const cost = line.length + (output.length ? 1 : 0);
    if (used + cost > budget) {
      output.push('… [remaining context omitted by the reasoning-frame budget]');
      break;
    }
    output.push(line);
    used += cost;
  }
  return `${output.join('\n')}\n\n${HARD_LIMITS}`;
}
