import test from 'node:test';
import assert from 'node:assert/strict';

import worker, { envWithModel } from './test-worker.mjs';
import { AUTH_ENV, sessionCookie, withSession } from './test-auth.mjs';
import {
  ResearchError,
  answerResearch,
  composeAnswer,
  extractReadableText,
  isLiteratureQuery,
  looksPublicHttpUrl,
  renumberAnswer,
  researchConfigured,
} from '../worker/research.js';

const originalFetch = globalThis.fetch;

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function htmlResponse(html) {
  return new Response(html, { status: 200, headers: { 'content-type': 'text/html' } });
}

/** A fetch that answers by host, and records what it was asked for. */
function routedFetch(routes) {
  const seen = [];
  const impl = async (url, init = {}) => {
    const href = String(url);
    seen.push({ url: href, init });
    for (const [pattern, handler] of routes) {
      if (href.includes(pattern)) return handler(href, init);
    }
    throw new Error(`unexpected fetch ${href}`);
  };
  return { impl, seen };
}

const BRAVE_RESULTS = {
  web: {
    results: [
      {
        title: 'Heat pump basics',
        url: 'https://docs.example.test/heat-pumps',
        description: 'A heat pump moves heat rather than generating it.',
      },
      {
        title: 'Local admin panel',
        url: 'http://127.0.0.1/admin',
        description: 'must be dropped',
      },
      {
        title: 'Installation guide',
        url: 'https://guide.example.test/install',
        description: 'Sizing and placement of an outdoor unit.',
      },
    ],
  },
};

const PAGE_ONE = `<!doctype html><html><head><title>Heat pump basics</title>
<script>console.log('tracking')</script><style>.x{color:red}</style></head>
<body><nav>Home | Products | Sign in</nav>
<main><h1>Heat pump basics</h1>
<p>A heat pump moves heat from one place to another instead of generating heat by burning fuel.</p>
<p>Because it moves existing heat, a heat pump can deliver more energy than it consumes as electricity.</p></main>
<footer>Cookie policy</footer></body></html>`;

const PAGE_TWO = `<!doctype html><html><head><title>Installation guide</title></head>
<body><article><p>Size a heat pump for the coldest design temperature, not the average winter temperature.</p>
<p>Keep clearance around the heat pump so defrost cycles can move air freely.</p></article></body></html>`;

function mcpReply(payload) {
  return jsonResponse({
    jsonrpc: '2.0',
    id: 1,
    result: { content: [{ type: 'text', text: JSON.stringify(payload) }] },
  });
}

const MCP_ARTICLES = {
  articles: [
    {
      id: 'zenodo:1',
      title: 'OPTIMIZING WEB PERFORMANCE WITH LAZY LOADING',
      url: 'https://zenodo.org/records/1',
      doi: '10.5281/zenodo.1',
      year: 2024,
      abstract:
        'This study measures Largest Contentful Paint after applying lazy loading to image-heavy pages and reports a 40% reduction in page load time.',
      authors: [{ name: 'Jain, Vivek' }],
    },
    {
      id: 'zenodo:2',
      title: 'A second study of image loading',
      url: 'https://zenodo.org/records/2',
      year: 2024,
      abstract:
        'Lazy loading images delayed the hero image and made Largest Contentful Paint worse on slow connections in this experiment.',
      authors: [{ name: 'Doe, Jane' }],
    },
  ],
};

test('page extraction keeps prose and drops scripts, styles and chrome', () => {
  const text = extractReadableText(PAGE_ONE);
  assert.match(text, /A heat pump moves heat/);
  assert.match(text, /deliver more energy/);
  assert.doesNotMatch(text, /console\.log/);
  assert.doesNotMatch(text, /color:red/);
  assert.doesNotMatch(text, /Cookie policy/);
  assert.doesNotMatch(text, /Products/);
});

test('only public http(s) pages may be read', () => {
  assert.equal(looksPublicHttpUrl('https://docs.example.test/a'), true);
  for (const blocked of [
    'http://127.0.0.1/admin',
    'http://localhost:8787/',
    'http://10.0.0.4/',
    'http://192.168.1.2/',
    'http://172.20.0.1/',
    'http://169.254.169.254/latest/meta-data',
    'file:///etc/passwd',
    'https://docs.example.test:8443/',
    'https://user:pass@docs.example.test/',
  ]) {
    assert.equal(looksPublicHttpUrl(blocked), false, blocked);
  }
});

test('the answer cites only sentences that mention the question', () => {
  const answer = composeAnswer('how does a heat pump move heat', [
    {
      index: 1,
      url: 'https://docs.example.test/heat-pumps',
      text: 'A heat pump moves heat from one place to another instead of generating heat.\nThe company was founded in 1998 by three engineers.',
    },
    { index: 2, url: 'https://guide.example.test/install', text: 'Nothing to do with the question at all and therefore skipped.' },
  ]);
  assert.match(answer, /heat pump moves heat/);
  assert.match(answer, /\[1\]/);
  assert.doesNotMatch(answer, /founded in 1998/);
  assert.doesNotMatch(answer, /\[2\]/);
});

test('the lead is the sentence that answers, not the abstract opening', () => {
  const answer = composeAnswer('how does a heat pump move heat', [
    {
      index: 1,
      url: 'https://journal.example.test/heat-pump-review',
      text: 'In recent years, heat pumps have attracted considerable attention as a low-carbon heating technology.\nThis paper presents a review of residential heat pump installations across Europe.\nThe company was founded in 1998 by three engineers.',
    },
    {
      index: 2,
      url: 'https://docs.example.test/heat-pumps',
      text: 'A heat pump moves heat from the outdoor air or ground into a building instead of generating heat by burning fuel.',
    },
  ]);

  assert.match(answer, /^A heat pump moves heat from the outdoor air/);
  assert.doesNotMatch(answer, /In recent years/);
  assert.doesNotMatch(answer, /This paper presents/);
  assert.doesNotMatch(answer, /founded in 1998/);
});

test('a claim repeated across sources is stated once', () => {
  const repeated = 'Lazy loading images delayed the hero image and made Largest Contentful Paint worse on slow connections.';
  const answer = composeAnswer('does lazy loading improve Largest Contentful Paint', [
    {
      index: 1,
      url: 'https://zenodo.example.test/records/1',
      text: `${repeated} The experiment covered twelve pages on a throttled connection.`,
    },
    {
      index: 2,
      url: 'https://zenodo.example.test/records/2',
      text: 'Lazy loading images delayed the hero image, making Largest Contentful Paint worse on slow connections. Deferring every image is not the same as deferring the ones below the fold.',
    },
  ]);

  assert.equal((answer.match(/Lazy loading images/g) || []).length, 1, 'the duplicate is dropped');
});

test('citation numbers follow the order the paragraph mentions them', () => {
  const sources = [
    {
      index: 1,
      url: 'https://journal.example.test/heat-pump-review',
      text: 'In recent years, heat pumps have attracted considerable attention as a low-carbon heating technology. This paper presents a review of residential heat pump installations.',
    },
    {
      index: 2,
      url: 'https://docs.example.test/heat-pumps',
      text: 'A heat pump moves heat from the outdoor air or ground into a building instead of generating heat by burning fuel.',
    },
  ];
  const composed = composeAnswer('how does a heat pump move heat', sources);
  const { answer, sources: cited } = renumberAnswer(composed, sources);

  assert.match(answer, /^A heat pump moves heat from the outdoor air/);
  assert.equal(cited[0].url, 'https://docs.example.test/heat-pumps', 'the lead source is number one');
  const numbers = [...answer.matchAll(/\[(\d+)\]/g)].map((match) => Number(match[1]));
  assert.deepEqual(numbers, [...numbers].sort((left, right) => left - right), 'numbered as first mentioned');
});

test('the answer is one short paragraph with a citation per sentence', () => {
  const answer = composeAnswer('what is a heat pump', [
    { index: 1, url: 'https://docs.example.test/a', text: 'A heat pump is a device that moves heat from a colder space into a warmer one. It uses a compressor and a refrigerant to do this work.' },
    { index: 2, url: 'https://docs.example.test/b', text: 'Unlike a furnace, a heat pump does not generate heat by burning fuel. Its efficiency is usually reported as a coefficient of performance.' },
    { index: 3, url: 'https://docs.example.test/c', text: 'A heat pump can also run in reverse to cool a building in summer.' },
  ]);

  assert.doesNotMatch(answer, /\n/, 'no hard-wrapped quotes');
  assert.match(answer, /\. \[\d+\]/);
  assert.ok(answer.endsWith(']'), 'the paragraph ends on a citation');
  const citations = answer.match(/\[\d+\]/g) || [];
  assert.ok(citations.length >= 2 && citations.length <= 3, `expected 2-3 sentences, got ${citations.length}`);
  assert.equal(
    (answer.match(/\. \[\d+\]/g) || []).length,
    citations.length,
    'every sentence carries its own citation',
  );
});

test('a deployment with no provider refuses instead of pretending', async () => {
  assert.equal(researchConfigured({}), false);
  await assert.rejects(
    () => answerResearch({ query: 'what is a heat pump', env: {} }),
    (error) => error instanceof ResearchError && error.code === 'research_unavailable' && error.status === 503,
  );
});

test('web research searches, reads the pages and cites what it read', async () => {
  const { impl, seen } = routedFetch([
    ['api.search.brave.com', () => jsonResponse(BRAVE_RESULTS)],
    ['docs.example.test', () => htmlResponse(PAGE_ONE)],
    ['guide.example.test', () => htmlResponse(PAGE_TWO)],
  ]);
  globalThis.fetch = impl;
  try {
    const result = await answerResearch({
      query: 'how does a heat pump move heat',
      env: { BRAVE_SEARCH_API_KEY: 'brave-test-key' },
    });

    assert.equal(result.provider, 'web');
    assert.equal(result.mode, 'extractive');
    assert.deepEqual(
      result.citations.map((citation) => citation.url),
      ['https://docs.example.test/heat-pumps', 'https://guide.example.test/install'],
      'the loopback result is dropped, not cited',
    );
    assert.match(result.answer, /moves heat/);
    assert.match(result.answer, /\[1\]/);

    const search = seen.find((entry) => entry.url.includes('api.search.brave.com'));
    assert.equal(search.init.headers['x-subscription-token'], 'brave-test-key');
    assert.match(search.url, /q=how\+does\+a\+heat\+pump\+move\+heat/);
    assert.equal(result.citations[0].title, 'Heat pump basics', 'the page title replaces the search title');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('literature questions use the research MCP and keep APA references', async () => {
  assert.equal(isLiteratureQuery('Is there evidence that lazy loading improves LCP?'), true);
  assert.equal(isLiteratureQuery('what is the capital of Iceland?'), false);

  const { impl } = routedFetch([
    [
      'cyresearch.example.test',
      (_url, init) => {
        const body = JSON.parse(init.body);
        if (body.method === 'tools/call' && body.params.name === 'search_research') {
          return mcpReply(MCP_ARTICLES);
        }
        if (body.method === 'tools/call' && body.params.name === 'format_citation') {
          return mcpReply({ citation: 'Jain, V. (2024). Optimizing web performance. Zenodo.' });
        }
        throw new Error(`unexpected MCP call ${body.method} ${body.params?.name || ''}`);
      },
    ],
  ]);
  globalThis.fetch = impl;
  try {
    const result = await answerResearch({
      query: 'Is there evidence that lazy loading improves Largest Contentful Paint?',
      env: { RESEARCH_MCP_URL: 'https://cyresearch.example.test/api/mcp' },
    });

    assert.equal(result.provider, 'literature');
    assert.equal(result.citations.length, 2);
    assert.match(result.answer, /40% reduction/);
    assert.match(result.answer, /\[1\]/);
    assert.match(result.answer, /\[2\]/, 'the second study is cited too');
    assert.equal(result.references.length, 2);
    assert.match(result.references[0], /^Jain, Vivek\. \(2024\)\. OPTIMIZING WEB PERFORMANCE/);
    assert.match(result.references[0], /https:\/\/doi\.org\/10\.5281\/zenodo\.1$/);
    assert.match(result.references[1], /Doe, Jane\. \(2024\)\./);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('a literature-only deployment says so for general questions', async () => {
  globalThis.fetch = async () => {
    throw new Error('no call should be made');
  };
  try {
    await assert.rejects(
      () =>
        answerResearch({
          query: 'what is the capital of Iceland',
          env: { RESEARCH_MCP_URL: 'https://cyresearch.example.test/api/mcp' },
        }),
      (error) => error instanceof ResearchError && error.code === 'research_no_web_index' && error.status === 422,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('status names which research is actually connected', async () => {
  const status = async (env) =>
    (await worker.fetch(new Request('https://kiln.test/api/status'), envWithModel(env))).json();

  const none = await status({});
  assert.equal(none.research, false);
  assert.equal(none.researchWeb, false);
  assert.equal(none.researchPapers, false);

  const web = await status({ BRAVE_SEARCH_API_KEY: 'test-key' });
  assert.equal(web.research, true);
  assert.equal(web.researchWeb, true);
  assert.equal(web.researchPapers, false);

  const papers = await status({ RESEARCH_MCP_URL: 'https://cyresearch.example.test/api/mcp' });
  assert.equal(papers.research, true);
  assert.equal(papers.researchWeb, false);
  assert.equal(papers.researchPapers, true);
});

test('an open-access paper is read from its verified full text, not its abstract', async () => {
  const { impl } = routedFetch([
    [
      'cyresearch.example.test',
      (_url, init) => {
        const body = JSON.parse(init.body);
        if (body.params?.name === 'search_research') return mcpReply(MCP_ARTICLES);
        if (body.params?.name === 'get_article_access') {
          return mcpReply({
            article: {
              oaStatus: 'open',
              fullTextUrl: 'https://papers.example.test/full',
              fullTextSources: [
                { kind: 'pdf', url: 'https://papers.example.test/full.pdf' },
                { kind: 'html', url: 'https://papers.example.test/full' },
              ],
            },
          });
        }
        return mcpReply({ citation: 'Jain, V. (2024). Optimizing web performance. Zenodo.' });
      },
    ],
    [
      'papers.example.test',
      () =>
        htmlResponse(`<html><head><title>Optimizing web performance</title></head><body><article>
          <p>Lazy loading images reduced Largest Contentful Paint by 40% in the benchmark, measured on a throttled mobile profile.</p>
          <p>The full text also reports that code splitting cut Time to Interactive by a third.</p>
        </article></body></html>`),
    ],
  ]);
  globalThis.fetch = impl;
  try {
    const result = await answerResearch({
      query: 'Is there evidence that lazy loading improves Largest Contentful Paint?',
      env: { RESEARCH_MCP_URL: 'https://cyresearch.example.test/api/mcp' },
    });
    assert.equal(result.provider, 'literature');
    assert.equal(result.citations[0].url, 'https://papers.example.test/full', 'the verified HTML copy is cited');
    assert.equal(result.citations[0].title, 'Optimizing web performance');
    assert.match(result.answer, /throttled mobile profile/, 'the answer comes from the page');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('the deployed route answers from the MCP when no private service exists', async () => {
  const { impl } = routedFetch([
    [
      'cyresearch.example.test',
      (_url, init) => {
        const body = JSON.parse(init.body);
        if (body.method === 'tools/call' && body.params.name === 'search_research') {
          return mcpReply(MCP_ARTICLES);
        }
        return mcpReply({ citation: 'Jain, V. (2024). Optimizing web performance. Zenodo.' });
      },
    ],
  ]);
  globalThis.fetch = impl;
  try {
    const request = withSession(
      new Request('https://kiln.test/api/research/answer', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query: 'Is there evidence lazy loading improves LCP?' }),
      }),
      sessionCookie(),
    );
    const response = await worker.fetch(request, {
      ...AUTH_ENV,
      RESEARCH_MCP_URL: 'https://cyresearch.example.test/api/mcp',
    });
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.mode, 'extractive');
    assert.equal(data.citations.length, 2);
    assert.match(data.answer, /Largest Contentful Paint/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('explicit research forwards only the question and never asks for a teacher', async () => {
  const { impl, seen } = routedFetch([
    [
      'sidecar.kiln.test',
      () =>
        new Response(
          JSON.stringify({ answer: 'Light answer [1].', citations: [{ url: 'https://docs.example.test/a' }] }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    ],
  ]);
  globalThis.fetch = impl;
  try {
    const request = withSession(
      new Request('https://kiln.test/api/research/answer', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        // A client asking for a deeper, model-written answer is ignored.
        body: JSON.stringify({
          query: 'How do service workers cache pages?',
          allowTeacher: true,
          maxResults: 50,
          maxDocs: 50,
        }),
      }),
      sessionCookie(),
    );
    const response = await worker.fetch(request, {
      ...AUTH_ENV,
      BROWSER_SERVICE_URL: 'https://sidecar.kiln.test',
    });
    assert.equal(response.status, 200);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].url, 'https://sidecar.kiln.test/api/research/answer');
    assert.deepEqual(JSON.parse(seen[0].init.body), {
      query: 'How do service workers cache pages?',
      allowTeacher: false,
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('the deep interactive research browser is never reachable through the Worker', async () => {
  const { impl, seen } = routedFetch([['sidecar.kiln.test', () => new Response('{}', { status: 200 })]]);
  globalThis.fetch = impl;
  try {
    const request = withSession(
      new Request('https://kiln.test/api/research/browse', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ url: 'https://docs.example.test/a', steps: 20 }),
      }),
      sessionCookie(),
    );
    const response = await worker.fetch(request, {
      ...envWithModel(),
      ...AUTH_ENV,
      BROWSER_SERVICE_URL: 'https://sidecar.kiln.test',
    });
    assert.ok(response.status >= 400, `expected a refusal, got ${response.status}`);
    assert.equal(
      seen.filter((call) => call.url.includes('sidecar.kiln.test')).length,
      0,
      'the browse request must not reach the private service',
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
