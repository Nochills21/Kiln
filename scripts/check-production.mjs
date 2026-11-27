#!/usr/bin/env node
/**
 * Pre-deploy check.
 *
 * `wrangler deploy` accepts the placeholder D1 id and starts serving without a
 * session secret, then fails at request time instead of at build time. This
 * script reads the same configuration and the local variable file and names
 * every account-specific value a deployment still needs. It prints whether a
 * secret is set, never its value.
 */

import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const exists = (file) => fs.existsSync(path.join(root, file));
const stripJsonc = (text) =>
  text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const results = [];
const add = (label, ok, detail, warnOnly = false) => results.push({ label, ok, detail, warnOnly });
const pass = (label, detail = '') => add(label, true, detail);
const fail = (label, detail) => add(label, false, detail);

let config;
try {
  config = JSON.parse(stripJsonc(read('wrangler.jsonc')));
} catch (error) {
  console.error(`wrangler.jsonc does not parse: ${error.message}`);
  process.exit(1);
}

// ── Configuration ────────────────────────────────────────────
if (config.main && exists(config.main)) pass('worker entrypoint', config.main);
else fail('worker entrypoint', `${config.main || '(missing)'} does not exist`);

const assets = config.assets?.directory;
if (assets && exists(assets)) pass('assets directory', assets);
else fail('assets directory', `${assets || '(missing)'} does not exist`);

if (config.assets?.run_worker_first === true) pass('worker routes first', 'run_worker_first');
else fail('worker routes first', 'assets would answer before the Worker');

if (config.assets?.not_found_handling === 'single-page-application') {
  fail('404 handling', 'single-page-application hides misses as 200 landing pages');
} else pass('404 handling', config.assets?.not_found_handling || 'worker default');

const date = config.compatibility_date;
add(
  'compatibility date',
  Boolean(date && /^\d{4}-\d{2}-\d{2}$/.test(date)),
  date || '(missing)',
);

const db = (config.d1_databases || []).find((entry) => entry.binding === 'DB');
const PLACEHOLDER_DB = '00000000-0000-4000-8000-000000000000';
if (!db) fail('D1 binding DB', 'worker/schema.sql expects a DB binding');
else if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(db.database_id || '')) {
  fail('D1 binding DB', `${db.database_name} has no database id`);
} else if (db.database_id === PLACEHOLDER_DB) {
  fail('D1 binding DB', `${db.database_name} still has the placeholder id`);
} else pass('D1 binding DB', db.database_name);

// Research and fix routes call the private sidecar. A loopback address is
// correct in development and unreachable from a deployed Worker.
const sidecar = config.vars?.BROWSER_SERVICE_URL;
if (sidecar && /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])/i.test(sidecar)) {
  add('research sidecar', true, `${sidecar} is loopback; research and fix routes will fail in production`, true);
} else if (sidecar) pass('research sidecar', sidecar);
else add('research sidecar', true, 'not configured; research stays off', true);

// ── Account values ──────────────────────────────────────────
function readVars(file) {
  const out = {};
  if (!exists(file)) return out;
  for (const line of read(file).split(/\r?\n/)) {
    if (/^\s*#/.test(line)) continue;
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (!match) continue;
    out[match[1]] = match[2].replace(/^["']|["']$/g, '').trim();
  }
  return out;
}

const vars = { ...readVars('.dev.vars'), ...process.env };
const required = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'AUTH_SECRET'];
for (const name of required) {
  const value = vars[name];
  if (!value) fail(name, 'missing');
  else if (name === 'AUTH_SECRET' && value.length < 32) fail(name, `only ${value.length} characters; 32+ required`);
  else pass(name, 'set');
}

if (vars.KILN_OWNER_EMAILS) pass('KILN_OWNER_EMAILS', 'set');
else add('KILN_OWNER_EMAILS', true, 'not set; owner-only training and memory APIs stay closed', true);

// ── Report ─────────────────────────────────────────────────
const blockers = results.filter((entry) => !entry.ok);
const warnings = results.filter((entry) => entry.warnOnly);

console.log('Kiln production check\n');
for (const entry of results) {
  const mark = entry.ok ? 'ok  ' : 'FAIL';
  const note = entry.warnOnly && entry.ok ? 'warn' : mark;
  console.log(`  ${note}  ${entry.label.padEnd(26)} ${entry.detail}`);
}

console.log('');
if (blockers.length) {
  console.log(`${blockers.length} blocker${blockers.length === 1 ? '' : 's'}, ${warnings.length} warning(s). See docs/production.md.`);
  process.exit(1);
}
console.log(`No blockers, ${warnings.length} warning(s). See docs/production.md for the deploy sequence.`);
