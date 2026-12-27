'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { safeIpc } = require('../src/main/ipc/safeIpc');

async function captureHandlers(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-ipc-logging-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const previousRoot = process.env.MANA_USER_DATA_ROOT;
  process.env.MANA_USER_DATA_ROOT = dir;
  t.after(() => {
    if (previousRoot === undefined) delete process.env.MANA_USER_DATA_ROOT;
    else process.env.MANA_USER_DATA_ROOT = previousRoot;
  });
  const handlers = new Map();
  const ipcMain = { handle: (channel, handler) => handlers.set(channel, handler) };
  const load = Module._load;
  t.mock.method(Module, '_load', function (name, ...args) {
    if (name === 'electron') return { ipcMain, webContents: { getAllWebContents: () => [] } };
    return load.call(this, name, ...args);
  });
  return handlers;
}

test('LAN and offline IPC log original failures once and return only the message', async (t) => {
  const handlers = await captureHandlers(t);
  const bridge = require('../src/main/lan/ipcBridge');
  const server = require('../src/main/lan/remoteServer');
  const offline = require('../src/main/store/offlineLog');
  bridge.install();
  require('../src/main/ipc/lanRemote').registerLanRemoteIpc();
  require('../src/main/ipc/offlineLog').registerOfflineLogIpc();
  const log = t.mock.method(console, 'error', () => {});

  await server._debug.assertRpcAllowed('mana:lan:getStatus');
  await assert.rejects(server._debug.assertRpcAllowed('mana:lan:setEnabled'), /desktop window/);
  const status = await bridge.invoke('mana:lan:getStatus');
  assert.equal(status.ok, true);
  assert.equal(status.value.running, false);
  const novelId = 'offline-test';
  const saved = await handlers.get('mana:offlineLog:appendEntry')({}, { novelId, persistence: 'synced' });
  assert.equal(saved.ok, true);
  assert.equal(saved.value.persistence, 'pending');
  const read = await bridge.invoke('mana:offlineLog:listUnsynced', { novelId });
  assert.equal(read.ok, true);
  assert.equal(read.value[0].id, saved.value.id);
  assert.equal(log.mock.callCount(), 0);

  const failure = Object.assign(new Error('unavailable'), { code: 'internal' });
  t.mock.method(server, 'getStatus', () => { throw failure; });
  t.mock.method(offline, 'listUnsyncedEntries', async () => { throw null; });
  assert.deepEqual(await bridge.invoke('mana:lan:getStatus'), { ok: false, error: 'unavailable' });
  assert.deepEqual(await bridge.invoke('mana:offlineLog:listUnsynced', { novelId }), { ok: false, error: 'null' });
  assert.deepEqual(log.mock.calls.map(call => call.arguments), [
    ['[lanRemote ipc]', failure],
    ['[offlineLog ipc]', null],
  ]);
  assert.equal(log.mock.calls[0].arguments[1], failure);
});

test('ordinary IPC errors stay silent, including non-Error throws', async (t) => {
  const log = t.mock.method(console, 'error', () => {});
  for (const [value, message] of [[new Error('failed'), 'failed'], ['offline', 'offline'], [null, 'null'], [undefined, 'undefined']]) {
    const invoke = safeIpc(() => { throw value; });
    assert.deepEqual(await invoke(), { ok: false, error: message });
  }
  assert.equal(log.mock.callCount(), 0);
});

test('novel, import and history preserve their own error codes, logging and public results', async (t) => {
  const handlers = await captureHandlers(t);
  require('../src/main/ipc/novel').registerNovelIpc();
  require('../src/main/ipc/import').registerImportIpc();
  require('../src/main/ipc/chatHistory').registerChatHistoryIpc();
  const novels = require('../src/main/store/novels');
  const history = require('../src/main/store/chatHistory');
  const saga = require('../src/main/import/importSaga').ImportSagaService.prototype;
  const invoke = (channel, payload = {}) => handlers.get('mana:' + channel)({}, payload);
  const log = t.mock.method(console, 'error', () => {});

  const snapshot = { state: 'review', analysis: { count: 2 }, checkpoints: [{ analysis: { count: 1 } }] };
  const get = t.mock.method(saga, 'get', async () => ({ runId: 'run' }));
  t.mock.method(saga, 'resume', async () => snapshot);
  const retry = t.mock.method(saga, 'analyzeImport', async () => snapshot.analysis);
  assert.deepEqual(await invoke('import:analyze'), { ok: true, value: { count: 2, importRun: snapshot } });
  const options = { forceDomains: ['world'], reviewFeedback: 'check source' };
  assert.deepEqual(await invoke('import:analyze', { retry: true, ...options }), { ok: true, value: { count: 2 } });
  assert.deepEqual(retry.mock.calls[0].arguments, ['run', options]);
  assert.deepEqual(await invoke('import:finalizeAnalysis'), { ok: true, value: { count: 1 } });

  const messages = [{ toolCalls: [{ type: 'reasoning', text: 'private', status: 'completed' }] }];
  const visible = [{ toolCalls: [{ type: 'reasoning', status: 'completed' }] }];
  const read = t.mock.method(history, 'getThread', async () => ({ messages }));
  t.mock.method(history, 'getThreadView', () => ({ messages, branch: messages }));
  assert.deepEqual(await invoke('chatHistory:getThread'), { ok: true, value: { messages: visible, branch: visible } });
  assert.equal(messages[0].toolCalls[0].text, 'private');
  assert.equal(log.mock.callCount(), 0);

  const failNull = async () => { throw null; };
  t.mock.method(novels, 'importExistingNovel', failNull);
  t.mock.method(novels, 'withRegisteredNovel', failNull);
  t.mock.method(novels, 'pathsFor', async () => ({ root: process.env.MANA_USER_DATA_ROOT }));
  t.mock.method(require('../src/main/import/styleRegeneration'), 'prepare', failNull);
  const events = [];
  t.after(require('../src/main/events/clientEvents').subscribe(({ payload }) => events.push(payload)));
  for (const method of ['importExisting', 'deleteStructure', 'regenerateStyle']) {
    assert.deepEqual(await invoke('novel:' + method, { id: 'book' }), { ok: false, error: 'null', errorCode: null });
  }
  assert.deepEqual(events, [{ novelId: 'book', state: 'running' }, { novelId: 'book', state: 'failed', error: 'null' }]);

  const list = t.mock.method(novels, 'listNovels');
  for (const failure of [Object.assign(new Error('busy'), { code: 'BUSY' }), null]) {
    const fail = async () => { throw failure; };
    for (const method of [list, read, get]) method.mock.mockImplementation(fail);
    for (const [channel, prefix, coded] of [
      ['novel:list', null, true],
      ['import:get', '[import ipc]', true],
      ['import:analyze', '[import analyze]', false],
      ['import:finalizeAnalysis', '[import finalize]', false],
      ['chatHistory:getThread', '[chatHistory ipc]', false],
    ]) {
      await t.test(channel + ' throws ' + failure, async () => {
        log.mock.resetCalls();
        const expected = { ok: false, error: failure ? 'busy' : 'null' };
        if (coded) expected.errorCode = failure ? 'BUSY' : null;
        assert.deepEqual(await invoke(channel), expected);
        assert.equal(log.mock.callCount(), prefix ? 1 : 0);
        if (prefix) {
          assert.equal(log.mock.calls[0].arguments[0], prefix);
          assert.equal(log.mock.calls[0].arguments[1], failure);
        }
      });
    }
  }
});
