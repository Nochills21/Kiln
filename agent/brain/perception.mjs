/**
 * Perception: turn a free-text brief into a deterministic reading of what the
 * user is asking for, before any model is called.
 *
 * This is deliberately lexical, not a model call. Perception is cheap, it must
 * be reproducible in tests, and its failure mode is a recorded assumption
 * rather than a confident guess. Downstream the router uses `risk`, `scope` and
 * `complexity` to choose effort, and the planner receives the constraints and
 * the assumptions so it cannot silently reinterpret the request.
 */

const FILE_RE =
  /\b[\w.-]+(?:\/[\w.-]+)+\.[a-z]{1,4}\b|\b[\w-]+\.(?:tsx?|jsx?|mjs|cjs|json|css|html|sql|md|yaml|yml|toml|py|go|rs|rb|java|sh)\b/gi;
const BACKTICK_RE = /`([^`\n]{1,80})`/g;
const QUOTED_RE = /"([^"\n]{1,80})"|'([^'\n]{1,80})'/g;
const VERB_RE =
  /\b(add|build|create|implement|make|scaffold|generate|wire|update|change|adjust|tweak|edit|replace|remove|delete|drop|rename|move|extract|refactor|fix|repair|debug|resolve|handle|improve|polish|optimi[sz]e|test|migrate|upgrade|downgrade|install|configure|document|explain|describe|review|audit|compare)\b/gi;
const STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'so', 'to', 'of', 'in', 'on', 'at', 'for', 'with', 'from',
  'by', 'as', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'it', 'this', 'that', 'these',
  'those', 'i', 'we', 'you', 'they', 'he', 'she', 'my', 'our', 'your', 'their', 'me', 'us', 'them',
  'do', 'does', 'did', 'can', 'could', 'should', 'would', 'will', 'shall', 'may', 'might', 'must',
  'have', 'has', 'had', 'not', 'no', 'yes', 'please', 'just', 'also', 'then', 'than', 'there',
  'here', 'when', 'where', 'why', 'how', 'what', 'which', 'who', 'into', 'onto', 'over', 'under',
  'up', 'down', 'out', 'about', 'like', 'some', 'any', 'all', 'more', 'most', 'very', 'too', 'get',
  'gets', 'got', 'need', 'needs', 'want', 'wants', 'make', 'makes', 'use', 'using', 'work', 'works',
]);

const RISK_HIGH =
  /\b(auth|authn|authz|oauth|session|password|credential|secret|token|permission|role|rbac|payment|payments|stripe|billing|invoice|card\s+number|cvv|migration|migrate|schema|database|sql|d1|r2|delete|drop|purge|deploy|production|release|infra|terraform|docker|kubernetes|security|encrypt|decrypt|cors|csrf|xss|sanitiz)\b/gi;
const RISK_MEDIUM =
  /\b(public\s+api|api|endpoint|contract|types?|shared|refactor|rename|dependency|package|upgrade|build\s+config|ci|test\s+suite|cache|queue|worker)\b/gi;
// These are used with `.test`, so they must not be global: a global regex keeps
// `lastIndex` between calls and would answer differently on the same brief.
const MULTI_SCOPE =
  /\b(all|every|across|entire|whole|repo|repository|codebase|project-wide|everywhere|multiple\s+files|several\s+files)\b/i;
const SINGLE_SCOPE =
  /\b(typo|label|text|copy|button|heading|color|colour|spacing|padding|margin|font|title|link|icon|placeholder|one\s+file|this\s+file)\b/i;
const UI_TERMS =
  /\b(ui|ux|page|website|site|web app|app|dashboard|component|layout|hero|card|form|modal|dialog|drawer|navigation|nav|menu|button|input|table|grid|css|scss|tailwind|style|styles|typography|font|colour|color|palette|spacing|padding|margin|alignment|aligned|misaligned|overflow|clipped|responsive|mobile|desktop|breakpoint|viewport|accessibility|aria|contrast|polish|redesign|makeover|landing|frontend|front-end)\b/i;
const UI_GREENFIELD =
  /\b(?:build|create|make|scaffold|design|generate)\b[\s\S]{0,80}\b(?:website|site|web app|app|page|dashboard|landing page|portfolio|storefront|ui)\b/i;
const UI_POLISH =
  /\b(polish|redesign|makeover|looks?|look|visual|aesthetic|style|styling|font|typography|colour|color|palette|spacing|alignment|aligned|responsive|mobile|contrast|beautiful|modern|generic|sloppy|ugly|clean up the design)\b/i;
const UI_VISUAL_BUG =
  /\b(misaligned|overflow(?:ing|s)?|clipped|clipping|overlap(?:ping|s)?|broken layout|layout is broken|dead button|button does(?:n't| not) work|nothing happens|off[- ]screen|too small|unreadable|low contrast|jumps?|shift(?:ing|s)?)\b/i;

const VERBS = {
  build: /\b(add|build|create|implement|make|scaffold|generate|wire|set\s+up)\b/i,
  fix: /\b(fix|bug|broken|error|failing|failure|crash|regression|repair|debug|resolve|handle|not\s+working|doesn'?t\s+work)\b/i,
  refactor: /\b(refactor|rename|move|extract|reorgani[sz]e|simplif|clean\s+up|restructure|migrate|upgrade|split)\b/i,
  modify: /\b(update|change|adjust|tweak|edit|replace|remove|delete|drop|improve|polish|optimi[sz]e|document|test|configure)\b/i,
  explain: /^(what|why|how\s+does|how\s+do|explain|describe|review|audit|compare|summari[sz]e|walk\s+me)\b/i,
};

function normalize(value) {
  return String(value ?? '').replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').trim();
}

function unique(values, limit) {
  return [...new Set(values)].slice(0, limit);
}

function sentences(text) {
  return text
    .split(/(?<=[.!?;])\s+|\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function words(text) {
  return text.toLowerCase().match(/[a-z0-9][a-z0-9'’-]*/g) || [];
}

function clamp(value) {
  return Math.max(0, Math.min(1, Math.round(value * 100) / 100));
}

/** Extract path-like and package-like signals. */
export function extractSignals(text) {
  const files = unique(
    (text.match(FILE_RE) || []).map((value) => value.replace(/\\/g, '/')).filter((value) => !value.includes('://')),
    12,
  );
  const quoted = [...text.matchAll(BACKTICK_RE), ...text.matchAll(QUOTED_RE)].map(
    (match) => (match[1] || match[2] || '').trim(),
  );
  const packages = unique(
    quoted.filter((value) => /^@?[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9._-]+)?$/i.test(value) && !value.includes(' ')),
    8,
  );
  const verbs = unique((text.match(VERB_RE) || []).map((value) => value.toLowerCase()), 10);
  return { files, packages, verbs };
}

/** Sentences that state a rule the change must respect. */
export function extractConstraints(text) {
  const rules =
    /\b(must|must not|never|only|without|keep|preserve|do not|don't|should not|shouldn't|avoid|ensure|require[sd]?|exactly|at least|at most|no more than)\b/i;
  return unique(
    sentences(text)
      .filter((line) => rules.test(line))
      .map((line) => line.slice(0, 300)),
    6,
  );
}

function detectIntent(text, signals) {
  if (VERBS.fix.test(text)) return 'fix';
  if (VERBS.refactor.test(text)) return 'refactor';
  if (VERBS.explain.test(text) && !VERBS.build.test(text) && !VERBS.modify.test(text)) return 'explain';
  if (VERBS.build.test(text)) return 'build';
  if (VERBS.modify.test(text)) return 'modify';
  return signals.files.length ? 'modify' : 'build';
}

function detectScope(text, signals) {
  if (MULTI_SCOPE.test(text) || signals.files.length >= 3) return 'multi';
  if (signals.files.length === 1 || SINGLE_SCOPE.test(text)) return 'single';
  return 'focused';
}

function detectUi(text, intent, signals) {
  const uiTerm = UI_TERMS.test(text);
  const fileIsUi = (signals.files || []).some((file) => /\.(?:html?|css|scss|sass|less|jsx|tsx|vue|svelte)$/i.test(file));
  const isUi = uiTerm || fileIsUi;
  return {
    isUi,
    greenfield: isUi && UI_GREENFIELD.test(text),
    polish: isUi && UI_POLISH.test(text),
    visualBug: isUi && (UI_VISUAL_BUG.test(text) || (intent === 'fix' && uiTerm)),
    target: null,
  };
}

function selectionContext(selection) {
  if (!selection || typeof selection !== 'object') return null;
  const box = selection.box || {};
  const computed = selection.computed || {};
  return {
    tag: String(selection.tag || '').slice(0, 40),
    role: String(selection.role || '').slice(0, 60),
    name: String(selection.name || '').slice(0, 200),
    text: String(selection.text || '').slice(0, 300),
    selector: String(selection.selector || '').slice(0, 300),
    component: String(selection.component || '').slice(0, 200),
    box: {
      x: Number(box.x) || 0,
      y: Number(box.y) || 0,
      width: Number(box.width) || 0,
      height: Number(box.height) || 0,
    },
    computed: Object.fromEntries(
      ['display', 'position', 'color', 'backgroundColor', 'fontSize', 'padding', 'margin', 'zIndex'].map(
        (key) => [key, String(computed[key] || '').slice(0, 100)],
      ),
    ),
  };
}

function detectRisk(text) {
  const high = unique(text.match(RISK_HIGH) || [], 6).map((value) => value.toLowerCase());
  if (high.length) return { level: 'high', terms: high };
  const medium = unique(text.match(RISK_MEDIUM) || [], 6).map((value) => value.toLowerCase());
  if (medium.length) return { level: 'medium', terms: medium };
  return { level: 'low', terms: [] };
}

/**
 * Read a brief. Never throws on odd input, never invents a missing field, and
 * records every inference it makes so a later phase can contradict it.
 */
export function perceive(brief, { maxChars = 8_000, selection = null, telemetry = null } = {}) {
  const original = normalize(brief);
  if (!original) {
    return {
      brief: '',
      intent: 'build',
      scope: 'focused',
      risk: 'low',
      complexity: 0.5,
      constraints: [],
      assumptions: ['The brief was empty; assuming a small, self-contained change.'],
      questions: ['What should Kiln change, and where?'],
      signals: { files: [], packages: [], verbs: [] },
      keywords: [],
      truncated: false,
      words: 0,
    };
  }

  const truncated = original.length > maxChars;
  const text = truncated ? original.slice(0, maxChars) : original;
  const tokens = words(text);
  const signals = extractSignals(text);
  const intent = detectIntent(text, signals);
  const scope = detectScope(text, signals);
  const risk = detectRisk(text);
  const constraints = extractConstraints(text);
  const ui = detectUi(text, intent, signals);
  const picked = selectionContext(selection || telemetry?.selection);
  if (picked) {
    ui.isUi = true;
    ui.target = picked;
    constraints.push(
      `Target the selected ${picked.tag || 'element'}${picked.role ? ` (${picked.role})` : ''}${
        picked.name ? ` named "${picked.name}"` : ''
      }${picked.selector ? ` at ${picked.selector}` : ''}; do not reinterpret the request against another element.`,
    );
  }
  if (telemetry?.layout?.horizontalOverflow) {
    ui.visualBug = true;
  }

  let complexity = 0;
  if (intent === 'build') complexity += 0.25;
  else if (intent === 'refactor') complexity += 0.3;
  else if (intent === 'fix') complexity += 0.15;
  else if (intent === 'modify') complexity += 0.1;
  if (risk.level === 'high') complexity += 0.3;
  else if (risk.level === 'medium') complexity += 0.1;
  if (scope === 'multi') complexity += 0.25;
  else if (scope === 'single') complexity -= 0.1;
  if (signals.files.length >= 3) complexity += 0.15;
  if (tokens.length > 200) complexity += 0.1;
  else if (tokens.length > 80) complexity += 0.05;
  if (constraints.length >= 3) complexity += 0.05;
  if (ui.isUi) complexity += 0.1;
  if (ui.greenfield) complexity += 0.15;
  if (ui.polish) complexity += 0.1;
  if (ui.visualBug) complexity += 0.05;
  complexity = clamp(complexity);

  const assumptions = [];
  const questions = [];
  if (!signals.files.length) {
    assumptions.push('No file was named; the workspace index decides which files are relevant.');
  }
  if (picked && !picked.selector && !picked.component) {
    assumptions.push('The selected element has no source selector or component hint; its copied text and role are the target.');
  }
  if (telemetry && telemetry.status && telemetry.status !== 'clean') {
    assumptions.push(`The live preview reported ${telemetry.status} state; its telemetry is part of the diagnosis.`);
  }
  if (intent === 'fix' && !/\b(error|exception|trace|stack|fail|fail(?:s|ed|ing)|ts\d{4}|line\s+\d+)\b/i.test(text)) {
    assumptions.push('No failing output was quoted; assuming the project verification is the target.');
  }
  if (intent === 'explain' || intent === 'build' || intent === 'modify') {
    // Nothing to assume: these are explicit operations.
  } else if (intent === 'fix' && scope === 'multi') {
    assumptions.push('A multi-file fix will be planned before any edit; unrelated files are left alone.');
  }
  if (truncated) {
    assumptions.push(`The brief was ${original.length} characters; only the first ${maxChars} were read.`);
  }
  if (tokens.length < 3) questions.push('What outcome should change, and where?');
  else if (/^(it|this|that|they|these|those)\b/i.test(text) && !signals.files.length) {
    questions.push('Which file or feature does the brief refer to?');
  } else if (!signals.files.length && /\b(it|this|that|these|those)\b/i.test(text) && tokens.length <= 8) {
    questions.push('Which file or feature does the brief refer to?');
  } else if (
    !signals.files.length &&
    /\b(better|nicer|cleaner|improve|polish|modern|pretty|good|work)\b/i.test(text) &&
    tokens.length <= 8
  ) {
    questions.push('What specifically should change, and what would make it count as done?');
  } else if (!signals.verbs.length && tokens.length < 8) {
    questions.push('What should Kiln change or produce?');
  }

  const keywords = unique(
    tokens.filter((token) => token.length > 2 && !STOPWORDS.has(token)),
    12,
  );

  return {
    brief: text,
    intent,
    scope,
    risk: risk.level,
    riskTerms: risk.terms,
    complexity,
    constraints,
    assumptions,
    questions,
    signals,
    keywords,
    ui,
    selection: picked,
    telemetry: telemetry || null,
    truncated,
    words: tokens.length,
  };
}

/** A compact, model-facing summary. Deterministic and bounded. */
export function perceptionBrief(perception) {
  if (!perception) return '';
  const lines = [
    `intent: ${perception.intent}`,
    `scope: ${perception.scope}`,
    `risk: ${perception.risk}${perception.riskTerms?.length ? ` (${perception.riskTerms.join(', ')})` : ''}`,
    `complexity: ${perception.complexity}`,
  ];
  if (perception.signals?.files?.length) lines.push(`files named: ${perception.signals.files.join(', ')}`);
  if (perception.ui?.isUi) {
    lines.push(
      `ui: greenfield=${perception.ui.greenfield}, polish=${perception.ui.polish}, visual-bug=${perception.ui.visualBug}`,
    );
  }
  if (perception.selection) {
    const picked = perception.selection;
    lines.push(
      `selected target: <${picked.tag || 'element'}>${picked.role ? ` role=${picked.role}` : ''}${
        picked.name ? ` name="${picked.name}"` : ''
      }${picked.selector ? ` selector=${picked.selector}` : ''}`,
    );
  }
  if (perception.constraints?.length) {
    lines.push(`constraints:\n${perception.constraints.map((rule) => `- ${rule}`).join('\n')}`);
  }
  if (perception.assumptions?.length) {
    lines.push(`assumptions:\n${perception.assumptions.map((item) => `- ${item}`).join('\n')}`);
  }
  return lines.join('\n');
}
