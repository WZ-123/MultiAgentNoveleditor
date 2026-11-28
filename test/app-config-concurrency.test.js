'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const json = require('../src/main/store/jsonStore');
const configPath = require.resolve('../src/main/store/appConfig');

for (const operation of ['load', 'clearLegacyLicenseMaterial']) {
  test(operation + ' cannot revert a concurrent settings change', async t => {
    let stored = { schemaVersion: 1, language: 'en', license: { authCode: 'legacy-fixture' } };
    let holdFirstWrite = true;
    const entered = Promise.withResolvers();
    const resume = Promise.withResolvers();
    t.mock.method(require('../src/main/store/paths'), 'paths', () => ({ appConfig: 'app-config.json' }));
    t.mock.method(json, 'readJson', async () => structuredClone(stored));
    t.mock.method(json, 'writeJson', async (file, value) => {
      if (holdFirstWrite) {
        holdFirstWrite = false;
        entered.resolve();
        await resume.promise;
      }
      stored = structuredClone(value);
    });
    delete require.cache[configPath];
    t.after(() => { delete require.cache[configPath]; });
    const config = require(configPath);
    const cleanup = config[operation]();
    await entered.promise;
    const saving = config.save({ language: 'zh', updater: { autoDownload: true } });
    await new Promise(resolve => setImmediate(resolve));
    resume.resolve();
    const [cleaned, saved] = await Promise.all([cleanup, saving]);
    assert.deepEqual(stored, saved);
    assert.equal(stored.language, 'zh');
    assert.equal(stored.updater.autoDownload, true);
    assert.equal(stored.license.authCode, undefined);
    if (operation === 'clearLegacyLicenseMaterial') assert.equal(cleaned, true);
  });
}

test('app settings use the persisted file for cleanup, public reads and partial saves', async t => {
  const fs = require('node:fs/promises');
  const os = require('node:os');
  const path = require('node:path');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-app-config-'));
  const file = path.join(dir, 'app-config.json');
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  t.mock.method(require('../src/main/store/paths'), 'paths', () => ({ appConfig: file }));
  delete require.cache[configPath];
  t.after(() => { delete require.cache[configPath]; });
  const config = require(configPath);

  assert.equal(await config.clearLegacyLicenseMaterial(), false);
  await assert.rejects(fs.stat(file), { code: 'ENOENT' });
  await fs.writeFile(file, JSON.stringify({ license: { authCode: 'legacy-fixture' } }));
  assert.equal((await config.readLegacyLicenseMaterial()).authCode, 'legacy-fixture');
  assert.equal(await config.clearLegacyLicenseMaterial(), true);
  assert.equal((await config.readLegacyLicenseMaterial()).authCode, '');
  await Promise.all([
    config.loadPublic(),
    config.save({ language: 'zh', feishuSync: { relayApiKey: 'relay-fixture' } }),
    config.save({ updater: { autoDownload: true } }),
  ]);
  const publicConfig = await config.loadPublic();
  assert.equal(publicConfig.language, 'zh');
  assert.equal(publicConfig.updater.autoDownload, true);
  assert.equal(publicConfig.feishuSync.relayApiKey, undefined);
  assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), await config.load());
});
