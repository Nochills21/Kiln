/**
 * Published sites.
 *
 * A build Kiln produced is a self-contained document. Publishing stores that
 * document under a short public URL, so it can be opened away from the studio,
 * on a phone, or sent to someone else — the same idea as Freebuff Sites, sized
 * to what this Worker can actually serve.
 *
 * Two rules shape the implementation:
 *
 *   1. Ownership is the signed-in account's `sub`, never a client-supplied id.
 *      Listing, publishing over a site and unpublishing all filter on it, so one
 *      account can never see or remove another's.
 *   2. A published document runs in an opaque origin. The `sandbox` directive
 *      in its CSP keeps scripts from reading Kiln's cookies or calling its API,
 *      which is what makes it safe to serve user-written HTML from this origin.
 */

export const MAX_SITE_BYTES = 512 * 1024;
export const MAX_SITE_TITLE = 80;
export const MAX_SITES_PER_ACCOUNT = 50;

/** No lookalike characters: a published URL is read aloud and typed by hand. */
// No i, l, o, 0 or 1: a published id is read aloud and typed by hand.
const SLUG_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
const SLUG_LENGTH = 10;
const SLUG_PATTERN = /^[a-z0-9]{10,24}$/;

/**
 * `sandbox` (without `allow-same-origin`) is the load-bearing directive: the
 * document gets an opaque origin, so its scripts cannot touch this site.
 */
export const SITE_CSP = [
  'sandbox allow-scripts allow-forms allow-modals allow-popups allow-downloads',
  "default-src 'none'",
  "img-src data: blob: https:",
  "media-src data: blob: https:",
  "style-src 'unsafe-inline' https:",
  "script-src 'unsafe-inline' https:",
  "font-src data: https:",
  "connect-src https:",
  "form-action https:",
  "base-uri 'none'",
].join('; ');

export function sitesAvailable(env) {
  return Boolean(env?.DB);
}

/** D1 answers a query against a missing schema with this SQLite error. */
export function isMissingSitesSchema(error) {
  const message = String(error?.message || error || '');
  return /no such table/i.test(message) && /\bsites\b/i.test(message);
}

export function isSiteId(value) {
  return typeof value === 'string' && SLUG_PATTERN.test(value);
}

export function newSiteId(random = crypto) {
  const bytes = new Uint8Array(SLUG_LENGTH);
  random.getRandomValues(bytes);
  let id = '';
  for (const byte of bytes) id += SLUG_ALPHABET[byte % SLUG_ALPHABET.length];
  return id;
}

const byteLength = (text) => new TextEncoder().encode(text).length;

/** A one-line title: the tab and the account list both show it. */
function cleanTitle(raw, fallback) {
  const source = String(raw ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  const title = source || String(fallback ?? '').trim() || 'Untitled site';
  return title.slice(0, MAX_SITE_TITLE);
}

/**
 * Validate a publish request. A site is one HTML document; anything else is
 * refused here rather than stored and served.
 */
export function prepareSite({ title, html, fallbackTitle } = {}) {
  if (typeof html !== 'string' || !html.trim()) return { error: 'html_required' };
  if (!/<[a-z!/]/i.test(html)) return { error: 'html_required' };
  const bytes = byteLength(html);
  if (bytes > MAX_SITE_BYTES) return { error: 'site_too_large' };
  return { site: { title: cleanTitle(title, fallbackTitle), html, bytes } };
}

export async function listSites(db, sub) {
  const result = await db
    .prepare(
      'SELECT id, title, bytes, created_at, updated_at FROM sites WHERE user_sub = ? ORDER BY updated_at DESC LIMIT ?',
    )
    .bind(sub, MAX_SITES_PER_ACCOUNT)
    .all();
  return result?.results || [];
}

/**
 * Create a site, or replace the document of one this account already owns when
 * the request names it. Returns the new state so the client can link to it.
 */
export async function publishSite(db, sub, { id, title, html, fallbackTitle, now = Date.now() } = {}) {
  const prepared = prepareSite({ title, html, fallbackTitle });
  if (prepared.error) return prepared;
  const { site } = prepared;

  if (id !== undefined && id !== null && id !== '') {
    if (!isSiteId(id)) return { error: 'bad_id' };
    const updated = await db
      .prepare('UPDATE sites SET title = ?, html = ?, bytes = ?, updated_at = ? WHERE id = ? AND user_sub = ?')
      .bind(site.title, site.html, site.bytes, now, id, sub)
      .run();
    if (!updated?.meta?.changes) return { error: 'not_found' };
    return { site: { id, title: site.title, bytes: site.bytes, updatedAt: now } };
  }

  // The limit is checked before the insert so a runaway account cannot fill D1.
  const owned = await db
    .prepare('SELECT COUNT(*) AS count FROM sites WHERE user_sub = ?')
    .bind(sub)
    .first();
  if (Number(owned?.count || 0) >= MAX_SITES_PER_ACCOUNT) return { error: 'too_many_sites' };

  // Collisions are vanishingly unlikely, but a taken slug must not overwrite a
  // stranger's site, so the insert retries with a fresh id instead.
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const candidate = newSiteId();
    const taken = await db.prepare('SELECT id FROM sites WHERE id = ?').bind(candidate).first();
    if (taken) continue;
    await db
      .prepare('INSERT INTO sites (id, user_sub, title, html, bytes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(candidate, sub, site.title, site.html, site.bytes, now, now)
      .run();
    return { site: { id: candidate, title: site.title, bytes: site.bytes, updatedAt: now } };
  }
  return { error: 'slug_unavailable' };
}

export async function unpublishSite(db, sub, id) {
  if (!isSiteId(id)) return { error: 'bad_id' };
  const removed = await db.prepare('DELETE FROM sites WHERE id = ? AND user_sub = ?').bind(id, sub).run();
  if (!removed?.meta?.changes) return { error: 'not_found' };
  return { ok: true };
}

/** The stored document, or null. Public: that is the point of publishing. */
export async function readSite(db, id) {
  if (!isSiteId(id)) return null;
  const row = await db.prepare('SELECT id, title, html FROM sites WHERE id = ?').bind(id).first();
  return row || null;
}

export function siteDocument(site, method = 'GET') {
  return new Response(method === 'HEAD' ? null : site.html, {
    status: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': SITE_CSP,
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      // A shared origin must not lend its reputation to generated pages.
      'x-robots-tag': 'noindex, nofollow',
    },
  });
}
