import { ResearchUnavailableError } from './internetResearch.js';
import { RESEARCH_ANSWER_PROMPT } from './prompts.js';
import { isPrivateHostname, sanitizeText, wrapUntrusted } from './sanitize.js';
import type { CleanDoc, SearchResult } from './types.js';

/**
 * Private research answers.
 *
 * The Worker never imports this module and never sees a search or teacher key.
 * The service searches, fetches clean docs, and treats every result as
 * untrusted data. A teacher may summarize the evidence inside the private
 * service, but only the server-selected source list is eligible for citation.
 */

export interface ResearchCitation {
  index: number;
  title: string;
  url: string;
}

export interface ResearchAnswerResult {
  query: string;
  answer: string;
  citations: ResearchCitation[];
  /** APA references for any scholarly records that were cited. */
  references: string[];
  mode: 'teacher' | 'extractive';
}

/** A scholarly search result plus the raw record the MCP tools accept. */
export interface PaperHit {
  result: SearchResult;
  record: unknown;
}

/** The subset of `get_article_access` this module uses. */
export interface PaperAccess {
  readableUrl: string | null;
  pdfUrl: string | null;
  openAccess: boolean;
  optionCount: number;
}

export interface ResearchAnswerDeps {
  search: (query: string, options?: { limit?: number }) => Promise<SearchResult[]>;
  /**
   * Scholarly records from the CyReSearch MCP. Optional: without it, research
   * answers are web-only, exactly as before.
   */
  searchPapers?: (query: string, options?: { limit?: number }) => Promise<PaperHit[]>;
  /** Resolve legal full text for a paper record. */
  resolveAccess?: (record: unknown) => Promise<PaperAccess>;
  /** Format a paper record as a reference; the style passed is APA. */
  formatCitation?: (record: unknown, style: string) => Promise<string | null>;
  fetchDocs: (url: string, options?: { maxTokens?: number }) => Promise<CleanDoc>;
  complete?: (input: { system: string; user: string }) => Promise<string>;
}

export interface ResearchAnswerOptions {
  maxResults?: number;
  maxDocs?: number;
  /** Let a configured teacher synthesize the evidence. */
  allowTeacher?: boolean;
  /** Overall deadline for search, fetching, and optional teacher synthesis. */
  timeoutMs?: number;
  /**
   * Wall-clock budget for the page-fetch phase alone. Fetching stays serial, so
   * this is what keeps a slow origin from spending the whole research deadline.
   */
  fetchBudgetMs?: number;
}

export class ResearchAnswerRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ResearchAnswerRequestError';
  }
}

export class ResearchTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Research answer timed out after ${timeoutMs}ms`);
    this.name = 'ResearchTimeoutError';
  }
}

const DEFAULT_RESEARCH_TIMEOUT_MS = 45_000;
/**
 * Five documentation pages measured 17s warm and 20s cold through the private
 * service, with one slow origin taking 10s of that. A single page may wait 15s
 * and an official page is retried, so the phase needs its own bound rather than
 * draining the 45s deadline before a teacher or an answer is possible.
 */
const DEFAULT_FETCH_BUDGET_MS = 20_000;

function withResearchTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new ResearchTimeoutError(timeoutMs)), timeoutMs);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

interface Source extends ResearchCitation {
  snippet: string;
  doc?: CleanDoc;
  /** Present only on scholarly records, which the MCP tools take whole. */
  record?: unknown;
  /** A vendor-maintained documentation host, not a third-party blog. */
  official: boolean;
}

const MAX_SOURCES = 5;
/** Every citation must be read. A source Kiln did not open is a link, not evidence. */
const MAX_DOCS = MAX_SOURCES;
const MAX_PAPERS = 2;

/**
 * Questions that want evidence rather than a how-to. Kept narrow on purpose:
 * a documentation question that trips this still leads with web results, and
 * the papers are appended only if they exist.
 */
const EVIDENCE_INTENT =
  /\b(stud(?:y|ies)|research|papers?|evidence|literature|meta[- ]?analys[ie]s|systematic review|peer[- ]reviewed|academic|clinical trials?|scholarly)\b/i;
const MAX_ANSWER_CHARS = 6_000;

const OFFICIAL_DOCUMENTATION_HOSTS = new Set([
  'python.org',
  'nodejs.org',
  'bun.sh',
  'learn.microsoft.com',
  'kubernetes.io',
  'react.dev',
  'nextjs.org',
]);

function isOfficialDocumentation(raw: string): boolean {
  try {
    const host = new URL(raw).hostname.toLowerCase();
    return (
      host.startsWith('docs.') ||
      host.startsWith('developer.') ||
      host.startsWith('developers.') ||
      OFFICIAL_DOCUMENTATION_HOSTS.has(host)
    );
  } catch {
    return false;
  }
}

function publicCitationUrl(raw: unknown): string | null {
  try {
    const url = new URL(String(raw || ''));
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (url.username || url.password) return null;
    if (isPrivateHostname(url.hostname)) return null;
    return url.toString();
  } catch {
    return null;
  }
}

function cleanQuery(value: unknown): string {
  const query = sanitizeText(String(value || ''), 500);
  if (!query) throw new ResearchAnswerRequestError('query is empty');
  return query;
}

function sourceList(results: SearchResult[]): Source[] {
  const sources: Source[] = [];
  const seen = new Set<string>();
  for (const result of results) {
    const url = publicCitationUrl(result?.url);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    sources.push({
      index: sources.length + 1,
      title: sanitizeText(String(result.title || ''), 200) || new URL(url).hostname,
      url,
      snippet: sanitizeText(String(result.snippet || ''), 700),
      official: isOfficialDocumentation(url),
    });
    if (sources.length >= MAX_SOURCES) break;
  }
  return sources;
}

async function fetchReadableDocs(
  sources: Source[],
  fetchDocs: ResearchAnswerDeps['fetchDocs'],
  maxDocs: number,
  budgetMs: number,
): Promise<void> {
  // Fetch the most authoritative pages first, while keeping citation numbers in
  // search-result order. A live blog should not consume a page-fetch slot when
  // an official report is available lower in the result list.
  const ranked = [...sources].sort((left, right) => sourceAuthority(right.url) - sourceAuthority(left.url));
  // Fetch serially: docs.python.org and some documentation origins reject a
  // burst of parallel reads, which silently loses the official page. A blocked
  // page (Reuters/IISD) must not consume a slot; keep trying the next ranked
  // source until maxDocs readable pages are attached.
  // A slow origin is the difference between a 17s answer and a timeout, so stop
  // starting fetches once the budget is spent and answer from the pages read so
  // far. The page already in flight still finishes or hits its own 15s cap.
  const deadline = Date.now() + Math.max(0, budgetMs);
  const outOfTime = () => Date.now() >= deadline;
  const docs: { source: Source; doc: CleanDoc }[] = [];
  for (const source of ranked) {
    if (docs.length >= maxDocs || outOfTime()) break;
    let doc: CleanDoc | null = null;
    const attempts = source.official ? 2 : 1;
    for (let attempt = 0; attempt < attempts && !doc; attempt += 1) {
      if (outOfTime()) break;
      try {
        doc = await fetchDocs(source.url, { maxTokens: 4_000 });
      } catch {
        // Try once more for official docs, then fall through to the next source.
      }
    }
    if (doc) docs.push({ source, doc });
  }
  for (const entry of docs) {
    const finalUrl = publicCitationUrl(entry.doc.url);
    if (!finalUrl) continue;
    entry.source.url = finalUrl;
    entry.source.title = sanitizeText(entry.doc.title || entry.source.title, 200) || entry.source.title;
    entry.source.doc = entry.doc;
  }
}

function sourceAuthority(url: string): number {
  let host = '';
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return 0;
  }
  if (isOfficialDocumentation(url)) return 4;
  if (/(?:^|\.)(?:gov|int)$/.test(host) || /(?:^|\.)gov\./.test(host)) return 3;
  if (/(?:^|\.)(?:un\.org|unfccc\.int|enb\.iisd\.org|reuters\.com|apnews\.com|bbc\.com|bbc\.co\.uk)$/.test(host)) {
    return 3;
  }
  if (/(?:^|\.)theguardian\.com$/.test(host)) return 1;
  return 0;
}

async function resolvePaperAccess(
  sources: Source[],
  resolveAccess: NonNullable<ResearchAnswerDeps['resolveAccess']>,
): Promise<void> {
  const papers = sources.filter((source) => source.record !== undefined).slice(0, MAX_PAPERS);
  const resolved = await Promise.all(
    papers.map(async (source) => {
      try {
        return { source, access: await resolveAccess(source.record) };
      } catch {
        return null;
      }
    }),
  );
  for (const entry of resolved) {
    const readable = publicCitationUrl(entry?.access?.readableUrl);
    // Cite the legal full text when the tool verified one; the DOI landing page
    // remains the citation when it did not.
    if (readable) entry!.source.url = readable;
  }
}

async function fetchPaperDocs(
  sources: Source[],
  fetchDocs: ResearchAnswerDeps['fetchDocs'],
  maxDocs: number,
): Promise<void> {
  const papers = sources.filter((source) => source.record !== undefined).slice(0, maxDocs);
  const fetched = await Promise.all(
    papers.map(async (source) => {
      try {
        return { source, doc: await fetchDocs(source.url, { maxTokens: 4_000 }) };
      } catch {
        return null;
      }
    }),
  );
  for (const entry of fetched) {
    if (!entry?.doc) continue;
    const finalUrl = publicCitationUrl(entry.doc.url);
    if (finalUrl) entry.source.url = finalUrl;
    entry.source.title = sanitizeText(entry.doc.title || entry.source.title, 200) || entry.source.title;
    entry.source.doc = entry.doc;
  }
}

async function collectReferences(
  sources: Source[],
  formatCitation: ResearchAnswerDeps['formatCitation'],
): Promise<string[]> {
  if (!formatCitation) return [];
  const papers = sources.filter((source) => source.record !== undefined).slice(0, MAX_PAPERS);
  const formatted = await Promise.all(
    papers.map(async (source) => {
      try {
        return await formatCitation(source.record, 'apa');
      } catch {
        return null;
      }
    }),
  );
  return [...new Set(formatted.filter((value): value is string => Boolean(value?.trim())))];
}

function evidenceBlock(sources: Source[]): string {
  // Fetched pages go to the teacher as page text. A snippet is only kept for a
  // citation that could not be opened (a closed-access paper), never in place
  // of a page that was read.
  const snippets = sources
    .filter((source) => !source.doc)
    .map((source) => `[${source.index}] ${source.title}\n${source.url}\n${source.snippet}`)
    .join('\n\n');
  const docs = sources
    .filter((source) => source.doc)
    .map((source) => wrapUntrusted(source.doc?.markdown || '', source.url))
    .join('\n\n');
  return wrapUntrusted([snippets, docs].filter(Boolean).join('\n\n'), 'search results and fetched pages');
}

function citationsFrom(sources: Source[]): ResearchCitation[] {
  return sources.map(({ index, title, url }) => ({ index, title, url }));
}

function validCitations(answer: string, sources: Source[]): string {
  const allowed = new Set(sources.map((source) => source.index));
  return answer
    .replace(/\[(\d+)\]/g, (match, value) => (allowed.has(Number(value)) ? match : ''))
    .replace(/\s+([.,;:])/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function withSourceFallback(answer: string, sources: Source[]): string {
  if (/\[\d+\]/.test(answer)) return answer;
  const marks = sources.slice(0, 3).map((source) => `[${source.index}]`).join(' ');
  return `${answer}\n\nSources: ${marks}`;
}

function teacherAnswer(
  raw: string,
  query: string,
  sources: Source[],
  references: string[],
): ResearchAnswerResult | null {
  const answer = sanitizeText(raw, MAX_ANSWER_CHARS);
  if (!answer.trim()) return null;
  return {
    query,
    answer: withSourceFallback(validCitations(answer.trim(), sources), sources),
    citations: citationsFrom(sources),
    references,
    mode: 'teacher',
  };
}

type BlockKind = 'code' | 'table';

interface EvidenceBlock {
  kind: BlockKind;
  /** Markdown that can be rendered, with fenced code/tables kept intact. */
  text: string;
  /** Searchable content without fence syntax. */
  rawText: string;
  position: number;
}

interface SourceEvidence {
  prose: string;
  blocks: EvidenceBlock[];
}

function isTableSeparator(line: string): boolean {
  if (!line.includes('|')) return false;
  const cells = line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|');
  return cells.length >= 2 && cells.every((cell) => /^\s*:?-{3,}:?\s*$/.test(cell));
}

/** Documentation often fences an ASCII comparison table in a ``` block. */
function looksLikeTextTable(text: string): boolean {
  const rows = text.split('\n').filter((line) => line.includes('|'));
  return rows.length >= 2 && rows.some((_line, index) => index + 1 < rows.length && isTableSeparator(rows[index + 1]));
}

/** Split a page into prose and structured evidence before ranking anything. */
function evidenceFrom(source: Source): SourceEvidence {
  // Only fetched page text is evidence. A search blurb is a pointer to a page,
  // not the page, so it never supplies the answer.
  const raw = source.doc?.markdown || '';
  const blocks: EvidenceBlock[] = [];
  let text = raw;

  text = text.replace(/```([^\n`]*)\n([\s\S]*?)```/g, (_match, language, body) => {
    const code = sanitizeText(String(body), 1_800).trim();
    if (code.length >= 8) {
      const cleanedLanguage = String(language).trim().match(/^[a-z0-9+#._-]{1,24}$/i)?.[0] || '';
      const table = looksLikeTextTable(code);
      blocks.push({
        kind: table ? 'table' : 'code',
        text: table ? `\`\`\`text\n${code}\n\`\`\`` : `\`\`\`${cleanedLanguage}\n${code}\n\`\`\``,
        rawText: code,
        position: 0,
      });
    }
    return '\n';
  });

  const lines = text.split('\n');
  const prose: string[] = [];
  for (let index = 0; index < lines.length; ) {
    if (lines[index].includes('|') && index + 1 < lines.length && isTableSeparator(lines[index + 1])) {
      const rows: string[][] = [];
      let cursor = index;
      while (cursor < lines.length && lines[cursor].includes('|')) {
        if (!isTableSeparator(lines[cursor])) {
          const cells = lines[cursor]
            .trim()
            .replace(/^\|/, '')
            .replace(/\|$/, '')
            .split('|')
            .map((cell) => sanitizeText(cell, 160).replace(/[*_`]/g, '').trim());
          if (cells.some(Boolean)) rows.push(cells);
        }
        cursor += 1;
      }
      if (rows.length >= 2) {
        const capped = rows.slice(0, 12);
        const table = capped.map((cells) => cells.join(' | ')).join('\n');
        blocks.push({
          kind: 'table',
          text: `\`\`\`text\n${table}\n\`\`\``,
          rawText: capped.map((cells) => cells.join(' ')).join(' '),
          position: index,
        });
      }
      prose.push('');
      index = cursor;
      continue;
    }
    prose.push(lines[index]);
    index += 1;
  }

  const proseText = prose
    .join('\n')
    .replace(/^#.*$/gm, ' ')
    .replace(/^source:.*$/gim, ' ')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_`]/g, ' ')
    .replace(/(\bPEP\s*\d+)\s*:\s*/gi, '$1: ')
    .replace(/\s+([,.;:])/g, '$1')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return { prose: proseText, blocks };
}

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'what', 'how', 'does', 'did', 'are', 'you', 'about',
  'from', 'that', 'this', 'have', 'has', 'had', 'will', 'would', 'can', 'could',
  'should', 'they', 'their', 'there', 'when', 'where', 'which', 'why', 'was', 'were',
  'been', 'being', 'its', 'into', 'onto', 'over', 'under', 'than', 'then', 'also',
  'just', 'very', 'more', 'most', 'some', 'such', 'only', 'other', 'your', 'our',
  'not', 'do',
]);

/** Crude suffix folding is enough to match "change" with "changed". */
function stem(word: string): string {
  if (word.length <= 4) return word;
  const stripped = word.replace(/(?:ingly|edly|ing|ed|es|s)$/, '');
  return stripped.length >= 3 ? stripped : word;
}

function wordsOf(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9']+/g) || []).map(stem);
}

/** Remove breadcrumbs and bylines that Readability leaves at the top of a page. */
function stripChrome(text: string): string {
  let value = text.trim();
  value = value.replace(
    /^(?:(?:home|learn|blog|docs?|guides?|tutorials?|reference)\s*[/>»|]\s*)+/i,
    '',
  );
  // "Nicolas Chiong · July 5, 2026 · Updated September 10, 2026 · 4 min read "
  value = value.replace(/^.{0,90}?\b\d+\s*min\s+read\b\s*[·|]?\s*/i, '');
  value = value.replace(/^(?:updated\s+)?[a-z]{3,9}\s+\d{1,2},\s+\d{4}\s*[·|]\s*/i, '');
  value = value.replace(/^(?:by|written by|posted by|published by)\s+[^·|.]{1,60}\s*[·|]\s*/i, '');
  return value.trim();
}

/** Live blogs put timestamps, headline lists and sign-off copy around the answer. */
function looksLikeLiveBlogChrome(text: string): boolean {
  return /\b(?:key events|opening summary|all for today|thanks for (?:tuning|joining)|tuning in|live coverage|live updates|as it happened|follow our (?:live )?coverage|recap(?:ped)?|day \d+ of|week (?:one|two|three|four|five|\d+) (?:of|the))\b/i.test(
    text,
  );
}

/** Captions, infobox rows and reference footnotes are page furniture, not answer prose. */
function looksLikePageChrome(text: string): boolean {
  if (/^(?:item \d+ of \d+|from wikipedia,? the free encyclopedia|↑)/i.test(text)) return true;
  if (/^(?:part of|venue|location|also known as|previous event|next event)\b/i.test(text)) return true;
  return (
    /\b(?:part of|venue|also known as|previous event|next event)\b/i.test(text) &&
    /\b(?:date|location)\b/i.test(text) &&
    text.split(/\s+/).length > 25
  );
}

/** Article ledes describe the article; substantive answer sentences describe the thing. */
function looksLikeArticleLede(text: string): boolean {
  if (
    /^(?:a look at|editors?|explore|in this (?:guide|article|post|tutorial)|see also|this (?:guide|article|post|page|tutorial)|here(?:'s| is) (?:what|how|why)|we (?:take|look|explore|compare))\b/i.test(
      text,
    )
  ) {
    return true;
  }
  if (/\b(?:i walk through|this article (?:explains|covers|describes|distinguishes|gives))\b/i.test(text)) return true;
  if (/^if you searched\b/i.test(text)) return true;
  return /[—–]/.test(text) && /\b(?:real-world|what actually works|the right choice|migration gotchas)\b/i.test(text);
}

/** Some pages render comparison tables as a run of text rather than <table>/Markdown rows. */
function looksLikeFlattenedTable(text: string): boolean {
  const labels =
    text.match(/\b(?:feature|engine|package manager|bundler|test runner|version|performance|first release|typescript|jsx)\b/gi) ||
    [];
  return labels.length >= 3 && /\b(?:Bun|Node(?:\.js)?)\b/i.test(text) && text.split(/\s+/).length > 25;
}

function sentences(text: string): string[] {
  return text
    // A closing quote after the punctuation must not glue the next sentence on.
    // Newlines separate list items, which often carry the actual answer (PEP
    // release notes, config steps) without ending in punctuation.
    .split(/(?<=[.!?]["')\]]?)\s+|\n+/)
    .map((sentence) => stripChrome(sanitizeText(sentence, 400)))
    .filter((sentence) => {
      if (sentence.length < 40 || sentence.length > 400) return false;
      if (/[.…]{3,}["')\]]?$/.test(sentence)) return false;
      if (/^(source|sources|cookie|privacy|sign in|subscribe|menu|share|follow|home|learn)\b/i.test(sentence)) {
        return false;
      }
      if (/(?:min read|all rights reserved|sign up for|subscribe to|follow us|advertisement|search terms|table of contents)/i.test(sentence)) {
        return false;
      }
      if (
        looksLikeLiveBlogChrome(sentence) ||
        looksLikeArticleLede(sentence) ||
        looksLikePageChrome(sentence) ||
        looksLikeFlattenedTable(sentence)
      ) {
        return false;
      }
      if (
        /^(?:(?:a|an|this|our)\s+(?:practical|comprehensive|complete|detailed|up-to-date|ultimate|quick|helpful)|this\s+is\s+(?:a|an)\s+(?:practical|comprehensive|complete|detailed|up-to-date|ultimate|quick|helpful))\b/i.test(
          sentence,
        )
      ) {
        return false;
      }
      if ((sentence.match(/[·|]/g) || []).length >= 2) return false;
      return true;
    });
}

function queryWords(query: string): Set<string> {
  return new Set(wordsOf(query).filter((word) => word.length > 2 && !STOPWORDS.has(word)));
}

function sourceTitleWords(source: Source): Set<string> {
  return new Set(wordsOf(source.title).filter((word) => word.length > 2));
}

interface EvidenceCandidate {
  text: string;
  index: number;
  score: number;
  words: Set<string>;
  official: boolean;
  focusHits: number;
  kind: 'prose' | BlockKind;
}

const CODE_INTENT =
  /\b(?:how|configure|configuration|config|set ?up|install|code|snippet|example|syntax|jsonc?|yaml|toml|command|deploy|wrangler|cli|api|usage)\b/i;
const COMPARISON_INTENT =
  /\b(?:vs\.?|versus|compare|comparison|difference|better|best|benchmark|which|features?)\b/i;

function extractiveAnswer(query: string, sources: Source[]): string {
  const wanted = queryWords(query);
  const wantsCode = CODE_INTENT.test(query);
  const wantsComparison = COMPARISON_INTENT.test(query);
  const candidates: EvidenceCandidate[] = [];

  for (const source of sources.filter((entry) => entry.doc)) {
    const title = sourceTitleWords(source);
    const evidence = evidenceFrom(source);
    // Terms missing from the page title are the specific thing the question
    // asks for (e.g. "free-threaded build" on a Python 3.14 release page).
    const focus = [...wanted].filter((word) => !title.has(word));
    const titleHits = (words: Set<string>) =>
      [...wanted].filter((word) => title.has(word) && words.has(word)).length;
    const focusHits = (words: Set<string>) => focus.filter((word) => words.has(word)).length;
    const coverage = (words: Set<string>) => {
      let hits = 0;
      for (const word of wanted) if (words.has(word)) hits += 1;
      return hits / Math.max(1, wanted.size);
    };

    sentences(evidence.prose).forEach((text, position) => {
      const words = new Set(wordsOf(text));
      if (![...wanted].some((word) => words.has(word))) return;
      let score =
        coverage(words) +
        Math.min(0.24, titleHits(words) * 0.04) +
        Math.min(0.48, focusHits(words) * 0.16) +
        // Earlier prose is usually the lede, but relevance still dominates.
        Math.max(0, 0.3 - position * 0.02);

      if (source.official) score += 0.32;
      if (source.doc) score += 0.12;
      // Page chrome can carry every query word without answering the question.
      // Make substantive prose win the tie.
      if ((text.match(/,/g) || []).length >= 3 && text.includes(':')) score -= 0.2;
      if (/\b(?:written|published|updated)\s+by\b/i.test(text)) score -= 0.2;
      if (/^[“"]/.test(text)) score -= 0.25;

      candidates.push({
        text,
        index: source.index,
        score,
        words,
        official: source.official,
        focusHits: focusHits(words),
        kind: 'prose',
      });
    });

    // Keep structured evidence intact instead of turning it into prose clauses
    // that lose ordering, code indentation and table columns.
    for (const block of evidence.blocks) {
      const words = new Set(wordsOf(block.rawText));
      const blockCoverage = coverage(words);
      if (!blockCoverage) continue;
      if (block.kind === 'code' && !wantsCode) continue;
      if (block.kind === 'table' && !wantsComparison && blockCoverage < 0.4) continue;
      // A code query can return the whole wrangler reference before the one
      // block that mentions the requested trigger. Require the block itself to
      // carry query terms rather than borrowing relevance from its page title.
      if (block.kind === 'code' && (blockCoverage < 0.22 || (!source.official && blockCoverage < 0.25))) continue;

      const score =
        blockCoverage +
        Math.min(0.24, titleHits(words) * 0.04) +
        Math.min(0.48, focusHits(words) * 0.16) +
        (source.official ? 0.32 : 0) +
        (source.doc ? 0.12 : 0) +
        0.12 +
        (block.kind === 'code' ? 0.38 : 0.32);
      candidates.push({
        text: block.text,
        index: source.index,
        score,
        words,
        official: source.official,
        focusHits: focusHits(words),
        kind: block.kind,
      });
    }
  }

  const picked: EvidenceCandidate[] = [];
  for (const candidate of candidates.sort((left, right) => right.score - left.score)) {
    const perSourceLimit = candidate.kind === 'prose' ? 2 : 3;
    if (picked.filter((entry) => entry.index === candidate.index).length >= perSourceLimit) continue;
    if (candidate.kind === 'prose') {
      const duplicate = picked
        .filter((entry) => entry.kind === 'prose')
        .some((entry) => {
          const shared = [...candidate.words].filter((word) => entry.words.has(word)).length;
          const union = new Set([...candidate.words, ...entry.words]).size;
          return shared / Math.max(1, union) > 0.7;
        });
      if (duplicate) continue;
    } else if (picked.some((entry) => entry.kind === candidate.kind && entry.index === candidate.index)) {
      continue;
    }
    picked.push(candidate);
    if (picked.length >= 4) break;
  }

  // A how-to or comparison needs its structured block even when four prose
  // sentences score slightly higher.
  const reserveBlock = (kind: BlockKind, requested: boolean) => {
    if (!requested || picked.some((entry) => entry.kind === kind)) return;
    const best = candidates
      .filter((entry) => entry.kind === kind && entry.score >= 0.55)
      .sort((left, right) => right.score - left.score)[0];
    if (!best) return;
    if (picked.length >= 4) picked.pop();
    picked.push(best);
  };
  reserveBlock('code', wantsCode);
  reserveBlock('table', wantsComparison);

  // Keep one specific official-docs sentence when the top-scoring prose came
  // from a blog. This is a preference, not a guarantee: the official page must
  // contain a query-specific term to qualify.
  const officialBest = candidates
    .filter((entry) => entry.official && entry.kind === 'prose' && entry.focusHits >= 2)
    .sort((left, right) => right.score - left.score)[0];
  if (
    officialBest &&
    !picked.some((entry) => entry.official && entry.kind === 'prose' && entry.focusHits >= 2)
  ) {
    let replaceAt = -1;
    let lowest = Infinity;
    picked.forEach((entry, index) => {
      if (!entry.official && entry.score < lowest) {
        lowest = entry.score;
        replaceAt = index;
      }
    });
    if (replaceAt >= 0) picked[replaceAt] = officialBest;
    else if (picked.length < 4) picked.push(officialBest);
  }

  // No page could be read, so there is nothing to answer from. Quoting the
  // search blurbs here would present a link list as if it were research.
  if (!picked.length) {
    throw new ResearchUnavailableError('could not read any result page');
  }

  // Every candidate comes from a fetched page, so the lead never has to admit
  // that it answered from search blurbs.
  const readPages = new Set(picked.map((entry) => entry.index)).size;
  const lead =
    readPages === 1
      ? "I read the page. Here's what it says:"
      : `I read ${readPages} pages. Here's what they say:`;

  const body = picked
    .map((entry) => `${entry.text}${entry.kind === 'prose' ? ' ' : '\n'}[${entry.index}]`)
    .join('\n\n');
  return `${lead}\n\n${body}`;
}

/** Search, fetch and answer a question without exposing any of this to the Worker. */
export async function answerResearch(
  rawQuery: string,
  deps: ResearchAnswerDeps,
  options: ResearchAnswerOptions = {},
): Promise<ResearchAnswerResult> {
  const timeoutMs =
    Number.isFinite(options.timeoutMs) && Number(options.timeoutMs) > 0
      ? Math.max(1, Math.trunc(Number(options.timeoutMs)))
      : DEFAULT_RESEARCH_TIMEOUT_MS;
  return withResearchTimeout(runResearch(rawQuery, deps, options), timeoutMs);
}

async function runResearch(
  rawQuery: string,
  deps: ResearchAnswerDeps,
  {
    maxResults = MAX_SOURCES,
    maxDocs = MAX_DOCS,
    allowTeacher = true,
    fetchBudgetMs = DEFAULT_FETCH_BUDGET_MS,
  }: ResearchAnswerOptions = {},
): Promise<ResearchAnswerResult> {
  const query = cleanQuery(rawQuery);
  const limit = Number.isFinite(maxResults)
    ? Math.max(1, Math.min(MAX_SOURCES, Math.trunc(maxResults)))
    : MAX_SOURCES;
  const docLimit = Number.isFinite(maxDocs)
    ? Math.max(0, Math.min(MAX_DOCS, Math.trunc(maxDocs)))
    : MAX_DOCS;
  // Evidence questions get scholarly records alongside the web results. The
  // paper call is best-effort: a dead MCP must not fail a normal search.
  const wantsEvidence = Boolean(deps.searchPapers) && EVIDENCE_INTENT.test(query);
  const [webResults, paperHits] = await Promise.all([
    deps.search(query, { limit }),
    wantsEvidence
      ? deps.searchPapers!(query, { limit: MAX_PAPERS }).catch(() => [] as PaperHit[])
      : Promise.resolve([] as PaperHit[]),
  ]);
  const merged = wantsEvidence
    ? [...webResults.slice(0, Math.max(0, MAX_SOURCES - MAX_PAPERS)), ...paperHits.map((hit) => hit.result)]
    : webResults;
  const sources = sourceList(merged);
  if (!sources.length) throw new ResearchUnavailableError('no public search results');

  // Attach each paper's raw record before anything rewrites its URL.
  if (paperHits.length) {
    const records = new Map(paperHits.map((hit) => [hit.result.url, hit.record]));
    for (const source of sources) {
      if (records.has(source.url)) source.record = records.get(source.url);
    }
  }

  if (deps.resolveAccess) await resolvePaperAccess(sources, deps.resolveAccess);
  if (docLimit > 0) await fetchReadableDocs(sources, deps.fetchDocs, docLimit, fetchBudgetMs);
  if (docLimit > 0) await fetchPaperDocs(sources, deps.fetchDocs, 1);
  const references = await collectReferences(sources, deps.formatCitation);

  if (deps.complete && allowTeacher) {
    try {
      const answer = await deps.complete({
        system: RESEARCH_ANSWER_PROMPT,
        user: `Question:\n${query}\n\nEvidence:\n${evidenceBlock(sources)}`,
      });
      const result = teacherAnswer(answer, query, sources, references);
      if (result) return result;
    } catch {
      // A teacher outage must not turn a search result into an error. The
      // extractive fallback below still cites the evidence it used.
    }
  }

  return {
    query,
    answer: extractiveAnswer(query, sources),
    citations: citationsFrom(sources),
    references,
    mode: 'extractive',
  };
}
