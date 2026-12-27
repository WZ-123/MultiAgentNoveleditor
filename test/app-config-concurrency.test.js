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

async function createConfigFixture(t) {
  const fs = require('node:fs/promises');
  const os = require('node:os');
  const path = require('node:path');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-app-config-'));
  const file = path.join(dir, 'app-config.json');
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  t.mock.method(require('../src/main/store/paths'), 'paths', () => ({ appConfig: file }));
  delete require.cache[configPath];
  t.after(() => { delete require.cache[configPath]; });
  return { config: require(configPath), file, fs };
}

function configEntryPoints(config) {
  return [
    ['load', () => config.load()],
    ['loadPublic', () => config.loadPublic()],
    ['save', () => config.save({ language: 'zh', license: { authCode: 'patch-secret' } })],
    ['readLegacyLicenseMaterial', () => config.readLegacyLicenseMaterial()],
    ['clearLegacyLicenseMaterial', () => config.clearLegacyLicenseMaterial()],
  ];
}

test('all config readers reject non-object JSON without changing any bytes', async t => {
  const { config, file, fs } = await createConfigFixture(t);
  for (const value of [null, [], 'corrupted-content', 7, true]) {
    for (const [operation, run] of configEntryPoints(config)) {
      await fs.writeFile(file, JSON.stringify(value));
      const before = await fs.readFile(file);
      await assert.rejects(run(), error => {
        assert.equal(error.message, 'App config must be a JSON object');
        assert.equal(error.message.includes(file), false);
        assert.equal(error.message.includes('patch-secret'), false);
        return true;
      }, operation);
      assert.deepEqual(await fs.readFile(file), before, operation);
    }
  }
});

test('all config readers reject future numeric and numeric-string versions without migration', async t => {
  const { config, file, fs } = await createConfigFixture(t);
  for (const schemaVersion of [8, '8']) {
    for (const [operation, run] of configEntryPoints(config)) {
      await fs.writeFile(file, JSON.stringify({
        schemaVersion,
        futureOnly: { retained: 'future-content' },
        license: { authCode: 'future-license-secret' },
      }, null, 2) + '\n');
      const before = await fs.readFile(file);
      await assert.rejects(run(), error => {
        assert.equal(error.message, 'App config schema version is newer than this application supports');
        assert.equal(error.message.includes(file), false);
        assert.equal(error.message.includes('future-license-secret'), false);
        assert.equal(error.message.includes('patch-secret'), false);
        return true;
      }, operation);
      assert.deepEqual(await fs.readFile(file), before, operation);
    }
  }
});

test('a missing config still initializes defaults and has no legacy material to clear', async t => {
  const { config, file, fs } = await createConfigFixture(t);
  assert.deepEqual(await config.readLegacyLicenseMaterial(), {
    authCode: '', relayUrl: '', relayApiKey: '', deviceId: '', verifiedUntil: '',
  });
  assert.equal(await config.clearLegacyLicenseMaterial(), false);
  await assert.rejects(fs.stat(file), { code: 'ENOENT' });
  const loaded = await config.load();
  assert.equal(loaded.schemaVersion, config.SCHEMA_VERSION);
  assert.equal(loaded.language, 'system');
  assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), loaded);
});

test('legacy and unversioned objects retain their settings during migration', async t => {
  const { config, file, fs } = await createConfigFixture(t);
  for (const schemaVersion of [1, '1', undefined]) {
    const raw = { language: 'en', license: { authCode: 'legacy-fixture' } };
    if (schemaVersion !== undefined) raw.schemaVersion = schemaVersion;
    await fs.writeFile(file, JSON.stringify(raw));
    const loaded = await config.load();
    assert.equal(loaded.schemaVersion, config.SCHEMA_VERSION);
    assert.equal(loaded.language, 'en');
    assert.equal(loaded.license.authCode, undefined);
    assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), loaded);
  }
});

test('all config readers preserve JSON syntax errors without changing any bytes', async t => {
  const { config, file, fs } = await createConfigFixture(t);
  const before = Buffer.from('{"schemaVersion":7,"license":');
  for (const [operation, run] of configEntryPoints(config)) {
    await fs.writeFile(file, before);
    await assert.rejects(run(), SyntaxError, operation);
    assert.deepEqual(await fs.readFile(file), before, operation);
  }
});

test('all config readers propagate file access errors without creating a file', async t => {
  const failure = new Error('fixture file access failure');
  failure.code = 'EACCES';
  t.mock.method(json, 'readJson', async () => { throw failure; });
  const { config, file, fs } = await createConfigFixture(t);
  for (const [operation, run] of configEntryPoints(config)) {
    await assert.rejects(run(), error => error === failure, operation);
  }
  await assert.rejects(fs.stat(file), { code: 'ENOENT' });
});

function createVersionCheckerFixture(t, { updater, release = { tag_name: 'v2.0.0' } }) {
  const Module = require('node:module');
  const { Readable } = require('node:stream');
  const checkerPath = require.resolve('../src/main/updater/versionChecker');
  const load = Module._load;
  const messageBoxes = [];
  const errorBoxes = [];
  let fetches = 0;
  t.mock.method(Module, '_load', function (name, ...args) {
    if (name === '../store/appConfig') return {
      load: async () => ({ updater: { ...updater } }),
      save: async patch => Object.assign(updater, patch.updater),
    };
    if (name === 'electron') return {
      app: { getVersion: () => '1.0.0' },
      dialog: {
        showMessageBox: async options => {
          messageBoxes.push(options);
          return { response: 1, checkboxChecked: updater.autoDownload };
        },
        showErrorBox: (...args) => errorBoxes.push(args),
      },
      shell: { openExternal: async () => {} },
    };
    if (name === 'node:https') return {
      get(url, options, callback) {
        fetches++;
        const response = Readable.from([Buffer.from(JSON.stringify(release))]);
        response.statusCode = 200;
        queueMicrotask(() => callback(response));
        return { on() {}, setTimeout() {} };
      },
    };
    return load.call(this, name, ...args);
  });
  delete require.cache[checkerPath];
  t.after(() => { delete require.cache[checkerPath]; });
  return {
    checker: require(checkerPath),
    messageBoxes,
    errorBoxes,
    fetches: () => fetches,
  };
}

test('a silent startup check still announces a newer release', async t => {
  const fixture = createVersionCheckerFixture(t, {
    updater: { autoDownload: false, skipVersion: '', lastCheckAt: '' },
  });
  const result = await fixture.checker.checkForUpdates({ silent: true });
  assert.equal(result.hasUpdate, true);
  assert.equal(result.latest, '2.0.0');
  assert.equal(fixture.fetches(), 1);
  assert.equal(fixture.messageBoxes.length, 1);
  assert.equal(fixture.messageBoxes[0].title, '新版本可用');
  assert.equal(fixture.errorBoxes.length, 0);
});

test('a forced check bypasses the recent-check interval and skipVersion', async t => {
  const fixture = createVersionCheckerFixture(t, {
    updater: { autoDownload: false, skipVersion: '2.0.0', lastCheckAt: new Date().toISOString() },
  });
  const result = await fixture.checker.checkForUpdates({ silent: true, force: true });
  assert.equal(result.hasUpdate, true);
  assert.equal(fixture.fetches(), 1);
  assert.equal(fixture.messageBoxes.length, 1);
});

test('a non-interactive check returns a new version without host dialogs', async t => {
  const fixture = createVersionCheckerFixture(t, {
    updater: { autoDownload: false, skipVersion: '', lastCheckAt: '' },
  });
  const result = await fixture.checker.checkForUpdates({ silent: true, force: true, interactive: false });
  assert.deepEqual(result, { hasUpdate: true, current: '1.0.0', latest: '2.0.0' });
  assert.equal(fixture.fetches(), 1);
  assert.equal(fixture.messageBoxes.length, 0);
  assert.equal(fixture.errorBoxes.length, 0);
});

test('skipVersion compares against the sole release metadata response', async t => {
  const fixture = createVersionCheckerFixture(t, {
    updater: { autoDownload: false, skipVersion: '1.9.0', lastCheckAt: '' },
  });
  const result = await fixture.checker.checkForUpdates({ silent: true });
  assert.equal(result.hasUpdate, true);
  assert.equal(fixture.fetches(), 1);
  assert.equal(fixture.messageBoxes.length, 1);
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

test('stored LAN ports and desktop changes keep their distinct default and clamp behavior', async t => {
  const { config, file, fs } = await createConfigFixture(t);
  for (const [port, expected] of [
    [undefined, 8788], [null, 1024], [0, 1024], ['', 1024], ['bad', 8788],
    [1023, 1024], ['9090.5', 9090], [65535, 65535], [65536, 65535],
  ]) {
    await fs.writeFile(file, JSON.stringify({ lanRemote: { enabled: true, port } }));
    assert.deepEqual((await config.load()).lanRemote, { enabled: true, port: expected });
  }

  const Module = require('node:module');
  const load = Module._load;
  const handlers = new Map();
  t.mock.method(Module, '_load', function (name, ...args) {
    if (name === 'electron') return { ipcMain: { handle: (key, handler) => handlers.set(key, handler) } };
    if (name === '../lan/remoteServer') return { applyConfig: async ({ port }) => ({ port }) };
    return load.call(this, name, ...args);
  });
  const ipcPath = require.resolve('../src/main/ipc/lanRemote');
  delete require.cache[ipcPath];
  t.after(() => { delete require.cache[ipcPath]; });
  require(ipcPath).registerLanRemoteIpc();
  for (const [port, expected] of [
    [undefined, 9123], [null, 9123], [0, 8788], ['', 8788], ['0', 1024],
    ['bad', 8788], [1024, 1024], ['9050.5', 9050], [65536, 65535],
  ]) {
    await config.save({ lanRemote: { enabled: false, port: 9123 } });
    const result = await handlers.get('mana:lan:setEnabled')({}, { enabled: true, port });
    assert.equal(result.ok, true);
    assert.equal(result.value.port, expected);
    assert.deepEqual((await config.load()).lanRemote, { enabled: true, port: expected });
  }
});
