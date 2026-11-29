/**
 * Deployed research.
 *
 * The private browser service does research with a real browser, but a deployed
 * Worker can never reach a loopback service. This module is the answer for that
 * deployment: Brave Search for the web, the CyReSearch MCP for scholarly
 * records, and page text read here with a small extractor.
 *
 * Everything on this path is untrusted input. A search blurb is a pointer, not
 * evidence: an answer is only composed from page text this process read, or
 * from an abstract the literature index returned. Citations are chosen here,
 * never by the page.
 */

const MAX_SOURCES = 5;
const MAX_DOCS = 3;
const MAX_DOC_CHARS = 4_000;
const MAX_ANSWER_CHARS = 1_200;
const FETCH_TIMEOUT_MS = 5_000;
// Literature search fans out to a dozen indexes in one call, which measured
// ~12s. The budget has to cover that and the full-text follow-up, or every
// evidence question would time out on a working provider.
const TOTAL_BUDGET_MS = 22_000;

const BRAVE_ENDPOINT = 'https://api.search.brave.com/res/v1/web/search';
const DEFAULT_MCP_PROTOCOL = '2025-06-18';

const LITERATURE_QUERY =
  /\b(?:study|studies|paper|papers|research|evidence|literature|meta-?analysis|systematic\s+review|peer-?reviewed|academic|clinical\s+trial|scholarly|journal|doi|pubmed|arxiv)\b/i;

/** A typed failure so the route can answer with the right status and message. */
export class ResearchError extends Error {
  constructor(code, message, status = 503) {
    super(message);
    this.name = 'ResearchError';
    this.code = code;
    this.status = status;
  }
}

/** Which sources this deployment can actually reach. */
export function researchSources(env) {
  const brave = String(env?.BRAVE_SEARCH_API_KEY || env?.BRAVE_API_KEY || '').trim();
  const literature = String(env?.RESEARCH_MCP_URL || env?.KILN_RESEARCH_MCP_URL || '').trim();
  return {
    web: brave ? brave : null,
    literature: literature && isHttpUrl(literature) ? literature : null,
  };
}

/** True when some provider is configured, which is what the UI reports. */
export function researchConfigured(env) {
  const sources = researchSources(env);
  return Boolean(sources.web || sources.literature);
}

export function isLiteratureQuery(query) {
  return LITERATURE_QUERY.test(String(query || ''));
}

function isHttpUrl(value) {
  try {
    const url = new URL(String(value));
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

const PRIVATE_PREFIX = /^(?:localhost|127\.|10\.|192\.168\.|169\.254\.|0\.0\.0\.0|::1|\[::1\])/i;
const PRIVATE_SUFFIX = /(?:\.local|\.internal)$/i;

function isPrivateHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  if (!host) return true;
  if (PRIVATE_PREFIX.test(host) || PRIVATE_SUFFIX.test(host)) return true;
  if (host.startsWith('172.')) {
    const second = Number(host.split('.')[1]);
    if (second >= 16 && second <= 31) return true;
  }
  // A host that is a bare IP literal on a non-public range is refused above;
  // IPv6 literals other than loopback are refused here.
  if (host.startsWith('[') || host.includes(':')) return true;
  return false;
}

/** Only a public http(s) page may be read, and only on a normal port. */
export function looksPublicHttpUrl(value) {
  if (!isHttpUrl(value)) return false;
  const url = new URL(String(value));
  if (isPrivateHost(url.hostname)) return false;
  if (url.port && url.port !== '80' && url.port !== '443') return false;
  if (url.username || url.password) return false;
  return true;
}

function clean(value, limit) {
  return String(value ?? '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, limit);
}

/** Brave wraps matches in <strong> tags and returns entities. */
function stripTags(value) {
  return clean(
    String(value ?? '')
      .replace(/<[^>]*>/g, '')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&nbsp;/g, ' ')
      .replace(/&mdash;/g, '—')
      .replace(/&ndash;/g, '–')
      .replace(/&hellip;/g, '…'),
    900,
  );
}

/**
 * Readable text from a page, without a DOM.
 *
 * Scripts, styles, navigation and chrome are dropped; the main content is
 * preferred when the page marks it. This is deliberately simple: it is a
 * fallback for pages the private service cannot read, not a readability port.
 */
export function extractReadableText(html) {
  let text = String(html || '');
  text = text.replace(/<!--[\s\S]*?-->/g, ' ');
  text = text.replace(/<(script|style|noscript|template|svg|iframe|form)\b[\s\S]*?<\/\1>/gi, ' ');
  const main = text.match(/<(article|main)\b[^>]*>([\s\S]*?)<\/\1>/i);
  if (main && main[2].replace(/<[^>]*>/g, ' ').trim().length > 400) text = main[2];
  text = text.replace(/<(nav|footer|header|aside)\b[\s\S]*?<\/\1>/gi, ' ');
  text = text.replace(/<\/?(?:p|div|section|li|tr|h[1-6]|br|ul|ol|table)\b[^>]*>/gi, '\n');
  text = text.replace(/<[^>]*>/g, ' ');
  text = text
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&apos;/g, "'")
    .replace(/&mdash;/g, '—')
    .replace(/&ndash;/g, '–');
  return text
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
    .slice(0, MAX_DOC_CHARS);
}

function pageTitle(html) {
  const match = String(html || '').match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return match ? stripTags(match[1]).slice(0, 200) : '';
}

/** Brave's web endpoint, mapped to the shape the answer composer expects. */
export async function braveSearch(query, options = {}) {
  const key = String(options.key || '');
  if (!key) throw new ResearchError('research_unavailable', 'Web research is not configured.', 503);
  const url = new URL(BRAVE_ENDPOINT);
  url.searchParams.set('q', clean(query, 400));
  url.searchParams.set('count', String(MAX_SOURCES));
  url.searchParams.set('text_decorations', '0');
  url.searchParams.set('safesearch', 'moderate');
  const response = await options.fetch(`${url}`, {
    headers: { accept: 'application/json', 'x-subscription-token': key },
    signal: options.signal,
  });
  if (response.status === 401 || response.status === 403) {
    throw new ResearchError('research_unavailable', 'The web search key was refused by the provider.', 503);
  }
  if (response.status === 429) {
    throw new ResearchError('research_unavailable', 'The web search provider is rate limiting this deployment.', 503);
  }
  if (!response.ok) {
    throw new ResearchError('research_unreachable', `The web search provider answered ${response.status}.`, 502);
  }
  const data = await response.json().catch(() => null);
  const results = Array.isArray(data?.web?.results) ? data.web.results : [];
  return results
    .map((entry) => ({
      title: stripTags(entry?.title) || stripTags(entry?.url),
      url: String(entry?.url || ''),
      snippet: stripTags(entry?.description),
      record: null,
    }))
    .filter((entry) => looksPublicHttpUrl(entry.url) && entry.title)
    .slice(0, MAX_SOURCES);
}

function mcpText(payload) {
  const content = payload?.result?.content;
  if (!Array.isArray(content)) return null;
  const text = content.find((part) => part?.type === 'text')?.text;
  if (typeof text !== 'string') return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function mcpPost(endpoint, body, options) {
  const response = await options.fetch(endpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify(body),
    signal: options.signal,
  });
  if (!response.ok) {
    throw new ResearchError('research_unreachable', `The literature index answered ${response.status}.`, 502);
  }
  const text = await response.text();
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    let last = null;
    for (const line of trimmed.split(/\r?\n/)) {
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      try {
        last = JSON.parse(payload);
      } catch {
        // A stream may carry non-message data lines.
      }
    }
    return last;
  }
}

async function mcpCall(endpoint, name, args, options) {
  const call = async () =>
    mcpPost(
      endpoint,
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
      options,
    );
  let reply = await call();
  if (reply?.error) {
    // A server that requires a handshake rejects the first call; do the
    // initialize once and retry. The endpoint is stateless when it does not.
    await mcpPost(
      endpoint,
      {
        jsonrpc: '2.0',
        id: 0,
        method: 'initialize',
        params: {
          protocolVersion: DEFAULT_MCP_PROTOCOL,
          capabilities: {},
          clientInfo: { name: 'kiln-worker', version: '1.0.0' },
        },
      },
      options,
    ).catch(() => null);
    reply = await call();
  }
  if (reply?.error) {
    throw new ResearchError('research_unreachable', 'The literature index refused the search.', 502);
  }
  return mcpText(reply);
}

function articleUrl(article) {
  const direct = String(article?.url || '');
  if (looksPublicHttpUrl(direct)) return direct;
  const doi = String(article?.doi || '').trim();
  if (/^10\.\d{4,9}\/\S+$/.test(doi)) return `https://doi.org/${doi}`;
  return '';
}

/**
 * CyReSearch, mapped to sources. An abstract is evidence here: it is the
 * record the index returned, not page chrome, and closed papers cannot be
 * fetched.
 */
export async function literatureSearch(query, options = {}) {
  const endpoint = String(options.endpoint || '');
  if (!endpoint) throw new ResearchError('research_unavailable', 'Research is not configured.', 503);
  const data = await mcpCall(endpoint, 'search_research', { query: clean(query, 400), pageSize: MAX_SOURCES }, options);
  const articles = Array.isArray(data?.articles) ? data.articles : [];
  return articles
    .map((article) => {
      const url = articleUrl(article);
      const byline = [article?.authors?.[0]?.name, article?.year, article?.journal]
        .filter(Boolean)
        .join(' · ');
      const abstract = stripTags(article?.abstract || '');
      return {
        title: stripTags(article?.title) || url,
        url,
        snippet: clean([byline, abstract].filter(Boolean).join(' — '), 900),
        record: article,
      };
    })
    .filter((entry) => entry.url && entry.title)
    .slice(0, MAX_SOURCES);
}

/**
 * Follow the verified full text for the first papers that offer one. An
 * abstract is a summary of the work, not the page: when the index reports a
 * legal HTML copy, that copy is what gets read and cited.
 */
async function literatureFullText(sources, options) {
  const papers = sources.filter((source) => source.record).slice(0, 2);
  // Two independent lookups; running them together keeps the phase inside the
  // budget a twelve-index search already spent most of.
  await Promise.all(papers.map(async (source) => {
    if (options.signal?.aborted) return;
    try {
      const data = await mcpCall(
        options.endpoint,
        'get_article_access',
        { article: source.record },
        options,
      );
      const article = data?.article && typeof data.article === 'object' ? data.article : data;
      const copies = Array.isArray(article?.fullTextSources) ? article.fullTextSources : [];
      const html = copies.find((copy) => copy?.kind === 'html' && looksPublicHttpUrl(copy?.url));
      const open = String(article?.oaStatus || '').toLowerCase() === 'open' ? article?.fullTextUrl : null;
      const url = html?.url || (looksPublicHttpUrl(open) ? open : null);
      if (!url) return;
      const doc = await fetchDoc(String(url), { fetch: options.fetch, signal: options.signal });
      if (!doc) return;
      source.text = doc.text;
      source.url = doc.url;
      if (doc.title) source.title = doc.title.slice(0, 200);
    } catch {
      // A closed paper keeps its abstract and its landing-page citation.
    }
  }));
}

/**
 * APA from the record's own fields. Formatting it here rather than asking the
 * index for one more round trip keeps the answer inside the fetch budget; the
 * fields are the index's, nothing is invented.
 */
function apaReference(source) {
  const record = source.record;
  if (!record || typeof record !== 'object') return null;
  const authors = Array.isArray(record.authors)
    ? record.authors.map((author) => clean(author?.name, 80)).filter(Boolean)
    : [];
  const title = clean(record.title, 300);
  if (!title) return null;
  const year = Number(record.year) || clean(record.date, 4);
  const journal = clean(record.journal || record.publisher, 120);
  const doi = clean(record.doi, 200);
  const parts = [];
  if (authors.length) parts.push(`${authors.slice(0, 6).join(', ')}.`);
  parts.push(`(${year || 'n.d.'}).`);
  parts.push(`${title}.`);
  if (journal) parts.push(`${journal}.`);
  if (doi) parts.push(`https://doi.org/${doi}`);
  else if (source.url) parts.push(source.url);
  return clean(parts.join(' '), 600);
}

function literatureReferences(sources) {
  return sources
    .filter((source) => source.record)
    .map((source) => ({ index: source.index, reference: apaReference(source) }))
    .filter((entry) => entry.reference);
}

/** Read one page, with a byte ceiling so a huge document cannot win. */
async function fetchDoc(url, options) {
  if (!looksPublicHttpUrl(url)) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  const onAbort = () => controller.abort();
  options.signal?.addEventListener?.('abort', onAbort);
  try {
    const response = await options.fetch(url, {
      headers: {
        accept: 'text/html,application/xhtml+xml',
        'user-agent': 'Kiln/1.0 (+research)',
      },
      redirect: 'follow',
      signal: controller.signal,
    });
    if (!response.ok) return null;
    const type = String(response.headers?.get?.('content-type') || '');
    if (type && !/text\/html|application\/xhtml|text\/plain/i.test(type)) return null;
    const html = await response.text();
    if (!html) return null;
    // A redirect may have landed somewhere private; judge the final page.
    if (response.url && !looksPublicHttpUrl(response.url)) return null;
    const text = extractReadableText(html);
    if (text.replace(/\s+/g, ' ').length < 120) return null;
    return { url: response.url || url, title: pageTitle(html), text };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener?.('abort', onAbort);
  }
}

const STOP_WORDS = new Set(
  'the a an and or but if then than that this these those of in on for from at with about between is are was were be been being do does did how what when where who why which to it its as by not no yes can could should would will may might must i you we they he she them his her their our your'.split(
    /\s+/,
  ),
);

function terms(query) {
  return [...new Set(String(query || '').toLowerCase().match(/[a-z0-9]{3,}/g) || [])].filter(
    (term) => !STOP_WORDS.has(term),
  );
}

/**
 * A scholarly index federates records in many languages, and one in Indonesian
 * or Russian reads as noise beside an English question. Latin script alone
 * does not identify English, so the function words do.
 */
const ENGLISH_WORDS = /\b(?:the|of|and|is|are|was|were|to|in|for|with|that|this|by|on|as|it|from|we|our|its)\b/gi;

function looksEnglish(sentence) {
  const letters = sentence.replace(/[^\p{L}]/gu, '');
  if (letters && (letters.match(/[A-Za-z]/g) || []).length / letters.length < 0.6) return false;
  return (sentence.match(ENGLISH_WORDS) || []).length >= 2;
}

function sentences(text) {
  return String(text || '')
    .split(/(?<=[.!?])\s+|\n+/)
    .map((line) => clean(line, 400))
    .filter((line) => line.length >= 40 && line.length <= 320)
    .filter((line) => !/^(?:cookie|subscribe|sign in|privacy policy|terms of|share this|advertisement)/i.test(line));
}

function authority(url) {
  let host = '';
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return 0;
  }
  if (/(?:^|\.)(?:gov|int)$/.test(host) || host.includes('.gov.')) return 3;
  if (/(?:^|\.)(?:docs?|developer|support)\./.test(host)) return 2;
  if (/(?:^|\.)(?:wikipedia\.org|mdn\.mozilla\.org|developer\.mozilla\.org)$/.test(host)) return 2;
  return 0;
}

/**
 * Sentences that talk about the paper instead of the subject. An abstract opens
 * with these, which is why the first result used to read like a form letter.
 * They are never evidence for the question, however many query words they use.
 */
const BOILERPLATE =
  /^(?:in recent years|over the (?:past|last) (?:few )?(?:years|decades)|recently,? there has been|this (?:paper|study|article|chapter|work|review|report|thesis|dissertation|research) (?:presents|describes|proposes|investigates|examines|reports|aims|seeks|reviews|explores|introduces|discusses|analys|focus)|the (?:purpose|aim|goal|objective) of this (?:paper|study|article|work|research)|we (?:present|propose|investigate|examine|report|describe|introduce)\b|(?:copyright|all rights reserved|creative commons|open access article)|keywords?[:\s]|(?:received|accepted|published|revised)[:\s]|correspondence (?:should|to)|the authors (?:would like to )?thank|funding:|conflict of interest|competing interests|doi:\s*10\.)/i;

function isBoilerplate(sentence) {
  return BOILERPLATE.test(sentence.trim());
}

/** Content words of a sentence, for duplicate detection. Plurals fold together. */
function fingerprint(sentence) {
  return String(sentence)
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((word) => word.length > 2 && !STOP_WORDS.has(word))
    .map((word) => (word.length > 4 && word.endsWith('s') ? word.slice(0, -1) : word));
}

/**
 * True when a sentence only re-words what the paragraph already says: most of
 * its content words are already used, and it brings no figure of its own. This
 * is what stops a second source's restated definition from taking a slot.
 */
function addsLittle(sentence, picked) {
  const tokens = fingerprint(sentence);
  if (!tokens.length || /\d/.test(sentence)) return false;
  const used = new Set(picked.flatMap((entry) => fingerprint(entry.sentence)));
  const covered = tokens.filter((token) => used.has(token)).length / tokens.length;
  return covered >= 0.7;
}

/**
 * Federated indexes repeat the same abstract under several records, and pages
 * restate a finding in a sentence that only reorders the first. Either way the
 * answer should say it once.
 */
function sameClaim(left, right) {
  if (left === right) return true;
  const a = new Set(fingerprint(left));
  const b = new Set(fingerprint(right));
  if (!a.size || !b.size) return false;
  let shared = 0;
  for (const token of a) if (b.has(token)) shared += 1;
  const jaccard = shared / (a.size + b.size - shared);
  if (jaccard >= 0.8) return true;
  // A sentence that contains a shorter one is the same claim with padding.
  return shared / Math.min(a.size, b.size) >= 0.9;
}

/**
 * One short paragraph, led by the sentence that answers the question.
 *
 * Sentences are ranked across every source, not within each source, so a
 * generic opening in result one cannot take the lead from a direct answer in
 * result two. Duplicates and paper-about-the-paper boilerplate are dropped, at
 * most two sentences come from any one source, and the paragraph prefers a
 * second source for corroboration. Each sentence keeps its own citation and
 * nothing is paraphrased into a claim the page did not make.
 */
export function composeAnswer(query, sources) {
  const words = terms(query);
  if (!words.length) return '';
  const queryIsLatin = /[A-Za-z]/.test(query) && !/[\u0400-\u04ff\u4e00-\u9fff\u0600-\u06ff]/.test(query);
  const queryIsEnglish = queryIsLatin && /\b(?:the|of|and|is|are|what|how|does|do|why|when|which|to|for|with)\b/i.test(query);

  const candidates = [];
  for (const source of sources) {
    const text = source.text || '';
    if (!text) continue;
    for (const sentence of sentences(text)) {
      if (queryIsLatin && !looksEnglish(sentence)) continue;
      if (queryIsEnglish && !looksEnglish(sentence)) continue;
      // A fragment split off at an abbreviation is not a sentence.
      if (/^[a-z]/.test(sentence)) continue;
      if (isBoilerplate(sentence)) continue;

      const lower = sentence.toLowerCase();
      const overlap = words.filter((word) => lower.includes(word)).length;
      // A sentence that does not mention the question is not evidence, however
      // many numbers it contains.
      if (!overlap) continue;

      const coverage = overlap / words.length;
      const startsWithTerm = words.some((word) => lower.startsWith(word)) ? 0.8 : 0;
      const score =
        coverage * 6 +
        Math.min(overlap, 4) * 0.4 +
        authority(source.url) * 0.5 +
        startsWithTerm +
        (/\d/.test(sentence) ? 0.3 : 0) -
        (Number(source.index) - 1) * 0.08 -
        (sentence.length > 240 ? 0.3 : 0);
      candidates.push({ sentence, index: source.index, overlap, score });
    }
  }
  if (!candidates.length) return '';
  candidates.sort((left, right) => right.score - left.score);

  const picked = [];
  const perSource = new Map();
  const canTake = (candidate) =>
    (perSource.get(candidate.index) || 0) < 2 &&
    !picked.some((entry) => sameClaim(entry.sentence, candidate.sentence)) &&
    // Re-ordered or re-worded restatements add nothing to a short paragraph.
    !addsLittle(candidate.sentence, picked);
  const take = (candidate) => {
    picked.push(candidate);
    perSource.set(candidate.index, (perSource.get(candidate.index) || 0) + 1);
  };

  // The lead is the single best sentence across all sources.
  const lead = candidates.find(canTake);
  if (!lead) return '';
  take(lead);

  if (candidates.length > 1) {
    // Then a different source when one is close, so the paragraph is not three
    // quotations from the same page. Otherwise, the next best sentence.
    const elsewhere = candidates.find(
      (candidate) => candidate.index !== lead.index && candidate.score >= lead.score * 0.4 && canTake(candidate),
    );
    const next = elsewhere || candidates.find((candidate) => canTake(candidate) && candidate !== lead);
    if (next) take(next);
  }
  for (const candidate of candidates) {
    if (picked.length >= 3) break;
    if (canTake(candidate)) take(candidate);
  }

  // Whole sentences only: a paragraph cut mid-sentence reads worse than one
  // sentence fewer.
  const parts = [];
  let length = 0;
  for (const entry of picked) {
    const part = `${entry.sentence} [${entry.index}]`;
    if (length + part.length + 1 > MAX_ANSWER_CHARS) break;
    parts.push(part);
    length += part.length + 1;
  }
  return parts.join(' ');
}

/**
 * Keep only the sources the answer cited, renumbered from 1, so the UI shows
 * what was used rather than everything that was found.
 */
export function renumberAnswer(answer, sources) {
  // Numbers follow first mention, not search rank: the lead sentence is the
  // answer, so it has to carry [1] even when it came from the third result.
  const order = [];
  for (const match of String(answer).matchAll(/\[(\d+)\]/g)) {
    const index = Number(match[1]);
    if (!order.includes(index)) order.push(index);
  }
  const kept = order.map((index) => sources.find((source) => source.index === index)).filter(Boolean);
  if (!kept.length) return { answer, sources: sources.slice(0, 3) };
  const map = new Map(kept.map((source, position) => [source.index, position + 1]));
  return {
    answer: String(answer).replace(/\[(\d+)\]/g, (match, digits) => {
      const next = map.get(Number(digits));
      return next ? `[${next}]` : '';
    }),
    sources: kept.map((source) => ({ ...source, origin: source.index, index: map.get(source.index) })),
  };
}

function timeoutSignal(ms, parent) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  const onAbort = () => controller.abort();
  parent?.addEventListener?.('abort', onAbort);
  return {
    signal: controller.signal,
    clear: () => {
      clearTimeout(timer);
      parent?.removeEventListener?.('abort', onAbort);
    },
  };
}

/**
 * The deployed research answer, in the same shape the private service returns:
 * `{ query, answer, citations, references, mode }`.
 */
export async function answerResearch(input) {
  const query = clean(input?.query, 400);
  if (!query) throw new ResearchError('bad_research_query', 'That research question was empty.', 400);

  const env = input?.env || {};
  const fetchImpl = input?.fetch || globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    throw new ResearchError('research_unavailable', 'Web research is not configured.', 503);
  }
  const sources = researchSources(env);
  const literature = isLiteratureQuery(query);
  const provider = literature
    ? sources.literature
      ? 'literature'
      : sources.web
        ? 'web'
        : null
    : sources.web
      ? 'web'
      : null;

  if (!provider) {
    if (sources.literature) {
      throw new ResearchError(
        'research_no_web_index',
        'This deployment has literature search only. Ask an evidence question, or add a web search key for general questions.',
        422,
      );
    }
    throw new ResearchError('research_unavailable', 'Web research is not configured for this deployment.', 503);
  }

  const budget = timeoutSignal(
    Math.max(1_000, Math.min(20_000, Number(input?.timeoutMs) || TOTAL_BUDGET_MS)),
    input?.signal,
  );
  try {
    const found =
      provider === 'web'
        ? await braveSearch(query, { key: sources.web, fetch: fetchImpl, signal: budget.signal })
        : await literatureSearch(query, {
            endpoint: sources.literature,
            fetch: fetchImpl,
            signal: budget.signal,
          });
    if (!found.length) {
      throw new ResearchError('research_no_sources', 'No usable sources came back for that question.', 422);
    }

    const cited = found.map((entry, index) => ({ ...entry, index: index + 1 }));
    // Web results are pointers until a page is read. Literature records carry
    // their own abstract, which is the evidence for that citation.
    if (provider === 'web') {
      let docs = 0;
      for (const source of cited) {
        if (docs >= MAX_DOCS) break;
        const doc = await fetchDoc(source.url, { fetch: fetchImpl, signal: budget.signal });
        if (!doc) continue;
        source.text = doc.text;
        if (doc.title) source.title = doc.title.slice(0, 200);
        docs += 1;
      }
    } else {
      for (const source of cited) source.text = source.snippet;
      // Full text and APA references are independent lookups; start both at
      // once so the twelve-index search does not leave one of them unread when
      // the budget runs out.
      const references = literatureReferences(cited);
      await literatureFullText(cited, {
        endpoint: sources.literature,
        fetch: fetchImpl,
        signal: budget.signal,
      });
      const composed = composeAnswer(query, cited);
      if (!composed) {
        throw new ResearchError('research_no_sources', 'The sources did not cover that question.', 422);
      }
      const final = renumberAnswer(composed, cited);
      const citedOrigins = new Set(final.sources.map((source) => source.origin ?? source.index));
      return {
        query,
        answer: final.answer,
        citations: final.sources.map(({ index, title, url }) => ({ index, title, url })),
        references: [
          ...new Set(
            references.filter((entry) => citedOrigins.has(entry.index)).map((entry) => entry.reference),
          ),
        ],
        mode: 'extractive',
        provider,
      };
    }

    const composed = composeAnswer(query, cited);
    if (!composed) {
      throw new ResearchError('research_no_sources', 'The sources did not cover that question.', 422);
    }
    const final = renumberAnswer(composed, cited);
    return {
      query,
      answer: final.answer,
      citations: final.sources.map(({ index, title, url }) => ({ index, title, url })),
      references: [],
      mode: 'extractive',
      provider,
    };
  } catch (error) {
    if (error instanceof ResearchError) throw error;
    if (error?.name === 'AbortError' || budget.signal.aborted) {
      throw new ResearchError(
        'research_timeout',
        'Web research timed out. Try a narrower question or retry.',
        504,
      );
    }
    throw new ResearchError('research_unreachable', 'The research provider did not respond.', 502);
  } finally {
    budget.clear();
  }
}
