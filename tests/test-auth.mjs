import { createHmac } from 'node:crypto';

export const AUTH_ENV = {
  GOOGLE_CLIENT_ID: 'test-client.apps.googleusercontent.com',
  GOOGLE_CLIENT_SECRET: 'test-client-secret',
  AUTH_SECRET: 'test-auth-secret-0123456789',
};

export function sessionCookie({ email = 'tester@example.com', sub = 'google-tester' } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const encoded = Buffer.from(
    JSON.stringify({
      v: 1,
      sub,
      email,
      name: 'Test Maker',
      picture: '',
      iat: now,
      exp: now + 60 * 60,
    }),
  ).toString('base64url');
  const signature = createHmac('sha256', AUTH_ENV.AUTH_SECRET)
    .update(encoded)
    .digest('base64url');
  return `kiln_session=${encoded}.${signature}`;
}

export function withSession(request, cookie) {
  const headers = new Headers(request.headers);
  headers.set('cookie', cookie);
  return new Request(request, { headers });
}
