#!/usr/bin/env node
/**
 * Fails when the bundled Worker script exceeds Cloudflare's gzip limit.
 *
 *   node scripts/check-bundle-size.mjs            # reads .wrangler/build
 *   node scripts/check-bundle-size.mjs --dir x   # another dry-run outdir
 *
 * The limit applies to the Worker script, not to static assets. `npm run
 * size:check` runs the Wrangler dry-run first so this always inspects fresh
 * output.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const ROOT = path.resolve(import.meta.dirname, '..');
const arg = (name, fallback) => {
  const index = process.argv.indexOf(`--${name}`);
  return index !== -1 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
};

const dir = path.resolve(ROOT, arg('dir', '.wrangler/build'));
const limitMb = Number(arg('limit-mb', process.env.KILN_WORKER_GZIP_LIMIT_MB || '10'));
const limit = limitMb * 1024 * 1024;

if (!Number.isFinite(limitMb) || limitMb <= 0) {
  console.error(`bundle size: invalid limit ${limitMb}`);
  process.exit(2);
}

const candidates = fs
  .readdirSync(dir)
  .filter((name) => name.endsWith('.js') && !name.endsWith('.map'))
  .map((name) => path.join(dir, name));
if (!candidates.length) {
  console.error(`bundle size: no .js output in ${path.relative(ROOT, dir)}; run npm run build`);
  process.exit(2);
}
candidates.sort((left, right) => fs.statSync(right).size - fs.statSync(left).size);
const file = candidates[0];
const raw = fs.readFileSync(file);
const text = raw.toString('utf8');
const gzip = zlib.gzipSync(raw, { level: 9 });

// The 10 MiB ceiling alone would still allow the 9,086-pair payloads back in.
// Fail explicitly when the model object shapes reappear in the script.
const payloadSignatures = [
  /"pairs":\s*\d+,\s*"vocab":\s*\d+,\s*"snapshot":/,
  /"variants":\s*\d+,\s*"snapshot":/,
];
const leaked = payloadSignatures.filter((pattern) => pattern.test(text));

const mib = (bytes) => `${(bytes / 1048576).toFixed(2)} MiB`;
const pct = ((gzip.length / limit) * 100).toFixed(1);
console.log(
  `bundle size: ${path.relative(ROOT, file)} · raw ${mib(raw.length)} · ` +
    `gzip ${mib(gzip.length)} of ${limitMb} MiB (${pct}%)`,
);
if (gzip.length > limit) {
  console.error(`bundle size: FAIL — gzip ${mib(gzip.length)} exceeds ${limitMb} MiB`);
  process.exit(1);
}
if (leaked.length) {
  console.error(
    `bundle size: FAIL — weights or memory vectors are back in the script ` +
      `(${leaked.length} payload signature(s)); load them from env.ASSETS`,
  );
  process.exit(1);
}
console.log('bundle size: PASS');
