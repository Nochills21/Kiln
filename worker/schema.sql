-- Daily request limits. An isolate's memory dies with it, so a counter kept
-- there turns an 80/day cap into 80 per isolate lifetime. One row per key per
-- day makes the cap hold across recycles and instances.

CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT PRIMARY KEY,
  day TEXT NOT NULL,
  count INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS rate_limits_day ON rate_limits (day);

-- Sign-out cutoffs. Sessions are signed cookies with no server state, so
-- clearing the cookie only asks one browser to forget a session; a copy made
-- before sign-out would keep working until it expired. Each sign-out records
-- the moment here, and a session issued before it stops authenticating.

CREATE TABLE IF NOT EXISTS session_cutoffs (
  email TEXT PRIMARY KEY,
  cutoff INTEGER NOT NULL
);

-- Shared learning: per-account opt-in plus a moderated queue of pairs.
-- A pair is retrievable by chat only while its status is 'approved'.

CREATE TABLE IF NOT EXISTS learning_opt_in (
  user_sub TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS learned_pairs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_sub TEXT NOT NULL,
  user_email TEXT NOT NULL,
  prompt TEXT NOT NULL,
  answer TEXT NOT NULL,
  prompt_hash TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  created_at INTEGER NOT NULL,
  reviewed_at INTEGER,
  reviewed_by TEXT
);

CREATE INDEX IF NOT EXISTS learned_pairs_status ON learned_pairs (status, id DESC);

-- Published sites: one generated HTML document per row, owned by an account
-- and served at /s/<id> from an opaque-origin sandbox.

CREATE TABLE IF NOT EXISTS sites (
  id TEXT PRIMARY KEY,
  user_sub TEXT NOT NULL,
  title TEXT NOT NULL,
  html TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS sites_by_user ON sites (user_sub, updated_at DESC);
