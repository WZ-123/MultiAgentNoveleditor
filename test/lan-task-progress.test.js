'use strict';
const assert = require('node:assert/strict');
const vm = require('node:vm');
const Module = require('node:module');
const { test } = require('node:test');
const remote = require('../src/main/lan/remoteServer');
const ipc = require('../src/main/lan/ipcBridge');
const clientEvents = require('../src/main/events/clientEvents');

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
