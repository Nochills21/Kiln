#!/usr/bin/env node
/**
 * v0.0.3 builder debug task with the real local model.
 *
 * Takes the deliberately broken example in docs/evidence/v0.0.3/builder-debug/,
 * asks the loopback runtime to fix it, saves the raw reply, extracts a
 * candidate HTML file and runs the fixture's node --test checks against it.
 * Writes docs/evidence/v0.0.3/builder-debug-report.json and
 * docs/evidence/v0.0.3/builder-debug-after.txt. The original broken fixture
 * stays unchanged; the candidate lives in docs/evidence/v0.0.3/builder-debug-fix/.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EVIDENCE = path.resolve(ROOT, 'docs/evidence/v0.0.3');
const FIXTURE = path.join(EVIDENCE, 'builder-debug');
const CANDIDATE = path.join(EVIDENCE, 'builder-debug-fix');
const RUNTIME = process.env.KILN_RUNTIME_BASE || 'http://127.0.0.1:18080/v1';
const MODEL = 'kiln-local';

const PROMPT = `The HTML file below has bugs. The Care navigation link does not go to the Care section, the "Mark as watered" button throws an error when clicked, and the closing tags may be wrong. Fix the file. Reply with the complete corrected HTML document only, starting with <!doctype html> and ending with </html>.

\`\`\`html
`;

function extractHtml(text) {
  const match = /<!doctype html[\s\S]*?<\/html>/i.exec(text);
  if (match) return match[0];
  const fromHtml = /<html[\s\S]*?<\/html>/i.exec(text);
  return fromHtml ? `<!doctype html>\n${fromHtml[0]}` : null;
}

async function main() {
  const original = await fsp.readFile(path.join(FIXTURE, 'index.html'), 'utf8');
  const started = Date.now();
  const response = await fetch(`${RUNTIME}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: MODEL,
      messages: [{ role: 'user', content: `${PROMPT}${original}\n\`\`\`` }],
      max_tokens: Number(process.env.KILN_DEBUG_MAX_TOKENS || 900),
      temperature: 0.2,
    }),
    signal: AbortSignal.timeout(20 * 60 * 1000),
  });
  const body = await response.text();
  if (!response.ok) throw new Error(`runtime HTTP ${response.status}: ${body.slice(0, 300)}`);
  const data = JSON.parse(body);
  const reply = String(data?.choices?.[0]?.message?.content || '');
  const elapsedMs = Date.now() - started;
  await fsp.writeFile(path.join(EVIDENCE, 'builder-debug-model-reply.txt'), reply, 'utf8');

  const candidateHtml = extractHtml(reply);
  const report = {
    schema: 'kiln.v0.0.3-builder-debug.v1',
    startedAt: new Date(started).toISOString(),
    model: data?.model || MODEL,
    elapsedMs,
    usage: data?.usage || null,
    replyChars: reply.length,
    replyExcerpt: reply.slice(0, 800),
    candidateExtracted: Boolean(candidateHtml),
    candidateChanged: Boolean(candidateHtml && candidateHtml.trim() !== original.trim()),
    candidateWriteError: null,
    tests: null,
  };

  if (candidateHtml) {
    await fsp.mkdir(CANDIDATE, { recursive: true });
    await fsp.writeFile(path.join(CANDIDATE, 'index.html'), candidateHtml, 'utf8');
    await fsp.copyFile(path.join(FIXTURE, 'site.test.mjs'), path.join(CANDIDATE, 'site.test.mjs'));
    await fsp.copyFile(path.join(FIXTURE, 'package.json'), path.join(CANDIDATE, 'package.json'));
  } else {
    report.candidateWriteError = 'no complete HTML document found in the model reply';
  }

  let testOutput = '';
  let testExit = null;
  if (candidateHtml) {
    try {
      testOutput = execFileSync(process.execPath, ['--test', 'site.test.mjs'], { cwd: CANDIDATE, encoding: 'utf8', timeout: 60000 });
      testExit = 0;
    } catch (error) {
      testExit = typeof error.status === 'number' ? error.status : 1;
      testOutput = `${error.stdout || ''}${error.stderr || ''}`;
    }
  }
  const passMatch = /pass (\d+)/.exec(testOutput);
  const failMatch = /fail (\d+)/.exec(testOutput);
  report.tests = {
    exitCode: testExit,
    pass: passMatch ? Number(passMatch[1]) : null,
    fail: failMatch ? Number(failMatch[1]) : null,
    output: testOutput.slice(0, 4000),
  };
  report.finishedAt = new Date().toISOString();
  await fsp.writeFile(path.join(EVIDENCE, 'builder-debug-after.txt'), testOutput || '(candidate HTML was not produced; no tests ran)\n', 'utf8');
  await fsp.writeFile(path.join(EVIDENCE, 'builder-debug-report.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(`builder debug: extracted=${report.candidateExtracted} changed=${report.candidateChanged} exit=${testExit} pass=${report.tests.pass} fail=${report.tests.fail} in ${elapsedMs} ms`);
  process.exit(testExit === 0 ? 0 : 1);
}

main().catch((error) => { console.error(error); process.exit(1); });
