/**
 * Device-local chat history, namespaced by account.
 *
 * Kiln never stores chats or models on its server. This module decides which
 * localStorage key belongs to the current Google account (Google's stable
 * `sub`), and reads/writes that bucket. Signed-out history is a separate
 * "guest" bucket, so signing in never mixes two accounts on the same device.
 *
 * The older `kiln.v1` key is read as a fallback for the guest bucket only.
 * It is left in place as a backup and is not copied into an account bucket.
 * Clearing the guest bucket records that dismissal so the backup cannot be
 * restored into the guest bucket by a later load.
 */

export const LEGACY_STORAGE_KEY = 'kiln.v1';
export const STORAGE_PREFIX = 'kiln.v2:';
export const LEGACY_CLEARED_KEY = 'kiln.v2:legacy-cleared';

/** The localStorage key for a signed-in Google user, or the guest bucket. */
export function accountStorageKey(user) {
  const sub = typeof user?.sub === 'string' ? user.sub.trim() : '';
  return `${STORAGE_PREFIX}${sub ? `acct:${sub}` : 'guest'}`;
}

/**
 * Reads a bucket. A missing guest bucket falls back to the pre-account
 * `kiln.v1` data so existing local history survives the upgrade, unless the
 * guest bucket was explicitly cleared.
 */
export function readStoredState(storage, key, { legacyKey = LEGACY_STORAGE_KEY } = {}) {
  if (!storage || typeof key !== 'string' || !key) return null;

  const parse = (value) => {
    if (!value) return null;
    try {
      return JSON.parse(value);
    } catch {
      return null;
    }
  };

  try {
    const current = parse(storage.getItem(key));
    if (current) return current;
    if (key === `${STORAGE_PREFIX}guest` && legacyKey && !legacyWasCleared(storage)) {
      return parse(storage.getItem(legacyKey));
    }
  } catch {
    // Storage can be blocked entirely (for example, hardened privacy mode).
    return null;
  }

  return null;
}

/**
 * Copies pre-account guest history into the namespaced guest bucket once.
 * Existing valid guest data wins; the legacy key is never modified.
 * Returns true only when a copy was written.
 */
export function migrateLegacyGuest(storage) {
  if (!storage || legacyWasCleared(storage)) return false;
  const guestKey = accountStorageKey(null);
  try {
    const current = storage.getItem(guestKey);
    if (current) {
      try {
        if (JSON.parse(current)) return false;
      } catch {
        /* corrupt guest bucket: recover from the legacy copy */
      }
    }
    const legacy = storage.getItem(LEGACY_STORAGE_KEY);
    if (!legacy) return false;
    const parsed = JSON.parse(legacy);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
    return writeStoredState(storage, guestKey, parsed);
  } catch {
    return false;
  }
}

/** Whether the guest bucket was deliberately cleared, suppressing the legacy fallback. */
function legacyWasCleared(storage) {
  try {
    return storage.getItem(LEGACY_CLEARED_KEY) === '1';
  } catch {
    return true;
  }
}

/** Writes a bucket with a schema version. Returns false if storage is blocked. */
export function writeStoredState(storage, key, payload) {
  if (!storage || typeof key !== 'string' || !key || !payload) return false;
  try {
    storage.setItem(key, JSON.stringify({ ...payload, version: 2 }));
    return true;
  } catch {
    return false;
  }
}

/** Removes one bucket. Other keys, including the legacy backup, are untouched. */
export function removeStoredState(storage, key) {
  if (!storage || typeof key !== 'string' || !key) return false;
  try {
    storage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

/**
 * Clears one bucket. Clearing the guest bucket also records that the legacy
 * backup was deliberately dismissed, so a later guest load cannot resurrect
 * it. The legacy key itself is left in place as a backup.
 */
export function clearStoredState(storage, key) {
  if (!storage || typeof key !== 'string' || !key) return false;
  if (key === accountStorageKey(null)) {
    try {
      storage.setItem(LEGACY_CLEARED_KEY, '1');
    } catch {
      return false;
    }
  }
  return removeStoredState(storage, key);
}
