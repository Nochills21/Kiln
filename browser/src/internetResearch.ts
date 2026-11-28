import { chromium, type Browser, type BrowserContext } from 'playwright';
import {
  assertPublicHttpUrl,
  extractCleanDocs,
  isPrivateHostname,
  safeFetch,
  sanitizeText,
  wrapUntrusted,
} from './sanitize.js';
import { searchResearchPapers } from './mcpResearch.js';
import { serializeAccessibilityTree } from './qaRunner.js';
import type { CleanDoc, SearchResult } from './types.js';

/**
 * Layer 3: read-only internet research.
 *
 * Search/fetch never share a browser with QA. The interactive research browser
 * is a separate Chromium process with a fresh context, no cookies, no storage
 * state, no downloads and a public-http(s)-only request guard. All returned
 * prose is sanitized and explicitly wrapped as untrusted data before it can be
 * placed in a model prompt.
 */

export class ResearchUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ResearchUnavailableError';
  }
}

const MAX_RESULTS = 5;
const SEARCH_TIMEOUT_MS = 15_000;

type SearchProvider = 'tavily' | 'brave' | 'searxng' | 'duckduckgo' | 'research-mcp';

function provider(): SearchProvider | null {
  if (process.env.TAVILY_API_KEY) return 'tavily';
  if (process.env.BRAVE_SEARCH_API_KEY) return 'brave';
  if (process.env.KILN_SEARXNG_URL) return 'searxng';
  if (process.env.KILN_DDG_SEARCH) return 'duckduckgo';
  // Scholarly literature answers evidence questions, not documentation ones,
  // so it is chosen only when nothing more general is configured.
  if (process.env.KILN_RESEARCH_MCP_URL) return 'research-mcp';
  return null;
}

function cleanDomain(value: string | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(trimmed)) return null;
  return trimmed;
}

function cleanQuery(value: string): string {
  const query = sanitizeText(value, 500);
  if (!query) throw new Error('query is empty');
  return query;
}

const SEARCH_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

async function htmlFetch(url: string): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SEARCH_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      headers: { 'user-agent': SEARCH_USER_AGENT, accept: 'text/html,application/xhtml+xml' },
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new ResearchUnavailableError(`search provider returned ${response.status}`);
    }
    // DuckDuckGo answers a Node/undici client with a 202 challenge page instead
    // of results (curl from the same machine is served normally). It is a 2xx,
    // so without this the scrape looks like a search that found nothing.
    if (response.status === 202) {
      throw new ResearchUnavailableError(
        'search provider answered with a 202 anti-bot challenge; set TAVILY_API_KEY, BRAVE_SEARCH_API_KEY or KILN_SEARXNG_URL for research that does not depend on a scrape',
      );
    }
    return await response.text();
  } finally {
    clearTimeout(timer);
  }
}

async function jsonFetch(url: string, init: RequestInit = {}): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SEARCH_TIMEOUT_MS);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    if (!response.ok) {
      throw new ResearchUnavailableError(`search provider returned ${response.status}`);
    }
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

async function searchTavily(query: string, domain: string | null, limit: number): Promise<SearchResult[]> {
  const key = process.env.TAVILY_API_KEY;
  if (!key) return [];
  const payload: Record<string, unknown> = {
    api_key: key,
    query,
    max_results: limit,
    search_depth: 'basic',
    include_answer: false,
    include_raw_content: false,
  };
  if (domain) payload.include_domains = [domain];
  const data = (await jsonFetch('https://api.tavily.com/search', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  })) as { results?: { title?: string; url?: string; content?: string }[] };
  return (data.results || []).map((result) => ({
    title: sanitizeText(result.title || '', 200),
    url: result.url || '',
    snippet: sanitizeText(result.content || '', 700),
  }));
}

async function searchBrave(query: string, domain: string | null, limit: number): Promise<SearchResult[]> {
  const key = process.env.BRAVE_SEARCH_API_KEY;
  if (!key) return [];
  const q = domain ? `${query} site:${domain}` : query;
  const url = new URL('https://api.search.brave.com/res/v1/web/search');
  url.searchParams.set('q', q);
  url.searchParams.set('count', String(limit));
  const data = (await jsonFetch(url.toString(), {
    headers: { accept: 'application/json', 'x-subscription-token': key },
  })) as { web?: { results?: { title?: string; url?: string; description?: string }[] } };
  return (data.web?.results || []).map((result) => ({
    title: sanitizeText(result.title || '', 200),
    url: result.url || '',
    snippet: sanitizeText(result.description || '', 700),
  }));
}

async function searchSearxng(query: string, domain: string | null, limit: number): Promise<SearchResult[]> {
  const base = process.env.KILN_SEARXNG_URL;
  if (!base) return [];
  const url = new URL('/search', base);
  url.searchParams.set('q', domain ? `${query} site:${domain}` : query);
  url.searchParams.set('format', 'json');
  url.searchParams.set('language', 'en');
  const data = (await jsonFetch(url.toString())) as {
    results?: { title?: string; url?: string; content?: string }[];
  };
  return (data.results || []).slice(0, limit).map((result) => ({
    title: sanitizeText(result.title || '', 200),
    url: result.url || '',
    snippet: sanitizeText(result.content || '', 700),
  }));
}

const HTML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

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

function textOf(html: string): string {
  return decodeEntities(html.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

/** DuckDuckGo wraps every result in //duckduckgo.com/l/?uddg=<encoded target>. */
function unwrapDuckDuckGoUrl(href: string): string {
  try {
    const parsed = new URL(decodeEntities(href.trim()), 'https://duckduckgo.com');
    const target = parsed.searchParams.get('uddg');
    return target || parsed.toString();
  } catch {
    return '';
  }
}

/**
 * Keyless fallback: DuckDuckGo's HTML endpoint. It needs no key, so nothing
 * secret can leak into the Worker, but it is a scrape rather than a contract.
 * Tavily, Brave and a self-hosted SearXNG are preferred whenever configured.
 */
async function searchDuckDuckGo(
  query: string,
  domain: string | null,
  limit: number,
): Promise<SearchResult[]> {
  const url = new URL('https://html.duckduckgo.com/html/');
  url.searchParams.set('q', domain ? `${query} site:${domain}` : query);
  url.searchParams.set('kl', 'us-en');
  const html = await htmlFetch(url.toString());

  const results: SearchResult[] = [];
  const link = /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null = link.exec(html);
  while (match && results.length < limit) {
    const target = unwrapDuckDuckGoUrl(match[1]);
    if (target) {
      const tail = html.slice(match.index + match[0].length, match.index + match[0].length + 2_000);
      const snippet = tail.match(/class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div)>/i);
      results.push({
        title: textOf(match[2]).slice(0, 200),
        url: target,
        snippet: snippet ? textOf(snippet[1]).slice(0, 700) : '',
      });
    }
    match = link.exec(html);
  }
  if (!results.length) {
    // A page that parses to nothing is a scrape failure (changed markup or a
    // challenge), not a question the web has no answer to.
    throw new ResearchUnavailableError(
      'DuckDuckGo returned no parseable results; its HTML may have changed or the request was challenged',
    );
  }
  return results;
}

/**
 * CyReSearch through MCP. It has no site: filter, so a domain-scoped search
 * returns nothing rather than silently ignoring the scope.
 */
async function searchResearchMcp(
  query: string,
  domain: string | null,
  limit: number,
): Promise<SearchResult[]> {
  if (domain) return [];
  try {
    return await searchResearchPapers(query, limit);
  } catch (error) {
    throw new ResearchUnavailableError(error instanceof Error ? error.message : String(error));
  }
}

/** web_search: top 5 clean results from Tavily, Brave, a self-hosted SearXNG, DuckDuckGo or CyReSearch. */
export async function webSearch(
  rawQuery: string,
  { domainFilter, limit = MAX_RESULTS }: { domainFilter?: string; limit?: number } = {},
): Promise<SearchResult[]> {
  const query = cleanQuery(rawQuery);
  const chosen = provider();
  if (!chosen) {
    throw new ResearchUnavailableError(
      'No search provider configured. Set TAVILY_API_KEY, BRAVE_SEARCH_API_KEY, KILN_SEARXNG_URL, KILN_DDG_SEARCH=1 or KILN_RESEARCH_MCP_URL.',
    );
  }
  const domain = cleanDomain(domainFilter);
  const capped = Math.max(1, Math.min(MAX_RESULTS, Math.trunc(limit)));
  const found =
    chosen === 'tavily'
      ? await searchTavily(query, domain, capped)
      : chosen === 'brave'
        ? await searchBrave(query, domain, capped)
        : chosen === 'searxng'
          ? await searchSearxng(query, domain, capped)
          : chosen === 'duckduckgo'
            ? await searchDuckDuckGo(query, domain, capped)
            : await searchResearchMcp(query, domain, capped);

  const seen = new Set<string>();
  return found
    .filter((result) => {
      try {
        const url = new URL(result.url);
        if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
        if (isPrivateHostname(url.hostname)) return false;
        if (seen.has(result.url)) return false;
        seen.add(result.url);
        return true;
      } catch {
        return false;
      }
    })
    .slice(0, capped);
}

/** fetch_clean_docs: fetch a public page, strip it, and return clean Markdown. */
export async function fetchCleanDocs(
  rawUrl: string,
  { maxTokens = 4_000 }: { maxTokens?: number } = {},
): Promise<CleanDoc> {
  const { url, response, bytes } = await safeFetch(rawUrl);
  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('text/html') && !contentType.includes('application/xhtml') && !contentType.includes('text/plain')) {
    throw new ResearchUnavailableError(`unsupported content type: ${contentType || 'unknown'}`);
  }
  const html = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  const extracted = extractCleanDocs(html, url, { maxTokens });
  return {
    url,
    title: extracted.title,
    markdown: extracted.markdown,
    truncated: extracted.truncated,
    bytes: bytes.byteLength,
  };
}

export interface ResearchStep {
  type: 'click' | 'fill' | 'wait' | 'assert_text';
  ref?: string;
  value?: string;
  text?: string;
  ms?: number;
}

export interface ResearchBrowseResult {
  ok: boolean;
  url: string;
  title: string;
  snapshot: string;
  steps: number;
  error?: string;
}

/**
 * Deep interactive browser for Nemotron Ultra. This is a separate Chromium
 * process from the QA browser. It has no storage state, blocks downloads and
 * non-public request targets, and returns text only.
 */
async function lockResearchContext(context: BrowserContext): Promise<void> {
  await context.route('**/*', async (route) => {
    const target = route.request().url();
    if (target.startsWith('data:') || target.startsWith('blob:')) {
      await route.continue();
      return;
    }
    try {
      const parsed = new URL(target);
      if (
        (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
        !isPrivateHostname(parsed.hostname)
      ) {
        await route.continue();
        return;
      }
    } catch {
      // fall through to block
    }
    await route.abort('blockedbyclient');
  });
}

export class ResearchBrowser {
  private browser: Browser | null = null;

  async start(): Promise<void> {
    if (this.browser) return;
    this.browser = await chromium.launch({
      channel: process.env.KILN_BROWSER_CHANNEL || 'chrome',
      headless: true,
      args: ['--disable-dev-shm-usage', '--no-first-run', '--disable-background-networking'],
    });
  }

  async browse(
    rawUrl: string,
    steps: ResearchStep[] = [],
    { timeoutMs = 20_000 } = {},
  ): Promise<ResearchBrowseResult> {
    const initial = await assertPublicHttpUrl(rawUrl);
    if (steps.length > 8) throw new Error('at most 8 interactive steps are allowed');
    await this.start();
    if (!this.browser) throw new Error('research browser did not start');
    // A fresh context per lookup: no cookies or localStorage leak between sites.
    const context = await this.browser.newContext({
      serviceWorkers: 'block',
      acceptDownloads: false,
      viewport: { width: 1280, height: 900 },
    });
    await lockResearchContext(context);
    const page = await context.newPage();
    try {
      await page.goto(initial.toString(), { waitUntil: 'networkidle', timeout: timeoutMs });
      for (const step of steps) {
        if (step.type === 'click') {
          if (!step.ref || !/^e\d+$/.test(step.ref)) throw new Error('invalid click ref');
          await page.locator(`[data-kiln-ref="${step.ref}"]`).first().click({ timeout: 5_000 });
          await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
        } else if (step.type === 'fill') {
          if (!step.ref || !/^e\d+$/.test(step.ref)) throw new Error('invalid fill ref');
          await page.locator(`[data-kiln-ref="${step.ref}"]`).first().fill(String(step.value || ''), {
            timeout: 5_000,
          });
        } else if (step.type === 'wait') {
          await page.waitForTimeout(Math.min(3_000, Math.max(0, Number(step.ms) || 500)));
        } else if (step.type === 'assert_text') {
          const body = await page.locator('body').innerText();
          if (!body.toLowerCase().includes(String(step.text || '').toLowerCase())) {
            throw new Error(`assert_text failed: ${step.text || ''}`);
          }
        } else {
          throw new Error(`unknown research step: ${String((step as { type?: string }).type)}`);
        }
      }
      const snapshot = await serializeAccessibilityTree(page, { maxNodes: 180, maxChars: 9_000 });
      return {
        ok: true,
        url: page.url(),
        title: sanitizeText(await page.title(), 300),
        snapshot: wrapUntrusted(snapshot.text, page.url()),
        steps: steps.length,
      };
    } catch (error) {
      return {
        ok: false,
        url: page.url(),
        title: '',
        snapshot: '',
        steps: steps.length,
        error: error instanceof Error ? error.message : String(error),
      };
    } finally {
      await page.close().catch(() => {});
      await context.close().catch(() => {});
    }
  }

  async close(): Promise<void> {
    await this.browser?.close().catch(() => {});
    this.browser = null;
  }
}

export const RESEARCH_TOOL_DEFINITIONS = [
  {
    type: 'function' as const,
    function: {
      name: 'web_search',
      description: 'Search the public web for current documentation, changelogs or API references.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search query' },
          domain_filter: { type: 'string', description: 'Optional domain, e.g. docs.stripe.com' },
        },
        required: ['query'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'fetch_clean_docs',
      description:
        'Fetch a public documentation page and return sanitized Markdown. Use after web_search; never fetch private or local URLs.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'Public http(s) documentation URL' },
        },
        required: ['url'],
        additionalProperties: false,
      },
    },
  },
] as const;

/** Wrap search snippets and docs as untrusted before adding them to any prompt. */
export function researchContext(results: SearchResult[], docs: CleanDoc[] = []): string {
  const searchBlock = results
    .map((result, index) => `${index + 1}. ${result.title}\n${result.url}\n${result.snippet}`)
    .join('\n\n');
  const docsBlock = docs
    .map((doc) => wrapUntrusted(doc.markdown, doc.url))
    .join('\n\n');
  return wrapUntrusted([searchBlock, docsBlock].filter(Boolean).join('\n\n'), 'web research');
}
