/**
 * The production HTTP surface.
 *
 * Every response the Worker returns passes through `harden`, so the headers a
 * deployment needs are set once instead of in each route. The policy allows the
 * inline bootstrap scripts and inline styles the shipped pages already use;
 * it forbids anything the product does not do (external scripts, external
 * connections, form posts, plugins).
 *
 * `frame-ancestors 'self'` rather than 'none': the studio preview embeds a
 * sandboxed srcdoc document, and its policy is inherited from this one.
 */

const CSP = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'self'",
  "form-action 'self'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "style-src 'self' 'unsafe-inline'",
  // Inline scripts are used by the shipped pages and by preview documents;
  // no external script or connect host is allowed.
  "script-src 'self' 'unsafe-inline'",
  "worker-src 'self'",
  "connect-src 'self'",
  "frame-src 'self' blob: data:",
  "media-src 'self' data: blob:",
  "manifest-src 'self'",
].join('; ');

export const SECURITY_HEADERS = Object.freeze({
  'content-security-policy': CSP,
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(), microphone=(self), geolocation=(), payment=(), usb=()',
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
