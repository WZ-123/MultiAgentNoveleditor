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

test('checking for an update and skipping it keeps the check time and checkbox choice', async t => {
  const Module = require('node:module');
  const { Readable } = require('node:stream');
  const updater = { autoDownload: false, skipVersion: '', lastCheckAt: '' };
  const load = Module._load;
  t.mock.method(Module, '_load', function (name, ...args) {
    if (name === '../store/appConfig') return {
      load: async () => ({ updater: { ...updater } }),
      save: async patch => Object.assign(updater, patch.updater),
    };
    if (name === 'electron') return {
      app: { getVersion: () => '1.0.0' },
      dialog: { showMessageBox: async () => ({ response: 2, checkboxChecked: true }) },
    };
    if (name === 'node:https') return {
      get(url, options, callback) {
        const response = Readable.from([Buffer.from(JSON.stringify({ tag_name: 'v2.0.0' }))]);
        response.statusCode = 200;
        queueMicrotask(() => callback(response));
        return { on() {}, setTimeout() {} };
      },
    };
    return load.call(this, name, ...args);
  });
  const checker = require('../src/main/updater/versionChecker');
  const result = await checker.checkForUpdates({ force: true });
  assert.equal(result.skipped, true);
  assert.equal(updater.skipVersion, '2.0.0');
  assert.equal(updater.autoDownload, true);
  assert.ok(Number.isFinite(Date.parse(updater.lastCheckAt)));
});

test('opening and closing a project only updates the active project settings', async t => {
  const Module = require('node:module');
  const load = Module._load;
  const handlers = new Map();
  const project = { id: 'novel', dir: '/fixture/novel' };
  const config = { language: 'en', lastNovelId: null, lastNovelDir: null };
  t.mock.method(Module, '_load', function (name, ...args) {
    if (name === 'electron') return {
      ipcMain: { handle: (key, fn) => handlers.set(key, fn) },
      webContents: { getAllWebContents: () => [] },
    };
    if (name === '../store/appConfig') return {
      load: async () => ({ ...config }),
      save: async patch => {
        config.language = 'zh'; // A settings edit commits before the queued project selection.
        Object.assign(config, patch);
      },
    };
    if (name === '../store/novels') return { openNovel: async () => ({ entry: project, meta: {} }) };
    return load.call(this, name, ...args);
  });
  require('../src/main/ipc/novel').registerNovelIpc();
  assert.deepEqual(await handlers.get('mana:novel:open')({}, { id: project.id }), { ok: true, value: { entry: project, meta: {} } });
  assert.deepEqual(config, { language: 'zh', lastNovelId: project.id, lastNovelDir: project.dir });
  config.language = 'en';
  assert.deepEqual(await handlers.get('mana:novel:close')({}), { ok: true, value: true });
  assert.deepEqual(config, { language: 'zh', lastNovelId: null, lastNovelDir: null });
});
