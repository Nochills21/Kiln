/**
 * Digital Asset Links for the Android build.
 *
 * A Trusted Web Activity runs the site in the real browser only when Android
 * can verify that the app and the origin belong together. That proof is this
 * document: the app's package name plus the SHA-256 fingerprints of the
 * certificates it was signed with.
 *
 * Fingerprints live in the Worker environment (`KILN_ANDROID_SHA256`, comma
 * separated, colon-separated hex) because they change whenever the app is
 * signed with a different key, and a stale fingerprint is worse than none: it
 * looks configured while verification keeps failing.
 */

export const ANDROID_PACKAGE = 'dev.zaidthaersaadeh.kiln';

const FINGERPRINT = /^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/;

/** Accepts `AA:BB:…`, `aa:bb:…` or bare hex and normalises to the spec form. */
export function fingerprintsFrom(env) {
  return String(env?.KILN_ANDROID_SHA256 || '')
    .split(',')
    .map((value) => value.trim().toUpperCase().replace(/[^0-9A-F]/g, ''))
    .filter((hex) => hex.length === 64)
    .map((hex) => hex.match(/.{2}/g).join(':'))
    .filter((value) => FINGERPRINT.test(value));
}

/** One entry per app that should be trusted for this origin. */
export function assetLinksDocument(fingerprints) {
  return [
    {
      relation: ['delegate_permission/common.handle_all_urls'],
      target: {
        namespace: 'android_app',
        package_name: ANDROID_PACKAGE,
        sha256_cert_fingerprints: fingerprints,
      },
    },
  ];
}

/**
 * 404 until a fingerprint is configured: an empty relationship list would be
 * a document that claims to verify nothing.
 */
export function assetLinks(request, env) {
  const fingerprints = fingerprintsFrom(env);
  if (!fingerprints.length) return null;
  return new Response(JSON.stringify(assetLinksDocument(fingerprints), null, 2), {
    status: 200,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'public, max-age=300',
    },
  });
}
