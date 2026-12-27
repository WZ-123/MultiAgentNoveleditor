'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const { progressReporter } = require('../src/main/events/clientEvents');

async function openFrame() {
  const ipcRenderer = new EventEmitter();
  const calls = [];
  let api;
  const contextBridge = { exposeInMainWorld(_name, value) { api = value; } };
  const senderFrame = { send(channel, packet) { ipcRenderer.emit(channel, {}, packet); } };
  ipcRenderer.invoke = (channel, payload) => {
    const result = Promise.withResolvers();
    calls.push({ channel, payload, report: progressReporter({ senderFrame }, payload.progressRequestId), result });
    return result.promise;
  };
  vm.runInNewContext(await fs.readFile(path.join(__dirname, '../preload.js'), 'utf8'), {
    crypto, require: () => ({ contextBridge, ipcRenderer }),
  });
  return { api, calls, ipcRenderer };
}

test('concurrent desktop frames and operations receive only their own progress until settlement', async () => {
  const a = await openFrame(), b = await openFrame();
  const analysis = [], enrichment = [], otherNovel = [];
  const first = a.api.import.resume('import-one', item => analysis.push(item));
  const second = a.api.novel.enrichCharacters('novel-A', '', ['card'], 'run-A', item => enrichment.push(item));
  const third = b.api.novel.enrichCharacters('novel-B', '', ['card'], 'run-B', item => otherNovel.push(item));
  a.calls[1].report({ characterId: 'card', status: 'fetching' });
  a.calls[0].report({ taskId: 'world', status: 'running' });
  assert.deepEqual(otherNovel, []);
  assert.deepEqual(analysis, [{ taskId: 'world', status: 'running' }]);
  assert.deepEqual(enrichment, [{ characterId: 'card', status: 'fetching' }]);
  b.calls[0].report({ characterId: 'card', status: 'failed' });
  assert.deepEqual(otherNovel, [{ characterId: 'card', status: 'failed' }]);
  a.calls[0].result.resolve({ ok: true, value: 'review' });
  a.calls[1].result.resolve({ ok: false, error: 'cancelled', errorCode: 'cancelled' });
  b.calls[0].result.resolve({ ok: true });
  assert.equal(await first, 'review');
  await assert.rejects(second, { code: 'cancelled' });
  await third;
  assert.equal(a.ipcRenderer.listenerCount('mana:task:progress'), 0);
  assert.equal(b.ipcRenderer.listenerCount('mana:task:progress'), 0);
  a.calls[0].report({ taskId: 'world', status: 'done' });
  assert.equal(analysis.length, 1);
  const detached = a.api.import.resume('detached', () => { throw new Error('observer closed'); });
  assert.doesNotThrow(() => a.calls.at(-1).report({ taskId: 'world', status: 'running' }));
  a.calls.at(-1).result.resolve({ ok: true, value: 'review' });
  assert.equal(await detached, 'review');
  const plain = a.api.import.resume('import-one');
  assert.equal(a.calls.at(-1).report, undefined);
  a.calls.at(-1).result.resolve({ ok: true, value: 'review' });
  assert.equal(await plain, 'review');
});

test('private run logs stay local and retain redaction of internal reasoning', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-private-progress-'));
  const prior = process.env.MANA_USER_DATA_ROOT;
  process.env.MANA_USER_DATA_ROOT = root;
  t.after(async () => {
    if (prior === undefined) delete process.env.MANA_USER_DATA_ROOT;
    else process.env.MANA_USER_DATA_ROOT = prior;
    await fs.rm(root, { recursive: true, force: true });
  });
  const bus = require('../src/main/events/appEventBus');
  assert.match(bus.ensureRunId(), /^run-/);
  assert.equal(bus.ensureRunId('enrich-旧书-2'), 'enrich-旧书-2');
  assert.equal(bus.ensureRunId(' run.with space '), ' run.with space ');
  assert.equal(bus.ensureRunId(12), 12);
  for (const runId of [' ', '.', '..', '../outside', '..\\outside', 'abc\u0000def']) {
    assert.throws(() => bus.ensureRunId(runId), { code: 'invalid_resource_name' });
    await assert.rejects(bus.emit({ runId, kind: 'running' }), { code: 'invalid_resource_name' });
  }
  const logs = require('../src/main/store/paths').paths().logs;
  const dottedFile = path.join(logs, '..old-run.jsonl');
  await bus.emit({ runId: '..old-run', kind: 'running' });
  assert.equal(JSON.parse(await fs.readFile(dottedFile, 'utf8')).runId, '..old-run');
  await assert.rejects(require('../src/main/store/entityIdentity').assertContainedFile(logs, path.join(logs, '..', 'outside.jsonl')), { code: 'invalid_resource_name' });
  const received = [];
  t.after(require('../src/main/events/clientEvents').subscribe(packet => received.push(packet)));
  await bus.emit({ runId: 'private-run', kind: 'complete', data: { candidates: ['private draft'] } });
  await bus.emit({ runId: 'private-run', kind: 'thinking', data: { text: 'private model details' } });
  assert.deepEqual(received, []);
  const file = path.join(logs, 'private-run.jsonl');
  const entries = (await fs.readFile(file, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(entries[0].data, { candidates: ['private draft'] });
  assert.deepEqual(entries[1].data, { redacted: true, charCount: 21 });
});

test('a synchronous IPC failure releases the progress listener', async () => {
  const { api, ipcRenderer } = await openFrame();
  ipcRenderer.invoke = () => { throw new Error('frame unavailable'); };
  assert.throws(() => api.import.resume('run', () => {}), /frame unavailable/);
  assert.equal(ipcRenderer.listenerCount('mana:task:progress'), 0);
});
