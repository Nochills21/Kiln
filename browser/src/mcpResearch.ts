import { sanitizeText } from './sanitize.js';
import type { SearchResult } from './types.js';

/**
 * CyReSearch MCP client.
 *
 * One streamable-HTTP endpoint federates twelve public scholarly indexes
 * (PubMed, Europe PMC, OpenAlex, Crossref, arXiv, Semantic Scholar, OpenAIRE,
 * DOAJ, Zenodo, OpenReview, HAL, DataCite) into a single ranked list. Records
 * carry a landing URL, often a DOI, an abstract and an open-access verdict.
 *
 * This is literature, not documentation: a question about Next.js caching may
 * return one relevant paper and a lot of noise. That is why the search
 * provider list treats it as a last resort and `/api/research/papers` is the
 * route that asks for it directly.
 *
 * The endpoint is operator-supplied through KILN_RESEARCH_MCP_URL, so it never
 * reaches the Worker bundle or the browser.
 */

const TIMEOUT_MS = 20_000;
const MAX_QUERY = 400;

export class ResearchMcpError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ResearchMcpError';
  }
}

const HTML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
};

/** Abstracts arrive HTML-encoded from the indexes; decode before sanitizing. */
function decodeEntities(value: string): string {
  return value.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, code: string) => {
    const key = code.toLowerCase();
    if (HTML_ENTITIES[key]) return HTML_ENTITIES[key];
    if (key.startsWith('#x')) {
      const point = Number.parseInt(key.slice(2), 16);
      return Number.isFinite(point) ? String.fromCodePoint(point) : match;
    }
    if (key.startsWith('#')) {
      const point = Number.parseInt(key.slice(1), 10);
      return Number.isFinite(point) ? String.fromCodePoint(point) : match;
    }
    return match;
  });
}

interface PaperRecord {
  title?: string;
  abstract?: string;
  url?: string;
  fullTextUrl?: string;
  pdfUrl?: string;
  doi?: string;
  year?: number;
  source?: string;
  authors?: { name?: string }[];
}

interface AccessLink {
  label?: string;
  url?: string;
  kind?: string;
  description?: string;
}

/** A search record paired with the raw article the other tools expect. */
export interface PaperHit {
  result: SearchResult;
  record: unknown;
}

/** What `get_article_access` resolves for one paper. */
export interface ArticleAccess {
  /** A readable HTML copy the tool verified, or a PDF when that is all there is. */
  readableUrl: string | null;
  pdfUrl: string | null;
  openAccess: boolean;
  /** How many legal routes the tool listed, including library and author request. */
  optionCount: number;
}

interface RpcMessage {
  jsonrpc?: string;
  id?: number;
  result?: unknown;
  error?: { code?: number; message?: string };
}

let sessionId: string | null = null;
let handshake: Promise<void> | null = null;
let sequence = 0;

function endpoint(): string {
  const configured = process.env.KILN_RESEARCH_MCP_URL;
  if (!configured) throw new ResearchMcpError('KILN_RESEARCH_MCP_URL is not set');
  let parsed: URL;
  try {
    parsed = new URL(configured);
  } catch {
    throw new ResearchMcpError('KILN_RESEARCH_MCP_URL is not a valid URL');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new ResearchMcpError('KILN_RESEARCH_MCP_URL must be http(s)');
  }
  return parsed.toString();
}

/** Accept both a plain JSON body and an SSE frame, as the MCP transport allows. */
function parseBody(text: string): RpcMessage | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as RpcMessage;
  } catch {
    // Streamable HTTP servers may answer with text/event-stream.
  }
  let last: RpcMessage | null = null;
  for (const line of trimmed.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    const payload = line.slice(5).trim();
    if (!payload || payload === '[DONE]') continue;
    try {
      last = JSON.parse(payload) as RpcMessage;
    } catch {
      // Not every data line need be a message.
    }
  }
  return last;
}

async function post(payload: Record<string, unknown>): Promise<RpcMessage | null> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
  };
  if (sessionId) headers['mcp-session-id'] = sessionId;

  const response = await fetch(endpoint(), {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  // A server that issues sessions returns the id on initialize; keep it for
  // every later call in this process.
  const issued = response.headers.get('mcp-session-id');
  if (issued) sessionId = issued;
  if (!response.ok) {
    throw new ResearchMcpError(`research MCP returned ${response.status}`);
  }
  return parseBody(await response.text());
}

async function ensureSession(): Promise<void> {
  if (handshake) return handshake;
  handshake = (async () => {
    const reply = await post({
      jsonrpc: '2.0',
      id: (sequence += 1),
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'kiln-browser', version: '1.0.0' },
      },
    });
    if (reply?.error) {
      throw new ResearchMcpError(`research MCP initialize failed: ${reply.error.message || 'unknown'}`);
    }
    // Best effort: stateless servers accept calls without it, and a rejection
    // here must not lose an otherwise usable endpoint.
    await post({ jsonrpc: '2.0', method: 'notifications/initialized' }).catch(() => {});
  })().catch((error: unknown) => {
    handshake = null;
    throw error;
  });
  return handshake;
}

async function callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
  await ensureSession();
  const reply = await post({
    jsonrpc: '2.0',
    id: (sequence += 1),
    method: 'tools/call',
    params: { name, arguments: args },
  });
  if (reply?.error) {
    throw new ResearchMcpError(`research MCP ${name} failed: ${reply.error.message || 'unknown'}`);
  }
  const result = reply?.result as
    | { content?: { type?: string; text?: string }[]; isError?: boolean }
    | undefined;
  const text = (result?.content || []).find((part) => part.type === 'text')?.text || '';
  if (result?.isError) {
    throw new ResearchMcpError(`research MCP ${name} returned an error: ${sanitizeText(text, 300)}`);
  }
  if (!text) throw new ResearchMcpError(`research MCP ${name} returned no content`);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ResearchMcpError(`research MCP ${name} returned non-JSON content`);
  }
}

/**
 * Map CyReSearch records onto Kiln's SearchResult shape.
 *
 * The landing page is preferred over a PDF so `fetch_clean_docs` can extract
 * readable text; a DOI resolves to the publisher's page when no URL is given,
 * and the full-text link is the last resort. A record without a title or any
 * usable URL is dropped rather than cited as an empty source. Exported so the
 * mapping can be tested without a live MCP endpoint.
 */
function toResearchResult(article: PaperRecord): SearchResult | null {
  const title = sanitizeText(decodeEntities(String(article.title || '')), 200);
  const url = String(
    article.url ||
      (article.doi ? `https://doi.org/${article.doi.replace(/^https?:\/\/doi\.org\//, '')}` : '') ||
      article.fullTextUrl ||
      '',
  );
  if (!title || !url) return null;
  const byline = [article.authors?.[0]?.name, article.year, article.source]
    .filter(Boolean)
    .join(' · ');
  const snippet = sanitizeText(
    decodeEntities([byline, article.abstract].filter(Boolean).join(' — ')),
    700,
  );
  return { title, url, snippet };
}

export function mapResearchRecords(articles: unknown, limit = 5): SearchResult[] {
  const pageSize = Math.max(1, Math.min(10, Math.trunc(Number(limit) || 5)));
  const records = Array.isArray(articles) ? (articles as PaperRecord[]) : [];
  const results: SearchResult[] = [];
  for (const article of records) {
    const result = toResearchResult(article);
    if (!result) continue;
    results.push(result);
    if (results.length >= pageSize) break;
  }
  return results;
}

/** The same mapping, but each result keeps the record the MCP tools accept. */
export function mapResearchHits(articles: unknown, limit = 5): PaperHit[] {
  const pageSize = Math.max(1, Math.min(10, Math.trunc(Number(limit) || 5)));
  const records = Array.isArray(articles) ? (articles as PaperRecord[]) : [];
  const hits: PaperHit[] = [];
  for (const record of records) {
    const result = toResearchResult(record);
    if (!result) continue;
    hits.push({ result, record });
    if (hits.length >= pageSize) break;
  }
  return hits;
}

function httpUrl(value: unknown): string | null {
  try {
    const url = new URL(String(value || ''));
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
}

/**
 * Reduce a `get_article_access` payload to the one link worth following. An
 * HTML full text is preferred because the doc fetcher cannot parse a PDF; the
 * PDF is kept separately so it can still be offered as a citation.
 */
export function mapArticleAccess(payload: unknown): ArticleAccess {
  const wrapped = payload && typeof payload === 'object' ? (payload as { article?: unknown }) : null;
  const article = (wrapped?.article ?? payload) as Record<string, unknown> | null;
  if (!article || typeof article !== 'object') {
    return { readableUrl: null, pdfUrl: null, openAccess: false, optionCount: 0 };
  }
  const sources = Array.isArray(article.fullTextSources)
    ? (article.fullTextSources as AccessLink[])
    : [];
  const options = Array.isArray(article.accessOptions)
    ? (article.accessOptions as AccessLink[])
    : [];
  const html = httpUrl(sources.find((entry) => entry.kind === 'html')?.url);
  const pdf = httpUrl(sources.find((entry) => entry.kind === 'pdf')?.url) || httpUrl(article.pdfUrl);
  const openAccess = String(article.oaStatus || '').toLowerCase() === 'open';
  const openLanding = openAccess ? httpUrl(article.fullTextUrl) : null;
  return {
    readableUrl: html || openLanding || pdf,
    pdfUrl: pdf,
    openAccess,
    optionCount: options.length,
  };
}

/** Reduce a `format_citation` payload to the reference string. */
export function mapCitation(payload: unknown): string | null {
  const citation = (payload as { citation?: unknown } | null)?.citation;
  const text = sanitizeText(String(citation || ''), 600).trim();
  return text || null;
}

/** Search the federated indexes and keep each hit's raw record. */
export async function searchResearchHits(
  rawQuery: string,
  limit = 5,
): Promise<PaperHit[]> {
  const query = sanitizeText(String(rawQuery || ''), MAX_QUERY).trim();
  if (!query) throw new ResearchMcpError('query is empty');
  const pageSize = Math.max(1, Math.min(10, Math.trunc(Number(limit) || 5)));
  const data = (await callTool('search_research', { query, pageSize })) as {
    articles?: unknown;
  };
  return mapResearchHits(data?.articles, pageSize);
}

/** Search the federated indexes and map the records for the research path. */
export async function searchResearchPapers(
  rawQuery: string,
  limit = 5,
): Promise<SearchResult[]> {
  return (await searchResearchHits(rawQuery, limit)).map((hit) => hit.result);
}

/** Resolve the legal reading routes for one search record. */
export async function resolveArticleAccess(record: unknown): Promise<ArticleAccess> {
  const data = await callTool('get_article_access', { article: record });
  return mapArticleAccess(data);
}

/** Format one search record as a reference; APA is the app's default. */
export async function formatPaperCitation(
  record: unknown,
  style = 'apa',
): Promise<string | null> {
  const data = await callTool('format_citation', { article: record, style });
  return mapCitation(data);
}
