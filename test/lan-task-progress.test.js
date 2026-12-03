'use strict';
const assert = require('node:assert/strict');
const vm = require('node:vm');
const Module = require('node:module');
const { test } = require('node:test');
const remote = require('../src/main/lan/remoteServer');
const ipc = require('../src/main/lan/ipcBridge');
const clientEvents = require('../src/main/events/clientEvents');
const fs = require('node:fs');

test('desktop and browser bridges share their public surface and import wire semantics', async () => {
  let desktop;
  const desktopCalls = [];
  vm.runInNewContext(fs.readFileSync(require.resolve('../preload.js'), 'utf8'), {
    require: id => {
      assert.equal(id, 'electron');
      return {
        contextBridge: { exposeInMainWorld: (name, api) => { desktop = api; } },
        ipcRenderer: { invoke: async (channel, payload) => {
          desktopCalls.push(JSON.parse(JSON.stringify({ channel, payload })));
          return { ok: true, value: null };
        } },
      };
    },
  });
  const browserCalls = [];
  const browserWindow = {};
  let status = 200;
  let reply = { ok: true, value: null };
  vm.runInNewContext(remote._debug.bridgeScript(), {
    window: browserWindow,
    fetch: async (url, init) => {
      browserCalls.push(JSON.parse(init.body));
      return {
        ok: status === 200,
        status,
        headers: { get: () => null },
        json: async () => reply,
      };
    },
  });
  const browser = browserWindow.mana;
  const desktopNamespaces = Object.keys(desktop).sort();
  const browserNamespaces = Object.keys(browser).sort();
  assert.deepEqual(desktopNamespaces.filter(name => !Object.hasOwn(browser, name)), []);
  assert.deepEqual(browserNamespaces.filter(name => !Object.hasOwn(desktop, name)), ['isLanRemote']);
  assert.equal(Object.hasOwn(desktop, 'isLanRemote'), false);
  assert.equal(Object.hasOwn(browser, 'isLanRemote'), true);
  assert.equal(browser.isLanRemote, true);
  for (const namespace of desktopNamespaces.filter(name => name !== 'lanRemote')) {
    const desktopValue = desktop[namespace];
    const browserValue = browser[namespace];
    assert.equal(typeof desktopValue, typeof browserValue, namespace);
    if (typeof desktopValue !== 'object') continue;
    const desktopMethods = Object.keys(desktopValue).sort();
    assert.deepEqual(desktopMethods, Object.keys(browserValue).sort(), namespace);
    for (const method of desktopMethods) {
      assert.equal(typeof desktopValue[method], 'function', `desktop ${namespace}.${method}`);
      assert.equal(typeof browserValue[method], 'function', `browser ${namespace}.${method}`);
    }
  }
  assert.deepEqual(Object.keys(desktop.lanRemote).sort(), ['getStatus', 'rotateCode', 'setEnabled']);
  assert.deepEqual(Object.keys(browser.lanRemote).sort(), ['getStatus']);
  for (const method of ['getStatus', 'rotateCode', 'setEnabled']) {
    assert.equal(typeof desktop.lanRemote[method], 'function', `desktop lanRemote.${method}`);
  }
  assert.equal(typeof browser.lanRemote.getStatus, 'function');
  assert.equal(Object.hasOwn(browser.lanRemote, 'setEnabled'), false);
  assert.equal(Object.hasOwn(browser.lanRemote, 'rotateCode'), false);
  assert.deepEqual(Object.keys(desktop.import).sort(), Object.keys(browser.import).sort());
  const options = { userNote: 'note', matchCharacterId: 'alice', resolvedContent: 'sample' };
  for (const api of [desktop, browser]) {
    await api.import.scanExisting('novel-1');
    await api.import.scanExisting('novel-1', { chapterNames: ['chapter-002.md'] });
    await api.import.resolveConflict('session-a', 'item-1', 'left', options);
    await api.import.resolveRunConflict('run-b', 'item-1', 'right', options);
    await api.import.resetMerge('session-a', 'item-1');
    await api.import.resetMerge('session-a');
  }
  const expected = [
    { channel: 'mana:import:scanExisting', payload: { novelId: 'novel-1', options: {} } },
    { channel: 'mana:import:scanExisting', payload: { novelId: 'novel-1', options: { chapterNames: ['chapter-002.md'] } } },
    { channel: 'mana:import:resolveConflict', payload: { sessionId: 'session-a', itemId: 'item-1', decision: 'left', ...options } },
    { channel: 'mana:import:resolveConflict', payload: { runId: 'run-b', itemId: 'item-1', decision: 'right', ...options } },
    { channel: 'mana:import:resetMerge', payload: { sessionId: 'session-a', itemId: 'item-1' } },
    { channel: 'mana:import:resetMerge', payload: { sessionId: 'session-a' } },
  ];
  assert.deepEqual(desktopCalls, expected);
  assert.deepEqual(browserCalls, expected);
  reply = { ok: false, error: 'conflict', errorCode: 'primary', code: 'secondary' };
  await assert.rejects(browser.import.scanExisting('novel-1'), err => err.code === 'primary');
  const details = { selected: 'already-selected' };
  reply = { ok: false, error: 'busy', code: 'codex_turn_active', details };
  await assert.rejects(browser.import.scanExisting('novel-1'), err => {
    assert.equal(err.code, 'codex_turn_active');
    assert.equal(err.details, details);
    return true;
  });
  status = 503;
  reply = { error: 'unavailable', errorCode: 'hidden', details: { hidden: true } };
  await assert.rejects(browser.import.scanExisting('novel-1'), err => {
    assert.equal(err.message, 'unavailable');
    assert.equal(err.code, undefined);
    assert.equal(err.details, undefined);
    return true;
  });
});

test('paired clients receive only progress from their own RPC and can recover its formal result', { timeout: 10000 }, async t => {
  const { promise: hold, resolve: release } = Promise.withResolvers();
  t.after(release);
  const originalLoad = Module._load;
  const ipcMain = { handle() {} };
  try {
    Module._load = function (id, ...args) { return id === 'electron' ? { ipcMain } : originalLoad.call(this, id, ...args); };
    ipc.install();
  } finally { Module._load = originalLoad; }
  const state = new Map();
  ipcMain.handle('mana:import:resume', async (event, { runId }) => {
    clientEvents.progressReporter(event)?.({ taskId: runId, status: 'running' });
    if (runId === 'broken') throw new Error('operation failed');
    if (runId !== 'legacy') await hold;
    state.set(runId, 'completed');
    return { ok: true, value: { runId, status: 'completed' } };
  });
  ipcMain.handle('mana:import:get', async (event, { runId }) => {
    assert.equal(event.reportProgress, undefined);
    return { ok: true, value: state.get(runId) };
  });
  ipcMain.handle('mana:novel:enrichCharacters', async (event, { characterIds }) => {
    clientEvents.progressReporter(event)?.({ characterId: characterIds[0], status: 'searching' });
    await hold;
    return { ok: true, value: 'saved' };
  });
  const status = await remote.start({ host: '127.0.0.1', port: 0 });
  t.after(() => remote.stop());
  const origin = 'http://127.0.0.1:' + status.port;
  async function client() {
    const auth = await fetch(origin + '/api/lan/auth', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: status.accessCode }), redirect: 'manual' });
    assert.equal(auth.status, 302);
    const cookie = auth.headers.get('set-cookie').split(';')[0];
    const abort = new AbortController();
    const request = (url, options = {}) => fetch(origin + url, { ...options, headers: { ...options.headers, Cookie: cookie }, signal: abort.signal });
    const script = await (await request('/__mana_remote_bridge.js')).text();
    const sandbox = { window: {}, fetch: request, TextDecoder, console };
    vm.runInNewContext(script, sandbox);
    return { mana: sandbox.window.mana, request, abort };
  }
  const [a, b, departing] = await Promise.all([client(), client(), client()]);
  const broadcast = (await b.request('/api/events')).body.getReader();
  const observed = [[], [], []];
  const waiting = observed.map(() => Promise.withResolvers());
  const record = index => summary => { observed[index].push(JSON.parse(JSON.stringify(summary))); waiting[index].resolve(); };
  try {
    const first = a.mana.import.resume('analysis', record(0));
    const second = b.mana.novel.enrichCharacters('book', '', ['本地人物'], 'enrich', record(1));
    const interrupted = departing.mana.import.resume('reconnect', record(2));
    const failure = assert.rejects(interrupted, /abort/i);
    // Both connections must deliver their own frame before either formal result.
    await Promise.race([Promise.all(waiting.map(w => w.promise)), new Promise((_, reject) => {
      const timer = setTimeout(() => reject(new Error('no progress before completion')), 4000);
      timer.unref();
    })]);
    departing.abort.abort();
    release();
    await failure;
    assert.equal((await first).status, 'completed');
    assert.equal(await second, 'saved');
    assert.deepEqual(observed, [[{ taskId: 'analysis', status: 'running' }], [{ characterId: '本地人物', status: 'searching' }], [{ taskId: 'reconnect', status: 'running' }]]);
    // A marker sent after all progress frames gives the observer a finite SSE
    // boundary, so this assertion does not depend on a sleep or an empty poll.
    clientEvents.emit('test:finished', {});
    const decoder = new TextDecoder();
    let packets = '';
    while (!packets.includes('test:finished')) {
      const { done, value } = await broadcast.read();
      assert.equal(done, false);
      packets += decoder.decode(value, { stream: true });
    }
    const channels = packets.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)).channel);
    assert.deepEqual(channels, ['test:finished']);
    assert.equal(await (await client()).mana.import.get('reconnect'), 'completed');
    await assert.rejects(a.mana.import.resume('broken', () => {}), /operation failed/);
    assert.equal((await b.mana.import.resume('legacy')).status, 'completed');
    const raw = await b.request('/api/rpc', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ channel: 'mana:import:resume', payload: { runId: 'legacy' } }) });
    assert.match(raw.headers.get('content-type'), /application\/json/);
  } finally {
    departing.abort.abort();
    release();
    await broadcast.cancel();
  }
});
