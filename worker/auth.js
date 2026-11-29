/**
 * Google sign-in for Kiln.
 *
 * The authorization-code flow is implemented here, in the Worker, with no
 * database and no third-party auth SDK:
 *
 *   1. /api/auth/google/start seals a random state and PKCE verifier into a
 *      short-lived HttpOnly cookie, then redirects to Google.
 *   2. /api/auth/google/callback verifies that cookie, exchanges the code at
 *      Google's token endpoint, fetches the profile, and seals a small session
 *      payload into an HttpOnly cookie.
 *   3. Every request can read that cookie with sessionUser(). The session is
 *      stateless and signed with AUTH_SECRET, so rotating the secret signs
 *      everyone out.
 *
 * Configuration lives only in Worker env:
 *   GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, AUTH_SECRET
 * Optional: GOOGLE_REDIRECT_URI (defaults to <origin>/api/auth/google/callback)
 *
 * No secret is ever returned to the browser or logged.
 */

const SESSION_COOKIE = 'kiln_session';
const OAUTH_COOKIE = 'kiln_oauth';
const OWNER_COOKIE = 'kiln_owner';
const OWNER_CLAIM_TTL_SECONDS = 60 * 60 * 24 * 30;
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;
const OAUTH_TTL_SECONDS = 10 * 60;
const SESSION_VERSION = 1;

const SCOPES = 'openid email profile';
const AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** The public configuration state, never the secret values. */
export function authConfig(env) {
  const clientId = String(env?.GOOGLE_CLIENT_ID || '').trim();
  const clientSecret = String(env?.GOOGLE_CLIENT_SECRET || '').trim();
  const secret = String(env?.AUTH_SECRET || '');
  const missing = [];
  if (!clientId) missing.push('GOOGLE_CLIENT_ID');
  if (!clientSecret) missing.push('GOOGLE_CLIENT_SECRET');
  if (secret.length < 16) missing.push('AUTH_SECRET');
  return {
    clientId,
    clientSecret,
    secret,
    missing,
    configured: missing.length === 0,
  };
}

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...headers,
    },
  });
}

function redirect(location, cookies = []) {
  const headers = new Headers({ location, 'cache-control': 'no-store' });
  for (const cookie of cookies) headers.append('set-cookie', cookie);
  return new Response(null, { status: 302, headers });
}

function base64url(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64url(value) {
  const text = String(value || '');
  const padded = text.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function timingSafeEqual(left, right) {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}

async function sign(value, secret) {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(value)));
  return base64url(signature);
}

/** Seals a string as base64url value plus an HMAC signature. */
async function seal(value, secret) {
  const encoded = base64url(encoder.encode(value));
  return `${encoded}.${await sign(encoded, secret)}`;
}

/** Opens a sealed string, or returns null when it was tampered with. */
async function unseal(token, secret) {
  const parts = String(token || '').split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const [encoded, signature] = parts;
  const expected = await sign(encoded, secret);
  if (!timingSafeEqual(signature, expected)) return null;
  try {
    return decoder.decode(fromBase64url(encoded));
  } catch {
    return null;
  }
}

function randomToken(bytes = 32) {
  const buffer = new Uint8Array(bytes);
  crypto.getRandomValues(buffer);
  return base64url(buffer);
}

async function pkceChallenge(verifier) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(verifier)));
  return base64url(digest);
}

function readCookie(request, name) {
  const header = request.headers.get('cookie') || '';
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    if (part.slice(0, index).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(index + 1).trim());
    } catch {
      return '';
    }
  }
  return '';
}

function cookie(name, value, { maxAge, secure, path = '/' }) {
  return `${name}=${encodeURIComponent(value)}; Path=${path}; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
}

function clearCookie(name, secure) {
  return `${name}=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
}

function isSecure(request) {
  return new URL(request.url).protocol === 'https:';
}

function redirectUri(request, env) {
  const configured = String(env?.GOOGLE_REDIRECT_URI || '').trim();
  if (configured) return configured;
  return `${new URL(request.url).origin}/api/auth/google/callback`;
}

function sameOrigin(request) {
  const origin = request.headers.get('origin');
  if (!origin) return true;
  try {
    return new URL(origin).host === new URL(request.url).host;
  } catch {
    return false;
  }
}

/** The signed-in user for a request, or null. */
/**
 * The sign-out moment recorded for an account, or 0 when none is stored. A
 * database that is unbound or briefly failing answers 0 rather than locking
 * every account out of its own app; the session is still signature-checked and
 * expiry-checked, so this is the revocation layer, not the only layer.
 */
async function storedSignOutCutoff(env, email) {
  if (!env?.DB || !email) return 0;
  try {
    const row = await env.DB.prepare('SELECT cutoff FROM session_cutoffs WHERE email = ?')
      .bind(email)
      .first();
    const stored = Number(row?.cutoff);
    if (!Number.isFinite(stored) || stored <= 0) return 0;
    // Rows written before 2026-11-28 hold seconds; the table now holds
    // milliseconds, so sign-out and re-sign-in inside one second stay ordered.
    return stored < 1e12 ? stored * 1000 : stored;
  } catch {
    return 0;
  }
}

/** Record that this account signed out now, so older sessions stop working. */
async function recordSignOut(env, email, cutoff) {
  if (!env?.DB || !email) return false;
  try {
    await env.DB.prepare(
      `INSERT INTO session_cutoffs (email, cutoff) VALUES (?, ?)
       ON CONFLICT(email) DO UPDATE SET cutoff = excluded.cutoff`,
    )
      .bind(email, cutoff)
      .run();
    return true;
  } catch {
    return false;
  }
}

/** The verified session payload, before the sign-out cutoff is applied. */
async function readSession(request, env) {
  const config = authConfig(env);
  if (!config.configured) return null;
  const token = readCookie(request, SESSION_COOKIE);
  if (!token) return null;
  const raw = await unseal(token, config.secret);
  if (!raw) return null;

  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!payload || payload.v !== SESSION_VERSION) return null;
  if (typeof payload.sub !== 'string' || !payload.sub) return null;
  if (typeof payload.email !== 'string' || !payload.email) return null;
  if (!Number.isFinite(payload.exp) || payload.exp <= Math.floor(Date.now() / 1000)) return null;
  // Sessions issued before this feature lack `iat`; treat them as epoch 0, so a
  // bare email entry revokes them and an explicit cutoff does too.
  const issuedAt = Number.isFinite(payload.iat) ? payload.iat : 0;
  if (isSessionRevoked({ email: payload.email }, issuedAt, env)) return null;

  return {
    issuedAt,
    // Sessions minted before this field carry whole seconds; the cookie's `exp`
    // is in seconds for workers-verify, so the millisecond issue time is additive.
    issuedMs: Number.isFinite(payload.iatMs) ? payload.iatMs : issuedAt * 1000,
    user: {
      sub: payload.sub,
      email: payload.email,
      name: typeof payload.name === 'string' ? payload.name : '',
      picture: typeof payload.picture === 'string' ? payload.picture : '',
    },
  };
}

export async function sessionUser(request, env) {
  const session = await readSession(request, env);
  if (!session) return null;

  // Signed out after this session was issued: the cookie is dead even though its
  // signature is still valid. Compare in milliseconds and strictly less than, so
  // signing straight back in right after a sign-out is not rejected by it while
  // a session minted even one millisecond earlier is.
  const cutoff = await storedSignOutCutoff(env, session.user.email);
  if (cutoff && session.issuedMs < cutoff) return null;

  return session.user;
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

// Added only by Cloudflare's edge, and absent from `wrangler dev`. A tunnel or
// reverse proxy that forwards `Host: localhost` keeps them, so an off-machine
// request can never borrow the local door.
//
// `cf-connecting-ip` is deliberately excluded: Miniflare injects it (along with
// `request.cf`) on local requests, so it cannot tell a tunnel from `npm run dev`.
const EDGE_HEADERS = ['cf-ray', 'cf-visitor'];
// These are also added by tunnels and reverse proxies. A direct loopback
// request from the browser never carries them.
const FORWARD_HEADERS = [...EDGE_HEADERS, 'forwarded', 'x-forwarded-for', 'x-forwarded-host'];

/**
 * True only for a direct loopback request. The URL, not the Host header, is the
 * discriminator, and a forwarded/edge request is refused so a tunnel cannot
 * pretend to be this machine.
 */
export function isLocalRequest(request) {
  if (!request) return false;
  for (const name of FORWARD_HEADERS) {
    if (request.headers.has(name)) return false;
  }
  try {
    const url = new URL(request.url);
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      LOOPBACK_HOSTS.has(url.hostname.toLowerCase())
    );
  } catch {
    return false;
  }
}

/** A local-only guest identity, never created for a deployed or forwarded request. */
export function localUser(request) {
  if (!isLocalRequest(request)) return null;
  return {
    sub: 'local',
    email: 'local@localhost',
    name: 'Local',
    picture: '',
    local: true,
  };
}

/** The account for access checks: a real session, then the loopback guest. */
export async function accessUser(request, env) {
  return (await sessionUser(request, env)) || localUser(request);
}

/** Optional local-owner elevation: unset or 0 means nobody is local-owner. */
export function localOwnerEnabled(env) {
  const flag = String(env?.KILN_LOCAL_OWNER || '').toLowerCase();
  return flag === '1' || flag === 'true' || flag === 'on' || flag === 'yes';
}

/**
 * Per-account session revocation: `KILN_REVOKED_SESSIONS` holds comma- or
 * space-separated entries. `email` kills every session for that account;
 * `email:<unix-epoch>` kills sessions issued at or before that time. Stateless
 * sessions cannot be un-signed, so this list is the only way to kill one
 * account without rotating AUTH_SECRET (which signs out everyone).
 */
export function revokedAccounts(env) {
  const map = new Map();
  for (const entry of String(env?.KILN_REVOKED_SESSIONS || '').split(/[,\s]+/)) {
    const value = entry.trim().toLowerCase();
    if (!value) continue;
    const index = value.lastIndexOf(':');
    const email = index === -1 ? value : value.slice(0, index);
    if (!email) continue;
    const parsed = index === -1 ? Infinity : Number(value.slice(index + 1));
    const cutoff = Number.isFinite(parsed) ? parsed : Infinity;
    map.set(email, Math.max(map.get(email) ?? -Infinity, cutoff));
  }
  return map;
}

/** A session is dead when its account is listed and it was issued too early. */
export function isSessionRevoked(user, issuedAt, env) {
  const email = String(user?.email || '').toLowerCase();
  if (!email) return false;
  const cutoff = revokedAccounts(env).get(email);
  if (cutoff === undefined) return false;
  const iat = Number.isFinite(issuedAt) ? issuedAt : 0;
  return iat <= cutoff;
}

/** Owner allowlist: a comma-separated list of signed-in Google emails. */
export function ownerEmails(env) {
  return String(env?.KILN_OWNER_EMAILS || '')
    .split(',')
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * The owner is an allowlisted signed-in email, a local loopback guest, or a
 * signed-in request made on the machine running the Worker when
 * `KILN_LOCAL_OWNER` is on.
 *
 * The local door has two guards. The URL host must be loopback (a spoofed `Host`
 * header cannot change `request.url`), and the request must not carry Cloudflare
 * edge or forwarding headers, so a tunnel or proxy forwarding `Host: localhost`
 * stays a visitor. An allowlisted email works either way.
 */
export function isOwner(request, user, env) {
  if (user?.local === true) return isLocalRequest(request);
  const email = String(user?.email || '').toLowerCase();
  if (email && ownerEmails(env).includes(email)) return true;
  // Local elevation still requires an account. It never replaces sign-in.
  if (!user?.sub) return false;
  if (!localOwnerEnabled(env)) return false;
  return isLocalRequest(request);
}

/** A claim needs a real token: short values are refused, never accepted. */
export function claimEnabled(env) {
  return String(env?.KILN_OWNER_CLAIM || '').trim().length >= 16;
}

function safeEqual(left, right) {
  const a = encoder.encode(String(left));
  const b = encoder.encode(String(right));
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let index = 0; index < a.length; index += 1) diff |= a[index] ^ b[index];
  return diff === 0;
}

/** True when this signed-in account has already claimed this deployment. */
export async function ownerClaimed(request, user, env) {
  if (!user?.sub) return false;
  const config = authConfig(env);
  if (!config.configured) return false;
  const raw = await unseal(readCookie(request, OWNER_COOKIE), config.secret);
  if (!raw) return false;
  try {
    const payload = JSON.parse(raw);
    if (!payload || payload.v !== SESSION_VERSION) return false;
    if (payload.sub !== user.sub) return false;
    if (!Number.isFinite(payload.exp) || payload.exp <= Math.floor(Date.now() / 1000)) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * POST /api/auth/claim — the first-run setup path. A signed-in operator who
 * knows `KILN_OWNER_CLAIM` turns their account into the owner. The claim is a
 * sealed, account-bound cookie, so a public deployment cannot be claimed by
 * whoever happens to sign in first.
 */
export async function authClaim(request, env) {
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  if (!sameOrigin(request)) return json({ error: 'forbidden' }, 403);

  const config = authConfig(env);
  if (!config.configured) {
    return json({ error: 'auth_not_configured', missing: config.missing }, 503);
  }

  const user = await sessionUser(request, env);
  if (!user) return json({ error: 'sign_in_required', message: 'Sign in first.' }, 401);
  if (!claimEnabled(env)) {
    return json(
      { error: 'claim_not_configured', message: 'Set KILN_OWNER_CLAIM to enable claiming.' },
      503,
    );
  }

  let body = null;
  try {
    body = await request.json();
  } catch {
    body = null;
  }
  if (!safeEqual(body?.token || '', String(env.KILN_OWNER_CLAIM).trim())) {
    return json({ error: 'bad_claim', message: 'That claim token is not correct.' }, 403);
  }

  const sealed = await seal(
    JSON.stringify({
      v: SESSION_VERSION,
      sub: user.sub,
      exp: Math.floor(Date.now() / 1000) + OWNER_CLAIM_TTL_SECONDS,
    }),
    config.secret,
  );

  return json({ ok: true, owner: true }, 200, {
    'set-cookie': cookie(OWNER_COOKIE, sealed, {
      maxAge: OWNER_CLAIM_TTL_SECONDS,
      secure: isSecure(request),
    }),
  });
}

/** GET /api/auth/me — the client asks who is signed in and what they may do. */
export async function authMe(request, env) {
  if (request.method !== 'GET') return json({ error: 'method_not_allowed' }, 405);
  const config = authConfig(env);
  const user = await accessUser(request, env);
  const local = user?.local === true;
  return json({
    configured: config.configured,
    missing: config.configured ? [] : config.missing,
    user,
    // Loopback has a local guest identity with owner tools. A deployed host
    // still requires a real session even when this deployment has no OAuth values.
    owner: Boolean(user) && (local || isOwner(request, user, env) || (await ownerClaimed(request, user, env))),
    ownerConfigured: ownerEmails(env).length > 0,
    claimConfigured: claimEnabled(env),
  });
}

/** GET /api/auth/google/start — begin the authorization-code flow. */
export async function authStart(request, env) {
  if (request.method !== 'GET') return json({ error: 'method_not_allowed' }, 405);

  const config = authConfig(env);
  if (!config.configured) {
    return json(
      {
        error: 'auth_not_configured',
        message: 'Google sign-in is not configured on this deployment.',
        missing: config.missing,
      },
      503,
    );
  }

  const state = randomToken(24);
  const verifier = randomToken(32);
  const sealed = await seal(
    JSON.stringify({
      state,
      verifier,
      exp: Math.floor(Date.now() / 1000) + OAUTH_TTL_SECONDS,
    }),
    config.secret,
  );

  const url = new URL(AUTHORIZE_URL);
  url.searchParams.set('client_id', config.clientId);
  url.searchParams.set('redirect_uri', redirectUri(request, env));
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', SCOPES);
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge', await pkceChallenge(verifier));
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('access_type', 'online');
  url.searchParams.set('include_granted_scopes', 'true');
  url.searchParams.set('prompt', 'select_account');

  return redirect(url.toString(), [
    cookie(OAUTH_COOKIE, sealed, { maxAge: OAUTH_TTL_SECONDS, secure: isSecure(request) }),
  ]);
}

function authFailure(reason, secure) {
  return redirect(`/app?auth_error=${encodeURIComponent(reason)}`, [clearCookie(OAUTH_COOKIE, secure)]);
}

/** GET /api/auth/google/callback — verify state, exchange code, start session. */
export async function authCallback(request, env) {
  if (request.method !== 'GET') return json({ error: 'method_not_allowed' }, 405);

  const config = authConfig(env);
  const secure = isSecure(request);
  if (!config.configured) return authFailure('not_configured', secure);

  const url = new URL(request.url);
  const raw = await unseal(readCookie(request, OAUTH_COOKIE), config.secret);
  if (!raw) return authFailure('state', secure);

  let pending;
  try {
    pending = JSON.parse(raw);
  } catch {
    return authFailure('state', secure);
  }
  if (
    !pending ||
    typeof pending.state !== 'string' ||
    typeof pending.verifier !== 'string' ||
    !Number.isFinite(pending.exp) ||
    pending.exp <= Math.floor(Date.now() / 1000) ||
    url.searchParams.get('state') !== pending.state
  ) {
    return authFailure('state', secure);
  }

  if (url.searchParams.get('error')) return authFailure('denied', secure);
  const code = url.searchParams.get('code');
  if (!code) return authFailure('exchange', secure);

  let tokens;
  try {
    const response = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'application/json',
      },
      body: new URLSearchParams({
        code,
        client_id: config.clientId,
        client_secret: config.clientSecret,
        redirect_uri: redirectUri(request, env),
        grant_type: 'authorization_code',
        code_verifier: pending.verifier,
      }),
    });
    if (!response.ok) return authFailure('exchange', secure);
    tokens = await response.json();
  } catch {
    return authFailure('exchange', secure);
  }
  if (!tokens || typeof tokens.access_token !== 'string' || !tokens.access_token) {
    return authFailure('exchange', secure);
  }

  let profile;
  try {
    const response = await fetch(USERINFO_URL, {
      headers: { authorization: `Bearer ${tokens.access_token}`, accept: 'application/json' },
    });
    if (!response.ok) return authFailure('profile', secure);
    profile = await response.json();
  } catch {
    return authFailure('profile', secure);
  }
  if (!profile || typeof profile.sub !== 'string' || typeof profile.email !== 'string') {
    return authFailure('profile', secure);
  }
  if (profile.email_verified !== true) return authFailure('unverified', secure);

  const issuedAt = Math.floor(Date.now() / 1000);
  const session = await seal(
    JSON.stringify({
      v: SESSION_VERSION,
      sub: profile.sub,
      email: profile.email,
      name: typeof profile.name === 'string' ? profile.name : '',
      picture: typeof profile.picture === 'string' ? profile.picture : '',
      iat: issuedAt,
      iatMs: Date.now(),
      exp: issuedAt + SESSION_TTL_SECONDS,
    }),
    config.secret,
  );

  const headers = new Headers({ location: '/app', 'cache-control': 'no-store' });
  headers.append(
    'set-cookie',
    cookie(SESSION_COOKIE, session, { maxAge: SESSION_TTL_SECONDS, secure }),
  );
  headers.append('set-cookie', clearCookie(OAUTH_COOKIE, secure));
  return new Response(null, { status: 302, headers });
}

/** POST /api/auth/logout — clear the session cookie. */
export async function authLogout(request, env) {
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  if (!sameOrigin(request)) return json({ error: 'forbidden' }, 403);

  // Clearing the cookie only tells this browser to forget the session. The
  // cutoff is what ends it for a copy of the cookie that was already made.
  const session = await readSession(request, env);
  if (session) await recordSignOut(env, session.user.email, Date.now());

  return json(
    { ok: true },
    200,
    { 'set-cookie': clearCookie(SESSION_COOKIE, isSecure(request)) },
  );
}

/**
 * POST /api/account/delete — remove one account's rows, then end its sessions.
 *
 * Only the account that owns the session may do this, and it has to type its
 * own address back. The four deletes run as one D1 batch, so a failure leaves
 * the account intact instead of half-deleted. The sign-out cutoff is kept on
 * purpose: without it a copy of the cookie made earlier would keep working, and
 * deleting a row cannot revoke a signature. The cutoff holds the email address
 * and nothing else, and the privacy page says so.
 */
export async function deleteAccount(request, env) {
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  if (!sameOrigin(request)) return json({ error: 'forbidden' }, 403);

  const user = await sessionUser(request, env);
  if (!user) {
    return json({ error: 'sign_in_required', message: 'Sign in to delete an account.' }, 401);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'bad_json' }, 400);
  }
  const typed = String(body?.confirmEmail || '').trim().toLowerCase();
  if (!typed || typed !== String(user.email || '').toLowerCase()) {
    return json(
      {
        error: 'confirmation_mismatch',
        message: 'Type the account email to confirm deletion.',
      },
      400,
    );
  }

  const sub = String(user.sub || '');
  const deleted = { pairs: 0, optIn: 0, sites: 0, shareLimits: 0 };
  if (env?.DB && sub) {
    const statements = [
      env.DB.prepare('DELETE FROM learned_pairs WHERE user_sub = ?').bind(sub),
      env.DB.prepare('DELETE FROM learning_opt_in WHERE user_sub = ?').bind(sub),
      env.DB.prepare('DELETE FROM sites WHERE user_sub = ?').bind(sub),
      env.DB.prepare('DELETE FROM rate_limits WHERE key = ?').bind(`share:${sub}`),
    ];
    try {
      const results =
        typeof env.DB.batch === 'function'
          ? await env.DB.batch(statements)
          : [
              await statements[0].run(),
              await statements[1].run(),
              await statements[2].run(),
              await statements[3].run(),
            ];
      const changes = (results || []).map((entry) => Number(entry?.meta?.changes) || 0);
      deleted.pairs = changes[0] || 0;
      deleted.optIn = changes[1] || 0;
      deleted.sites = changes[2] || 0;
      deleted.shareLimits = changes[3] || 0;
    } catch {
      return json(
        {
          error: 'delete_failed',
          message: 'Nothing was deleted. Try again, or write to the operator.',
        },
        500,
      );
    }
  }

  // One millisecond past now, because a session issued in this same millisecond
  // must die too: sessionUser() treats a cutoff as strictly newer than the
  // issue time. A fresh sign-in is always later than this.
  await recordSignOut(env, user.email, Date.now() + 1);

  return json(
    { ok: true, storage: Boolean(env?.DB), deleted },
    200,
    { 'set-cookie': clearCookie(SESSION_COOKIE, isSecure(request)) },
  );
}
