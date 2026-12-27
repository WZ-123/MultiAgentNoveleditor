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
  const ipcBridge = require('../src/main/lan/ipcBridge');
  const remoteServer = require('../src/main/lan/remoteServer');
  ipcBridge.install();
  require('../src/main/ipc/fs').registerFsIpc();
  require('../src/main/ipc/config').registerConfigIpc();
  require('../src/main/ipc/chatHistory').registerChatHistoryIpc();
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
  await t.test('creating a chat only enforces a valid configured MB limit', async () => {
    const history = require('../src/main/store/chatHistory');
    const old = await history.createThread({ title: 'older' });
    const message = history.createMessage({ role: 'user', text: 'x'.repeat(1048577) });
    await history.appendMessage(old.id, message);
    for (const chatHistoryMaxMB of [true, [1], '2', '1']) {
      const storageQuota = { chatHistoryMaxMB };
      const saved = await invoke('config:setApp', { patch: { storageQuota } });
      assert.equal(saved.ok, true);
      const created = await invoke('chatHistory:createThread', { title: 'newer' });
      assert.equal(created.ok, true);
      const thread = await history.getThread(old.id);
      if (chatHistoryMaxMB === '1') assert.equal(thread, null);
      else assert.equal(thread?.messages[0]?.text === message.text, true, JSON.stringify(storageQuota));
    }
  });

  await remoteServer._debug.assertRpcAllowed('mana:updater:checkNow');
  assert.deepEqual(await ipcBridge.invoke('mana:updater:checkNow'), {
    ok: true, value: { silent: true, force: true, interactive: false },
  });
  await assert.rejects(
    () => remoteServer._debug.assertRpcAllowed('mana:fs:pickDirectory'),
    /must be completed in the Mac desktop window/u,
  );
  const browserCalls = [];
  const sandbox = {
    window: {},
    fetch: async (url, init) => {
      browserCalls.push(JSON.parse(init.body));
      return { ok: true, status: 200, json: async () => ({ ok: true, value: { hasUpdate: true } }) };
    },
    TextDecoder,
    console,
  };
  require('node:vm').runInNewContext(remoteServer._debug.bridgeScript(), sandbox);
  assert.deepEqual(await sandbox.window.mana.updater.checkNow(), { hasUpdate: true });
  assert.equal(browserCalls[0].channel, 'mana:updater:checkNow');
  assert.deepEqual(await invoke('updater:checkNow'), {
    ok: true, value: { silent: false, force: true, interactive: true },
  });
  updateResult = () => { throw Object.assign(new Error('fixture error'), { code: 'internal' }); };
  assert.deepEqual(await invoke('updater:checkNow'), { ok: false, error: 'fixture error' });

  const payload = { feedbackId: 'fb-ipc-result', userInput: { issueTitle: 'isolated IPC test' } };
  assert.equal((await invoke('feedback:submit', { payload })).ok, true);
  const record = await invoke('feedback:getRecord', { feedbackId: payload.feedbackId });
  assert.equal(record.ok, true);
  assert.equal(record.value.payload.userInput.issueTitle, payload.userInput.issueTitle);

  await t.test('generic file access protects managed files on both bridges without blocking host storage', async () => {
    const { readJson, writeJson } = require('../src/main/store/jsonStore');
    const { paths } = require('../src/main/store/paths');
    const { secrets, root } = paths();
    const alias = path.join(root, 'managed-alias');
    await fs.symlink(root, alias, 'junction');
    const sample = { fixture: true };
    for (const file of [secrets, path.join(root, 'providers.json')]) {
      await writeJson(file, sample);
      for (const filePath of [file, path.join(alias, path.basename(file))]) {
        for (const method of ['readFile', 'readJson', 'writeFile', 'writeJson', 'appendJsonl', 'deleteFile']) {
          const payload = { filePath, content: '', data: {}, line: {} };
          assert.deepEqual(await invoke('fs:' + method, payload), {
            ok: false, error: 'This file is managed by the application and cannot be accessed directly',
          });
          await assert.rejects(remoteServer._debug.assertRpcAllowed('mana:fs:' + method, payload), {
            message: 'This file is managed by the desktop app and is not available to remote clients',
          });
        }
      }
      assert.deepEqual(await readJson(file), sample);
    }
  });

  await t.test('only LAN requires registration and JSON operations preserve values and disk format', async (t) => {
    const project = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-ipc-project-'));
    t.after(() => fs.rm(project, { recursive: true, force: true }));
    const filePath = path.join(project, 'notes', 'draft.json');
    const data = { title: '第一章' };
    const allowed = remoteServer._debug.assertRpcAllowed;
    const limited = { message: 'LAN remote file access is limited to app data and registered novel folders' };
    const linked = path.join(dir, 'linked-project');
    await fs.symlink(project, linked, 'junction');
    await assert.rejects(allowed('mana:fs:writeJson', { filePath }), limited);
    await assert.rejects(allowed('mana:fs:writeJson', { filePath: path.join(linked, 'notes', 'draft.json') }), limited);
    assert.deepEqual(await invoke('fs:pathExists', { path: filePath }), { ok: true, value: false });
    assert.deepEqual(await invoke('fs:readJson', { filePath, fallback: false }), { ok: true, value: false });
    assert.deepEqual(await invoke('fs:writeJson', { filePath, data }), { ok: true, value: undefined });
    assert.equal(await fs.readFile(filePath, 'utf8'), JSON.stringify(data, null, 2));
    await require('../src/main/store/novels').createNovel({ dir: project, title: 'IPC fixture' });
    await allowed('mana:fs:readJson', { filePath });
    assert.deepEqual(await ipcBridge.invoke('mana:fs:readJson', { filePath }), { ok: true, value: data });
    const log = path.join(project, 'logs', 'draft.jsonl');
    for (const line of [data, false]) {
      await allowed('mana:fs:appendJsonl', { filePath: log });
      const result = await ipcBridge.invoke('mana:fs:appendJsonl', { filePath: log, line });
      assert.equal(result.ok, true, result.error);
    }
    assert.equal(await fs.readFile(log, 'utf8'), JSON.stringify(data) + '\nfalse\n');
    assert.deepEqual(await invoke('fs:pathExists', { path: filePath }), { ok: true, value: true });
    assert.equal((await invoke('fs:writeFile', { filePath, content: '{' })).ok, true);
    assert.equal((await invoke('fs:readJson', { filePath, fallback: false })).ok, false);
    assert.deepEqual(await invoke('fs:deleteFile', { filePath }), { ok: true, value: { deleted: true } });
    await assert.rejects(fs.stat(filePath), { code: 'ENOENT' });
  });
});
