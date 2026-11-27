/**
 * Turns a site brief into a complete page, using the pages the teacher wrote.
 *
 * A brief such as "build a landing page for a coffee shop called Ember Roast,
 * with sections for menu and opening hours" is matched against the ways each
 * taught page can be asked for. If one fits, its slots are filled from the
 * brief: business name, tagline, accent colour, and the sections that were
 * asked for. A content page type with no taught template (FAQ, team, services,
 * brand) uses the same composer with the landing stylesheet, so it keeps its
 * own name and sections instead of being refused or relabelled.
 */

import { tokenize, stem, STOPWORDS } from './tokens.js';

// Questions are answered by the normal engine, never by building a page.
const QUESTION_START = /^(how|what|why|when|where|who|which|can|should|is|are|do|does|did|will|would|could)\b/i;

// Words that describe the request itself, not what kind of page it is.
const GENERIC = new Set([
  'page', 'site', 'website', 'web', 'homepage', 'landing', 'section', 'build', 'make', 'create',
  'design', 'need', 'want', 'help', 'new', 'simple', 'small', 'business', 'company', 'one',
  'single', 'full', 'clean', 'modern', 'nice', 'good', 'basic', 'starter', 'please', 'called',
  'named', 'with', 'for', 'our', 'my', 'me', 'and', 'the', 'that', 'this', 'some', 'a', 'an',
]);

// A brief can name the sections it wants after the page request. The page
// type is decided from the text before this marker; section words such as
// "menu" or "reservations" belong to the content, not to the template choice.
const SECTION_CLAUSE =
  /\b(?:with|featuring|including|includes?|include|containing|contains?|that has|which has|it has|that shows?|which shows?|that includes|it should have|should have|must have|it needs?|needs?|it requires|requires|plus|adds?|add|shows?|should see|can see|see)\b/i;

/**
 * "I need a website…" uses the same verb as "it needs a menu". A marker only
 * starts a section clause when what follows is not itself the page request.
 */
function startsLikePageRequest(body) {
  const head = String(body)
    .trim()
    .replace(/^sections?\s*[:\-–]\s*/i, '')
    .split(/\s+/)
    .slice(0, 6)
    .join(' ');
  return /\b(?:website|webpage|web page|web site|site|page|homepage|home page|landing page|portfolio|blog|footer|navbar|hero)\b/i.test(
    head,
  );
}

function sectionClause(text) {
  const source = String(text || '');
  const pattern = new RegExp(SECTION_CLAUSE.source, 'gi');
  let match;
  while ((match = pattern.exec(source))) {
    // A sentence can start with the same verb ("Add a footer…", "Include a
    // menu…") without that word introducing the section list. Only a marker
    // after the page request starts a section clause.
    if (match.index === 0) continue;
    const body = source.slice(match.index + match[0].length);
    if (startsLikePageRequest(body)) continue;
    return { index: match.index, body };
  }
  return null;
}

/** The part of a brief that asks for a page, without its section list. */
function pageRequest(text) {
  const clause = sectionClause(text);
  return clause ? String(text).slice(0, clause.index) : String(text);
}

const COLOURS = {
  red: '#b3261e', crimson: '#b3261e', maroon: '#7f1d1d', orange: '#c2410c', amber: '#b45309',
  yellow: '#a16207', gold: '#a16207', green: '#15803d', emerald: '#047857', olive: '#4d7c0f',
  teal: '#0f766e', turquoise: '#0e7490', cyan: '#0e7490', blue: '#1d4ed8', navy: '#1e3a8a',
  indigo: '#4338ca', purple: '#6d28d9', violet: '#6d28d9', pink: '#be185d', rose: '#be123c',
  brown: '#78350f', black: '#111827', grey: '#374151', gray: '#374151', charcoal: '#1f2937',
};

const WARM = { warm: '#b45309', cool: '#0f766e', dark: '#1f2937', light: '#1d4ed8', bright: '#be123c' };

const DEFAULT_ACCENT = {
  landing: '#1d4ed8',
  portfolio: '#6d28d9',
  restaurant: '#b45309',
  pricing: '#0f766e',
  contact: '#1d4ed8',
  product: '#be185d',
  blog: '#15803d',
  notfound: '#1d4ed8',
  'navbar-hero': '#4338ca',
  footer: '#1f2937',
  custom: '#1d4ed8',
  // App shapes share the same accent rules as pages.
  todo: '#0f766e',
  notes: '#b45309',
  calculator: '#1d4ed8',
  timer: '#be123c',
  expenses: '#15803d',
  habits: '#6d28d9',
};

const MIN_SCORE = 0.3;

// Words that sit in front of "page/site/website" without naming a kind of page
// ("a simple site", "my site"). They are not a page type and must not block
// the generic-website path below.
const GENERIC_HEADS = new Set([
  'my', 'our', 'your', 'their', 'his', 'her', 'its', 'the', 'a', 'an', 'this', 'that',
  'simple', 'small', 'new', 'clean', 'modern', 'professional', 'basic', 'personal',
  'one', 'full', 'single', 'starter', 'quick', 'nice', 'business', 'company', 'online',
  'local', 'home', 'homepage', 'web', 'website', 'webpage', 'site', 'page',
]);

const isGenericHead = (word) =>
  !word || word.split('-').every((part) => !part || GENERIC_HEADS.has(part));

export const escapeHtml = (value) =>
  String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

/** Upper-cases the first letter only: section copy can start with a business
 * name the brief wrote in lower case. */
const capitalise = (value) => {
  const text = String(value || '');
  return text.charAt(0).toUpperCase() + text.slice(1);
};

const titleCase = (value) =>
  value
    .split(/\s+/)
    .map((word) => (word.length > 2 && !/^(and|the|of|for|at|by)$/i.test(word) ? word[0].toUpperCase() + word.slice(1) : word))
    .join(' ');

function tint(hex) {
  const value = hex.replace('#', '');
  const parts = [0, 2, 4].map((start) => parseInt(value.slice(start, start + 2), 16));
  const mixed = parts.map((part) => Math.round(part + (255 - part) * 0.86));
  return `#${mixed.map((part) => part.toString(16).padStart(2, '0')).join('')}`;
}

// Capitalized words that are sentence furniture, not part of a business name.
const NAME_STOP = new Set([
  'i', 'we', 'our', 'my', 'your', 'their', 'his', 'her', 'its', 'the', 'a', 'an', 'this', 'that',
  'these', 'those', 'show', 'shows', 'see', 'need', 'needs', 'want', 'wants', 'customers', 'diners',
  'visitors', 'guests', 'people', 'build', 'make', 'create', 'design', 'develop', 'put', 'include',
  'including', 'add', 'plus', 'and', 'or', 'website', 'site', 'page', 'homepage', 'portfolio', 'blog',
  'footer', 'navbar', 'hero', 'please', 'help', 'currently', 'today', 'write', 'draft', 'compose',
  'rewrite', 'summarize', 'summarise', 'generate', 'outline', 'post', 'posts', 'article', 'articles',
]);

const NAME_TOKEN = "[A-Z][A-Za-z0-9&'’\-]*";
const NAME_RUN = `(${NAME_TOKEN}(?:\\s+(?:(?:and|&|of|the|by|at)\\s+)?${NAME_TOKEN}){0,5})`;
// A name introduced by "called", "named" or "my name is" need not be
// capitalized. It stops at a sentence end or at the first content verb, so
// "called ember show the beans" names Ember, not the beans.
const NAME_ANY = "[A-Za-z0-9][A-Za-z0-9&'’\\-]*";
const NAME_STOP_CLAUSE =
  'show|shows|see|need|needs|want|wants|customers|diners|visitors|guests|people|with|that|which|who|where|how|based|serving|offering|specializing|specialising|located|and\\s+(?:i|we|you)';
const NAME_RUN_ANY = `(${NAME_ANY}(?:\\s+(?:(?:and|&|of|the|by|at)\\s+)?${NAME_ANY}){0,4}?)(?=\\s+(?:${NAME_STOP_CLAUSE})\\b|[,.;!?]|$)`;
const NAME_INTRO =
  '(?:[Cc]alled|[Nn]amed|[Uu]nder\\s+the\\s+name|[Mm]y\\s+name\\s+is|(?:(?:[Ii]|[Ww]e)\\s+(?:run|own|operate|am|are))|[Ii]’m|[Ii]\'m|[Ww]e’re|[Ww]e\'re)';
const NAME_PATTERNS = [
  new RegExp(`\\b(?:called|named)\\s+(?:the\\s+)?${NAME_RUN_ANY}`, 'i'),
  new RegExp(`\\b(?:under\\s+the\\s+name|my\\s+name\\s+is)\\s+${NAME_RUN_ANY}`, 'i'),
  new RegExp(`\\b${NAME_INTRO}\\s+(?:a\\s+|an\\s+|the\\s+)?${NAME_RUN}`),
];

// "called ember" still means Ember. Only names with no capital at all are
// title-cased, so iPhone, eBay and acronyms keep their own spelling.
function titleName(value) {
  return value
    .split(/\s+/)
    .map((word) =>
      /^(?:and|&|of|the|by|at)$/i.test(word)
        ? word.toLowerCase()
        : word.charAt(0).toUpperCase() + word.slice(1),
    )
    .join(' ');
}

function cleanName(value) {
  const cleaned = String(value || '')
    .replace(/\s+(?:and|&)\s+(?:I|we|my|our|you|your)\b[\s\S]*$/i, '')
    .replace(/\s+(?:who|which|that)\s+[\s\S]*$/i, '')
    .replace(/[.,;:!?]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned && !/[A-Z]/.test(cleaned) ? titleName(cleaned) : cleaned;
}

/** The name of the business or person, if the brief names one. */
export function businessName(text) {
  // A brief that lists sections capitalises their names ("with About, Menu
  // and Hours"). Those are sections, not the business, so the name is looked
  // for before the section clause.
  const clause = sectionClause(text);
  const scope = clause && clause.index > 0 ? String(text).slice(0, clause.index) : String(text);

  // "called Ember", "my name is Ana Ruiz", "I run Chain and Cog". These are
  // the ways people actually introduce a business, and they do not depend on
  // the whole sentence being capitalized.
  for (const pattern of NAME_PATTERNS) {
    const match = scope.match(pattern);
    if (!match) continue;
    const name = cleanName(match[1]);
    if (!name) continue;
    // "called The Window Box" keeps its article; the article is not a name word.
    if (/\b(?:called|named)\s+the\s+/i.test(match[0]) && !/^the\b/i.test(name)) return `The ${name}`;
    return name;
  }

  const words = scope.replace(/[.,!?;:]+/g, ' ').split(/\s+/).filter(Boolean);
  const connectors = new Set(['and', '&', 'of', 'the', 'by', 'at']);
  const runs = [];
  let run = [];

  const isName = (word) => {
    const clean = word.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9&]+$/g, '');
    if (!clean || !/^[A-Z][A-Za-z0-9&'’.-]*$/.test(clean)) return false;
    if (GENERIC.has(clean.toLowerCase()) || NAME_STOP.has(clean.toLowerCase())) return false;
    return true;
  };

  for (let index = 0; index < words.length; index += 1) {
    const word = words[index];
    if (isName(word)) {
      run.push(word.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9&]+$/g, ''));
      continue;
    }
    const lower = word.toLowerCase();
    if (run.length && connectors.has(lower) && isName(words[index + 1] || '')) {
      run.push(lower);
      continue;
    }
    if (run.length) runs.push(run);
    run = [];
  }
  if (run.length) runs.push(run);

  const best = runs
    .filter((entry) => entry.some((word) => !connectors.has(word)))
    .sort((left, right) => right.length - left.length)[0];
  if (!best) return null;
  const joined = cleanName(best.join(' '));
  if (!joined) return null;
  // "called The Window Box" keeps its article; the article is not a name word.
  if (/\b(?:called|named)\s+the\s+/i.test(scope) && !/^the\b/i.test(joined)) return `The ${joined}`;
  return joined;
}

const SECTION_ALIASES = new Map([
  ['about me', 'About'],
  ['where we are', 'Location'],
  ['where we are located', 'Location'],
  ['where to find us', 'Location'],
  ['how to find us', 'Location'],
  ['how to reach us', 'Location'],
  ['find us', 'Location'],
  ['directions', 'Location'],
  ['way to get in touch', 'Contact'],
  ['how to get in touch', 'Contact'],
  ['get in touch', 'Contact'],
  ['booking form', 'Reservations'],
  ['book a table', 'Reservations'],
  ['opening times', 'Opening Hours'],
  ['opening time', 'Opening Hours'],
]);

// Topics people ask for in a site brief even when they do not write "with
// sections for…". Used only when no explicit section list exists and the
// request is not already a specific taught page (a contact page's form is part
// of that template, not a section to invent).
const SECTION_TOPICS = [
  { label: 'Menu', pattern: /\b(?:menu|dishes|drinks|food)\b/i },
  { label: 'Opening Hours', pattern: /\b(?:opening\s+hours|opening\s+times|hours)\b/i },
  { label: 'Reservations', pattern: /\b(?:reservations?|bookings?|book\s+a\s+table|booking\s+form)\b/i },
  { label: 'Schedule', pattern: /\b(?:schedule|timetable|classes|sessions)\b/i },
  { label: 'Contact', pattern: /\b(?:contact|get\s+in\s+touch|enquir(?:y|ies)|email|phone)\b/i },
  { label: 'Location', pattern: /\b(?:location|address|directions|find\s+us|where\s+we\s+are|map)\b/i },
  { label: 'Repairs', pattern: /\brepairs?\b/i },
  { label: 'Services', pattern: /\b(?:services?|treatments?)\b/i },
  { label: 'Prices', pattern: /\b(?:prices?|pricing|rates?|costs?|fees?|plans?|packages?)\b/i },
  { label: 'Delivery', pattern: /\b(?:delivery|shipping)\b/i },
  { label: 'Returns', pattern: /\breturns?\b/i },
  { label: 'Selected Work', pattern: /\b(?:portfolio|selected\s+work|gallery|projects?)\b/i },
  { label: 'About', pattern: /\b(?:about\s+(?:me|us)|our\s+story|who\s+we\s+are)\b/i },
  { label: 'Team', pattern: /\b(?:team|staff)\b/i },
  { label: 'Reviews', pattern: /\b(?:reviews?|testimonials?)\b/i },
  { label: 'FAQ', pattern: /\b(?:faq|frequently\s+asked\s+questions?)\b/i },
  { label: 'Newsletter', pattern: /\b(?:newsletter|subscribe|mailing\s+list)\b/i },
  { label: 'Blog', pattern: /\b(?:blog|posts?|articles?|journal)\b/i },
];

const SPECIFIC_PAGE =
  /\b(?:(?:pricing|contact|product|restaurant|404)\s+(?:page|site|website)|portfolio|blog\s+(?:page|index|homepage)|footer|navbar|hero)\b/i;

function naturalSections(text) {
  if (SPECIFIC_PAGE.test(pageRequest(text))) return [];
  const found = [];
  for (const topic of SECTION_TOPICS) {
    const match = topic.pattern.exec(text);
    if (match) found.push({ index: match.index, label: topic.label });
  }
  const seen = new Set();
  return found
    .sort((left, right) => left.index - right.index)
    .map((entry) => entry.label)
    .filter((label) => {
      if (seen.has(label)) return false;
      seen.add(label);
      return true;
    })
    .slice(0, 5);
}

/** The sections the brief asks for, in the brief's own words. */
export function requestedSections(text) {
  const clause = sectionClause(text);
  if (!clause) return naturalSections(text);
  let body = clause.body;
  body = body.replace(/^sections?\s*[:\-–]\s*/i, '');
  body = body.replace(/\b(?:sections?|pages?|parts?|areas?)\s+(?:for|about|showing|covering|like)\s+/i, '');
  body = body.replace(/\ba\s+/i, '');
  // "with prices from £12" is a fact about the business, not a section called
  // "Prices From £12".
  body = body
    .replace(/\b(?:with\s+)?prices?\s+(?:from|starting\s+at|start\s+at)\s*[£$€]?\s*\d[\d,]*(?:\.\d{1,2})?\s*,?\s*/gi, '')
    .replace(/\b(?:with\s+)?(?:from\s+)?[£$€]\s*\d[\d,]*(?:\.\d{1,2})?\s*,?\s*/gi, '');
  const fragments = body
    .split(/,|;|\band\b|\bplus\b/i)
    .map((fragment) =>
      fragment
        .replace(/[.!?]+$/, '')
        .trim()
        .replace(/^(?:our|my|the|some|a|an)\s+/i, '')
        // "…and Contact sections" names a section, not a section called
        // "Contact sections".
        .replace(/\s+(?:sections?|pages?|parts?|areas?)$/i, '')
        .trim(),
    )
    .filter((fragment) => fragment.length >= 2 && fragment.length <= 40);
  const seen = new Set();
  const out = [];
  for (const fragment of fragments) {
    const canonical = SECTION_ALIASES.get(fragment.toLowerCase()) || fragment;
    const key = canonical.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(titleCase(canonical));
    if (out.length >= 5) break;
  }
  return out.length ? out : naturalSections(text);
}

/**
 * Revision turns.
 *
 * After a build, "make the header teal" or "drop the About section" is an
 * instruction about the page already handed over, not a new brief and not a
 * question for the retrieval engine. Detection stays narrow: a short, non-
 * question message with an edit verb and either a colour or a section name.
 * Anything else falls through to the normal path.
 */
const EDIT_VERB =
  /\b(?:make|change|switch|turn|set|use|try|drop|remove|delete|lose|cut|add|include|insert|put|append|swap|replace)\b/i;
const ADD_VERB = /\b(?:add|include|insert|put|append)\b/i;
const REMOVE_VERB = /\b(?:drop|remove|delete|lose|cut|take\s+out|get\s+rid\s+of)\b/i;
const UI_SUBJECT =
  /\b(?:header|hero|banner|nav|navbar|accent|colou?r|palette|theme|footer|headings?|buttons?|links?|form|fields?|sections?|page)\b/i;

/** Section names an edit can add or remove, in the order they appear. */
const EDIT_SECTIONS = [
  ['About', /\babout\b/i],
  ['Contact', /\bcontact\b/i],
  ['Features', /\b(?:features?|benefits?)\b/i],
  ['Menu', /\bmenu\b/i],
  ['Opening Hours', /\b(?:opening\s+hours|hours)\b/i],
  ['Prices', /\b(?:prices?|pricing|rates?)\b/i],
  ['Services', /\b(?:services?|treatments?)\b/i],
  ['Team', /\b(?:team|staff)\b/i],
  ['FAQ', /\b(?:faq|questions?)\b/i],
  ['Reviews', /\b(?:reviews?|testimonials?)\b/i],
  ['Location', /\b(?:location|address|directions)\b/i],
  ['Reservations', /\b(?:reservations?|bookings?)\b/i],
  ['Gallery', /\b(?:gallery|portfolio)\b/i],
  ['Newsletter', /\bnewsletter\b/i],
  ['Blog', /\b(?:blog|news|journal)\b/i],
  ['Delivery', /\b(?:delivery|shipping)\b/i],
  ['Returns', /\breturns?\b/i],
];

function editColour(text) {
  const lower = String(text).toLowerCase();
  for (const [word, hex] of Object.entries({ ...COLOURS, ...WARM })) {
    if (new RegExp(`\\b${word}\\b`).test(lower)) return hex;
  }
  return null;
}

function editSections(text) {
  const found = [];
  for (const [label, pattern] of EDIT_SECTIONS) {
    if (pattern.test(text)) found.push(label);
  }
  return found;
}

/** Two section labels name the same section ("Hours" / "Opening Hours"). */
function sameSection(left, right) {
  const normal = (value) => String(value).toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  const a = normal(left);
  const b = normal(right);
  return Boolean(a && b) && (a === b || a.includes(b) || b.includes(a));
}

/**
 * What a follow-up asks to change, or null when it is not a page edit. Kept
 * deliberately conservative: the cost of a false positive is a rebuilt page
 * where the user asked a question.
 */
export function editIntent(text) {
  const clean = String(text || '').trim();
  if (!clean || clean.length > 200) return null;
  if (QUESTION_START.test(clean) || /\?\s*$/.test(clean)) return null;

  const named = editSections(clean);
  const wantsAdd = Boolean(named.length) && ADD_VERB.test(clean);
  const wantsRemove = Boolean(named.length) && REMOVE_VERB.test(clean);
  // A colour is a page edit when the message is about the page's look. "Make it
  // ", "use navy instead" and "make the header teal" all qualify; "make the
  // logo orange" is a request for an image we cannot build, so the subject has
  // to be chrome this builder owns.
  const accent = editColour(clean);
  const wantsAccent = Boolean(accent) && EDIT_VERB.test(clean) && (UI_SUBJECT.test(clean) || clean.split(/\s+/).length <= 6);

  if (!wantsAdd && !wantsRemove && !wantsAccent) return null;
  return {
    accent: wantsAccent ? accent : null,
    add: wantsAdd ? named : [],
    remove: wantsRemove ? named : [],
  };
}

/** The sort of business the brief names ("bakery", "dog grooming business"). */
const KIND_SUFFIX =
  /\b(business|company|shop|store|studio|agency|clinic|school|firm|practice|brand|label|workshop|market|kitchen|place|restaurant|cafe|bakery|bar|salon|gym|service|services|contractor|plumber|florist|barber|roaster|photographer|illustrator|designer|trainer|walker|groomer|cleaner|builder|landscaper|electrician|carpenter|painter|mover|tutor|coach|therapist|dentist|doctor|lawyer|accountant|realtor|mechanic|stylist|chef|baker|butcher|artist|maker|works|deli|bistro|pub|brewery|winery|hotel|inn|academy|consultancy)$/i;

const KIND_STOP =
  'called|named|under the name|based|serving|offering|specializing|specialising|with|that|which|who|in|on|at|for';
const KIND_INTROS = [
  new RegExp(
    `\\b(?:[Ii]|[Ww]e)\\s+(?:run|own|operate)\\s+(?:a\\s+|an\\s+|the\\s+)?([A-Za-z][a-z0-9' -]{2,40}?)(?=\\s+(?:${KIND_STOP})\\b|[,.;]|$)`,
  ),
  new RegExp(
    `\\b(?:[Ww]e\\s+are|we're|[Ii]\\s+am|I'm)\\s+(?:a\\s+|an\\s+)?([A-Za-z][a-z0-9' -]{2,40}?)(?=\\s+(?:${KIND_STOP})\\b|[,.;]|$)`,
  ),
];

// First-person work is a business description; "make a PDF generator" is a
// request verb and must not turn the document it names into a business.
const BUSINESS_ACTION =
  /\b(?:[Ii]|[Ww]e)\s+(?:run|own|operate|sell|make|bake|photograph|design|build|repair|offer|provide|teach|train|groom|walk)\b/;

const KIND_VERBS = [
  [/\b(?:[Ii]|[Ww]e)\s+photograph\b/, 'photographer'],
  [/\b(?:[Ii]|[Ww]e)\s+illustrate\b/, 'illustrator'],
  [/\b(?:[Ii]|[Ww]e)\s+design\b/, 'designer'],
  [/\b(?:[Ii]|[Ww]e)\s+bake\b/, 'bakery'],
  [/\b(?:[Ii]|[Ww]e)\s+groom\b/, 'groomer'],
  [/\b(?:[Ii]|[Ww]e)\s+walk\s+dogs?\b/, 'dog walker'],
  [/\b(?:[Ii]|[Ww]e)\s+repair\b/, 'repair shop'],
  [/\b(?:[Ii]|[Ww]e)\s+train\b/, 'trainer'],
  [/\b(?:[Ii]|[Ww]e)\s+teach\b/, 'tutor'],
];

function normalizeKind(value, text) {
  let cleaned = String(value || '')
    .replace(/^(?:my|our|a|an|the)\s+/i, '')
    .trim();
  // "a website for Crumb and Crust bakery" names the business and then its
  // kind: the kind is "bakery", not "crumb and crust bakery".
  const named = businessName(text);
  if (named && cleaned.toLowerCase().startsWith(`${named.toLowerCase()} `)) {
    cleaned = cleaned.slice(named.length + 1).trim();
  }
  if (!cleaned || cleaned.split(/\s+/).length > 4) return null;
  if (!KIND_SUFFIX.test(cleaned)) return null;
  return cleaned.toLowerCase();
}

function businessKind(text) {
  const request = pageRequest(text);

  // "Crumb and Crust bakery" puts the kind after the name.
  const named = businessName(text);
  if (named) {
    const escaped = named.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const after = request.match(
      new RegExp(
        `\\b${escaped}\\s+([a-z][a-z0-9' -]{2,30}?)(?=\\s+(?:called|named|with|that|which|who|in|on|at|for|and)\\b|[,.;]|$)`,
        'i',
      ),
    );
    if (after && !/^(?:and|with|that|which|who|in|on|at|for)\b/i.test(after[1])) {
      const kind = normalizeKind(after[1], text);
      if (kind) return kind;
    }
  }

  // "I run a bike shop", "we are a bakery", "I'm a wedding photographer".
  for (const pattern of KIND_INTROS) {
    const match = request.match(pattern);
    if (!match) continue;
    const kind = normalizeKind(match[1], text);
    if (kind) return kind;
  }

  // "a coffee roaster website" names the kind before the page noun, while
  // "a website for a coffee roaster" names it after "for".
  const siteKind = request.match(
    /\b(?:an?|my|our)\s+([a-z][a-z0-9' -]{2,40}?)\s+(?:website|webpage|homepage|site|page)\b/i,
  );
  // Section labels come after the section clause and are not the business:
  // "sections for Services" must not make "services" the kind of business.
  const subject = subjectNoun(request) || (siteKind ? siteKind[1].trim() : null);
  if (subject) {
    const kind = normalizeKind(subject, text);
    if (kind) return kind;
  }

  for (const [pattern, kind] of KIND_VERBS) {
    if (pattern.test(request)) return kind;
  }
  return null;
}

/** The thing a product page is about, e.g. "a ceramic mug". */
function subjectNoun(text) {
  const match = text.match(
    /\b(?:for|about)\s+(?:an?\s+|the\s+)?([a-z][a-z0-9' -]{2,40}?)(?=\s+(?:sold|called|named|by|from|with|that|which|for)\b|[,.;]|$)/i,
  );
  return match ? match[1].trim() : null;
}

/**
 * Builds the page around the brief instead of around the taught body.
 *
 * The taught stylesheet is kept, so the page still looks like the template the
 * teacher wrote; the header, nav, sections and footer are made from the brief,
 * so nothing the user did not ask for is left on the page.
 */
const WEAK_KINDS = /^(?:business|company|shop|store|service|services|site|website)$/i;

const sentenceCase = (value) => value.charAt(0).toUpperCase() + value.slice(1);

const article = (word) => (/^[aeiou]/i.test(word) ? 'an' : 'a');

/** "Menu, Hours and Contact" — the sections in the brief's own order. */
function listSections(sections) {
  if (sections.length <= 1) return sections[0] || '';
  if (sections.length === 2) return `${sections[0]} and ${sections[1]}`;
  return `${sections.slice(0, -1).join(', ')} and ${sections[sections.length - 1]}`;
}

/**
 * The paragraph under the page title. It is written from the brief: the name,
 * the kind of business and the sections the brief named. Nothing comes from
 * the taught page body, so no template copy can stand in for the request.
 */
function heroCopy({ name, kind, requested }) {
  const sections = listSections(requested);
  if (name && kind && sections) return `${name} is ${article(kind)} ${kind}, with ${sections}.`;
  if (name && kind) return `${name} is ${article(kind)} ${kind}.`;
  if (name && sections) return `${name}, with ${sections}.`;
  if (name) return `A website for ${name}.`;
  if (kind && sections) return `${sentenceCase(article(kind))} ${kind}, with ${sections}.`;
  if (kind) return `${sentenceCase(article(kind))} ${kind}.`;
  if (sections) return `A website with ${sections}.`;
  return '';
}

// What the page is called when the brief names no business. The page noun in
// the request wins ("a pricing page"); a generic website brief is just a
// website. These are page labels, not business names.
const PAGE_LABELS = [
  [/\b404\b|\bnot[\s-]?found\b/i, '404 page'],
  [/\bportfolio\b/i, 'Portfolio'],
  [/\bpricing\b/i, 'Pricing page'],
  [/\bcontact\b/i, 'Contact page'],
  [/\bproduct\b/i, 'Product page'],
  [/\bblog\b/i, 'Blog'],
  [/\bfooter\b/i, 'Footer'],
  [/\bnavbar\b|\bnav bar\b|\bhero\b/i, 'Navbar and hero'],
  [/\brestaurant\b/i, 'Restaurant page'],
  [/\blanding\b/i, 'Landing page'],
  [/\bhomepage\b|\bhome page\b/i, 'Homepage'],
  [/\bwebsite\b|\bweb site\b|\bwebpage\b|\bweb page\b|\bsite\b|\bweb\b/i, 'Website'],
  [/\bpage\b|\bsection\b/i, 'Page'],
];

const TEMPLATE_LABELS = {
  landing: 'Website',
  portfolio: 'Portfolio',
  restaurant: 'Restaurant page',
  pricing: 'Pricing page',
  contact: 'Contact page',
  product: 'Product page',
  blog: 'Blog',
  notfound: '404 page',
  'navbar-hero': 'Navbar and hero',
  footer: 'Footer',
  custom: 'Custom page',
};

function pageLabel(text, templateId) {
  const request = pageRequest(text);
  for (const [pattern, label] of PAGE_LABELS) {
    if (pattern.test(request)) return label;
  }
  return TEMPLATE_LABELS[templateId] || 'Website';
}

/**
 * What the page calls itself. A named business is its own name; otherwise the
 * wording comes from the brief — the kind of business it describes, or the
 * kind of page it asked for. Nothing is invented and nothing is a stand-in.
 */
function pageIdentity({ name, kind, requested, page }) {
  const strong = kind && !WEAK_KINDS.test(kind) ? kind : null;
  const title = name ? name : strong ? sentenceCase(strong) : page || 'Website';
  return { title, subtitle: heroCopy({ name, kind: strong, requested }) };
}

const PLAN_PAGE_TYPES = [
  [/\b404\b|\bnot[\s-]?found\b/i, '404 page'],
  [/\bportfolio\b/i, 'Portfolio'],
  [/\bpricing\b/i, 'Pricing page'],
  [/\bcontact\b/i, 'Contact page'],
  [/\bproduct\b/i, 'Product page'],
  [/\bblog\b/i, 'Blog'],
  [/\bfooter\b/i, 'Footer'],
  [/\bnavbar\b|\bnav bar\b|\bhero\b/i, 'Navbar and hero'],
  [/\blanding\b|\bhomepage\b|\bhome page\b/i, 'Landing page'],
  [/\brestaurant\b/i, 'Restaurant page'],
  [/\bwebsite\b|\bweb site\b|\bwebpage\b|\bweb page\b|\bsite\b|\bpage\b|\bsection\b/i, 'Landing page'],
];

function pageTypeFor(text) {
  const request = pageRequest(text);
  for (const [pattern, pageType] of PLAN_PAGE_TYPES) {
    if (pattern.test(request)) return pageType;
  }
  return null;
}

/**
 * A page type with no taught template (FAQ, team, services, brand) still has a
 * name. The custom page keeps that name instead of pretending it is a landing
 * page.
 */
function customPageTypeFor(text) {
  const request = pageRequest(text);
  const head = request.match(/\b([a-z0-9-]+)\s+(?:page|site|website)\b/i);
  if (head && !isGenericHead(head[1]) && !/^(?:landing|home|web|one)$/i.test(head[1])) {
    return `${titleCase(head[1])} page`;
  }
  return 'Custom page';
}

/**
 * Whether the brief asks for a page at all. "Build a blog" and "I need a
 * portfolio" are page requests; "write a blog post" is a writing task.
 */
function hasPageNoun(text) {
  return /\b(?:page|site|website|webpage|web\s*page|web\s*site|homepage|home\s*page|one-page)\b/i.test(
    pageRequest(text),
  );
}

function asksForPage(text) {
  const request = pageRequest(text);
  const pageNoun = hasPageNoun(text);
  const artifact = /\b(?:portfolio|blog|footer|navbar|nav\s*bar|hero)\b/i.test(request);
  const intent = /\b(?:build|make|create|design|develop|put together|set up|need|want|add)\b/i.test(
    request,
  );
  const bare =
    /^\s*(?:a\s+|an\s+|the\s+|my\s+|our\s+)?(?:portfolio|blog|footer|navbar(?:\s+and\s+hero)?|hero)\s*[.!?]*\s*$/i.test(
      request,
    );
  return pageNoun || (artifact && (intent || bare));
}

function planTarget(pageType, name, kind) {
  const subject = name
    ? kind
      ? `${name}, ${article(kind)} ${kind}`
      : name
    : kind
      ? `${article(kind)} ${kind}`
      : null;
  return subject ? `${pageType.toLowerCase()} for ${subject}` : pageType.toLowerCase();
}

function planSummary(pageType, name, kind, sections) {
  const target = planTarget(pageType, name, kind);
  const hasFor = /\bfor\b/.test(target);
  const suffix = sections.length ? `${hasFor ? ',' : ''} with ${listSections(sections)}` : '';
  return hasFor
    ? `A ${target}${suffix}.`
    : `A ${target}${suffix} built from the brief.`;
}

function planSteps(pageType, name, kind, sections) {
  const target = planTarget(pageType, name, kind);
  return [
    'Read the brief and identify the business, the page it asks for and the content it names.',
    `Plan the ${target}.`,
    sections.length
      ? `Lay out the page with these sections: ${listSections(sections)}.`
      : 'Lay out the page from the details in the brief, without inventing content.',
    'Write the HTML, copy and navigation from that plan.',
    'Check the finished page against the plan before replying.',
  ];
}

function describesBusiness(text) {
  const request = pageRequest(text);
  const name = businessName(text);
  const kind = businessKind(text);
  const sections = requestedSections(text);
  return Boolean(kind) || Boolean(name && (sections.length || BUSINESS_ACTION.test(request)));
}

/**
 * Reads a brief the way a person would: what is being asked for, who it is for,
 * and which sections were named. It does not look for an exact taught prompt;
 * it produces the plan that fills the matching page shape.
 */
export function understandBrief(text) {
  const brief = String(text || '').trim();
  if (!brief || QUESTION_START.test(brief)) return null;
  const pageRequested = asksForPage(brief);
  // "Write a blog post" asks for writing, not for a blog page. A page noun
  // keeps a real page request such as "write a pricing page" intact.
  if (
    !hasPageNoun(brief) &&
    /^(?:please\s+)?(?:(?:write|draft|compose|rewrite|summarize|summarise|outline|proofread|edit|generate)\s+(?:me\s+)?(?:an?\s+|the\s+)?(?:[\w'-]+\s+){0,2}|(?:create|make|build)\s+(?:me\s+)?(?:an?\s+|the\s+)?(?:[\w'-]+\s+){0,2})(?:post|article|essay|email|letter|paragraph|summary|report|story|description|bio|copy)\b/i.test(
      brief,
    )
  ) {
    return null;
  }
  // Software and apps are not pages. A website for one still is a page; a
  // dashboard, generator or game on its own is refused below by match.
  if (
    !pageRequested &&
    /\b(?:dashboard|game|app|application|invoice|generator|onboarding|api|database|script|function|library|plugin|extension|cli)\b/i.test(
      pageRequest(brief),
    )
  ) {
    return null;
  }
  if (!pageRequested && !describesBusiness(brief)) return null;

  const name = businessName(brief);
  const kind = businessKind(brief);
  const sections = requestedSections(brief);
  const pageType = pageTypeFor(brief) || 'Landing page';
  return {
    summary: planSummary(pageType, name, kind, sections),
    steps: planSteps(pageType, name, kind, sections),
    pageType,
    name,
    kind,
    sections,
  };
}

function composePage(template, { business, name, tagline, nav, sectionHtml, accent }) {
  const style = ((template.html.match(/<style>[\s\S]*?<\/style>/i) || [''])[0])
    .split('{{accent_soft}}').join(tint(accent))
    .split('{{accent}}').join(accent);

  const navBlock = nav ? `\n  <nav aria-label="Sections">\n    ${nav}\n  </nav>` : '';
  const footer = name
    ? `\n  <footer>\n    <p>&copy; ${escapeHtml(name)}</p>\n  </footer>`
    : '';
  const subtitle = tagline ? `\n    <p class="tagline">${escapeHtml(tagline)}</p>` : '';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(business)}</title>
  ${style}
</head>
<body>
  <header>
    <h1>${escapeHtml(business)}</h1>${subtitle}
  </header>${navBlock}
  <main>
${sectionHtml}
  </main>${footer}
</body>
</html>`;
}

/**
 * Writes the words under a section the brief asked for.
 *
 * Neutral by construction: each paragraph is a label for the section's subject,
 * assembled only from the section name and the business name the brief
 * supplied. It never says how the business operates — no "made to order", no
 * turnaround, no "messages are read in the order they arrive" — because the
 * brief never said so, and a page cannot know. Section detail that the brief
 * itself listed (features items) is carried separately. `no-invented-claims` in
 * the build ledger fails any page whose composed copy makes such a claim the
 * brief did not make, so a future branch cannot quietly reintroduce one.
 */
export function sectionCopy(section, subject, kind, name, facts = {}) {
  const text = String(section).toLowerCase();
  const has = (...words) => new RegExp(`\\b(?:${words.join('|')})\\b`).test(text);
  // A brief with no name and no kind of business leaves the subject out
  // entirely rather than inventing one.
  const place = subject ? ` at ${subject}` : '';

  if (has('menu', 'dishes', 'drinks', 'food')) {
    const items = facts.menu || [];
    return items.length
      ? `Everything on the menu${place}: ${joinList(items)}.`
      : `Everything on the menu${place}: what is on offer, and what to know before ordering.`;
  }
  if (has('opening', 'hours', 'times')) {
    const times = facts.hours || [];
    return times.length ? `Opening hours${place}: ${joinList(times)}.` : `Opening hours${place}.`;
  }
  if (has('reservation', 'reservations', 'booking', 'bookings', 'book')) {
    return `Reservations${place}: how to book, and what to include with the request.`;
  }
  if (has('schedule', 'timetable', 'classes', 'class', 'sessions')) {
    return `The schedule${place}.`;
  }
  if (has('feature', 'features', 'benefit', 'benefits', 'what you get')) {
    // The call to action under this section is markup, not a claim, so the
    // paragraph can stop at naming what the section is about.
    return subject ? `What ${subject} takes on, in short.` : `What the business takes on, in short.`;
  }
  if (has('contact', 'form', 'reach', 'enquiry', 'enquiries', 'email', 'phone')) {
    return `Get in touch with ${subject || 'us'}: say what you need and how to reply.`;
  }
  if (has('location', 'address', 'directions', 'visit', 'find')) {
    return `Directions to ${subject || 'the place'}.`;
  }
  if (has('service', 'services', 'treatments')) {
    return `Services${place}.`;
  }
  if (has('price', 'prices', 'pricing', 'plans', 'plan', 'rates', 'packages', 'cost', 'fees')) {
    const amounts = facts.prices || [];
    return amounts.length
      ? `Prices${place}: ${joinList(amounts)}.`
      : `Prices${place}, so they can be compared.`;
  }
  if (has('delivery', 'shipping', 'orders', 'returns')) {
    return `Delivery${place}.`;
  }
  if (has('work', 'gallery', 'portfolio', 'projects', 'selected')) {
    return `Selected work${subject ? ` from ${subject}` : ''}.`;
  }
  if (has('about', 'story', 'who', 'history')) {
    return name && kind ? `${name} is a ${kind}.` : `What ${subject || 'the business'} does, and who it is for.`;
  }
  if (has('team', 'people', 'staff')) {
    return `The people behind ${subject || 'the business'}.`;
  }
  if (has('review', 'reviews', 'testimonials', 'customers')) {
    return `Reviews${subject ? ` of ${subject}` : ''}.`;
  }
  if (has('faq', 'questions')) {
    return `Common questions${subject ? ` about ${subject}` : ''}.`;
  }
  if (has('newsletter', 'subscribe', 'updates', 'mailing')) {
    return `Newsletter sign-up${place}.`;
  }
  if (has('blog', 'news', 'posts', 'articles', 'journal', 'stories')) {
    return `Notes and updates${subject ? ` from ${subject}` : ''}.`;
  }

  return `${section}${place}.`;
}

/** True for the section that carries the pitch and its call to action. */
function isFeaturesSection(section) {
  return /\b(?:features?|benefits?)\b|what you get/.test(String(section).toLowerCase());
}

/** Words the brief may list that are page structure, not things on offer. */
const SECTION_WORD =
  /^(?:about|contact|menu|hours|opening hours|prices?|pricing|location|directions|team|people|services?|reviews?|testimonials?|faq|questions|gallery|work|portfolio|reservations?|bookings?|newsletter|blog|news|home|features?|benefits?|sections?|pages?|site|website|app)$/i;

const DETAIL_TRIGGER =
  /\b(?:with|selling|serving|serves|offering|offers|sells|stocking|including|includes|featuring|features)\b/gi;

/**
 * The short things the brief itself says are on offer: "selling wedding
 * bouquets, plant care kits and same-day delivery" gives three items. Nothing
 * is added and nothing is reworded beyond capitalising the first letter, so a
 * brief that says only what it does not list the things it does not list — the
 * section falls back to its paragraph instead.
 */
function briefDetails(text) {
  const source = String(text || '');
  const triggers = [...source.matchAll(DETAIL_TRIGGER)];
  if (!triggers.length) return [];

  // The last trigger often introduces the section list ("…with sections for
  // Menu, About"), not what the business offers. Walk back until a trigger
  // yields real items, so "serving espresso … with sections for Menu" keeps
  // the espresso.
  for (let index = triggers.length - 1; index >= 0; index -= 1) {
    const trigger = triggers[index];
    const clause = source
      .slice(trigger.index + trigger[0].length)
      // A decimal point is not the end of a sentence: "espresso for £2.50"
      // must survive intact.
      .replace(/[;!?].*$/, '')
      .replace(/\.(?=\s|$).*$/, '')
      .trim();
    if (!clause) continue;

    const seen = new Set();
    const details = [];
    for (const raw of clause.split(/\s*(?:,|;|&|\band\b)\s*/i)) {
      const item = raw
        .replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      if (!/[a-z]/i.test(item)) continue;
      if (item.split(/\s+/).length > 6) continue;
      if (/\b(?:section|sections|page|pages|site|website|app|brief)\b/i.test(item)) continue;
      if (SECTION_WORD.test(item)) continue;
      const key = item.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      details.push(capitalise(item));
    }
    if (details.length) return details;
  }
  return [];
}

const CURRENCY_AMOUNT = /(?:[£$€]\s?\d[\d,]*(?:\.\d{1,2})?|\d[\d,]*(?:\.\d{1,2})?\s?(?:pounds?|dollars?|euros?))/i;
const TIME_OF_DAY = /\b\d{1,2}(?::\d{2})?\s*(?:am|pm)\b|\b(?:[01]?\d|2[0-3]):[0-5]\d\b/i;
const DAY_RANGE =
  /\b(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day|weekdays?|weekends?|daily)\b/i;

/** "a, b and c" from the brief's own phrases. */
function joinList(items) {
  const list = items.map((item) => String(item).replace(/[.;,]+$/, '').trim()).filter(Boolean);
  if (!list.length) return '';
  if (list.length === 1) return list[0];
  return `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
}

/**
 * The facts a brief states outright, in its own words: the dishes it lists,
 * the hours it gives and the prices it names. Nothing is inferred — a brief
 * that says none of these yields empty lists and the section falls back to its
 * neutral sentence — and every phrase is cut from the brief, so the copy can
 * repeat it without the page claiming anything the brief did not.
 */
function briefFacts(text, details = []) {
  const source = String(text || '');

  const hours = [];
  const hourPattern =
    /(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day(?:\s*(?:to|through|–|-)\s*(?:mon|tues|wednes|thurs|fri|satur|sun)day)?|weekdays?|weekends?|daily)\b[^,.;]*?\b\d{1,2}(?::\d{2})?\s*(?:am|pm)\b[^,.;]*|\b(?:from\s+)?\d{1,2}(?::\d{2})?\s*(?:am|pm)\s*(?:to|until|–|-)\s*\d{1,2}(?::\d{2})?\s*(?:am|pm)\b/gi;
  for (const match of source.matchAll(hourPattern)) {
    const phrase = match[0]
      .replace(/^(?:and|with|open(?:s)?|opening\s+hours?|hours?)\s+/i, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!phrase || !(TIME_OF_DAY.test(phrase) || DAY_RANGE.test(phrase))) continue;
    if (hours.some((entry) => entry.toLowerCase() === phrase.toLowerCase())) continue;
    hours.push(phrase);
  }

  const prices = [];
  for (const match of source.matchAll(new RegExp(CURRENCY_AMOUNT.source, 'gi'))) {
    const before = source.slice(Math.max(0, match.index - 48), match.index);
    const label = (before.match(/([A-Za-z][A-Za-z'’-]*(?:\s+[A-Za-z][A-Za-z'’-]*){0,1})\s*(?:costs?|is|are|at|for|:)?\s*$/) || [])[1] || '';
    const subject = label
      .replace(/^(?:and|with|or|plus|the|a|an|our|of|for|from|prices?|serving|selling|offering)\s+/i, '')
      .replace(/\s+(?:costs?|is|are|at|for|from|starting at)$/i, '')
      .replace(/^(?:from|prices?|starting at|serving|selling|offering)\s*$/i, '')
      .trim();
    const from = /\bfrom\s*$/i.test(before) ? 'from ' : '';
    const phrase = `${from}${subject} ${match[0]}`.replace(/\s+/g, ' ').trim();
    if (prices.some((entry) => entry.toLowerCase() === phrase.toLowerCase())) continue;
    prices.push(phrase);
  }

  // The price belongs to the prices section; the menu keeps the dish itself.
  const menu = details.map((item) =>
    item.replace(/\s+(?:for\s+|at\s+)?[£$€]\s?\d[\d,]*(?:\.\d{1,2})?$/i, '').trim(),
  );

  return {
    menu: menu.slice(0, 3),
    prices: prices.slice(0, 3),
    hours: hours.slice(0, 2),
  };
}

const FIELD_STYLE =
  'width:100%;padding:.65rem .8rem;font:inherit;color:#1c2128;background:#fff;border:1px solid rgba(28,33,40,.18);border-radius:10px';

/**
 * The markup under a composed section's paragraph: a call to action on the
 * features section and a real, labelled contact form on the contact section.
 * Both only appear on composed pages, and the call to action only when a
 * contact section exists, so no link points at something the page does not
 * render.
 */
function sectionExtras({ section, index, accent, contactIndex }) {
  const text = String(section).toLowerCase();

  if (isFeaturesSection(section)) {
    if (contactIndex < 0) return '';
    // A button, not an anchor: the built page is shown inside a sandboxed
    // srcdoc frame, where an in-page `#hash` link navigates the frame away and
    // blanks the preview. Scrolling to the section keeps the visitor here.
    return `
      <p style="margin:1.25rem 0 0"><button type="button" id="contact-jump" data-target="brief-section-${contactIndex + 1}" style="padding:.7rem 1.15rem;font:inherit;font-weight:650;color:#fff;background:${accent};border:1px solid ${accent};border-radius:10px;cursor:pointer">Start a conversation</button></p>
      <script>
        (function () {
          var jump = document.getElementById('contact-jump');
          if (!jump) return;
          jump.addEventListener('click', function () {
            var target = document.getElementById(jump.getAttribute('data-target'));
            if (!target) return;
            if (target.scrollIntoView) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
            var field = target.querySelector('input, textarea');
            if (field) field.focus({ preventScroll: true });
          });
        })();
      </script>`;
  }

  if (index === contactIndex) {
    const label = 'font-size:.85rem;color:#5c6673';
    return `
      <form id="contact-form" method="post" style="display:grid;gap:.75rem;max-width:32rem;margin:1.5rem 0 0">
        <div style="display:grid;gap:.3rem">
          <label for="contact-name" style="${label}">Name</label>
          <input id="contact-name" name="name" type="text" autocomplete="name" required style="${FIELD_STYLE}">
        </div>
        <div style="display:grid;gap:.3rem">
          <label for="contact-email" style="${label}">Email</label>
          <input id="contact-email" name="email" type="email" autocomplete="email" required style="${FIELD_STYLE}">
        </div>
        <div style="display:grid;gap:.3rem">
          <label for="contact-message" style="${label}">Message</label>
          <textarea id="contact-message" name="message" rows="4" required style="${FIELD_STYLE};resize:vertical"></textarea>
        </div>
        <div><button type="submit" style="padding:.7rem 1.15rem;font:inherit;font-weight:650;color:#fff;background:${accent};border:1px solid ${accent};border-radius:10px;cursor:pointer">Send message</button></div>
      </form>
      <p id="contact-status" role="status" aria-live="polite" style="margin:1rem 0 0;max-width:32rem;font-size:.9rem;line-height:1.5" hidden></p>
      <script>
        (function () {
          var form = document.getElementById('contact-form');
          var status = document.getElementById('contact-status');
          if (!form || !status) return;
          form.addEventListener('submit', function (event) {
            event.preventDefault();
            var button = form.querySelector('button[type="submit"]');
            status.textContent = 'This form is not connected to an inbox yet, so nothing was sent. Everything you wrote is still in the fields, ready to copy.';
            status.hidden = false;
            if (button) {
              button.disabled = true;
              button.textContent = 'Not connected yet';
            }
          });
        })();
      </script>`;
  }

  return '';
}

export function accentFor(text, templateId) {
  const lower = text.toLowerCase();
  for (const [word, hex] of Object.entries(COLOURS)) {
    if (new RegExp(`\\b${word}\\b`).test(lower)) return hex;
  }
  for (const [word, hex] of Object.entries(WARM)) {
    if (new RegExp(`\\b${word}\\b`).test(lower)) return hex;
  }
  return DEFAULT_ACCENT[templateId] || '#1d4ed8';
}

export function createTemplates(payload) {
  const templates = (payload?.templates || []).filter(
    (entry) => entry && typeof entry.html === 'string' && Array.isArray(entry.phrasings),
  );
  if (!templates.length) return null;

  const docs = templates.map((template) => {
    const words = new Set();
    for (const text of [template.name, template.brief, ...template.phrasings]) {
      for (const token of tokenize(text)) {
        if (!/^[a-z0-9']+$/.test(token) || STOPWORDS.has(token)) continue;
        words.add(stem(token));
      }
    }
    // The words that name this page ("footer", "pricing", "404"). A brief that
    // uses one is asking for this page, not for a page that mentions it.
    const types = new Set(tokenize(`${template.id.replace(/-/g, ' ')} ${template.name}`));
    return { template, words, types };
  });

  const df = new Map();
  for (const doc of docs) for (const word of doc.words) df.set(word, (df.get(word) || 0) + 1);
  const idf = (word) => Math.log((docs.length + 1) / ((df.get(word) || 0) + 1)) + 1;

  // The kinds of page this model actually has, taken from what the pages are
  // called. "FAQ" or "login" is not in here, so those briefs are refused
  // rather than answered with whatever page happens to mention the word.
  const knownTypes = new Set();
  for (const doc of docs) {
    for (const word of tokenize(`${doc.template.id.replace(/-/g, ' ')} ${doc.template.name}`)) {
      knownTypes.add(word);
    }
  }
  // The custom page reuses the landing page stylesheet. It is composed from
  // the brief, so its taught body and navigation are never copied over.
  const landingDoc = docs.find((doc) => doc.template.id === 'landing') || docs[0];
  const customTemplate = {
    id: 'custom',
    name: 'Custom page',
    html: landingDoc.template.html,
    phrasings: ['a custom page'],
  };

  function rank(text) {
    // What kind of page is asked for is decided by the request, not by the
    // business name or the list of sections: those are filled in later and
    // would otherwise drown the signal in a long brief.
    const request = pageRequest(text);
    const name = businessName(request);
    let scoring = request;
    if (name) {
      for (const word of name.split(/\s+/)) {
        const safe = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        scoring = scoring.replace(new RegExp(`\\b${safe}\\b`, 'gi'), ' ');
      }
    }

    const tokens = [
      ...new Set(
        tokenize(scoring)
          .map(stem)
          .filter((token) => /^[a-z0-9']+$/.test(token) && !STOPWORDS.has(token)),
      ),
    ];
    if (!tokens.length) return null;

    // Only words this model has seen are scored: "bakery" or a business name
    // would otherwise dilute a brief that is actually clear about its page.
    const rawWords = new Set(tokenize(scoring));

    const known = tokens.filter((token) => df.has(token));
    let total = 0;
    for (const token of known) total += idf(token);


    // "a pricing page", "a portfolio site": the word in front of page/site is
    // the page being asked for, and it outweighs incidental words like the
    // kind of shop that owns it.
    const head = request.match(/\b([a-z0-9-]+)\s+(page|site|website)\b/i);
    const headWord = head ? head[1].toLowerCase() : null;
    const headPageNoun = head ? head[2].toLowerCase() : null;
    const headToken = headWord && !isGenericHead(headWord) ? stem(headWord) : null;

    const ranked = [];
    for (const doc of docs) {
      let matched = 0;
      const hits = [];
      for (const token of tokens) {
        if (!doc.words.has(token)) continue;
        matched += idf(token);
        hits.push(token);
      }
      let score = total ? matched / total : 0;
      if (headToken) {
        // The template that is *named* for the head noun wins over templates
        // that merely mention it somewhere in their example requests.
        if (doc.template.id.includes(headToken) || doc.template.id === headToken) score += 0.22;
        else if (doc.words.has(headToken)) score += 0.06;
      }
      let typeHits = 0;
      for (const word of rawWords) if (doc.types.has(word) && !GENERIC.has(word)) typeHits += 1;
      if (typeHits) score += Math.min(0.3, 0.15 * typeHits);
      ranked.push({ doc, score, hits, typeHits });
    }
    ranked.sort((left, right) => right.score - left.score);
    return { ranked, headWord, headPageNoun };
  }

  function match(input) {
    const text = String(input || '').trim();
    if (!text || QUESTION_START.test(text)) return null;

    // Understand first. A brief that describes a business is a page brief even
    // when it never says "website"; a request that is not about a page at all
    // stops here instead of being matched to whatever page shares a word.
    const understanding = understandBrief(text);
    if (!understanding) return null;

    const ranking = rank(text);
    if (!ranking) return null;
    const { ranked, headWord, headPageNoun } = ranking;
    const headIsNamed = Boolean(headWord) && !isGenericHead(headWord);
    const headIsKnown = headIsNamed && knownTypes.has(headWord);
    // A named page type this model was never taught ("an FAQ page", "a login
    // page") is refused, even if some taught page happens to contain the word.
    // A business word in front of site/website ("bakery website") is a generic
    // website request, not an unknown page type. The same word in front of
    // "page" ("brand page", "service page") is still a page type, so it must
    // not take the business-website fallback.
    const businessWebsiteHead =
      headIsNamed &&
      !headIsKnown &&
      (headPageNoun === 'site' || headPageNoun === 'website') &&
      KIND_SUFFIX.test(headWord);
    const pageRequested = asksForPage(text);
    const businessBrief = describesBusiness(text);

    // A page type the taught templates do not cover is still a page request.
    // Keep the type the user named, compose the sections they asked for, and
    // use the landing stylesheet for a complete standalone page.
    if (headIsNamed && !headIsKnown && !businessWebsiteHead) {
      if (!pageRequested && !understanding.sections.length && !businessBrief) return null;
      const pageType = customPageTypeFor(text);
      const defaultSection = titleCase(headWord);
      const generic = {
        ...understanding,
        // "FAQ" in "FAQ page" is the page type, not the business name.
        name: understanding.name?.toLowerCase() === headWord.toLowerCase() ? null : understanding.name,
        pageType,
      };
      return fill(customTemplate, text, generic, {
        pageLabel: pageType,
        defaultSection,
      });
    }

    // A whole site asked for without naming a page type ("build me a website
    // for my bakery"). Naming sections is the same request: only a page, not
    // an app, has sections. A clear business description is the same request
    // too. Only a page type named in the request can override that; otherwise
    // the landing page is the taught page for exactly this.
    if (!headIsKnown && (pageRequested || understanding.sections.length || businessBrief)) {
      const typed = ranked.find((row) => row.typeHits > 0 && row.score >= MIN_SCORE);
      if (typed) return fill(typed.doc.template, text, understanding);
      const landing = docs.find((doc) => doc.template.id === 'landing');
      return landing ? fill(landing.template, text, understanding) : null;
    }

    const best = ranked[0];
    // Something beyond "page/site/build" has to match, or any brief would fit
    // any page.
    const specific = best ? best.hits.filter((token) => !GENERIC.has(token)) : [];
    if (!best || !specific.length || best.score < MIN_SCORE) return null;

    return fill(best.doc.template, text, understanding);
  }

  /**
   * Rebuild the page this conversation most recently built, with the edits the
   * user has asked for since. The base is reconstructed from the prior user
   * turn, so no HTML is trusted from the client and the same conversation
   * always produces the same page.
   *
   * Everything here returns a page object exactly like `match`, so the caller
   * hands it to the same `builtReply` and the same ledger; a rebuild cannot
   * skip the gates.
   */
  function revise(messages) {
    const turns = (messages || []).filter(
      (turn) => turn?.role === 'user' && typeof turn.content === 'string' && turn.content.trim(),
    );
    if (turns.length < 2) return null;
    if (!editIntent(turns[turns.length - 1].content)) return null;

    // The base is the nearest earlier turn that is itself a page brief. Turns
    // between it and now must all be edits, or the conversation moved on and a
    // stray "make it teal" is not about this page.
    let baseIndex = -1;
    let base = null;
    for (let index = turns.length - 2; index >= 0; index -= 1) {
      const candidate = match(turns[index].content);
      if (candidate) {
        baseIndex = index;
        base = candidate;
        break;
      }
    }
    if (!base) return null;
    const between = turns.slice(baseIndex + 1, -1);
    if (!between.every((turn) => editIntent(turn.content))) return null;

    let sections = Array.isArray(base.sections) ? base.sections.slice() : [];
    let accent = base.accent;
    let changed = false;
    // A taught page with no composed sections (contact, pricing, product, blog)
    // keeps its taught body; only its accent can be revised.
    const composed = sections.length > 0 || base.templateId === 'landing' || base.templateId === 'custom';

    for (const turn of turns.slice(baseIndex + 1)) {
      const edit = editIntent(turn.content);
      if (!edit) continue;
      if (edit.accent && edit.accent !== accent) {
        accent = edit.accent;
        changed = true;
      }
      if (!composed) continue;
      for (const label of edit.remove) {
        const next = sections.filter((section) => !sameSection(section, label));
        if (next.length !== sections.length) {
          sections = next;
          changed = true;
        }
      }
      for (const label of edit.add) {
        if (sections.some((section) => sameSection(section, label))) continue;
        sections.push(label);
        changed = true;
      }
    }

    if (!changed || !sections.length) return null;

    const template = templates.find((entry) => entry.id === base.templateId);
    if (!template) return null;
    const baseText = turns[baseIndex].content;
    const understanding = understandBrief(baseText);
    if (!understanding) return null;
    const text = turns.slice(baseIndex).map((turn) => turn.content).join(' ');
    const page = fill(
      template,
      text,
      { ...understanding, sections: sections.slice(0, 7) },
      {
        accent,
        pageLabel: pageLabel(baseText, template.id),
        pageType: base.plan?.pageType,
      },
    );
    page.revised = true;
    return page;
  }

  // Used by the eval and tests to show why a brief matched (or did not).
  function explain(input) {
    const { ranked } = rank(String(input || '').trim());
    return ranked.slice(0, 4).map((row) => ({
      id: row.doc.template.id,
      score: Number(row.score.toFixed(3)),
      hits: row.hits,
    }));
  }

  function fill(template, text, understanding, options = {}) {
    const { name, kind, sections: requested } = understanding || {
      name: businessName(text),
      kind: businessKind(text),
      sections: requestedSections(text),
    };
    const label = options.pageLabel || pageLabel(text, template.id);
    const plan = understanding || {
      summary: planSummary(label, name, kind, requested),
      steps: planSteps(label, name, kind, requested),
      pageType: label,
      name,
      kind,
      sections: requested,
    };
    const identity = pageIdentity({ name, kind, requested, page: label });
    const business = identity.title;
    const tagline = identity.subtitle;
    const subject = name || (kind ? `the ${kind}` : null);
    const sections = requested.slice();
    // A product page shows the product itself, so the thing being sold becomes
    // a section even when the brief does not list sections.
    let productSection = -1;
    if (template.id === 'product' && !sections.length) {
      const sold = subjectNoun(text);
      if (sold && sold.split(/\s+/).length <= 4) {
        sections.push(titleCase(sold));
        productSection = sections.length - 1;
      }
    }
    // What goes under the name: what kind of business it is when the brief says,
    // otherwise the sections it asked for, otherwise the page itself.
    const accent = options.accent || accentFor(text, template.id);

    // A brief that names sections gets exactly those sections, in its order,
    // and a nav that lists them. The landing page — the page for a general
    // "build me a website" — is built the same way, so no taught filler is left
    // next to content the brief already decided.
    const compose = requested.length > 0 || template.id === 'landing' || template.id === 'custom';
    const pageSections =
      compose && !requested.length
        ? options.defaultSection
          ? [options.defaultSection]
          : ['Features', 'About', 'Contact']
        : sections;
    // The plan describes the page that is actually composed, including
    // sections added above, not just the sections the brief happened to name.
    const finalPlan = {
      ...plan,
      pageType: options.pageType || plan.pageType,
      summary: planSummary(options.pageType || plan.pageType, name, kind, pageSections),
      steps: planSteps(options.pageType || plan.pageType, name, kind, pageSections),
      sections: pageSections,
    };

    // The last section that offers a way to get in touch. Composed pages give
    // it a form and point the features call to action at it, so both land on a
    // section that is actually rendered.
    const contactIndex = compose
      ? pageSections.findIndex((section) => /\b(?:contact|touch|enquir)/i.test(section))
      : -1;

    // A brief that lists what it offers gets those things as the features
    // items. The paragraph is the fallback, not a thing to keep alongside them.
    const details = compose ? briefDetails(text) : [];
    // Hours, prices and dishes the brief states, used by the sections that are
    // about them instead of the generic sentence.
    const facts = compose ? briefFacts(text, details) : { menu: [], prices: [], hours: [] };

    const sectionHtml = pageSections
      .map((section, index) => {
        const copy =
          index === productSection
            ? `${section}: the item, and the details worth knowing before you decide.`
            : sectionCopy(section, subject, kind, name, facts);
        const items = isFeaturesSection(section) && details.length >= 3 ? details.slice(0, 3) : [];
        const body = items.length
          ? `\n      <ul style="display:grid;gap:.5rem;max-width:60ch;margin:0;padding:0;list-style:none">\n${items
              .map(
                (item) =>
                  `        <li style="padding:.7rem .9rem;border:1px solid rgba(28,33,40,.14);border-radius:10px">${escapeHtml(item)}</li>`,
              )
              .join('\n')}\n      </ul>`
          : `<p style="margin:0;max-width:60ch">${escapeHtml(copy)}</p>`;
        const extras = compose
          ? sectionExtras({ section, index, accent, contactIndex })
          : '';
        return `
    <section id="brief-section-${index + 1}" aria-labelledby="brief-heading-${index + 1}" style="max-width:960px;margin:0 auto;padding:2.5rem 1.25rem;border-top:1px solid rgba(0,0,0,.08)">
      <h2 id="brief-heading-${index + 1}" style="font-size:1.5rem;line-height:1.2;margin:0 0 .75rem">${escapeHtml(section)}</h2>${body}${extras}
    </section>`;
      })
      .join('\n');

    let html;
    if (compose) {
      const nav = requested
        .map(
          (section, index) =>
            `<a href="#brief-section-${index + 1}">${escapeHtml(section)}</a>`,
        )
        .join('\n    ');
      html = composePage(template, { business, name, tagline, nav, sectionHtml, accent });
    } else {
      html = template.html;
      html = html.split('{{business}}').join(name ? escapeHtml(business) : '');
      html = html.split('{{tagline}}').join(escapeHtml(tagline));
      html = html.split('{{accent_soft}}').join(tint(accent));
      html = html.split('{{accent}}').join(accent);
      html = html.split('<!--SECTIONS-->').join(sectionHtml);

      // A page with no name has nothing to put in a site header or a
      // copyright line, and both would read as a stand-in. The taught content
      // stays; the empty chrome goes.
      if (!name) {
        html = html.replace(/<header\b[\s\S]*?<\/header>\s*/i, '');
        html = html.replace(/<footer\b[\s\S]*?<\/footer>\s*/i, '');
        if (!/<h1\b/i.test(html)) {
          html = html.replace(/<h2\b([^>]*)>([\s\S]*?)<\/h2>/i, '<h1$1>$2</h1>');
        }
        html = html
          .replace(/<title>\s*\|\s*/i, '<title>')
          .replace(/\s*\|\s*<\/title>/i, '</title>');
      }
    }

    return {
      templateId: template.id,
      name: template.name,
      business,
      named: Boolean(name),
      tagline,
      accent,
      sections: pageSections,
      contactForm: compose && contactIndex >= 0,
      html,
      plan: { ...finalPlan, templateId: template.id },
    };
  }

  return {
    match,
    revise,
    explain,
    size: templates.length,
    generator: payload?.generator || 'deepseek/deepseek-chat',
  };
}
