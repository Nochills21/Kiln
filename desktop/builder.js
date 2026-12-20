'use strict';

/**
 * Kiln builds web pages on this computer.
 *
 * The local model writes one self-contained HTML file; Kiln checks it, sends
 * any problems back to the model to fix (a small plan → build → check → repair
 * loop, like the coding agent's), saves it under the user's projects folder,
 * and the app previews it with all network access blocked.
 */

const fs = require('node:fs');
const path = require('node:path');

const BUILD_VERBS = /\b(build|make|create|design|generate|write|code)\b/i;
const BUILD_THINGS = /\b(page|website|site|landing|portfolio|homepage|web ?app|app|dashboard|form|menu|layout)\b/i;
const EDIT_VERBS = /\b(make|change|add|remove|move|use|put|replace|turn|set|update|fix|increase|decrease|bigger|smaller|darker|lighter)\b/i;

// Kiln's base system prompt; identical to training (a test checks this).
const KILN_SYSTEM =
  "You are Kiln, a local assistant that helps people build websites and apps. " +
  "Answer clearly and concretely. If you don't know something, say so instead of guessing.";

const BUILD_SYSTEM = [
  'You build web pages. Reply with ONE complete, self-contained HTML file in a single ```html code block, then one short sentence about it.',
  'Rules:',
  '- Start with <!doctype html>; include <html lang>, <meta charset="utf-8">, <meta name="viewport" content="width=device-width, initial-scale=1">, and a <title>.',
  '- Put all CSS in one <style> and any JavaScript in one inline <script>. Load nothing from the internet: no external scripts, stylesheets, fonts or images. Use CSS, inline SVG or emoji for visuals.',
  '- Use semantic HTML (header, nav, main, section, footer), give every <img> an alt, every form field a <label>, and make it work on phones.',
  '- Write real, specific text for the request. No lorem ipsum.',
].join('\n');

function isBuildRequest(text) {
  return BUILD_VERBS.test(text) && BUILD_THINGS.test(text);
}

/** A follow-up that edits the page just built (asked right after a build). */
function isEditRequest(text) {
  return EDIT_VERBS.test(text) && text.length < 600 && !/\?\s*$/.test(text.trim());
}

function extractHtml(reply) {
  const fenced = /```(?:html)?[ \t]*\n([\s\S]*?)```/i.exec(reply);
  const html = (fenced ? fenced[1] : reply).trim();
  return /<html[\s>]/i.test(html) || /<!doctype html>/i.test(html) ? html : null;
}

/** Problems a person would notice or a browser would complain about. */
function checkPage(html) {
  const issues = [];
  if (!/^\s*<!doctype html>/i.test(html)) issues.push('It must start with <!doctype html>.');
  if (!/<html[^>]*\blang=/i.test(html)) issues.push('Add a lang attribute to <html>.');
  if (!/<meta[^>]+charset/i.test(html)) issues.push('Add <meta charset="utf-8">.');
  if (!/<meta[^>]+name=["']?viewport/i.test(html)) issues.push('Add the viewport meta tag so it works on phones.');
  if (!/<title>[^<]+<\/title>/i.test(html)) issues.push('Add a descriptive <title>.');
  if (/<(script|link|img|iframe|source|video|audio)\b[^>]*\b(src|href)=["']?(https?:)?\/\//i.test(html)) {
    issues.push('Remove everything loaded from the internet (external scripts, stylesheets, fonts, images); inline it or use CSS/SVG.');
  }
  if (/@import\s+url\(["']?https?:/i.test(html)) issues.push('Remove @import of external stylesheets or fonts.');
  const imgs = html.match(/<img\b[^>]*>/gi) || [];
  if (imgs.some((tag) => !/\balt=/i.test(tag))) issues.push('Give every <img> an alt attribute.');
  if (/lorem ipsum/i.test(html)) issues.push('Replace lorem ipsum with real text for this request.');
  const opens = (html.match(/<(div|section|main|header|footer|nav|ul|ol|form)\b/gi) || []).length;
  const closes = (html.match(/<\/(div|section|main|header|footer|nav|ul|ol|form)>/gi) || []).length;
  if (opens !== closes) issues.push(`Close every container element (${opens} opened, ${closes} closed).`);
  if (!/<\/html>\s*$/i.test(html)) issues.push('The file is cut off: finish it with </html>.');
  return issues;
}

function titleOf(html) {
  return (/<title>([^<]+)<\/title>/i.exec(html)?.[1] || 'Untitled page').trim().slice(0, 80);
}

/**
 * Write, check and repair. `complete(messages, onToken)` is the model call.
 * Returns { html, issues, attempts, note } with html null if nothing usable came back.
 */
async function buildPage({ complete, request, currentHtml = null, maxRepairs = 2, onStatus = () => {} }) {
  const ask = currentHtml
    ? `Here is the current page:\n\`\`\`html\n${currentHtml}\n\`\`\`\nChange it as follows, keeping everything else: ${request}`
    : `Build this: ${request}`;
  // Same shape as training rows: Kiln's prompt, then the build rules.
  const messages = [
    { role: 'system', content: `${KILN_SYSTEM}\n\n${BUILD_SYSTEM}` },
    { role: 'user', content: ask },
  ];
  let best = null;
  for (let attempt = 1; attempt <= maxRepairs + 1; attempt += 1) {
    onStatus(attempt === 1 ? (currentHtml ? 'Editing the page…' : 'Writing the page…') : `Fixing ${best.issues.length} problem(s)…`);
    const reply = await complete(messages);
    const html = extractHtml(reply);
    if (!html) {
      messages.push({ role: 'assistant', content: reply });
      messages.push({ role: 'user', content: 'Reply with the complete page as one ```html code block.' });
      continue;
    }
    const issues = checkPage(html);
    const note = reply.replace(/```[\s\S]*?```/g, '').trim().split('\n')[0].slice(0, 300);
    if (!best || issues.length < best.issues.length) best = { html, issues, attempts: attempt, note };
    if (!issues.length) break;
    onStatus(`Checked: ${issues.length} problem(s) found.`);
    messages.push({ role: 'assistant', content: `\`\`\`html\n${html}\n\`\`\`` });
    messages.push({ role: 'user', content: `Fix these problems and reply with the full corrected file:\n- ${issues.join('\n- ')}` });
  }
  return best || { html: null, issues: ['The model did not return a page.'], attempts: maxRepairs + 1, note: '' };
}

function slug(text) {
  return (
    String(text)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40) || 'page'
  );
}

/** Save under projectsDir/<slug>/index.html, keeping the previous version. */
function savePage(projectsDir, html, { dir = null } = {}) {
  const target = dir || path.join(projectsDir, `${slug(titleOf(html))}-${Date.now().toString(36)}`);
  fs.mkdirSync(target, { recursive: true });
  const file = path.join(target, 'index.html');
  if (fs.existsSync(file)) fs.copyFileSync(file, path.join(target, `index.previous.html`));
  fs.writeFileSync(file, html);
  return { dir: target, file };
}

module.exports = { KILN_SYSTEM, BUILD_SYSTEM, isBuildRequest, isEditRequest, extractHtml, checkPage, titleOf, buildPage, savePage, slug };
