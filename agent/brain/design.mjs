import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createUIDefect } from './ui-defects.mjs';

/**
 * DesignArchitect + DesignLinter.
 *
 * A model cannot make a coherent visual system from "make it modern", so the
 * runtime decides a domain-matched visual direction in code before the builder
 * writes a component. The brief is a contract: semantic tokens that pass WCAG
 * AA, a type scale, a spacing rhythm, responsive behaviour, required component
 * states and media discipline. It is persisted per workspace so later edits
 * stay inside the same visual language.
 *
 * The linter is deliberately static and zero-LLM. It catches the cheap,
 * objective failures before a browser is launched.
 */

const DESIGN_FILE = path.join('.kiln', 'brain', 'project-knowledge.json');
const UI_EXT = new Set(['.html', '.htm', '.css', '.scss', '.sass', '.less', '.jsx', '.tsx', '.vue', '.svelte']);
const PLACEHOLDER_RE = /\blorem ipsum\b|\bcoming soon\b|\bTODO\b|\bFIXME\b|\bplaceholder (?:image|text|content)\b|\bexample\.com\/(?:image|img|photo)|\bUser\s+1\b|\bJohn Doe\b/gi;
const DEAD_LINK_RE = /<a\b([^>]*?)href\s*=\s*["']#["']([^>]*)>/gi;
const BUTTON_RE = /<button\b([^>]*)>/gi;
const CLICKABLE_DIV_RE = /<(?:div|span)\b([^>]*(?:onClick|onclick)\s*=\s*[^>]*)>/g;
const IMG_RE = /<img\b([^>]*)>/gi;
const EXTERNAL_MEDIA_RE = /<(?:img|video|source)\b[^>]*(?:src|srcSet)\s*=\s*["']https?:\/\/[^"']+["']/gi;

function hash(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex').slice(0, 10);
}

function clean(value, limit = 400) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, limit);
}

function lineAt(source, index) {
  return String(source).slice(0, Math.max(0, index)).split('\n').length;
}

export function parseHex(value) {
  const match = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(value || '').trim());
  if (!match) return null;
  const body = match[1].length === 3
    ? match[1].split('').map((part) => `${part}${part}`).join('')
    : match[1];
  return {
    r: Number.parseInt(body.slice(0, 2), 16) / 255,
    g: Number.parseInt(body.slice(2, 4), 16) / 255,
    b: Number.parseInt(body.slice(4, 6), 16) / 255,
  };
}

export function relativeLuminance(value) {
  const rgb = typeof value === 'string' ? parseHex(value) : value;
  if (!rgb) throw new Error(`not a hex colour: ${value}`);
  const channel = (part) =>
    part <= 0.03928 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
  return 0.2126 * channel(rgb.r) + 0.7152 * channel(rgb.g) + 0.0722 * channel(rgb.b);
}

export function contrastRatio(foreground, background) {
  const left = relativeLuminance(foreground);
  const right = relativeLuminance(background);
  const light = Math.max(left, right);
  const dark = Math.min(left, right);
  return (light + 0.05) / (dark + 0.05);
}

const CONTRAST_PAIRS = [
  ['text-primary', 'bg-canvas'],
  ['text-primary', 'bg-surface'],
  ['text-secondary', 'bg-canvas'],
  ['text-secondary', 'bg-surface'],
  ['text-muted', 'bg-surface'],
  ['text-muted', 'bg-canvas'],
  ['accent-contrast', 'accent-primary'],
  ['status-error', 'bg-surface'],
];

export const DESIGN_ARCHETYPES = Object.freeze({
  'utilitarian-tool': {
    label: 'High-density utilitarian tool',
    rationale: 'The work is repeated and data-led, so clarity, scan speed and dense but ordered information beat decorative chrome.',
    terms: ['dashboard', 'admin', 'crm', 'inventory', 'analytics', 'tracker', 'kanban', 'tool', 'editor', 'terminal', 'data', 'project', 'workflow', 'ops', 'client'],
    tokens: {
      'bg-canvas': '#f4f3ef',
      'bg-surface': '#ffffff',
      'bg-elevated': '#fbfbf8',
      'border-subtle': '#d8d9d3',
      'border-strong': '#a8ada5',
      'text-primary': '#181b1a',
      'text-secondary': '#46504b',
      'text-muted': '#68716c',
      'accent-primary': '#1f5e4a',
      'accent-contrast': '#f8fbf9',
      'status-success': '#17653c',
      'status-warn': '#87520c',
      'status-error': '#a52a2a',
    },
    typography: {
      display: '"Aptos Display", "Segoe UI", system-ui, sans-serif',
      body: '"Aptos", "Segoe UI", system-ui, sans-serif',
      mono: '"Cascadia Code", ui-monospace, SFMono-Regular, Consolas, monospace',
      displayWeight: 650,
      bodyWeight: 400,
      scale: { display: 'clamp(2rem, 4vw, 3.5rem)', h1: '2rem', h2: '1.4rem', h3: '1.05rem', body: '0.95rem', small: '0.8rem' },
      lineHeight: '1.55',
      displayTracking: '-0.035em',
      measureCh: 68,
    },
    layout: {
      maxWidth: '1320px',
      spacing: [4, 8, 12, 16, 24, 32, 48, 64, 96],
      radius: '10px',
      breakpoints: { mobile: '640px', tablet: '900px', desktop: '1200px' },
      alignment: 'left-aligned working surface with a clear primary action',
      nav: 'compact top bar with labelled groups; collapse to a menu below 900px',
      grid: '12-column desktop grid; single column below 640px; tables become labelled rows',
      focusRing: '2px solid #1f5e4a with 2px offset',
    },
    media: 'single inline SVG icon family; no decorative stock photography; charts are inline SVG with labels',
    guardrails: ['No gradient washes behind ordinary content.', 'No identical rounded cards for every section.', 'Numbers, empty states and row actions must be explicit.'],
  },
  'editorial-publication': {
    label: 'Crisp editorial publication',
    rationale: 'The content is read rather than operated, so it needs a strong typographic voice, measured line length and restrained surfaces.',
    terms: ['blog', 'magazine', 'news', 'article', 'publication', 'journal', 'essay', 'portfolio', 'author', 'writing', 'story', 'newsletter'],
    tokens: {
      'bg-canvas': '#fbf8f1',
      'bg-surface': '#fffdf8',
      'bg-elevated': '#f4eee2',
      'border-subtle': '#ddd4c4',
      'border-strong': '#a99d89',
      'text-primary': '#1c1917',
      'text-secondary': '#514b44',
      'text-muted': '#6c655d',
      'accent-primary': '#8f3b1d',
      'accent-contrast': '#fffaf3',
      'status-success': '#25633e',
      'status-warn': '#7b4d0d',
      'status-error': '#9b2525',
    },
    typography: {
      display: '"Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif',
      body: '"Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif',
      mono: '"Cascadia Code", ui-monospace, SFMono-Regular, Consolas, monospace',
      displayWeight: 600,
      bodyWeight: 400,
      scale: { display: 'clamp(2.5rem, 7vw, 5.5rem)', h1: '2.5rem', h2: '1.55rem', h3: '1.1rem', body: '1.05rem', small: '0.82rem' },
      lineHeight: '1.65',
      displayTracking: '-0.045em',
      measureCh: 72,
    },
    layout: {
      maxWidth: '1120px',
      spacing: [4, 8, 12, 16, 24, 40, 64, 96, 128],
      radius: '2px',
      breakpoints: { mobile: '640px', tablet: '900px', desktop: '1180px' },
      alignment: 'asymmetric editorial column with a strong opening statement',
      nav: 'single quiet header row with a clear section list; no drawer below 640px, use a visible menu button',
      grid: 'one reading column plus a narrow marginal note column on desktop; one column on mobile',
      focusRing: '2px solid #8f3b1d with 3px offset',
    },
    media: 'illustrative inline SVG or a verified local image with caption and alt text; no decorative gradients',
    guardrails: ['Use rules and whitespace structurally, not as decoration everywhere.', 'Do not add a tracked eyebrow above every heading.', 'Keep body copy at the configured measure.'],
  },
  'tactile-consumer': {
    label: 'Tactile warm consumer experience',
    rationale: 'The visitor is choosing a physical, human service, so the interface should feel crafted, calm and reassuring rather than corporate.',
    terms: ['bakery', 'restaurant', 'cafe', 'coffee', 'shop', 'store', 'booking', 'salon', 'menu', 'wedding', 'recipe', 'florist', 'hotel', 'spa', 'food'],
    tokens: {
      'bg-canvas': '#f6ecdd',
      'bg-surface': '#fffaf2',
      'bg-elevated': '#eadac6',
      'border-subtle': '#dfcdb4',
      'border-strong': '#a98a68',
      'text-primary': '#2b1d14',
      'text-secondary': '#5c4a3b',
      'text-muted': '#75604d',
      'accent-primary': '#7f3b25',
      'accent-contrast': '#fff8ef',
      'status-success': '#35623c',
      'status-warn': '#84500f',
      'status-error': '#9d2e2e',
    },
    typography: {
      display: '"Rockwell", "Bookman Old Style", Georgia, serif',
      body: '"Aptos", "Segoe UI", system-ui, sans-serif',
      mono: '"Cascadia Code", ui-monospace, SFMono-Regular, Consolas, monospace',
      displayWeight: 600,
      bodyWeight: 400,
      scale: { display: 'clamp(2.4rem, 6vw, 4.8rem)', h1: '2.35rem', h2: '1.6rem', h3: '1.1rem', body: '1rem', small: '0.82rem' },
      lineHeight: '1.6',
      displayTracking: '-0.03em',
      measureCh: 66,
    },
    layout: {
      maxWidth: '1180px',
      spacing: [4, 8, 12, 20, 32, 48, 72, 112],
      radius: '18px',
      breakpoints: { mobile: '640px', tablet: '880px', desktop: '1160px' },
      alignment: 'generous left-aligned copy with one warm image or illustration',
      nav: 'simple labelled header; one clear primary action; menu button on mobile',
      grid: 'two-column story block on desktop; single column below 700px',
      focusRing: '3px solid #7f3b25 with 3px offset',
    },
    media: 'one verified local hero image or hand-authored inline SVG; consistent icon family; real product/service names',
    guardrails: ['Warmth comes from colour, type and spacing, not from rounded cards everywhere.', 'No generic purple SaaS gradient.', 'Every menu/contact action must open a real dialog, route or labelled contact link.'],
  },
  'dark-studio': {
    label: 'Focused dark studio interface',
    rationale: 'The product is a creative or technical workspace where content should be the brightest thing on screen and chrome should recede.',
    terms: ['studio', 'music', 'film', 'photo', 'creative', 'developer', 'design tool', 'canvas', 'audio', 'video', 'player', 'gallery'],
    tokens: {
      'bg-canvas': '#0d100f',
      'bg-surface': '#151a18',
      'bg-elevated': '#1d2521',
      'border-subtle': '#2b342f',
      'border-strong': '#526158',
      'text-primary': '#f1f2ea',
      'text-secondary': '#bcc3ba',
      'text-muted': '#919b92',
      'accent-primary': '#e8b06a',
      'accent-contrast': '#241807',
      'status-success': '#86d29a',
      'status-warn': '#f0c36d',
      'status-error': '#ff9b8f',
    },
    typography: {
      display: '"Aptos Display", "Segoe UI", system-ui, sans-serif',
      body: '"Aptos", "Segoe UI", system-ui, sans-serif',
      mono: '"Cascadia Code", ui-monospace, SFMono-Regular, Consolas, monospace',
      displayWeight: 550,
      bodyWeight: 400,
      scale: { display: 'clamp(2.2rem, 5vw, 4rem)', h1: '2rem', h2: '1.35rem', h3: '1rem', body: '0.93rem', small: '0.78rem' },
      lineHeight: '1.55',
      displayTracking: '-0.03em',
      measureCh: 64,
    },
    layout: {
      maxWidth: '1400px',
      spacing: [4, 8, 12, 16, 24, 32, 48, 72, 96],
      radius: '8px',
      breakpoints: { mobile: '640px', tablet: '920px', desktop: '1280px' },
      alignment: 'left-aligned workspace with content as the focal point',
      nav: 'thin persistent rail on desktop, labelled bottom/top action bar on mobile',
      grid: 'content canvas plus a collapsible inspector; single column on mobile',
      focusRing: '2px solid #e8b06a with 3px offset',
    },
    media: 'inline SVG controls and deterministic canvas/chart output; no external hero photography',
    guardrails: ['Do not use a single bright accent for every control.', 'Keep dark surfaces distinct through value, not bright borders.', 'Never use colour alone for state.'],
  },
  'institutional-dashboard': {
    label: 'Clean institutional dashboard',
    rationale: 'Trust and legibility matter more than novelty, so the system needs calm surfaces, strong grouping, explicit labels and conservative hierarchy.',
    terms: ['school', 'hospital', 'clinic', 'government', 'finance', 'bank', 'insurance', 'university', 'nonprofit', 'health', 'patient', 'student', 'portal', 'records', 'civic'],
    tokens: {
      'bg-canvas': '#f1f5fa',
      'bg-surface': '#ffffff',
      'bg-elevated': '#eaf1f8',
      'border-subtle': '#d4dfeb',
      'border-strong': '#9bafc4',
      'text-primary': '#10243a',
      'text-secondary': '#455c74',
      'text-muted': '#60758b',
      'accent-primary': '#1f4e8c',
      'accent-contrast': '#f9fcff',
      'status-success': '#17653c',
      'status-warn': '#85510b',
      'status-error': '#a12626',
    },
    typography: {
      display: '"Aptos Display", "Segoe UI", system-ui, sans-serif',
      body: '"Aptos", "Segoe UI", system-ui, sans-serif',
      mono: '"Cascadia Code", ui-monospace, SFMono-Regular, Consolas, monospace',
      displayWeight: 600,
      bodyWeight: 400,
      scale: { display: 'clamp(2rem, 4vw, 3.4rem)', h1: '1.9rem', h2: '1.3rem', h3: '1rem', body: '0.95rem', small: '0.8rem' },
      lineHeight: '1.6',
      displayTracking: '-0.025em',
      measureCh: 70,
    },
    layout: {
      maxWidth: '1240px',
      spacing: [4, 8, 12, 16, 24, 32, 48, 72],
      radius: '8px',
      breakpoints: { mobile: '640px', tablet: '880px', desktop: '1200px' },
      alignment: 'left-aligned summary and grouped detail; no centred wall of cards',
      nav: 'top-level labelled navigation with an active state; mobile drawer that traps focus',
      grid: 'summary band plus 2-column detail; one column below 760px',
      focusRing: '2px solid #1f4e8c with 2px offset',
    },
    media: 'inline SVG status icons paired with text; verified local seals/logos only',
    guardrails: ['No status communicated by colour alone.', 'Every data view needs loading, empty and error states.', 'Do not hide critical labels behind tooltips.'],
  },
  'playful-learning': {
    label: 'Playful learning workspace',
    rationale: 'The experience is for practice and recall, so progress, feedback and approachable controls should lead the visual hierarchy.',
    terms: ['flashcard', 'study', 'learn', 'quiz', 'kids', 'classroom', 'course', 'lesson', 'practice', 'school', 'habit', 'game', 'reward'],
    tokens: {
      'bg-canvas': '#fff6e5',
      'bg-surface': '#fffdf8',
      'bg-elevated': '#f5e8cf',
      'border-subtle': '#e4d4b9',
      'border-strong': '#ad9671',
      'text-primary': '#2a2117',
      'text-secondary': '#5b4a39',
      'text-muted': '#72604e',
      'accent-primary': '#a53655',
      'accent-contrast': '#fff9f4',
      'status-success': '#2f673d',
      'status-warn': '#84520f',
      'status-error': '#9c2929',
    },
    typography: {
      display: '"Rockwell", "Bookman Old Style", Georgia, serif',
      body: '"Aptos", "Segoe UI", system-ui, sans-serif',
      mono: '"Cascadia Code", ui-monospace, SFMono-Regular, Consolas, monospace',
      displayWeight: 600,
      bodyWeight: 400,
      scale: { display: 'clamp(2.2rem, 6vw, 4.4rem)', h1: '2.2rem', h2: '1.5rem', h3: '1.05rem', body: '1rem', small: '0.82rem' },
      lineHeight: '1.58',
      displayTracking: '-0.03em',
      measureCh: 64,
    },
    layout: {
      maxWidth: '1100px',
      spacing: [4, 8, 12, 20, 32, 48, 72, 96],
      radius: '16px',
      breakpoints: { mobile: '640px', tablet: '860px', desktop: '1080px' },
      alignment: 'centred focal card only for one active exercise; supporting content remains left-aligned',
      nav: 'labelled top bar with progress visible; mobile controls remain at least 44px',
      grid: 'exercise focal area plus a side progress panel; stacked mobile experience',
      focusRing: '3px solid #a53655 with 3px offset',
    },
    media: 'hand-authored SVG progress marks and illustrations; no external image dependency',
    guardrails: ['Feedback must pair colour with words or an icon.', 'Avoid celebratory confetti as a substitute for useful state.', 'Do not add numbered labels unless the content is a real sequence.'],
  },
});

const SERVICE_TERMS = ['plumber', 'electrician', 'trades', 'consultant', 'agency', 'service', 'studio', 'freelance'];

function archetypeScores(brief) {
  const text = String(brief || '').toLowerCase();
  return Object.entries(DESIGN_ARCHETYPES)
    .map(([id, archetype]) => ({
      id,
      score: archetype.terms.reduce((total, term) => total + (text.includes(term) ? (term.includes(' ') ? 2 : 1) : 0), 0),
    }))
    .sort((left, right) => right.score - left.score || left.id.localeCompare(right.id));
}

export function inferArchetype({ brief, perception } = {}) {
  const scores = archetypeScores(`${brief || ''} ${(perception?.keywords || []).join(' ')}`);
  if (scores[0]?.score > 0) return scores[0].id;
  if (perception?.intent === 'build' && /\b(?:app|dashboard|tool|tracker|crm|editor)\b/i.test(String(brief))) {
    return 'utilitarian-tool';
  }
  if (/\b(?:website|site|page|portfolio)\b/i.test(String(brief))) return 'editorial-publication';
  if (SERVICE_TERMS.some((term) => String(brief).toLowerCase().includes(term))) return 'tactile-consumer';
  return 'utilitarian-tool';
}

function contrastAudit(tokens) {
  return CONTRAST_PAIRS.map(([foreground, background]) => {
    const ratio = contrastRatio(tokens[foreground], tokens[background]);
    return {
      foreground,
      background,
      ratio: Math.round(ratio * 100) / 100,
      level: ratio >= 4.5 ? 'AA' : ratio >= 3 ? 'AA-large' : 'FAIL',
    };
  });
}

function greenfieldFlag({ brief, perception, explicit } = {}) {
  if (typeof explicit === 'boolean') return explicit;
  if (perception?.ui?.greenfield) return true;
  return /\b(?:new|from scratch|greenfield|build (?:me )?(?:a|an)|create (?:a|an|the)|scaffold|redesign|makeover)\b/i.test(
    String(brief || ''),
  );
}

/**
 * Create a complete DesignBrief. Deterministic for the same brief and option
 * set, and pure: persistence is the store's job.
 */
export function createDesignBrief({ brief = '', perception = null, archetype, greenfield, existing = null } = {}) {
  const inferred = archetype && DESIGN_ARCHETYPES[archetype] ? archetype : inferArchetype({ brief, perception });
  const base = DESIGN_ARCHETYPES[inferred];
  const isGreenfield = greenfieldFlag({ brief, perception, explicit: greenfield });
  const reuse = existing && existing.archetype?.id === inferred && !isGreenfield;
  const chosen = reuse ? existing : base;
  const tokens = { ...chosen.tokens };
  const typography = { ...chosen.typography, scale: { ...chosen.typography.scale } };
  const layout = { ...chosen.layout, spacing: [...chosen.layout.spacing], breakpoints: { ...chosen.layout.breakpoints } };
  const ratios = contrastAudit(tokens);
  const failed = ratios.filter((pair) => pair.level === 'FAIL');
  if (failed.length) {
    throw new Error(`design tokens fail contrast: ${failed.map((pair) => `${pair.foreground} on ${pair.background}`).join(', ')}`);
  }
  return {
    version: 1,
    archetype: {
      id: inferred,
      label: chosen.label,
      rationale: chosen.rationale,
      reused: Boolean(reuse),
    },
    domain: clean(perception?.keywords?.[0] || brief, 120) || 'general web product',
    source: isGreenfield ? 'greenfield' : 'existing',
    tokens,
    typography,
    layout,
    components: {
      states: ['hover', 'focus-visible', 'active', 'disabled'],
      empty: 'Explain what is missing and give the next useful action; never a blank panel.',
      loading: 'Preserve layout with labelled skeletons or a status line; no unlabelled spinner.',
      error: 'State what failed, whether data was saved, and one recovery action.',
      validation: 'Describe the rule next to the field and keep the message after the field loses focus.',
      copy: 'Use real domain nouns, concrete actions and no filler names or Lorem ipsum.',
      media: chosen.media,
      iconSet: 'One inline SVG family with consistent stroke weight; icons never replace a visible label.',
    },
    guardrails: [...chosen.guardrails, 'Every enabled control has hover, focus-visible and disabled states.', 'Body line length stays within the configured measure.'],
    contrast: ratios,
    acceptance: [
      `Use the ${chosen.label.toLowerCase()} archetype: ${chosen.rationale}`,
      'Use semantic colour tokens only; no scattered raw hex values in components.',
      'Every interactive control has hover, focus-visible and disabled states, and a real action.',
      'Render a usable mobile layout at 390px without horizontal scrolling.',
      'Use real domain copy, explicit empty/loading/error states and no placeholder media.',
    ],
    generatedAt: new Date().toISOString(),
  };
}

export function validateDesignBrief(brief) {
  const errors = [];
  if (!brief || typeof brief !== 'object') return { ok: false, errors: ['design brief is not an object'] };
  if (!DESIGN_ARCHETYPES[brief.archetype?.id]) errors.push('unknown archetype');
  for (const token of CONTRAST_PAIRS.flat()) {
    if (!parseHex(brief.tokens?.[token])) errors.push(`missing colour token ${token}`);
  }
  if (!brief.typography?.display || !brief.typography?.body) errors.push('missing type roles');
  if (!Array.isArray(brief.layout?.spacing) || brief.layout.spacing.length < 4) errors.push('missing spacing rhythm');
  if (!Array.isArray(brief.components?.states) || brief.components.states.length < 4) errors.push('missing component states');
  if (brief.contrast?.some((pair) => pair.level === 'FAIL')) errors.push('contrast pair fails WCAG');
  return { ok: errors.length === 0, errors, brief: errors.length ? null : brief };
}

/** Compact model-facing design contract. */
export function designBriefText(brief, { maxChars = 4_000 } = {}) {
  if (!brief) return '';
  const tokens = Object.entries(brief.tokens || {})
    .map(([name, value]) => `${name}=${value}`)
    .join(', ');
  return [
    `Design direction: ${brief.archetype.label} (${brief.archetype.id})`,
    `Why: ${brief.archetype.rationale}`,
    `Colour tokens (WCAG AA verified): ${tokens}`,
    `Type: display=${brief.typography.display}; body=${brief.typography.body}; mono=${brief.typography.mono}; scale=${Object.entries(brief.typography.scale).map(([key, value]) => `${key}:${value}`).join(', ')}; measure=${brief.typography.measureCh}ch`,
    `Layout: max=${brief.layout.maxWidth}; spacing=${brief.layout.spacing.join('/')}; radius=${brief.layout.radius}; breakpoints=${Object.entries(brief.layout.breakpoints).map(([key, value]) => `${key}:${value}`).join(', ')}`,
    `Navigation: ${brief.layout.nav}`,
    `Grid: ${brief.layout.grid}`,
    `States: ${brief.components.states.join(', ')}; empty=${brief.components.empty}; loading=${brief.components.loading}; error=${brief.components.error}`,
    `Media: ${brief.components.media}`,
    `Guardrails:\n${brief.guardrails.map((rule) => `- ${rule}`).join('\n')}`,
  ]
    .join('\n')
    .slice(0, maxChars);
}

/**
 * Small JSON knowledge store for the active design contract and the latest UI
 * quality evidence. It is local runtime state, never Worker data.
 */
export function createProjectKnowledgeStore({ root = '.', file = DESIGN_FILE } = {}) {
  const absoluteRoot = path.resolve(root);
  const filePath = path.isAbsolute(file) ? file : path.join(absoluteRoot, file);
  const empty = () => ({ version: 1, designBrief: null, uiHistory: [] });

  function read() {
    if (!fs.existsSync(filePath)) return empty();
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (!parsed || typeof parsed !== 'object') return empty();
      return {
        version: 1,
        designBrief: parsed.designBrief || null,
        uiHistory: Array.isArray(parsed.uiHistory) ? parsed.uiHistory.slice(0, 20) : [],
      };
    } catch {
      return empty();
    }
  }

  function write(next) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.${hash(Date.now()).slice(0, 6)}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ ...next, updatedAt: new Date().toISOString() }, null, 2));
    fs.renameSync(tmp, filePath);
  }

  return {
    file: filePath,
    read,
    designBrief() {
      return read().designBrief;
    },
    saveDesignBrief(brief) {
      const checked = validateDesignBrief(brief);
      if (!checked.ok) throw new Error(`invalid design brief: ${checked.errors.join(', ')}`);
      const state = read();
      state.designBrief = brief;
      write(state);
      return brief;
    },
    saveUIReport(report = {}) {
      const state = read();
      state.uiHistory = [
        {
          at: new Date().toISOString(),
          status: report.status || (report.ok ? 'PASSED' : 'FAILED'),
          score: report.score ?? report.visual?.average ?? null,
          defects: Array.isArray(report.defects) ? report.defects.length : 0,
          viewports: Array.isArray(report.viewports) ? report.viewports : [],
        },
        ...state.uiHistory,
      ].slice(0, 20);
      write(state);
      return state.uiHistory[0];
    },
  };
}

function uiFile(pathname) {
  return UI_EXT.has(path.extname(pathname).toLowerCase());
}

function sourceFor(root, index, pathname) {
  const body = index?.read ? index.read(pathname) : null;
  if (typeof body === 'string') return body;
  try {
    return fs.readFileSync(path.join(path.resolve(root), pathname), 'utf8');
  } catch {
    return null;
  }
}

function defect(overrides) {
  return createUIDefect({ source: 'design-linter', viewport: 'all', route: '/', ...overrides });
}

/**
 * Static anti-slop pass. No model and no browser. Rules are conservative: they
 * flag what can be proven from source, including full documents only when they
 * really are full documents.
 */
export function lintDesign({ root = '.', index = null, paths = null, maxFiles = 250 } = {}) {
  const candidates = (index?.files || [])
    .filter((record) => !record.omitted && uiFile(record.path))
    .map((record) => record.path);
  const selected = (Array.isArray(paths) && paths.length ? paths.filter(uiFile) : candidates).slice(0, maxFiles);
  const sources = new Map();
  for (const pathname of selected) {
    const body = sourceFor(root, index, pathname);
    if (typeof body === 'string') sources.set(pathname, body);
  }
  const defects = [];
  const add = (overrides) => defects.push(defect(overrides));

  for (const [pathname, source] of sources) {
    const ext = path.extname(pathname).toLowerCase();
    // A mere .html file can be a partial mount fixture. Page-level rules
    // (viewport, main landmark, lang) apply only to real full documents.
    const isDocument =
      (ext === '.html' || ext === '.htm') && /<(?:!doctype\s+html|html)\b/i.test(source);
    const isMarkup = ext === '.html' || ext === '.htm' || ['.jsx', '.tsx', '.vue', '.svelte'].includes(ext);

    for (const match of source.matchAll(PLACEHOLDER_RE)) {
      add({
        file: pathname,
        line: lineAt(source, match.index),
        severity: 'MAJOR',
        category: 'PLACEHOLDER_CONTENT',
        selector: pathname,
        evidence: `Placeholder copy or media: "${clean(match[0], 120)}"`,
        expected: 'Real domain copy, names and verified local media.',
        suggested_fix: 'Replace the placeholder with concrete product/service data or remove the unfinished block.',
      });
    }

    if (isMarkup) {
      for (const match of source.matchAll(DEAD_LINK_RE)) {
        if (/\bonClick\b|\bonclick\b|role\s*=\s*["']button["']/i.test(match[1] + match[2])) continue;
        add({
          file: pathname,
          line: lineAt(source, match.index),
          severity: 'MAJOR',
          category: 'DEAD_LINK',
          selector: 'a[href="#"]',
          evidence: 'A link points to "#" without an action handler.',
          expected: 'A link navigates to a real destination; an action is a button.',
          suggested_fix: 'Point the anchor at a real route, or replace it with a button that performs the action.',
        });
      }

      for (const match of source.matchAll(BUTTON_RE)) {
        const attributes = match[1] || '';
        if (
          /\bonClick\b|\bonclick\b|type\s*=\s*["']submit["']|form\s*=|data-action\b|aria-haspopup\b/i.test(attributes) ||
          /disabled\b/.test(attributes)
        ) {
          continue;
        }
        add({
          file: pathname,
          line: lineAt(source, match.index),
          severity: 'MAJOR',
          category: 'UNWIRED_BUTTON',
          selector: 'button',
          evidence: `Button has no click handler, submit role, form association or data action: <button${clean(attributes, 120)}>`,
          expected: 'Every visible button performs a real, observable action.',
          suggested_fix: 'Add the click/dialog/form handler, or render intentionally disabled static content without a button role.',
        });
      }

      for (const match of source.matchAll(CLICKABLE_DIV_RE)) {
        const attributes = match[1] || '';
        if (/\brole\s*=|onKeyDown\b|onKeyPress\b|tabIndex\b|tabindex\b/i.test(attributes)) continue;
        add({
          file: pathname,
          line: lineAt(source, match.index),
          severity: 'MAJOR',
          category: 'NON_SEMANTIC_CONTROL',
          selector: 'div[onClick]',
          evidence: 'A clickable div/span has no role, keyboard handler or tab stop.',
          expected: 'Actions use a native button or a complete keyboard-accessible role.',
          suggested_fix: 'Use <button type="button">, or add role, tabIndex and an Enter/Space handler.',
        });
      }

      for (const match of source.matchAll(IMG_RE)) {
        if (/\balt\s*=/i.test(match[1])) continue;
        add({
          file: pathname,
          line: lineAt(source, match.index),
          severity: 'MAJOR',
          category: 'MISSING_ALT',
          selector: 'img',
          evidence: 'An image has no alt attribute.',
          expected: 'Informative images have descriptive alt text; decorative images use alt="".',
          suggested_fix: 'Add alt text that states what the image communicates, or alt="" when it is decorative.',
        });
      }

      for (const match of source.matchAll(EXTERNAL_MEDIA_RE)) {
        add({
          file: pathname,
          line: lineAt(source, match.index),
          severity: 'MINOR',
          category: 'EXTERNAL_MEDIA',
          selector: 'img[src^="http"]',
          evidence: 'Media is loaded from an unverified external URL and can 404 or violate hotlink policy.',
          expected: 'Use a verified local asset or deterministic inline SVG.',
          suggested_fix: 'Download the asset into the project or replace it with a hand-authored SVG.',
        });
      }

      if (isDocument) {
        if (!/<html\b[^>]*\blang\s*=/i.test(source)) {
          add({
            file: pathname,
            severity: 'MINOR',
            category: 'MISSING_LANG',
            selector: 'html',
            evidence: 'The document has no lang attribute.',
            expected: 'The document declares its language.',
            suggested_fix: 'Add lang="en" (or the correct language) to <html>.',
          });
        }
        if (!/<meta\b[^>]*name\s*=\s*["']viewport["'][^>]*>/i.test(source)) {
          add({
            file: pathname,
            severity: 'BLOCKER',
            category: 'MISSING_VIEWPORT',
            selector: 'meta[name="viewport"]',
            evidence: 'The document has no responsive viewport meta tag.',
            expected: 'Mobile browsers lay out at the device width.',
            suggested_fix: 'Add <meta name="viewport" content="width=device-width, initial-scale=1">.',
          });
        }
        if (!/<main\b/i.test(source) && !/role\s*=\s*["']main["']/i.test(source)) {
          add({
            file: pathname,
            severity: 'MAJOR',
            category: 'MISSING_MAIN_LANDMARK',
            selector: 'main',
            evidence: 'A full page has no main landmark.',
            expected: 'Primary content is inside one main landmark.',
            suggested_fix: 'Wrap the primary content in <main>.',
          });
        }
        if (!/<header\b/i.test(source) && /<nav\b/i.test(source)) {
          add({
            file: pathname,
            severity: 'MINOR',
            category: 'MISSING_HEADER_LANDMARK',
            selector: 'header',
            evidence: 'Navigation is present without a header landmark.',
            expected: 'Page navigation sits in a labelled header or nav landmark.',
            suggested_fix: 'Add a <header> around the site navigation, or label the existing nav.',
          });
        }
      }
    }

    if (ext === '.css' || ext === '.scss' || ext === '.sass' || ext === '.less') {
      const withoutComments = source.replace(/\/\*[\s\S]*?\*\//g, '');
      let depth = 0;
      for (const character of withoutComments) {
        if (character === '{') depth += 1;
        if (character === '}') depth -= 1;
        if (depth < 0) break;
      }
      if (depth !== 0) {
        add({
          file: pathname,
          severity: 'BLOCKER',
          category: 'BROKEN_STYLESHEET',
          selector: pathname,
          evidence: 'The stylesheet has unbalanced braces.',
          expected: 'The CSS parses and applies.',
          suggested_fix: 'Close every rule block and rebuild the stylesheet.',
        });
      }
      const hexes = [...new Set((source.match(/#[0-9a-f]{3,8}\b/gi) || []).map((value) => value.toLowerCase()))];
      if (hexes.length > 10 && !/--[a-z0-9-]+\s*:/i.test(source)) {
        add({
          file: pathname,
          severity: 'MINOR',
          category: 'COLOR_TOKEN_SPRAWL',
          selector: pathname,
          evidence: `${hexes.length} raw hex colours with no semantic custom properties.`,
          expected: 'A small semantic token set controls surfaces, text and accents.',
          suggested_fix: 'Define --bg-*, --text-* and --accent-* custom properties and reference those from rules.',
        });
      }
    }
  }

  const cssFiles = [...sources.keys()].filter((pathname) => /\.(?:css|scss|sass|less)$/i.test(pathname));
  if (cssFiles.length) {
    const joined = [...sources.values()].join('\n');
    const hasReference =
      /(?:import\s+[^;\n]*\.(?:css|scss|sass|less)|@import\s+[^;\n]*\.(?:css|scss|sass|less)|<link\b[^>]*stylesheet)/i.test(joined);
    if (!hasReference) {
      add({
        file: cssFiles[0],
        severity: 'MAJOR',
        category: 'STYLESHEET_NOT_IMPORTED',
        selector: cssFiles[0],
        evidence: 'A stylesheet exists but no markup or module imports it.',
        expected: 'The page loads its authored stylesheet.',
        suggested_fix: 'Import the stylesheet from the entry module or link it from the document head.',
      });
    }
    const tailwindDirective = cssFiles.some((pathname) => /@tailwind\s+(?:base|components|utilities)/i.test(sources.get(pathname) || ''));
    const tailwindImport = cssFiles.some((pathname) => /@import\s+["']tailwindcss["']/i.test(sources.get(pathname) || ''));
    if (tailwindDirective && tailwindImport) {
      add({
        file: cssFiles.find((pathname) => /@tailwind\s+/i.test(sources.get(pathname) || '')),
        severity: 'MAJOR',
        category: 'TAILWIND_SYNTAX_MIX',
        selector: '@tailwind',
        evidence: 'Tailwind v3 directives and the v4 @import syntax are mixed in one project.',
        expected: 'One Tailwind generation matches the installed version.',
        suggested_fix: 'Use @tailwind base/components/utilities for v3, or a single @import "tailwindcss" for v4.',
      });
    }
  }

  return {
    ok: defects.length === 0,
    defects,
    files: [...sources.keys()],
  };
}
