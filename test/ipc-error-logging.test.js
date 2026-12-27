'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { safeIpc } = require('../src/main/ipc/safeIpc');

test('LAN and offline IPC log original failures once and return only the message', async (t) => {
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
    if (name === 'electron') return { ipcMain };
    return load.call(this, name, ...args);
  });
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
