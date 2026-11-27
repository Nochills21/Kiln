import test from 'node:test';
import assert from 'node:assert/strict';

import {
  mapArticleAccess,
  mapCitation,
  mapResearchHits,
  mapResearchRecords,
} from '../dist/mcpResearch.js';

// The mapping is what turns a federation record into something the research
// answer can cite, so it is tested without a live MCP endpoint.

test('a landing URL wins over the DOI and the full-text link', () => {
  const [result] = mapResearchRecords(
    [
      {
        title: 'Lazy loading and LCP',
        url: 'https://example.org/article',
        doi: '10.1000/lcp',
        fullTextUrl: 'https://example.org/article.pdf',
        abstract: 'A field study.',
      },
    ],
    5,
  );

  assert.equal(result.url, 'https://example.org/article');
});

test('a DOI becomes a doi.org URL when no landing page is present', () => {
  const [result] = mapResearchRecords(
    [{ title: 'DOI only', doi: '10.1000/xyz' }],
    5,
  );

  assert.equal(result.url, 'https://doi.org/10.1000/xyz');
});

test('a DOI that is already a URL is not wrapped twice', () => {
  const [result] = mapResearchRecords(
    [{ title: 'URL DOI', doi: 'https://doi.org/10.1000/xyz' }],
    5,
  );

  assert.equal(result.url, 'https://doi.org/10.1000/xyz');
});

test('the full-text link is the last resort', () => {
  const [result] = mapResearchRecords(
    [{ title: 'PDF only', fullTextUrl: 'https://example.org/paper.pdf' }],
    5,
  );

  assert.equal(result.url, 'https://example.org/paper.pdf');
});

test('a record with no title is dropped, and an untitled record does not use a result slot', () => {
  const results = mapResearchRecords(
    [
      { url: 'https://example.org/untitled', abstract: 'No title at all.' },
      { title: 'Kept', url: 'https://example.org/kept' },
    ],
    1,
  );

  assert.equal(results.length, 1);
  assert.equal(results[0].title, 'Kept');
  assert.equal(results[0].url, 'https://example.org/kept');
});

test('a record with no usable URL is dropped', () => {
  const results = mapResearchRecords(
    [{ title: 'No link', abstract: 'Only an abstract.' }],
    5,
  );

  assert.deepEqual(results, []);
});

test('HTML entities are decoded in the title and the byline', () => {
  const [result] = mapResearchRecords(
    [
      {
        title: 'Speed &amp; stability',
        url: 'https://example.org/1',
        abstract: 'Fast &mdash; very fast &amp; safe &#39;yes&#39; &nbsp;done.',
        authors: [{ name: 'Doe, Jane' }],
        year: 2024,
        source: 'zenodo',
      },
    ],
    5,
  );

  assert.equal(result.title, 'Speed & stability');
  assert.equal(result.snippet, "Doe, Jane · 2024 · zenodo — Fast — very fast & safe 'yes' done.");
});

test('a paper hit keeps the raw record the other MCP tools need', () => {
  const record = { title: 'Paper', url: 'https://example.org/paper', abstract: 'x' };
  const [hit] = mapResearchHits([record], 5);

  assert.equal(hit.result.url, 'https://example.org/paper');
  assert.equal(hit.record, record);
});

test('access prefers an HTML full text over the PDF', () => {
  const access = mapArticleAccess({
    article: {
      oaStatus: 'open',
      fullTextUrl: 'https://example.org/article',
      pdfUrl: 'https://example.org/article.pdf',
      fullTextSources: [
        { label: 'Full text', url: 'https://example.org/article', kind: 'html' },
        { label: 'PDF', url: 'https://example.org/article.pdf', kind: 'pdf' },
      ],
      accessOptions: [
        { kind: 'oa', url: 'https://example.org/article' },
        { kind: 'institutional' },
      ],
    },
  });

  assert.equal(access.readableUrl, 'https://example.org/article');
  assert.equal(access.pdfUrl, 'https://example.org/article.pdf');
  assert.equal(access.openAccess, true);
  assert.equal(access.optionCount, 2);
});

test('access falls back to the PDF when no HTML copy is listed', () => {
  const access = mapArticleAccess({
    article: {
      oaStatus: 'open',
      fullTextSources: [{ kind: 'pdf', url: 'https://example.org/paper.pdf' }],
    },
  });

  assert.equal(access.readableUrl, 'https://example.org/paper.pdf');
});

test('a closed record resolves to no readable copy', () => {
  const access = mapArticleAccess({
    article: {
      oaStatus: 'closed',
      accessOptions: [{ kind: 'institutional', url: 'https://doi.org/10.1000/closed' }],
    },
  });

  assert.equal(access.readableUrl, null);
  assert.equal(access.pdfUrl, null);
  assert.equal(access.openAccess, false);
  assert.equal(access.optionCount, 1);
});

test('malformed access payloads are harmless', () => {
  assert.deepEqual(mapArticleAccess(null), {
    readableUrl: null,
    pdfUrl: null,
    openAccess: false,
    optionCount: 0,
  });
});

test('a formatted citation becomes a trimmed reference', () => {
  assert.equal(
    mapCitation({ style: 'apa', citation: '  Doe, J. (2024). A paper. Journal.  ' }),
    'Doe, J. (2024). A paper. Journal.',
  );
  assert.equal(mapCitation({}), null);
  assert.equal(mapCitation(null), null);
});

test('the limit is applied and non-array input yields nothing', () => {
  const records = [
    { title: 'One', url: 'https://example.org/1' },
    { title: 'Two', url: 'https://example.org/2' },
    { title: 'Three', url: 'https://example.org/3' },
  ];

  assert.equal(mapResearchRecords(records, 2).length, 2);
  assert.deepEqual(mapResearchRecords(null, 5), []);
  assert.deepEqual(mapResearchRecords(undefined, 5), []);
});
