/**
 * Three skills run on every build, page or app, before anything is handed over.
 *
 *   frontend-design — repairs the tells of a generated page (all-caps eyebrows,
 *     arrow-suffixed links, middle-dot meta strings) and guarantees the
 *     accessibility floor: visible focus, reduced-motion support, a viewport,
 *     a language and a title.
 *   unlazy — the acceptance gates. Every build is measured against the same
 *     ledger and the report travels with the reply, so a page that still holds
 *     placeholder text or a dead anchor cannot be reported as finished.
 *   find-skills — names the specialist skills this brief would benefit from
 *     next, from a local catalogue. Kiln cannot install anything at request
 *     time, so the recommendation is surfaced, not executed.
 *
 * The pass is applied inside `builtReply`, the single function both the page and
 * the app path return through, so a new build path cannot skip it by accident.
 */

export const BUILD_SKILLS = Object.freeze(['frontend-design', 'unlazy', 'find-skills']);

/** Copy that means the generator gave up and described the section instead. */
const PLACEHOLDERS = [
  // A template slot that was never filled. Bare braces are CSS, so only the
  // `{{slot}}` form counts.
  /\{\{[^}]*\}\}/,
  /\{\{/,
  /lorem ipsum/i,
  /This section covers/i,
  /\bTODO\b/,
  /Section content/i,
  /Tell visitors about/i,
  /added from your brief/i,
];

/** Taught-template filler that reads as a stand-in for a real page. */
const FILLER = [
  /Quality service you can trust/i,
  /We deliver exceptional results/i,
  /\bYour site\b/,
  /\bYour Company\b/,
  /Let's talk/i,
];

/**
 * Claims about how a business operates. The copy library is neutral by
 * construction, but a future branch, a taught template or a hand edit could put
 * one back; the ledger then allows it only when the brief used it too. Only the
 * sections the builder composed (`brief-section-*`) are scanned, so a taught
 * template's own body is not judged against a brief it never had.
 */
export const CLAIM_WORDS = Object.freeze([
  'made to order',
  'made fresh',
  'made by hand',
  'handmade',
  'hand-made',
  'fresh',
  'award-winning',
  'award winning',
  'award',
  'certified',
  'licensed',
  'insured',
  'bonded',
  'guaranteed',
  'guarantee',
  'warranty',
  'same-day',
  'same day',
  'next-day',
  'next day',
  '24/7',
  'free',
  'no obligation',
  'quote',
  'quoted',
  'refund',
  'allergen',
  'allergens',
  'organic',
  'locally sourced',
  'family-run',
  'years of experience',
  'rated',
  'best',
  'cheapest',
  'fastest',
  'friendly',
  'professional',
  'reliable',
  'trusted',
  'expert',
  'specialists',
  'respond within',
  'read in the order',
  'walk you through',
  'discreet',
  'confidential',
]);

/** Visible text of an HTML fragment, with tags, scripts and entities removed. */
function plainText(fragment) {
  return String(fragment || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z]+;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Whole-word, case-insensitive presence of a phrase. */
function mentions(haystack, phrase) {
  const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[^a-z])${escaped}(?![a-z])`, 'i').test(haystack);
}

/**
 * Operational claims in the copy the builder composed that the brief does not
 * make itself. A neutral sentence names the section's subject and stops; a
 * sentence that says how the business works has to be the brief's own words.
 */
export function unsuppliedClaims(html, brief) {
  const composed = [...String(html || '').matchAll(/<section\b[^>]*\bid="brief-section-[^"]*"[^>]*>([\s\S]*?)<\/section>/gi)]
    .map((match) => match[1])
    .join(' ');
  const copy = plainText(composed);
  const supplied = plainText(brief);
  return CLAIM_WORDS.filter((claim) => mentions(copy, claim) && !mentions(supplied, claim));
}

/** Flat selector/declaration pairs from every stylesheet in the document. */
function cssRules(html) {
  const rules = [];
  for (const block of String(html || '').matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
    const css = block[1].replace(/\/\*[\s\S]*?\*\//g, ' ');
    for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      rules.push({ selector: match[1].trim(), body: match[2] });
    }
  }
  return rules;
}

function declarations(body) {
  const map = new Map();
  for (const part of String(body).split(';')) {
    const at = part.indexOf(':');
    if (at === -1) continue;
    map.set(part.slice(0, at).trim().toLowerCase(), part.slice(at + 1).trim().toLowerCase());
  }
  return map;
}

/** Pixels of horizontal padding plus border a rule adds to its width. */
function horizontalInsets(decl) {
  const px = (value) => {
    const match = /^(-?\d*\.?\d+)(px|rem|em)$/.exec(String(value || '').trim());
    if (!match) return 0;
    const size = Math.abs(parseFloat(match[1]));
    return match[2] === 'px' ? size : size * 16;
  };
  const parts = (name) => (decl.get(name) || '').split(/\s+/).filter(Boolean);
  let insets = 0;
  const padding = parts('padding');
  if (padding.length === 1) insets += 2 * px(padding[0]);
  else if (padding.length === 2) insets += 2 * px(padding[1]);
  else if (padding.length >= 3) insets += px(padding[1]) + px(padding[3]);
  insets += px(decl.get('padding-left')) + px(decl.get('padding-right'));
  const border = decl.get('border') || decl.get('border-width');
  if (border) {
    const widths = String(border).match(/\d*\.?\d+(?:px|rem|em)/g) || [];
    insets += 2 * (widths.length ? Math.abs(parseFloat(widths[0])) : 0);
  }
  insets += px(decl.get('border-left-width')) + px(decl.get('border-right-width'));
  return insets;
}

/**
 * Layout defects the string checks cannot see: a box that is told to be 100%
 * wide and then given padding or a border takes that space out of its container.
 * The page only overhangs when the box model is not border-box, so the defect is
 * static: read the declarations, not a rendered box.
 *
 * Form fields and everything else are reported separately, because a control
 * that overhangs its form is the one a visitor notices first.
 */
export function layoutDefects(html) {
  const source = String(html || '');
  const rules = cssRules(source);
  const globalBorderBox = rules.some((rule) =>
    rule.selector.split(',').some((selector) => selector.trim() === '*') && /box-sizing\s*:\s*border-box/i.test(rule.body),
  );
  const fieldBorderBox = rules.some(
    (rule) => /box-sizing\s*:\s*border-box/i.test(rule.body) && /\b(?:input|textarea|select)\b/i.test(rule.selector),
  );
  const defects = [];

  for (const rule of rules) {
    const decl = declarations(rule.body);
    if ((decl.get('width') || '').trim() !== '100%') continue;
    const insets = horizontalInsets(decl);
    if (!insets) continue;
    const field = /\b(?:input|textarea|select)\b/i.test(rule.selector);
    const explicitContentBox = (decl.get('box-sizing') || '') === 'content-box';
    const borderBox = /box-sizing\s*:\s*border-box/i.test(rule.body);
    if (borderBox) continue;
    if (!explicitContentBox && (field ? fieldBorderBox || globalBorderBox : globalBorderBox)) continue;
    defects.push({
      field,
      selector: rule.selector.trim(),
      insets,
      detail: `${rule.selector.trim()} is 100% wide with ${insets}px of horizontal padding or border and no border-box`,
    });
  }

  if (!globalBorderBox) {
    for (const match of source.matchAll(/<(input|textarea|select)\b[^>]*\bstyle="([^"]*)"[^>]*>/gi)) {
      const decl = declarations(match[2]);
      if ((decl.get('width') || '').trim() !== '100%') continue;
      if ((decl.get('box-sizing') || '') === 'border-box') continue;
      if (fieldBorderBox) continue;
      const insets = horizontalInsets(decl);
      if (!insets) continue;
      defects.push({
        field: true,
        selector: `<${match[1].toLowerCase()}>`,
        insets,
        detail: `an inline-styled <${match[1].toLowerCase()}> is 100% wide with ${insets}px of horizontal padding or border and no border-box`,
      });
    }
  }

  return defects;
}

const AI_TELLS = [
  // ALL-CAPS labels are a tell when they are not an acronym the brief supplied.
  { id: 'uppercase-label', pattern: /text-transform:\s*uppercase/i },
  // An arrow appended to link or button text.
  { id: 'arrow-affix', pattern: />[^<>]*\s*(?:→|➔|➜)\s*<\/a>|>[^<>]*\s*(?:→|➔|➜)\s*<\/button>/i },
  // Meta strings joined with middle dots: "A · B · C".
  { id: 'middot-meta', pattern: /\b[\w' ]+\s·\s[\w' ]+\s·\s[\w' ]+/ },
];

/** Add a rule to the document's own stylesheet, or create one. */
function addCss(html, rule) {
  if (/<\/style>/i.test(html)) return html.replace(/<\/style>/i, `${rule}\n  </style>`);
  return html.replace(/<\/head>/i, `  <style>${rule}</style>\n</head>`);
}

/**
 * frontend-design: repair what can be repaired mechanically, and record what
 * could not be. Repairs are conservative — they only remove tells, never
 * restructure a page.
 */
function designPass(html) {
  let next = html;
  const repairs = [];
  const notes = [];

  if (AI_TELLS[0].pattern.test(next)) {
    next = next.replace(/text-transform:\s*uppercase;?/gi, '');
    repairs.push('removed all-caps label treatment');
  }
  if (AI_TELLS[1].pattern.test(next)) {
    next = next
      .replace(/(<a\b[^>]*>)([^<>]*?)\s*(?:→|➔|➜)\s*(<\/a>)/gi, '$1$2$3')
      .replace(/(<button\b[^>]*>)([^<>]*?)\s*(?:→|➔|➜)\s*(<\/button>)/gi, '$1$2$3');
    repairs.push('removed arrow suffix from links and buttons');
  }
  if (AI_TELLS[2].pattern.test(next)) {
    next = next.replace(/(\b[\w' ]+?)\s·\s([\w' ]+?)\s·\s([\w' ]+)/g, '$1, $2, $3');
    repairs.push('replaced middle-dot meta string');
  }

  // A full-width box with padding or a border overhangs unless those are inside
  // the width. One universal border-box rule fixes every instance at once, which
  // is the only honest repair: it changes no content and removes the overflow.
  if (layoutDefects(next).length) {
    next = addCss(next, '  *, *::before, *::after { box-sizing: border-box; }');
    repairs.push('applied border-box sizing to full-width padded boxes');
  }

  // The accessibility floor. A page that ships without these is unfinished.
  if (!/:focus(?:-visible)?\b/.test(next)) {
    next = addCss(next, '  a:focus-visible, button:focus-visible, input:focus-visible, textarea:focus-visible, select:focus-visible {\n    outline: 3px solid currentColor;\n    outline-offset: 2px;\n  }');
    repairs.push('added a visible focus ring');
  }
  if (!/prefers-reduced-motion/.test(next)) {
    next = addCss(next, '  @media (prefers-reduced-motion: reduce) {\n    *, *::before, *::after {\n      animation-duration: 0.01ms !important;\n      animation-iteration-count: 1 !important;\n      transition-duration: 0.01ms !important;\n    }\n  }');
    repairs.push('added reduced-motion support');
  }
  if (!/<meta\s+name="viewport"/i.test(next)) {
    next = next.replace(/<head>/i, '<head>\n  <meta name="viewport" content="width=device-width, initial-scale=1">');
    repairs.push('added a viewport meta');
  }
  if (!/<html[^>]*\blang=/i.test(next)) {
    next = next.replace(/<html\b/i, '<html lang="en"');
    repairs.push('declared the document language');
  }
  if (!/<title>[^<]*<\/title>/i.test(next)) {
    notes.push('no document title');
  }
  // A nav link pointing at a section that was never built reads as a broken
  // page. Retarget it to the section whose heading shares its words, and drop
  // links that have nowhere to go.
  const headings = new Map();
  for (const match of next.matchAll(/<section\b([^>]*)>([\s\S]*?)<\/section>/gi)) {
    const id = (match[1].match(/\sid="([^"]+)"/) || [])[1];
    const heading = (match[2].match(/<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/i) || [])[1];
    if (!id || !heading) continue;
    headings.set(heading.replace(/<[^>]+>/g, '').trim().toLowerCase(), id);
  }
  const present = new Set([...next.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]));
  let retargeted = 0;
  let removed = 0;
  next = next.replace(/<a\b([^>]*)href="#([^"]*)"([^>]*)>([\s\S]*?)<\/a>/gi, (whole, before, target, after, label) => {
    if (!target || present.has(target)) return whole;
    const words = label.replace(/<[^>]+>/g, '').trim().toLowerCase();
    const match = headings.get(words);
    if (match) {
      retargeted += 1;
      return `<a${before}href="#${match}"${after}>${label}</a>`;
    }
    removed += 1;
    return '';
  });
  if (retargeted) repairs.push(`retargeted ${retargeted} in-page link(s) to the section they name`);
  if (removed) repairs.push(`removed ${removed} link(s) with no target`);
  if (/\b(?:\d{2}\s*\/\s*){2}\d{2}\b/.test(next)) {
    // Numbered markers are only right for a real sequence; the generator cannot
    // know, so this is reported rather than rewritten.
    notes.push('numbered markers present — check the content is a sequence');
  }

  return { html: next, repairs, notes };
}

/** Collect `id="x"` targets and `href="#x"` references for the anchor gate. */
function anchors(html) {
  const ids = new Set();
  for (const match of html.matchAll(/\sid="([^"]+)"/g)) ids.add(match[1]);
  const missing = [];
  for (const match of html.matchAll(/href="#([^"]*)"/g)) {
    const target = match[1];
    if (!target) continue;
    if (!ids.has(target)) missing.push(target);
  }
  return { ids, missing };
}

/** Every input needs a label, either wrapping it or pointing at its id. */
function unlabelledInputs(html) {
  const labels = new Set();
  for (const match of html.matchAll(/<label\b[^>]*\bfor="([^"]+)"/g)) labels.add(match[1]);
  // A control is wrapped only when it sits inside its own <label>. Testing the
  // document for "a label somewhere before an input" passed every page that had
  // one labelled field, which hid the unlabelled ones next to it.
  const wrapped = [];
  for (const match of html.matchAll(/<label\b[^>]*>[\s\S]*?<\/label>/gi)) {
    wrapped.push([match.index, match.index + match[0].length]);
  }
  const missing = [];
  for (const match of html.matchAll(/<(input|textarea|select)\b([^>]*)>/g)) {
    const attributes = match[2] || '';
    if (/\btype="(?:hidden|submit|button)"/i.test(attributes)) continue;
    if (/\baria-label(?:ledby)?=/i.test(attributes)) continue;
    const id = (attributes.match(/\bid="([^"]+)"/) || [])[1];
    if (id && labels.has(id)) continue;
    if (wrapped.some(([start, end]) => match.index > start && match.index < end)) continue;
    missing.push(id || match[1]);
  }
  return missing;
}

/** Count tags that must balance; a cheap structural gate, not a parser. */
function unbalanced(html) {
  const problems = [];
  for (const tag of ['html', 'head', 'body', 'main', 'section', 'nav', 'header', 'footer', 'form', 'style', 'script']) {
    const open = (html.match(new RegExp(`<${tag}\\b`, 'gi')) || []).length;
    const close = (html.match(new RegExp(`</${tag}>`, 'gi')) || []).length;
    if (open !== close) problems.push(`${tag}: ${open} open / ${close} close`);
  }
  return problems;
}

/**
 * unlazy: the acceptance ledger. Each gate is decisive, and the same list runs
 * on every build so a regression shows up as a failing gate rather than as a
 * page that merely looks worse.
 */
export function buildGates(html, brief) {
  const text = String(html || '');
  const { missing: deadAnchors } = anchors(text);
  const inputs = unlabelledInputs(text);
  const structure = unbalanced(text);
  const emptyControls = [];
  for (const match of text.matchAll(/<(a|button)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
    const label = match[2].replace(/<[^>]+>/g, '').trim();
    if (!label && !/\baria-label=/.test(match[0])) emptyControls.push(match[1]);
  }
  const placeholder = PLACEHOLDERS.find((pattern) => pattern.test(text));
  const filler = FILLER.find((pattern) => pattern.test(text));
  const claims = String(brief || '').trim() ? unsuppliedClaims(text, brief) : [];
  const layout = layoutDefects(text);
  const fieldDefects = layout.filter((defect) => defect.field);
  const boxDefects = layout.filter((defect) => !defect.field);

  return [
    {
      id: 'no-placeholder-copy',
      title: 'no placeholder or meta-description copy',
      ok: !placeholder,
      detail: placeholder ? `matched ${placeholder}` : 'clean',
    },
    {
      id: 'no-invented-claims',
      title: 'copy makes no claim the brief did not make',
      ok: claims.length === 0,
      detail: claims.length ? `unsupplied: ${claims.join(', ')}` : 'clean',
    },
    {
      id: 'form-fields-fit',
      title: 'form fields fit the box they sit in',
      ok: fieldDefects.length === 0,
      detail: fieldDefects.length ? fieldDefects.map((defect) => defect.detail).join('; ') : 'clean',
    },
    {
      id: 'box-model-fit',
      title: 'full-width boxes include their padding and border',
      ok: boxDefects.length === 0,
      detail: boxDefects.length ? boxDefects.map((defect) => defect.detail).join('; ') : 'clean',
    },
    {
      id: 'no-template-filler',
      title: 'no taught-template filler',
      ok: !filler,
      detail: filler ? `matched ${filler}` : 'clean',
    },
    {
      id: 'document-shell',
      title: 'doctype, language, viewport and title',
      ok:
        /^<!doctype html>/i.test(text.trim()) &&
        /<html[^>]*\blang=/i.test(text) &&
        /<meta\s+name="viewport"/i.test(text) &&
        /<title>[^<]*<\/title>/i.test(text),
      detail: 'a standalone document',
    },
    {
      id: 'balanced-structure',
      title: 'every structural tag closes',
      ok: structure.length === 0,
      detail: structure.length ? structure.join('; ') : 'balanced',
    },
    {
      id: 'anchors-resolve',
      title: 'every in-page link has a target',
      ok: deadAnchors.length === 0,
      detail: deadAnchors.length ? `missing #${deadAnchors.join(', #')}` : 'all resolve',
    },
    {
      id: 'controls-labelled',
      title: 'every control has a label or visible text',
      ok: inputs.length === 0 && emptyControls.length === 0,
      detail:
        inputs.length || emptyControls.length
          ? `unlabelled ${[...inputs, ...emptyControls].join(', ')}`
          : 'labelled',
    },
    {
      id: 'accessibility-floor',
      title: 'focus ring and reduced-motion support',
      ok: /:focus(?:-visible)?\b/.test(text) && /prefers-reduced-motion/.test(text),
      detail: 'focus-visible + reduced motion',
    },
    {
      id: 'no-generated-tells',
      title: 'no all-caps labels, arrow affixes or middle-dot meta',
      ok: !AI_TELLS.some((tell) => tell.pattern.test(text)),
      detail: AI_TELLS.filter((tell) => tell.pattern.test(text)).map((tell) => tell.id).join(', ') || 'clean',
    },
  ];
}

/** Local catalogue of specialist skills worth naming for a brief. */
const SKILL_CATALOGUE = [
  { skill: 'react-best-practices', match: /\b(react|next\.?js|jsx|component|hook)\b/i, why: 'component structure and render performance' },
  { skill: 'accessibility-audit', match: /\b(accessib\w*|a11y|aria|screen reader|keyboard|contrast)/i, why: 'keyboard, focus and contrast review' },
  { skill: 'seo', match: /\b(seo|search engine|meta tags|sitemap|ranking)\b/i, why: 'titles, descriptions and crawlable markup' },
  { skill: 'web-design', match: /\b(landing|portfolio|website|brand|marketing|homepage)\b/i, why: 'typography, palette and layout direction' },
  { skill: 'data-tables', match: /\b(dashboard|admin|table|report|crm|inventory|analytics)\b/i, why: 'dense data layout and row actions' },
  { skill: 'checkout', match: /\b(shop|store|checkout|cart|payment|pricing)\b/i, why: 'pricing, cart and payment states' },
  { skill: 'testing', match: /\b(test|qa|e2e|playwright|regression)\b/i, why: 'end-to-end checks for the built flow' },
  { skill: 'deploy', match: /\b(deploy|host|publish|domain|cloudflare|vercel)\b/i, why: 'shipping the built page' },
];

/**
 * find-skills: name the specialist skills this brief would benefit from. The
 * Worker has no network at request time, so this is a recommendation surfaced to
 * the user, never an install.
 */
export function recommendSkills(brief) {
  const text = String(brief || '');
  const found = SKILL_CATALOGUE.filter((entry) => entry.match.test(text)).map((entry) => ({
    skill: entry.skill,
    why: entry.why,
  }));
  return found.slice(0, 3);
}

/**
 * Run all three skills over one build. Repairs happen first, then the ledger is
 * measured against the repaired page, so the report describes what is shipped.
 */
export function applyBuildSkills({ html, brief = '' }) {
  const designed = designPass(String(html || ''));
  const gates = buildGates(designed.html, brief);
  const recommended = recommendSkills(brief);
  const failed = gates.filter((gate) => !gate.ok);
  return {
    html: designed.html,
    skills: {
      'frontend-design': {
        applied: true,
        repairs: designed.repairs,
        notes: designed.notes,
      },
      unlazy: {
        applied: true,
        passed: gates.length - failed.length,
        total: gates.length,
        ok: failed.length === 0,
        gates: gates.map((gate) => ({
          id: gate.id,
          title: gate.title,
          ok: gate.ok,
          detail: gate.detail,
        })),
      },
      'find-skills': {
        applied: true,
        recommended,
      },
    },
    ok: failed.length === 0,
    failed,
  };
}

/**
 * Gates that cannot be repaired without inventing content or trusting a broken
 * structure. A build that trips one of these is not handed over.
 */
const UNREPAIRABLE = new Set([
  'no-template-filler',
  'no-invented-claims',
  'form-fields-fit',
  'box-model-fit',
  'balanced-structure',
]);

/**
 * A second, narrower pass over the pages a gate is still holding. Only the
 * gates that have an honest mechanical repair are touched: an unfilled slot is
 * removed rather than filled with made-up words, and a link with nowhere to go
 * loses its link and keeps its label.
 */
function repairGates(html, failing) {
  let next = String(html || '');
  const repairs = [];
  const set = new Set(failing);

  if (set.has('no-placeholder-copy')) {
    const stripped = next
      .replace(/\{\{[^}]*\}\}/g, '')
      .replace(/\bThis section covers\b[^<.]*\.?/gi, '')
      .replace(/\bSection content\b[^<.]*\.?/gi, '')
      .replace(/\bTODO\b:?/gi, '');
    if (stripped !== next) {
      next = stripped;
      repairs.push('removed unfilled template copy');
    }
  }

  if (set.has('anchors-resolve')) {
    const present = new Set([...next.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]));
    const before = next;
    next = next.replace(/<a\b([^>]*)href="#([^"]*)"([^>]*)>([\s\S]*?)<\/a>/gi, (whole, attr, target) => {
      if (!target || present.has(target)) return whole;
      const label = whole.replace(/^<a\b[^>]*>/i, '').replace(/<\/a>$/i, '');
      return label;
    });
    if (next !== before) repairs.push('removed links with no destination');
  }

  if (set.has('controls-labelled')) {
    const labels = new Set();
    for (const match of next.matchAll(/<label\b[^>]*\bfor="([^"]+)"/g)) labels.add(match[1]);
    let named = 0;
    next = next.replace(/<(input|textarea|select)\b([^>]*)>/gi, (whole, tag, attributes) => {
      if (/\btype="(?:hidden|submit|button)"/i.test(attributes)) return whole;
      if (/\baria-label(?:ledby)?=/i.test(attributes)) return whole;
      const id = (attributes.match(/\bid="([^"]+)"/) || [])[1];
      if (id && labels.has(id)) return whole;
      const hint =
        (attributes.match(/\bplaceholder="([^"]*)"/) || [])[1] ||
        (attributes.match(/\bname="([^"]*)"/) || [])[1] ||
        (id ? id.replace(/[-_]+/g, ' ') : tag);
      named += 1;
      return whole.replace(/\/?>\s*$/, ` aria-label="${hint.replace(/"/g, '')}">`);
    });
    if (named) repairs.push('named controls that had no label');
  }

  if (set.has('document-shell')) {
    let shelled = next;
    if (!/<title>[^<]*<\/title>/i.test(shelled)) {
      const heading = (shelled.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i) || [])[1];
      const title = heading ? heading.replace(/<[^>]+>/g, '').trim() : 'Page';
      shelled = /<head\b[^>]*>/i.test(shelled)
        ? shelled.replace(/<head\b([^>]*)>/i, `<head$1>\n  <title>${title}</title>`)
        : shelled;
    }
    if (!/^<!doctype html>/i.test(shelled.trim())) shelled = `<!doctype html>\n${shelled}`;
    if (shelled !== next) {
      next = shelled;
      repairs.push('completed the document shell');
    }
  }

  return { html: next, repairs };
}

/**
 * The build's last gate before hand-off. The design pass runs first; anything
 * the ledger still rejects gets a mechanical repair pass, twice at most. If the
 * page still fails, no HTML is returned at all, so a caller cannot ship a page
 * that only looks finished.
 */
export function gateBuild({ html, brief = '' }) {
  let current = applyBuildSkills({ html, brief });
  const repairs = [...current.skills['frontend-design'].repairs];

  for (let round = 0; round < 2 && !current.ok; round += 1) {
    const failing = current.failed.map((gate) => gate.id);
    if (failing.every((id) => UNREPAIRABLE.has(id))) break;
    const repaired = repairGates(current.html, failing);
    if (repaired.html === current.html) break;
    repairs.push(...repaired.repairs);
    current = applyBuildSkills({ html: repaired.html, brief });
  }

  const skills = {
    ...current.skills,
    'frontend-design': {
      ...current.skills['frontend-design'],
      repairs: [...new Set(repairs)],
    },
  };
  const failed = current.failed.map((gate) => ({ id: gate.id, title: gate.title, detail: gate.detail }));

  return {
    ok: failed.length === 0,
    html: failed.length === 0 ? current.html : null,
    skills,
    failed,
  };
}

