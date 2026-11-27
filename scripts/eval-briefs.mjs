/**
 * Scores eval/briefs.json — the unseen briefs written before the templates
 * were taught. In-domain briefs must produce a renderable page that carries the
 * name and sections asked for; out-of-domain briefs must be refused plainly.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import templatesPayload from '../model/templates.js';
import { createTemplates, requestedSections } from '../worker/templates.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const templates = createTemplates(templatesPayload);
const setPath = process.argv[2] || path.join('eval', 'briefs.json');
const { cases } = JSON.parse(fs.readFileSync(path.resolve(ROOT, setPath), 'utf8'));
console.log(`set: ${setPath}\n`);

// Two briefs name a section by what it does rather than its label: a product
// page sells ("Add to Cart") and a blog index lists ("Posts").
const ALIASES = {
  buy: ['cart', 'order', 'checkout'],
  article: ['post', 'posts', 'writing', 'entries'],
  hours: ['opening hours', 'opening'],
};

function sectionPresent(html, needle) {
  const text = html.toLowerCase();
  if (text.includes(needle.toLowerCase())) return true;
  return (ALIASES[needle.toLowerCase()] || []).some((alias) => text.includes(alias));
}

/** A page is only counted if it could actually be opened as it stands. */
function pageProblems(page, brief = '') {
  const html = page?.html || '';
  const problems = [];
  if (!/^<!doctype html>/i.test(html.trim())) problems.push('no doctype');
  if (!/<\/html>\s*$/i.test(html.trim())) problems.push('unfinished html');
  if (/<script/i.test(html)) problems.push('contains a script');
  if (/\{\{[a-z_]+\}\}/i.test(html)) problems.push('unfilled slot');
  // Outbound links are fine; anything the page has to *load* is not.
  if (/<link\b|src\s*=\s*["']https?:|@import\s+url\(\s*["']?https?:/i.test(html)) problems.push('external resource');
  if (!/@media/i.test(html)) problems.push('not responsive');
  // Copy that admits it is a stub. A form's placeholder= attribute is not copy.
  if (/Tell visitors about|added from your brief|Section content|\blorem ipsum\b|\bTODO\b/i.test(html)) {
    problems.push('placeholder text');
  }
  // Anything a brief does not supply: taught copy, stand-in names, stub text.
  if (
    /Your site|Your Company|Quality service you can trust|We deliver exceptional results|Let's talk/i.test(html)
  ) {
    problems.push('template filler or stand-in name');
  }

  // Any brief that names sections must produce exactly those sections, in its
  // order, with a nav that lists them and nothing else.
  const expected = requestedSections(brief);
  const headings = [...html.matchAll(/<h2[^>]*id="brief-heading-\d+"[^>]*>([^<]*)<\/h2>/g)].map((m) => m[1]);
  const navBody = (html.match(/<nav[^>]*>([\s\S]*?)<\/nav>/i) || [])[1] || '';
  const links = [...navBody.matchAll(/<a[^>]*>([^<]*)<\/a>/g)].map((m) => m[1]);

  if (expected.length) {
    if (headings.length !== expected.length || headings.some((heading, index) => heading !== expected[index])) {
      problems.push(`sections are ${headings.join(', ') || 'missing'}; the brief asked ${expected.join(', ')}`);
    }
    if (links.length !== expected.length || links.some((link, index) => link !== expected[index])) {
      problems.push(`nav is ${links.join(', ') || 'missing'}; the brief asked ${expected.join(', ')}`);
    }
  } else if (
    headings.length &&
    links.length &&
    (links.length !== headings.length || links.some((link, index) => link !== headings[index]))
  ) {
    problems.push(`nav does not list the sections in order (${links.join(', ')})`);
  }
  return problems;
}

let inPass = 0;
let inTotal = 0;
let outPass = 0;
let outTotal = 0;

for (const entry of cases) {
  const page = templates.match(entry.brief);
  if (entry.domain === 'out') {
    outTotal += 1;
    if (!page) {
      outPass += 1;
      console.log(`pass  ${entry.id}  refused plainly`);
    } else {
      console.log(`FAIL  ${entry.id}  built "${page.templateId}" for an unsupported brief`);
    }
    continue;
  }

  inTotal += 1;
  if (!page) {
    console.log(`FAIL  ${entry.id}  no page  (${entry.brief})`);
    continue;
  }

  const problems = pageProblems(page, entry.brief);
  if (entry.expectName && !page.html.includes(entry.expectName)) problems.push(`name "${entry.expectName}" missing`);
  for (const section of entry.expectSections || []) {
    if (!sectionPresent(page.html, section)) problems.push(`section "${section}" missing`);
  }

  if (problems.length) {
    console.log(`FAIL  ${entry.id}  ${page.templateId}: ${problems.join(', ')}`);
  } else {
    inPass += 1;
    console.log(`pass  ${entry.id}  ${page.templateId.padEnd(12)} ${page.business}`);
  }
}

const inPct = inTotal ? ((inPass / inTotal) * 100).toFixed(1) : '0.0';
const outPct = outTotal ? ((outPass / outTotal) * 100).toFixed(1) : '0.0';
console.log(`\nin-domain renderable : ${inPass}/${inTotal} (${inPct}%)`);
console.log(`out-of-domain refused: ${outPass}/${outTotal} (${outPct}%)`);

const gate = inPass / inTotal >= 8 / 12 && outPass === outTotal;
console.log(gate ? 'gate: PASS' : 'gate: FAIL');
process.exit(gate ? 0 : 1);
