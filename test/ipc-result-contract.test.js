'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const test = require('node:test');

test('desktop and LAN IPC preserve the event, result, and public error message', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-ipc-result-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  process.env.MANA_USER_DATA_ROOT = dir;

  const handlers = new Map();
  const ipcMain = { handle: (channel, handler) => handlers.set(channel, handler) };
  let updateResult = (options) => options;
  const load = Module._load;
  t.mock.method(Module, '_load', function (name, ...args) {
    if (name === 'electron') return { ipcMain };
    if (name === '../updater/versionChecker') return { checkForUpdates: (options) => updateResult(options) };
    return load.call(this, name, ...args);
  });
  const worker = { triggerSync: async () => {} };
  require('../src/main/ipc/fs').registerFsIpc();
  require('../src/main/ipc/config').registerConfigIpc();
  require('../src/main/ipc/feedback').registerFeedbackIpc(() => worker);
  require('../src/main/ipc/feedbackSync').registerFeedbackSyncIpc(() => worker);
  require('../src/main/ipc/updater').registerUpdaterIpc();
  const invoke = (channel, payload, event = {}) => handlers.get('mana:' + channel)(event, payload);

  const filePath = path.join(dir, 'sample.txt');
  await fs.writeFile(filePath, 'sample');
  assert.deepEqual(await invoke('fs:readFile', { filePath }), { ok: true, value: 'sample' });
  assert.equal((await invoke('config:getApp')).ok, true);
  const patch = {
    language: 'en',
    storageQuota: { chatHistoryMaxMB: 256, offlineLogMaxMB: 80 },
  };
  const savedConfig = await invoke('config:setApp', { patch });
  const loadedConfig = await invoke('config:getApp');
  assert.equal(savedConfig.ok, true);
  assert.equal(loadedConfig.ok, true);
  assert.deepEqual(savedConfig.value, loadedConfig.value);
  assert.equal(savedConfig.value.language, patch.language);
  assert.equal(loadedConfig.value.language, patch.language);
  assert.deepEqual(savedConfig.value.storageQuota, patch.storageQuota);
  assert.deepEqual(loadedConfig.value.storageQuota, patch.storageQuota);
  assert.deepEqual(await invoke('updater:checkNow', {}, { lanRemote: true }), {
    ok: true, value: { silent: true, force: true },
  });
  updateResult = () => { throw Object.assign(new Error('fixture error'), { code: 'internal' }); };
  assert.deepEqual(await invoke('updater:checkNow'), { ok: false, error: 'fixture error' });

  const payload = { feedbackId: 'fb-ipc-result', userInput: { issueTitle: 'isolated IPC test' } };
  assert.equal((await invoke('feedback:submit', { payload })).ok, true);
  const record = await invoke('feedback:getRecord', { feedbackId: payload.feedbackId });
  assert.equal(record.ok, true);
  assert.equal(record.value.payload.userInput.issueTitle, payload.userInput.issueTitle);
});
