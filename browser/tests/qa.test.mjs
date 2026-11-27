import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { QASession, runQAVerification } from '../dist/qaRunner.js';

function listen(handler) {
  const server = http.createServer(handler);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve({ server, origin: `http://127.0.0.1:${address.port}` });
    });
  });
}

const leakServer = await listen((request, response) => {
  if (request.url === '/leak') leakServerHits += 1;
  response.writeHead(200, { 'content-type': 'text/plain' });
  response.end('leak');
});

let leakServerHits = 0;

const fixtureServer = await listen((request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1');
  if (url.pathname === '/favicon.ico') {
    response.writeHead(204);
    response.end();
    return;
  }
  if (url.pathname === '/broken') {
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end(
      '<!doctype html><html><head><title>Broken</title></head><body><div id="root"></div><script>throw new Error("boom from fixture")</script></body></html>',
    );
    return;
  }
  if (url.pathname === '/external') {
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end(`<!doctype html><html><head><title>External</title></head><body>
      <div id="root"><h1>External request</h1></div>
      <script>fetch('${leakServer.origin}/leak').catch(() => {})</script></body></html>`);
    return;
  }
  if (url.pathname === '/form') {
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end(`<!doctype html><html><head><title>Form</title></head><body>
      <main><h1>Profile</h1>
      <label>Email <input id="email" placeholder="Email" /></label>
      <button onclick="document.getElementById('out').textContent = 'Saved ' + document.getElementById('email').value">Save</button>
      <p id="out"></p></main></body></html>`);
    return;
  }
  response.writeHead(200, { 'content-type': 'text/html' });
  response.end(`<!doctype html><html><head><title>Healthy</title></head><body>
    <div id="root"><h1>Kiln QA</h1>
    <label>Email <input placeholder="Email" /></label>
    <button>Submit Order</button>
    </div></body></html>`);
});

after(async () => {
  await new Promise((resolve) => fixtureServer.server.close(resolve));
  await new Promise((resolve) => leakServer.server.close(resolve));
});

test('QA verifies a healthy page, captures the a11y tree, and blocks external requests', { timeout: 120_000 }, async () => {
  const report = await runQAVerification({ previewUrl: `${fixtureServer.origin}/` });
  assert.equal(report.ok, true, JSON.stringify(report.diagnostics));
  assert.equal(report.blank, false);
  assert.match(report.snapshot.text, /\[ref=e\d+\] button "Submit Order"/);
  assert.match(report.snapshot.text, /\[ref=e\d+\] textbox "Email"/);
  assert.ok(report.snapshot.nodes.length >= 2);
  assert.equal(leakServerHits, 0, 'the QA browser must not reach a different origin');
  assert.equal(report.networkErrors.length, 0);
});

test('QA blocks an external request and reports it as a security diagnostic', { timeout: 120_000 }, async () => {
  const report = await runQAVerification({ previewUrl: `${fixtureServer.origin}/external` });
  assert.equal(report.ok, false);
  assert.equal(leakServerHits, 0, 'the QA browser must not reach a different origin');
  assert.ok(
    report.diagnostics.some((diagnostic) => diagnostic.code === 'EXTERNAL_REQUEST_BLOCKED'),
    JSON.stringify(report.diagnostics),
  );
});

test('QA detects a runtime exception and a blank screen', { timeout: 120_000 }, async () => {
  const report = await runQAVerification({ previewUrl: `${fixtureServer.origin}/broken` });
  assert.equal(report.ok, false);
  assert.equal(report.blank, true);
  const codes = report.diagnostics.map((diagnostic) => diagnostic.code);
  assert.ok(codes.includes('RUNTIME_EXCEPTION'), JSON.stringify(codes));
  assert.ok(codes.includes('BLANK_SCREEN'), JSON.stringify(codes));
});

test('QA tool session fills, clicks, and asserts against stable refs', { timeout: 120_000 }, async () => {
  const session = new QASession(`${fixtureServer.origin}/`);
  try {
    const opened = await session.openRoute('/form');
    assert.equal(opened.ok, true, JSON.stringify(opened.diagnostics));
    const input = opened.snapshot.nodes.find((node) => node.role === 'textbox' && node.name === 'Email');
    const button = opened.snapshot.nodes.find((node) => node.role === 'button' && node.name === 'Save');
    assert.ok(input && button, opened.snapshot.text);

    const filled = await session.fill(input.ref, 'ana@example.com');
    assert.equal(filled.ok, true, JSON.stringify(filled.diagnostics));
    const clicked = await session.click(button.ref);
    assert.equal(clicked.ok, true, JSON.stringify(clicked.diagnostics));
    const asserted = await session.assertText('Saved ana@example.com');
    assert.equal(asserted.ok, true, JSON.stringify(asserted.diagnostics));

    const missing = await session.assertText('This text is not on the page');
    assert.equal(missing.ok, false);
    assert.ok(missing.diagnostics.some((diagnostic) => diagnostic.code === 'ASSERTION_FAILED'));
  } finally {
    await session.close();
  }
});
