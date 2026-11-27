/**
 * Teaches Kiln to build pages, not just answer questions.
 *
 *   node scripts/templates.mjs
 *   node scripts/templates.mjs --only landing --force
 *
 * For each starter page the teacher (DeepSeek through OpenRouter) writes one
 * complete, self-contained HTML document: inline CSS, no external fonts,
 * images or scripts, responsive at 720px, with slots for the brief's business
 * name, tagline, accent colour and extra sections. It also writes the ways a
 * person might ask for that page, which are matched against a brief.
 *
 * Templates live in model/templates.json, never in model/corpus.json: they are
 * not memories, so they cannot dilute the word statistics the Q&A engine uses.
 */

import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = path.join(ROOT, 'model', 'templates.json');
const OUT_MODULE = path.join(ROOT, 'model', 'templates.js');
const BASE = (process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1').replace(/\/+$/, '');
const MODEL = process.env.OPENROUTER_DEEPSEEK_MODEL || 'deepseek/deepseek-chat';

const TEMPLATES = [
  {
    id: 'landing',
    name: 'Landing page',
    brief: 'a landing page for a small business',
    sections: ['Services', 'About', 'Contact'],
  },
  {
    id: 'portfolio',
    name: 'Portfolio',
    brief: 'a portfolio page for a creative professional',
    sections: ['Work', 'About', 'Contact'],
  },
  {
    id: 'restaurant',
    name: 'Restaurant page',
    brief: 'a restaurant page with a menu and reservations',
    sections: ['Menu', 'Reservations', 'Find us'],
  },
  {
    id: 'pricing',
    name: 'Pricing page',
    brief: 'a pricing page for a product with plans',
    sections: ['Plans', 'What is included', 'Questions'],
  },
  {
    id: 'contact',
    name: 'Contact page',
    brief: 'a contact page with a form and address',
    sections: ['Send a message', 'Find us', 'Opening hours'],
  },
  {
    id: 'product',
    name: 'Product page',
    brief: 'a product page for one item in an online shop, with a buy button and delivery details',
    sections: ['Details', 'Delivery', 'Returns'],
  },
  {
    id: 'blog',
    name: 'Blog index',
    brief: 'a blog index page listing recent posts and articles, with topic links and a subscribe box',
    sections: ['Latest posts', 'Topics', 'Subscribe'],
  },
  {
    id: 'notfound',
    name: '404 page',
    brief: 'a 404 page for a website',
    sections: ['What happened', 'Useful links'],
  },
  {
    id: 'navbar-hero',
    name: 'Navbar and hero',
    brief: 'a navigation bar and hero section for a website',
    sections: ['Features', 'Pricing', 'Contact'],
  },
  {
    id: 'footer',
    name: 'Footer',
    brief: 'a website footer with a newsletter signup, link columns, social links and legal text',
    sections: ['Company', 'Legal', 'Contact'],
  },
];

function readEnvFile() {
  const file = path.join(ROOT, '.env');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^["']|["']$/g, '');
  }
}

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index !== -1 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

readEnvFile();
const key = process.env.OPENROUTER_API_KEY?.trim();
if (!key) {
  console.error('No OPENROUTER_API_KEY in .env, so nothing was generated.');
  process.exit(1);
}

const only = arg('only', '');
const force = process.argv.includes('--force');
const existing = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : { templates: [] };
const byId = new Map(existing.templates.map((entry) => [entry.id, entry]));

const system = [
  'You write complete, production-quality static web pages as a single HTML file.',
  'You never use external resources: no CDN links, no web fonts, no remote images, no scripts.',
  'You return one JSON object and nothing else.',
].join(' ');

function buildPrompt(template) {
  return [
    `Write a ${template.name.toLowerCase()} for ${template.brief}.`,
    '',
    'Hard requirements:',
    '- One complete document: <!doctype html>, <html lang="en">, <head> with <meta charset> and a responsive viewport meta, <body>, </html>.',
    '- All CSS inside a single <style> block in the head. No <link>, no @import, no <script>, no external URLs, no <img src> pointing anywhere.',
    '- Use CSS gradients, borders and type for visual interest instead of images.',
    '- Responsive: a media query at 720px that turns multi-column layouts into one column and keeps text readable.',
    '- Accessible: semantic landmarks (header, nav, main, section, footer), one h1, labelled form fields, visible :focus-visible outlines, body text contrast at least 4.5:1.',
    '- Use these placeholders exactly, and no others:',
    '  {{business}} — the business or person name',
    '  {{tagline}} — one short line describing them',
    '  {{accent}} — an accent colour, used for buttons and highlights',
    '  {{accent_soft}} — a pale tint of the accent, used for backgrounds',
    '  <!--SECTIONS--> — a marker on its own line inside <main> where extra sections are inserted',
    '- Around the marker, include the page-specific content that makes this page what it is (for example a menu list, plan cards, a form, article cards).',
    '- 80 to 160 lines. Plain, confident copy. No lorem ipsum.',
    '',
    'Also write 6 different ways a real person might ask you to build this page, as short imperative requests of 6 to 16 words, each mentioning the kind of page. Vary the wording; do not repeat the same phrasing.',
    '',
    'Return JSON: {"html":"<!doctype html>...","phrasings":["...","..."]}',
  ].join('\n');
}

async function callTeacher(template) {
  const request = {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${key}`,
      'x-title': 'Kiln templates',
    },
    body: JSON.stringify({
      model: MODEL,
      temperature: 0.7,
      max_tokens: 6000,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: buildPrompt(template) },
      ],
    }),
  };

  let response;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      response = await fetch(`${BASE}/chat/completions`, request);
    } catch (error) {
      if (attempt === 3) throw new Error(`could not reach ${BASE}: ${error.message}`);
      await new Promise((resolve) => setTimeout(resolve, attempt * 2000));
      continue;
    }
    if (response.ok || (response.status !== 429 && response.status !== 502 && response.status !== 503)) break;
    await new Promise((resolve) => setTimeout(resolve, attempt * 2500));
  }
  if (!response.ok) throw new Error(`teacher returned ${response.status}: ${(await response.text()).slice(0, 200)}`);

  const payload = await response.json();
  const content = payload?.choices?.[0]?.message?.content;
  const text = typeof content === 'string' ? content : '';
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) throw new Error('teacher did not return JSON');
  return JSON.parse(text.slice(start, end + 1));
}

function validate(html) {
  const problems = [];
  if (!/^<!doctype html>/i.test(html.trim())) problems.push('missing doctype');
  if (!/<\/html>\s*$/i.test(html.trim())) problems.push('missing closing html');
  if (!/<style[\s>]/i.test(html)) problems.push('missing style block');
  if (/<script/i.test(html)) problems.push('contains a script');
  if (/<link[^>]+href=/i.test(html)) problems.push('links an external resource');
  if (/@import/i.test(html)) problems.push('imports a stylesheet');
  if (/<img[^>]+src=["']https?:/i.test(html)) problems.push('loads a remote image');
  for (const slot of ['{{business}}', '{{tagline}}', '{{accent}}', '{{accent_soft}}', '<!--SECTIONS-->']) {
    if (!html.includes(slot)) problems.push(`missing ${slot}`);
  }
  if (html.length < 1200) problems.push('too short to be a page');
  if (html.length > 24000) problems.push('too long');
  return problems;
}

// Start from what is already taught so a single-template run (--only) or a
// failed generation never drops the pages that are already good.
const results = [...existing.templates];

function persist() {
  const body = {
    generator: MODEL,
    note: 'DeepSeek-written starter pages. Slots: {{business}}, {{tagline}}, {{accent}}, {{accent_soft}}, <!--SECTIONS-->. Never part of the Q&A corpus.',
    templates: results,
  };
  fs.writeFileSync(OUT, `${JSON.stringify(body, null, 2)}\n`);
  fs.writeFileSync(
    OUT_MODULE,
    `// Generated by scripts/templates.mjs. Do not edit by hand.\nexport default ${JSON.stringify(body)};\n`,
  );
}
for (const template of TEMPLATES) {
  if (only && template.id !== only) continue;
  if (byId.has(template.id) && !force) {
    console.log(`= kept ${template.id}`);
    continue;
  }

  let entry = null;
  for (let attempt = 1; attempt <= 2 && !entry; attempt += 1) {
    try {
      const parsed = await callTeacher(template);
      const html = String(parsed?.html || '').trim();
      const problems = validate(html);
      if (problems.length) {
        console.log(`  ! ${template.id} attempt ${attempt}: ${problems.join(', ')}`);
        continue;
      }
      const phrasings = (Array.isArray(parsed?.phrasings) ? parsed.phrasings : [])
        .map((value) => String(value).replace(/\s+/g, ' ').trim())
        .filter((value) => value.length >= 12 && value.length <= 160)
        .slice(0, 8);
      if (phrasings.length < 3) {
        console.log(`  ! ${template.id} attempt ${attempt}: too few phrasings`);
        continue;
      }
      entry = {
        id: template.id,
        name: template.name,
        brief: template.brief,
        sections: template.sections,
        phrasings,
        html,
      };
      console.log(`+ ${template.id}: ${html.length} bytes, ${phrasings.length} phrasings`);
    } catch (error) {
      console.log(`  ! ${template.id} attempt ${attempt}: ${error.message}`);
    }
  }
  if (entry) {
    const at = results.findIndex((row) => row.id === entry.id);
    if (at === -1) results.push(entry);
    else results[at] = entry;
  } else {
    console.log(`  x ${template.id} failed; keeping the previous version if there was one`);
  }
  // Written after every page so an interrupted run resumes instead of losing
  // the pages that already passed validation.
  persist();
}

persist();
console.log(`\nwrote model/templates.json — ${results.length} templates, ${(fs.statSync(OUT).size / 1024).toFixed(0)} KB`);
