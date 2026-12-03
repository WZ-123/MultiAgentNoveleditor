'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  AUTH_CODE_SECRET,
  INSTALLATION_ID_SECRET,
  OFFLINE_LEASE_SECRET,
  SessionManager,
} = require('../src/main/license/sessionManager');

function createStorageFixture() {
  const records = new Map([
    [AUTH_CODE_SECRET, 'old-code'],
    [INSTALLATION_ID_SECRET, 'a'.repeat(43)],
    [OFFLINE_LEASE_SECRET, 'old-offline-lease'],
  ]);
  const failures = { deleteLease: 0, writeAuthCode: 0 };
  const persistentWrites = [];
  const secrets = {
    async migratePlainRecords() { return { migrated: 0, blocked: false, unrecoverable: 0 }; },
    async getSecretStatus(id) {
      const value = records.get(id) || '';
      return {
        value,
        present: records.has(id),
        readable: Boolean(value),
        issue: value ? null : 'missing',
        revision: records.has(id) ? 1 : 0,
      };
    },
    async setSecret(id, value) {
      persistentWrites.push({ operation: 'set', id });
      if (id === AUTH_CODE_SECRET && failures.writeAuthCode > 0) {
        failures.writeAuthCode -= 1;
        throw Object.assign(new Error('synthetic auth-code write failure'), { code: 'EIO' });
      }
      records.set(id, String(value));
      return id;
    },
    async deleteSecret(id) {
      persistentWrites.push({ operation: 'delete', id });
      if (id === OFFLINE_LEASE_SECRET && failures.deleteLease > 0) {
        failures.deleteLease -= 1;
        throw Object.assign(new Error('synthetic lease deletion failure'), { code: 'EIO' });
      }
      records.delete(id);
    },
  };
  const options = {
    secrets,
    appConfig: {
      async readLegacyLicenseMaterial() { return {}; },
      async clearLegacyLicenseMaterial() {},
      async save() {},
    },
    fetch: async () => { throw new Error('unexpected network access'); },
  };
  return {
    records,
    failures,
    persistentWrites,
    createManager: () => new SessionManager(options),
  };
}

test('same-code setAuthCode preserves the offline lease and access cache without persistent writes', async () => {
  const fixture = createStorageFixture();
  const manager = fixture.createManager();
  const cachedAccess = { token: 'cached-access-token', claims: { scope: 'license:verify' } };
  manager.access = cachedAccess;

  assert.equal(await manager.setAuthCode('old-code'), true);

  assert.equal(fixture.records.get(AUTH_CODE_SECRET), 'old-code');
  assert.equal(fixture.records.get(OFFLINE_LEASE_SECRET), 'old-offline-lease');
  assert.equal(manager.access, cachedAccess);
  assert.deepEqual(fixture.persistentWrites, []);
});

test('auth-code replacement retries lease deletion after a failure and restart', async () => {
  const fixture = createStorageFixture();
  fixture.failures.deleteLease = 1;
  await assert.rejects(fixture.createManager().setAuthCode('new-code'), { code: 'EIO' });

  const restarted = fixture.createManager();
  await restarted.setAuthCode('new-code');

  assert.equal(fixture.records.get(AUTH_CODE_SECRET), 'new-code');
  assert.equal(fixture.records.has(OFFLINE_LEASE_SECRET), false);
});

test('auth-code write failure after lease deletion leaves a consistent state for restart and retry', async () => {
  const fixture = createStorageFixture();
  fixture.failures.writeAuthCode = 1;
  await assert.rejects(fixture.createManager().setAuthCode('new-code'), { code: 'EIO' });

  assert.equal(fixture.records.get(AUTH_CODE_SECRET), 'old-code');
  assert.equal(fixture.records.has(OFFLINE_LEASE_SECRET), false);
  const restarted = fixture.createManager();
  await restarted.setAuthCode('new-code');
  assert.equal(fixture.records.get(AUTH_CODE_SECRET), 'new-code');
  assert.equal(fixture.records.has(OFFLINE_LEASE_SECRET), false);
});
