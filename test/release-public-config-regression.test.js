'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { configPath, FILE_NAME, loadReleasePublicConfig, validateReleasePublicConfig } = require('../src/main/release/publicConfig');

const PUBLIC_KEY = {
  kty: 'EC', crv: 'P-256', kid: 'active-1', x: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', y: 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB',
};

async function withPackagedRuntime(resourcesPath, run) {
  const electronPath = require.resolve('electron');
  const previousElectron = require.cache[electronPath];
  const previousResources = Object.getOwnPropertyDescriptor(process, 'resourcesPath');
  require.cache[electronPath] = { exports: { app: { isPackaged: true } } };
  Object.defineProperty(process, 'resourcesPath', { configurable: true, value: resourcesPath });
  try { return await run(); }
  finally {
    if (previousElectron) require.cache[electronPath] = previousElectron;
    else delete require.cache[electronPath];
    if (previousResources) Object.defineProperty(process, 'resourcesPath', previousResources);
    else delete process.resourcesPath;
  }
}

async function run() {
  const valid = validateReleasePublicConfig({
    schemaVersion: 1,
    environment: 'production',
    relayBaseUrl: 'https://relay.example.test/',
    minimumClientVersion: '0.0.9',
    jwks: { keys: [PUBLIC_KEY] },
  });
  assert.equal(valid.relayBaseUrl, 'https://relay.example.test');
  assert.equal(valid.jwks.keys[0].d, undefined);
  assert.throws(() => validateReleasePublicConfig({ ...valid, relayBaseUrl: 'http://relay.example.test' }), (error) => error.code === 'release_config_invalid');
  assert.throws(() => validateReleasePublicConfig({ ...valid, relayBaseUrl: 'https://user:secret@relay.example.test' }), (error) => error.code === 'release_config_invalid');
  assert.throws(() => validateReleasePublicConfig({ ...valid, jwks: { keys: [{ ...PUBLIC_KEY, d: 'private' }] } }), (error) => error.code === 'release_config_invalid');

  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-public-config-'));
  const file = path.join(root, 'release-public-config.json');
  await fs.writeFile(file, JSON.stringify(valid));
  assert.deepEqual(await loadReleasePublicConfig({ path: file }), valid);
  await assert.rejects(() => loadReleasePublicConfig({ path: path.join(root, 'missing.json') }), (error) => error.code === 'release_config_missing');

  const packagedRoot = path.join(root, 'packaged-resources');
  const packagedFile = path.join(packagedRoot, FILE_NAME);
  const packaged = { ...valid, relayBaseUrl: 'https://packaged.relay.example.test' };
  await fs.mkdir(packagedRoot);
  await fs.writeFile(packagedFile, JSON.stringify(packaged));
  const previousConfig = process.env.MANA_RELEASE_PUBLIC_CONFIG;
  process.env.MANA_RELEASE_PUBLIC_CONFIG = file;
  try {
    await withPackagedRuntime(packagedRoot, async () => {
      assert.equal(configPath(), packagedFile);
      assert.equal(configPath({ path: file }), packagedFile);
      assert.deepEqual(await loadReleasePublicConfig({ path: file }), packaged);
      await fs.writeFile(packagedFile, JSON.stringify({ ...packaged, relayBaseUrl: 'http://127.0.0.1:8789' }));
      await assert.rejects(
        () => loadReleasePublicConfig({ allowLocalHttp: true }),
        (error) => error.code === 'release_config_invalid',
      );
    });
  } finally {
    if (previousConfig === undefined) delete process.env.MANA_RELEASE_PUBLIC_CONFIG;
    else process.env.MANA_RELEASE_PUBLIC_CONFIG = previousConfig;
  }
  await fs.rm(root, { recursive: true, force: true });
  console.log('TEST_PASS release-public-config-regression');
}

if (require.main === module) run().catch((error) => {
  console.error(`TEST_FAIL release-public-config-regression: ${error.stack || error}`);
  process.exitCode = 1;
});

module.exports = { run };
