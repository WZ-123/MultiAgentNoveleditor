'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

async function checkSecretFile(root, secrets) {
  const file = path.join(root, 'secrets.json');
  const key = 'provider:legacy-provider:api-key';
  const original = { records: { [key]: { plain: true, value: 'fixture' }, old: { plain: false, value: 'legacy' } } };
  await fs.writeFile(file, JSON.stringify(original));
  assert.equal(await secrets.getSecret(key), 'fixture');
  assert.equal((await secrets.getSecretStatus('old')).issue, 'legacy-encrypted-record');
  await secrets.deleteSecret(key);
  await secrets.migratePlainRecords();
  assert.equal((await secrets.getSecretStatus(key)).present, false, 'deleted provider must not be recovered');
  assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')).records[key], { deleted: true, revision: 2 });

  for (const id of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
    assert.deepEqual(await secrets.getSecretStatus(id), {
      value: '', present: false, readable: false, issue: 'missing', revision: 0,
    });
    assert.equal(await secrets.setSecret(id, 'fixture-one'), id);
    assert.equal(await secrets.getSecret(id), 'fixture-one');
    assert.ok((await secrets.listSecretIds()).includes(id));
    assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')).records[id], {
      plain: true, localOnly: true, value: 'fixture-one', revision: 1,
    });
    await secrets.deleteSecret(id);
    assert.equal((await secrets.listSecretIds()).includes(id), false);
    await secrets.setSecret(id, 'fixture-two');
    assert.equal((await secrets.getSecretStatus(id)).revision, 3);
  }
  await secrets.setSecret('empty', '');
  assert.equal((await secrets.getSecretStatus('empty')).issue, 'empty');
  await secrets.setSecret('numeric', 123);
  assert.equal(await secrets.getSecret('numeric'), '123');

  for (const invalid of [
    null, [], 'bad', {}, { schemaVersion: 2, records: [] }, { records: null }, { records: 'bad' },
    { schemaVersion: 3, records: {} }, { schemaVersion: '3', records: {} }, { schemaVersion: [2], records: {} },
    { records: { bad: null } }, { records: { bad: [] } }, { records: { bad: { plain: true, value: {} } } },
    { records: { bad: { deleted: true, revision: -1 } } },
  ]) {
    const bytes = JSON.stringify(invalid) + '\n';
    await fs.writeFile(file, bytes);
    for (const operation of [
      () => secrets.getSecretStatus(key), () => secrets.listSecretIds(),
      () => secrets.setSecret(key, 'fixture-write'), () => secrets.deleteSecret(key), () => secrets.migratePlainRecords(),
    ]) {
      await assert.rejects(operation);
      assert.equal(await fs.readFile(file, 'utf8'), bytes);
    }
  }
  const broken = '{"records": { "private-fixture": invalid }}';
  await fs.writeFile(file, broken);
  await assert.rejects(secrets.setSecret(key, 'fixture'), error =>
    error instanceof SyntaxError && !error.message.includes('private-fixture'));
  assert.equal(await fs.readFile(file, 'utf8'), broken);
  await fs.writeFile(file, JSON.stringify({ ...original, schemaVersion: '2' }));
  await secrets.setSecret('after-error', 'fixture');
  assert.equal(await secrets.getSecret('after-error'), 'fixture');
  assert.equal(await secrets.getSecret(key), 'fixture');
}

async function run() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-secret-local-'));
  const previousRoot = process.env.MANA_USER_DATA_ROOT;
  process.env.MANA_USER_DATA_ROOT = root;
  const secrets = require('../src/main/store/secrets');
  try {
    await secrets.setSecret('test:provider', 'local-value');
    const status = await secrets.getSecretStatus('test:provider');
    assert.equal(status.readable, true);
    assert.equal(status.value, 'local-value');
    const stored = JSON.parse(await fs.readFile(path.join(root, 'secrets.json'), 'utf8'));
    assert.deepEqual(stored.records['test:provider'], {
      plain: true, localOnly: true, value: 'local-value', revision: 1,
    });
    if (process.platform !== 'win32') {
      const mode = (await fs.stat(path.join(root, 'secrets.json'))).mode & 0o777;
      assert.equal(mode, 0o600);
    }
    const state = await secrets.status();
    assert.equal(state.storageMode, 'local-plaintext');
    assert.equal(state.encryptionAvailable, false);

    await fs.writeFile(path.join(root, 'providers.json'), JSON.stringify({
      providers: [{ id: 'legacy-provider', apiKey: 'recovered-value' }],
    }), 'utf8');
    const beforeMigration = JSON.parse(await fs.readFile(path.join(root, 'secrets.json'), 'utf8'));
    beforeMigration.records['provider:legacy-provider:api-key'] = { plain: false, value: 'obsolete-ciphertext', revision: 3 };
    beforeMigration.records['license:offline-lease'] = { plain: false, value: 'obsolete-ciphertext', revision: 2 };
    await fs.writeFile(path.join(root, 'secrets.json'), JSON.stringify(beforeMigration), { mode: 0o600 });
    const migration = await secrets.migratePlainRecords();
    assert.deepEqual(migration, { migrated: 1, blocked: false, unrecoverable: 1 });
    assert.equal((await secrets.getSecretStatus('provider:legacy-provider:api-key')).value, 'recovered-value');
    assert.equal((await secrets.getSecretStatus('license:offline-lease')).issue, 'legacy-encrypted-record');
    await checkSecretFile(root, secrets);
    if (process.platform !== 'win32') {
      assert.equal((await fs.stat(root)).mode & 0o777, 0o700);
      assert.equal((await fs.stat(path.join(root, 'secrets.json'))).mode & 0o777, 0o600);
    }
    console.log('TEST_PASS secrets-local-plaintext-regression');
  } finally {
    if (previousRoot == null) delete process.env.MANA_USER_DATA_ROOT;
    else process.env.MANA_USER_DATA_ROOT = previousRoot;
    await fs.rm(root, { recursive: true, force: true });
  }
}

if (require.main === module) run().catch((error) => {
  console.error(`TEST_FAIL secrets-local-plaintext-regression: ${error.stack || error}`);
  process.exitCode = 1;
});

module.exports = { run };
