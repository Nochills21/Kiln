# Google sign-in

Kiln uses Google OAuth 2.0 directly in the Worker. There is no auth SDK and no
database: a small signed session cookie carries the Google identity, and the
OAuth state plus PKCE verifier travel in a short-lived signed cookie.

## Local loopback mode

A direct request to `localhost`, `127.0.0.1` or `::1` opens Kiln as a local
guest with the owner tools, without Google sign-in. This is for `npm run dev`:
the chat APIs, app pages, training, memory inspector and build tools all work
against the local D1 database and this browser's storage.

The bypass is intentionally narrow. It is decided from the request URL, not the
`Host` header, and it is refused when the request carries Cloudflare edge headers
(`cf-ray`, `cf-visitor`) or forwarding headers (`forwarded`, `x-forwarded-for`,
`x-forwarded-host`). A deployed Worker, a tunnel, or a reverse proxy therefore
still requires a real session. The local identity is a fixed synthetic account
(`sub: "local"`); it does not authenticate a remote user.

The local guest is an owner locally. `KILN_LOCAL_OWNER` is separate: it lets a
*signed-in* loopback account act as owner, and is not needed for local mode.

## What the flow does

1. `GET /api/auth/google/start` creates a random state and PKCE verifier, seals
   them into an HttpOnly cookie, and redirects to Google's authorization page.
2. Google returns to `GET /api/auth/google/callback`. The Worker checks the
   state cookie, exchanges the code at `oauth2.googleapis.com/token`, fetches
   the profile from `openidconnect.googleapis.com`, and requires a verified
   email.
3. The Worker seals `{ sub, email, name, picture, iat, exp }` into the
   `kiln_session` cookie. `GET /api/auth/me` reads it; `POST /api/auth/logout`
   clears it and records the moment in `session_cutoffs`.
4. Sessions last seven days. Rotating `AUTH_SECRET` invalidates every session.
   `KILN_REVOKED_SESSIONS` revokes by email and cutoff. A sign-out writes the
   account's cutoff to the `session_cutoffs` table, so a cookie copied before
   sign-out stops authenticating. Times are stored in milliseconds, so a session
   issued in the same millisecond as the sign-out survives — signing straight
   back in is not rejected by its own sign-out. On a deployment without D1
   bound only the cookie is cleared.

The session cookie is `HttpOnly`, `SameSite=Lax`, `Path=/`, and `Secure` on
HTTPS. The identity payload is signed, not encrypted. Auth responses are
`cache-control: no-store`; secrets never reach the browser or a log line.

## Create the Google client

1. Open [Google Cloud Console → Credentials](https://console.cloud.google.com/apis/credentials).
2. Create or choose a project, then configure the OAuth consent screen
   (External is fine for testing; add your Google account as a test user).
3. Create credentials → OAuth client ID → **Web application**.
4. Add the exact redirect URI:
   - Local: `http://localhost:8788/api/auth/google/callback`
   - Production: `https://your-domain.example/api/auth/google/callback`
5. Copy the client ID and client secret.

Google allows `http://localhost` and loopback IP redirect URIs during
development. The URI must match exactly, including the port and path. If the
dev server runs on another port, change it here and in `.dev.vars`.

## Configure the Worker

Create `.dev.vars` in the project root (already gitignored):

```ini
GOOGLE_CLIENT_ID=your-client-id.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=your-client-secret
AUTH_SECRET=replace-with-32-random-bytes
```

Generate the secret:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

Restart `npm run dev` and open `http://localhost:8788/app`. On loopback the app
opens directly in local mode; Google sign-in is optional. The marketing site is
served at `/`; a deployed app at `/app` shows the sign-in gate. `GET /api/auth/me`
returns `{ configured, missing, user, owner }`, so the UI can explain missing
values without exposing them; a loopback response includes a local user with
`local: true`.

For production:

```bash
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_CLIENT_SECRET
npx wrangler secret put AUTH_SECRET
```

Add the production redirect URI to the same Google client. If the Worker sits
behind a proxy whose public origin differs from the request origin, set
`GOOGLE_REDIRECT_URI` to the exact registered URI.

## Notes

- Chats and models are stored in this browser's `localStorage`, namespaced by
  Google account (`sub`) or the local bucket (`sub: "local"`). A legacy
  signed-out bucket and the pre-account `kiln.v1` data may remain in storage.
  On a deployed host, `/app` stays locked without a session and the other app
  pages redirect there. On direct loopback, local mode opens without a session.
  Nothing is sent to Kiln's servers, and signing out of a Google account returns
  to the locked gate rather than opening a guest session. Starting a new chat
  archives the previous conversation in the rail's Chat history list; selecting
  a saved chat restores it. Clearing site data deletes all of it. This
  namespacing separates histories inside Kiln; it is not encryption, so anyone
  with access to the browser profile or its storage can read the local data.
- On a deployed host, the chat, page builder, app builder, research path and
  owner resources all require a signed-in account. Direct loopback is the one
  exception, for local development. The marketing site at `/` is public.
- `AUTH_SECRET` must be at least 16 characters; use 32 random bytes.
- The signed-in account menu has **Clear local history**, with a confirmation
  step. It deletes only the current account's device-local chats and models,
  then starts that account fresh. Other accounts, signed-out history and the
  legacy `kiln.v1` backup stay untouched.
- Common failures: `redirect_uri_mismatch` means the registered URI differs
  from the request origin/port/path; `auth_error=state` means the state cookie
  expired or was tampered with; `auth_error=unverified` means Google did not
  report a verified email.
