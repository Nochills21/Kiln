import assert from 'node:assert/strict';
import test from 'node:test';
import {
  geometryFindingsFromDefects,
  runVisionQA,
  runVisionQAForRoutes,
  visionDefectsToUIDefects,
} from '../dist/visionQA.js';

const config = {
  baseUrl: 'https://vision.test/v1',
  apiKey: 'test-key',
  model: 'vision-test',
  timeoutMs: 5_000,
};

function screenshot(viewport = 'desktop', route = '/') {
  return {
    viewport,
    route,
    label: `${viewport} / above the fold`,
    width: viewport === 'mobile' ? 390 : 1440,
    height: viewport === 'mobile' ? 844 : 900,
    buffer: Buffer.from('not-a-real-image'),
    mime: 'image/webp',
    fullPage: false,
  };
}

function modelResponse(body) {
  return async () =>
    new Response(
      JSON.stringify({
        choices: [{ message: { content: JSON.stringify(body) } }],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
}

test('geometry findings name the offending selector and category', () => {
  const findings = geometryFindingsFromDefects([
    {
      source: 'layout',
      severity: 'MAJOR',
      category: 'horizontal-overflow',
      selector: 'main > section:nth-of-type(2)',
      aria_context: 'section',
      evidence: 'document scrollWidth 520px exceeds viewport 390px',
      expected: 'content fits',
      suggested_fix: 'Add min-width: 0.',
    },
    {
      source: 'accessibility',
      severity: 'MINOR',
      category: 'accessibility',
      selector: 'button',
      aria_context: 'button',
      evidence: 'missing name',
      expected: 'name',
      suggested_fix: 'Add aria-label.',
    },
  ]);
  assert.equal(findings.length, 1);
  assert.match(findings[0], /horizontal-overflow at main > section:nth-of-type\(2\)/);
});

test('strict vision response becomes a report and UI defects', async () => {
  let request;
  const fetchImpl = async (url, init) => {
    request = { url, init };
    return modelResponse({
      visualScore: 64,
      defects: [
        {
          severity: 'major',
          viewport: 'mobile',
          area: 'Pricing Grid Card #2',
          issue: 'The price and CTA overlap at 390px.',
          suggestedFix: 'Use a single-column grid below 640px.',
        },
      ],
    })();
  };

  const report = await runVisionQA(
    {
      screenshots: [screenshot('desktop'), screenshot('mobile')],
      design: { palette: ['#111', '#fff'] },
      geometryFindings: [],
    },
    config,
    fetchImpl,
  );

  assert.equal(report.pass, false);
  assert.equal(report.visualScore, 64);
  assert.equal(report.defects.length, 1);
  assert.equal(report.defects[0].viewport, 'mobile');
  assert.match(request.url, /\/chat\/completions$/);
  const payload = JSON.parse(request.init.body);
  assert.equal(payload.messages[1].content.filter((part) => part.type === 'image_url').length, 2);

  const defects = visionDefectsToUIDefects(report, { route: '/', artifactId: 'shot:1' });
  assert.equal(defects.length, 1);
  assert.equal(defects[0].severity, 'MAJOR');
  assert.equal(defects[0].category, 'element-overlap');
  assert.equal(defects[0].artifact_id, 'shot:1');
});

test('multi-route vision QA reviews every route and keeps each defect on its route', async () => {
  const routes = ['/', '/pricing', '/docs', '/about', '/contact'];
  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    const parts = body.messages[1].content;
    const text = parts.find((part) => part.type === 'text')?.text || '';
    const route = /Route under review: ([^\n]+)/.exec(text)?.[1];
    calls.push({
      route,
      images: parts.filter((part) => part.type === 'image_url').length,
    });
    return modelResponse({
      visualScore: route === '/pricing' ? 55 : 92,
      defects:
        route === '/pricing'
          ? [
              {
                severity: 'major',
                viewport: 'mobile',
                area: 'Pricing CTA',
                issue: 'The primary CTA is clipped at the card edge.',
                suggestedFix: 'Let the CTA wrap inside the card at 390px.',
              },
            ]
          : [],
    })();
  };

  const report = await runVisionQAForRoutes(
    {
      routes: routes.map((route) => ({
        route,
        screenshots: [screenshot('desktop', route), screenshot('mobile', route)],
      })),
    },
    config,
    fetchImpl,
  );

  assert.equal(calls.length, routes.length, 'every route gets its own vision call');
  assert.deepEqual(
    calls.map((call) => call.route),
    routes,
  );
  assert.ok(calls.every((call) => call.images === 2), 'the per-route cap keeps both viewports');
  assert.equal(report.pass, false);
  assert.equal(report.visualScore, 55, 'the weakest route decides the aggregate score');
  assert.equal(report.defects.length, 1);
  assert.equal(report.defects[0].route, '/pricing');

  const defects = visionDefectsToUIDefects(report, { route: '/' });
  assert.equal(defects.length, 1);
  assert.equal(defects[0].route, '/pricing', 'the defect is not reassigned to routes[0]');
});

test('a passing vision response requires the score threshold and no blocking defect', async () => {
  const report = await runVisionQA(
    { screenshots: [screenshot()], geometryFindings: [] },
    config,
    modelResponse({ visualScore: 88, defects: [] }),
  );
  assert.equal(report.pass, true);
  assert.equal(report.visualScore, 88);
});

test('without a model even a clean page cannot claim a visual pass', async () => {
  const report = await runVisionQA(
    { screenshots: [screenshot()], geometryFindings: [] },
    null,
  );
  assert.equal(report.pass, false);
  assert.equal(report.visualScore, 0);
});

test('without a model the report stays deterministic and never passes a geometry failure', async () => {
  const report = await runVisionQA(
    {
      screenshots: [screenshot()],
      geometryFindings: ['[MAJOR] horizontal-overflow at body: too wide'],
      geometryDefects: [
        {
          source: 'layout',
          severity: 'MAJOR',
          category: 'horizontal-overflow',
          selector: 'body',
          aria_context: 'body',
          evidence: 'too wide',
          expected: 'fits',
          suggested_fix: 'Constrain it.',
        },
      ],
    },
    null,
  );
  assert.equal(report.pass, false);
  assert.equal(report.visualScore, 0);
  assert.equal(report.defects.length, 1);
});

test('a malformed score is rejected rather than silently clamped', async () => {
  await assert.rejects(
    runVisionQA(
      { screenshots: [screenshot()] },
      config,
      modelResponse({ visualScore: 140, defects: [] }),
    ),
    /visualScore/,
  );
});
