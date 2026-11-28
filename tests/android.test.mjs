import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import worker from '../worker/index.js';
import { ANDROID_PACKAGE, assetLinks, fingerprintsFrom } from '../worker/applinks.js';

/**
 * The Android build is only a real app rather than a browser tab when Android
 * can verify it against this origin. That makes two things load-bearing: the
 * asset link document, and the fact that the Android project points at the same
 * host and package the document claims.
 */

const ANDROID = path.join(process.cwd(), 'android');
const read = (file) => fs.readFileSync(path.join(ANDROID, file), 'utf8');

const FINGERPRINT = 'AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89';

test('a fingerprint is accepted in any of its written forms', () => {
  const bare = FINGERPRINT.replace(/:/g, '').toLowerCase();
  assert.deepEqual(fingerprintsFrom({ KILN_ANDROID_SHA256: FINGERPRINT }), [FINGERPRINT]);
  assert.deepEqual(fingerprintsFrom({ KILN_ANDROID_SHA256: bare }), [FINGERPRINT]);
  assert.deepEqual(fingerprintsFrom({ KILN_ANDROID_SHA256: ` ${FINGERPRINT} ,` }), [FINGERPRINT]);
  assert.deepEqual(fingerprintsFrom({}), []);
  assert.deepEqual(fingerprintsFrom({ KILN_ANDROID_SHA256: 'not-a-fingerprint' }), []);
});

test('assetlinks.json is a 404 until an app certificate is configured', async () => {
  assert.equal(assetLinks(new Request('https://kiln.example/x'), {}), null);

  const response = assetLinks(new Request('https://kiln.example/.well-known/assetlinks.json'), {
    KILN_ANDROID_SHA256: FINGERPRINT,
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /application\/json/);
  const body = await response.json();
  assert.deepEqual(body, [
    {
      relation: ['delegate_permission/common.handle_all_urls'],
      target: {
        namespace: 'android_app',
        package_name: ANDROID_PACKAGE,
        sha256_cert_fingerprints: [FINGERPRINT],
      },
    },
  ]);
});

test('the Worker serves the asset link at the path Android checks', async () => {
  const missing = await worker.fetch(
    new Request('https://kiln.example/.well-known/assetlinks.json'),
    {},
  );
  assert.equal(missing.status, 404);

  const served = await worker.fetch(
    new Request('https://kiln.example/.well-known/assetlinks.json'),
    { KILN_ANDROID_SHA256: FINGERPRINT },
  );
  assert.equal(served.status, 200);
  const [entry] = await served.json();
  assert.equal(entry.target.site, undefined, 'an android_app target needs no site field');
  assert.equal(entry.target.package_name, ANDROID_PACKAGE);

  const wrongMethod = await worker.fetch(
    new Request('https://kiln.example/.well-known/assetlinks.json', { method: 'POST' }),
    { KILN_ANDROID_SHA256: FINGERPRINT },
  );
  assert.equal(wrongMethod.status, 405);
});

test('the Android project wraps the deployed Kiln', () => {
  const strings = read('app/src/main/res/values/strings.xml');
  const manifest = read('app/src/main/AndroidManifest.xml');
  const gradle = read('app/build.gradle');

  // The app opens the deployed origin, and the asset statement scopes it there.
  assert.match(strings, /<string name="launch_url">https:\/\/kiln\.zaidthaersaadeh\.workers\.dev\/app<\/string>/);
  // The asset statement is JSON inside an XML string, so its quotes are escaped.
  assert.match(strings, /site\\":\\"https:\/\/kiln\.zaidthaersaadeh\.workers\.dev/);

  // The package the asset link document names is the package Android installs.
  assert.match(gradle, new RegExp(`applicationId '${ANDROID_PACKAGE.replace(/\./g, '\\.')}'`));
  assert.match(gradle, new RegExp(`namespace '${ANDROID_PACKAGE.replace(/\./g, '\\.')}'`));

  // Without autoVerify the asset link is never consulted.
  assert.match(manifest, /<intent-filter android:autoVerify="true">/);
  assert.match(manifest, /android:host="kiln\.zaidthaersaadeh\.workers\.dev"/);
  // A WebView fallback would break Google sign-in, so it must stay Custom Tabs.
  assert.match(manifest, /android.support.customtabs.trusted.FALLBACK_TYPE"\s+android:value="customtabs"/);
});
