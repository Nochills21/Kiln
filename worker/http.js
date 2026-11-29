/**
 * The production HTTP surface.
 *
 * Every response the Worker returns passes through `harden`, so the headers a
 * deployment needs are set once instead of in each route. The policy allows the
 * inline bootstrap scripts and inline styles the shipped pages already use, and
 * the WASM the browser embedding worker loads; it forbids anything the product
 * does not do (external scripts, frames, form posts, plugins).
 *
 * `frame-ancestors 'self'` rather than 'none': the studio preview embeds a
 * sandboxed srcdoc document, and its policy is inherited from this one.
 */

/**
 * The browser sentence model (BGE-small, q8) is not vendored: it is fetched
 * from Hugging Face on first use and cached by the browser. The policy allows
 * exactly those model-file hosts, because blocking them silently turns semantic
 * matching into word matching (and `public/embed-worker.js` sends no text to
 * them, only the requests for the weights).
 */
const MODEL_HOSTS = [
  'https://huggingface.co',
  // Model files are served from a rotating set of CDN subdomains (cdn-lfs,
  // cas-bridge, the regional aws.cdn hosts), so the whole owned domain is
  // named rather than a list that goes stale.
  'https://*.huggingface.co',
  'https://*.hf.co',
].join(' ');

/**
 * The vendored transformers build loads onnxruntime-web from jsDelivr at a
 * pinned version. Self-hosting it was tried: the asyncify WASM it requires is
 * 26,861,777 bytes, over Cloudflare's 25 MiB per-asset limit, and the smaller
 * build is ABI-incompatible. So this one host serves code, and only this one.
 */
const RUNTIME_HOST = 'https://cdn.jsdelivr.net';

const CSP = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'self'",
  "form-action 'self'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "style-src 'self' 'unsafe-inline'",
  // `blob:` is for the runtime's own worker bootstrap, which it creates from a
  // blob URL; the inline scripts the pages already ship make it no weaker.
  `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob: ${RUNTIME_HOST}`,
  "worker-src 'self' blob:",
  `connect-src 'self' ${MODEL_HOSTS} ${RUNTIME_HOST}`,
  "frame-src 'self' blob: data:",
  "media-src 'self' data: blob:",
  "manifest-src 'self'",
].join('; ');

export const SECURITY_HEADERS = Object.freeze({
  'content-security-policy': CSP,
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'cross-origin-opener-policy': 'same-origin',
});

export const HSTS = 'max-age=31536000; includeSubDomains';

/**
 * Copy a response with the security headers attached. Headers are rebuilt
 * rather than mutated because asset and proxy responses carry an immutable
 * header guard, and `set-cookie` must stay split: joining two cookies with a
 * comma breaks both.
 */
export function harden(response, request) {
  if (!response) return response;

  const headers = new Headers();
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) headers.set(name, value);

  const cookies = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
  for (const [name, value] of response.headers) {
    if (name.toLowerCase() === 'set-cookie' && cookies.length) continue;
    headers.set(name, value);
  }
  for (const cookie of cookies) headers.append('set-cookie', cookie);

  // Local development is plain HTTP; sending HSTS there would pin the browser
  // to a scheme the dev server does not speak.
  if (new URL(request.url).protocol === 'https:') headers.set('strict-transport-security', HSTS);

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/** Paths the browser fetches as data, not as a document. */
export function isAssetPath(pathname) {
  return /\.(?:js|mjs|css|json|map|svg|png|jpe?g|webp|gif|ico|woff2?|ttf|txt|xml|wasm)$/i.test(pathname);
}

export function robots(origin) {
  const lines = [
    'User-agent: *',
    'Allow: /',
    // The app pages need a session and render no public content.
    'Disallow: /app',
    'Disallow: /home',
    'Disallow: /memories',
    'Disallow: /settings',
    'Disallow: /health',
    'Disallow: /api/',
    '',
    `Sitemap: ${origin}/sitemap.xml`,
    '',
  ];
  return new Response(lines.join('\n'), {
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=3600' },
  });
}

export function sitemap(origin) {
  const body = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>${origin}/</loc>
  </url>
</urlset>
`;
  return new Response(body, {
    headers: { 'content-type': 'application/xml; charset=utf-8', 'cache-control': 'public, max-age=3600' },
  });
}

/**
 * A 500 that depends on nothing: it is built in memory, so a request that fails
 * because the asset binding is broken still gets an answer. No error text is
 * echoed, because exception messages can carry request or credential details.
 */
export function serverError() {
  const body = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Something went wrong — Kiln</title>
</head>
<body style="margin:0;padding:48px 24px;font:16px/1.6 system-ui,-apple-system,sans-serif;color:#141518;background:#f8f8f4">
  <main style="max-width:34rem;margin:0 auto">
    <p style="font-size:13px;font-weight:600;color:#50535a;margin:0 0 20px">Kiln</p>
    <h1 style="font-size:2rem;line-height:1.15;margin:0 0 .75rem">Something went wrong on this request.</h1>
    <p style="margin:0 0 1.5rem;color:#50535a">Nothing was changed. Try the request again, or start from the site.</p>
    <p style="margin:0"><a href="/" style="color:#2547ff">Back to the site</a></p>
  </main>
</body>
</html>
`;
  return new Response(body, {
    status: 500,
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
  });
}

export function methodNotAllowed() {
  return new Response('Method not allowed', {
    status: 405,
    headers: { allow: 'GET, HEAD', 'content-type': 'text/plain; charset=utf-8' },
  });
}
