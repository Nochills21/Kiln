import test from 'node:test';
import assert from 'node:assert/strict';

import {
  LEGACY_CLEARED_KEY,
  LEGACY_STORAGE_KEY,
  clearStoredState,
  migrateLegacyGuest,
  STORAGE_PREFIX,
  accountStorageKey,
  readStoredState,
  removeStoredState,
  writeStoredState,
} from '../public/account-storage.js';

class MemoryStorage {
  constructor(entries = {}) {
    this.items = new Map(Object.entries(entries));
  }
  getItem(key) {
    return this.items.has(key) ? this.items.get(key) : null;
  }
  setItem(key, value) {
    this.items.set(key, String(value));
  }
  removeItem(key) {
    this.items.delete(key);
  }
}

test('each Google account gets its own key and guests get a separate bucket', () => {
  assert.equal(accountStorageKey(null), `${STORAGE_PREFIX}guest`);
  assert.equal(accountStorageKey({}), `${STORAGE_PREFIX}guest`);
  assert.equal(accountStorageKey({ sub: 'google-123' }), `${STORAGE_PREFIX}acct:google-123`);
  assert.equal(accountStorageKey({ sub: '  google-456  ' }), `${STORAGE_PREFIX}acct:google-456`);
  assert.notEqual(accountStorageKey({ sub: 'google-123' }), accountStorageKey({ sub: 'google-456' }));
});

test('email is not used as the account identity', () => {
  const first = accountStorageKey({ sub: 'google-123', email: 'old@example.com' });
  const second = accountStorageKey({ sub: 'google-123', email: 'new@example.com' });
  assert.equal(first, second);
  assert.doesNotMatch(first, /example\.com/);
});

test('existing kiln.v1 history is the guest fallback, never an account fallback', () => {
  const legacy = { models: [{ id: 'm1', name: 'Local' }], convos: { m1: { messages: [] } }, activeId: 'm1' };
  const storage = new MemoryStorage({ [LEGACY_STORAGE_KEY]: JSON.stringify(legacy) });

  assert.deepEqual(readStoredState(storage, accountStorageKey(null)), legacy);
  assert.equal(readStoredState(storage, accountStorageKey({ sub: 'google-123' })), null);
});

test('legacy guest history is copied forward once and the original is kept', () => {
  const legacy = {
    models: [{ id: 'legacy-model', name: 'Legacy model' }],
    convos: { 'legacy-model': { messages: [] } },
    activeId: 'legacy-model',
  };
  const storage = new MemoryStorage({ [LEGACY_STORAGE_KEY]: JSON.stringify(legacy) });
  const guestKey = accountStorageKey(null);

  assert.equal(migrateLegacyGuest(storage), true);
  assert.deepEqual(JSON.parse(storage.getItem(guestKey)), { ...legacy, version: 2 });
  assert.equal(storage.getItem(LEGACY_STORAGE_KEY), JSON.stringify(legacy));

  assert.equal(migrateLegacyGuest(storage), false);
  assert.deepEqual(JSON.parse(storage.getItem(guestKey)).models, legacy.models);
});

test('clearing the guest bucket dismisses the legacy fallback without deleting its backup', () => {
  const legacy = {
    models: [{ id: 'legacy-model', name: 'Legacy model' }],
    convos: { 'legacy-model': { messages: [] } },
    activeId: 'legacy-model',
  };
  const guest = {
    models: [{ id: 'guest-model', name: 'Guest model' }],
    convos: { 'guest-model': { messages: [] } },
    activeId: 'guest-model',
  };
  const guestKey = accountStorageKey(null);
  const storage = new MemoryStorage({
    [LEGACY_STORAGE_KEY]: JSON.stringify(legacy),
    [guestKey]: JSON.stringify(guest),
  });

  assert.equal(clearStoredState(storage, guestKey), true);
  assert.equal(storage.getItem(guestKey), null);
  assert.equal(storage.getItem(LEGACY_CLEARED_KEY), '1');
  assert.equal(storage.getItem(LEGACY_STORAGE_KEY), JSON.stringify(legacy));
  assert.equal(readStoredState(storage, guestKey), null);
  assert.equal(migrateLegacyGuest(storage), false);
  assert.equal(storage.getItem(guestKey), null);
});

test('two accounts cannot read or overwrite each other', () => {
  const storage = new MemoryStorage();
  const first = accountStorageKey({ sub: 'google-123' });
  const second = accountStorageKey({ sub: 'google-456' });

  assert.equal(writeStoredState(storage, first, { models: [], convos: {}, activeId: null, account: 'first' }), true);
  assert.deepEqual(readStoredState(storage, first), {
    models: [],
    convos: {},
    activeId: null,
    account: 'first',
    version: 2,
  });
  assert.equal(readStoredState(storage, second), null);

  assert.equal(writeStoredState(storage, second, { models: [], convos: {}, activeId: null, account: 'second' }), true);
  assert.equal(readStoredState(storage, first).account, 'first');
  assert.equal(readStoredState(storage, second).account, 'second');
});

test('clearing one bucket leaves every other account and the legacy backup untouched', () => {
  const first = accountStorageKey({ sub: 'google-123' });
  const second = accountStorageKey({ sub: 'google-456' });
  const guest = accountStorageKey(null);
  const legacy = { models: [{ id: 'legacy' }], convos: {}, activeId: 'legacy' };
  const storage = new MemoryStorage();

  assert.equal(writeStoredState(storage, first, { models: [{ id: 'first' }], convos: {}, activeId: 'first' }), true);
  assert.equal(writeStoredState(storage, second, { models: [{ id: 'second' }], convos: {}, activeId: 'second' }), true);
  assert.equal(writeStoredState(storage, guest, { models: [{ id: 'guest' }], convos: {}, activeId: 'guest' }), true);
  storage.setItem(LEGACY_STORAGE_KEY, JSON.stringify(legacy));

  assert.equal(removeStoredState(storage, first), true);
  assert.equal(storage.getItem(first), null);
  assert.equal(readStoredState(storage, second).models[0].id, 'second');
  assert.equal(readStoredState(storage, guest).models[0].id, 'guest');
  assert.equal(storage.getItem(LEGACY_STORAGE_KEY), JSON.stringify(legacy));
});

test('corrupt or unavailable storage resolves to null or false instead of throwing', () => {
  const corrupt = new MemoryStorage({ [accountStorageKey(null)]: '{not json' });
  assert.equal(readStoredState(corrupt, accountStorageKey(null)), null);

  const blocked = {
    getItem() {
      throw new Error('blocked');
    },
    setItem() {
      throw new Error('blocked');
    },
    removeItem() {
      throw new Error('blocked');
    },
  };
  assert.equal(readStoredState(blocked, accountStorageKey(null)), null);
  assert.equal(writeStoredState(blocked, accountStorageKey(null), { models: [] }), false);
  assert.equal(removeStoredState(blocked, accountStorageKey(null)), false);
  assert.equal(clearStoredState(blocked, accountStorageKey(null)), false);
  assert.equal(migrateLegacyGuest(blocked), false);
});
