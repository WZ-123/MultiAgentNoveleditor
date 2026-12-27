'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs/promises');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const events = require('../src/main/events/clientEvents');

test('public broadcasts across desktop, subscriptions and host stores', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-client-events-'));
  const previous = process.env.MANA_USER_DATA_ROOT;
  process.env.MANA_USER_DATA_ROOT = root;
  t.after(async () => {
    if (previous === undefined) delete process.env.MANA_USER_DATA_ROOT;
    else process.env.MANA_USER_DATA_ROOT = previous;
    await fs.rm(root, { recursive: true, force: true });
  });

  const handlers = new Map();
  const service = new EventEmitter();
  const desktop = [], received = [];
  const window = { isDestroyed: () => false, send: (channel, payload) => desktop.push({ channel, payload }) };
  const electron = {
    ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
    webContents: { getAllWebContents: () => [window] },
  };
  const load = Module._load;
  t.mock.method(Module, '_load', function (name, ...args) {
    if (name === 'electron') return electron;
    return load.call(this, name, ...args);
  });
  t.mock.method(require('../src/main/codex-runtime'), 'getCodexSessionService', () => service);
  require('../src/main/ipc/codex').registerCodexIpc();
  require('../src/main/ipc/modelConfig').registerModelConfigIpc();
  require('../src/main/ipc/novel').registerNovelIpc();
  const invoke = (channel, input) => handlers.get('mana:' + channel)({}, input);
  t.after(events.subscribe(({ channel, payload }) => received.push({ channel, payload })));
  const unavailable = () => { throw new Error('window closed'); };
  const save = id => invoke('modelConfig:saveCredential', { credential: { id, apiKey: 'fixture-only' } });

  await t.test('one broken renderer cannot interrupt Codex or subsequent chapter changes', (t) => {
    const logged = t.mock.method(console, 'error', () => {});
    let sentAfterClose = false;
    t.mock.method(electron.webContents, 'getAllWebContents', () => [
      { isDestroyed: () => false, send: () => { throw Object.assign(new Error('private body'), { code: 'EPIPE' }); } },
      { isDestroyed() { return !!this.closed; }, send() { this.closed = true; unavailable(); } },
      { isDestroyed: unavailable },
      { isDestroyed: () => true, send: () => { sentAfterClose = true; } },
      window,
    ]);
    const payload = { novelId: 'n', committedResources: [
      { resourceRef: 'chapter:first.md', mode: 'create' },
      { resourceRef: 'world:lore', mode: 'replace' },
      { resourceRef: 'chapter:last.md', mode: 'delete' },
    ] };
    service.emit('event', payload);
    assert.deepEqual(desktop, [
      { channel: 'mana:codex:event', payload },
      { channel: 'mana:chapter:changed', payload: { novelId: 'n', name: 'first.md', action: 'update' } },
      { channel: 'mana:chapter:changed', payload: { novelId: 'n', name: 'last.md', action: 'delete' } },
    ]);
    assert.deepEqual(received, desktop);
    assert.equal(sentAfterClose, false);
    assert.deepEqual(logged.mock.calls.map(call => call.arguments), desktop.map(({ channel }) =>
      ['[clientEvents] renderer send failed', channel, 'EPIPE']));
  });

  await t.test('completed imports project the same chapter deletion even if a subscriber throws', (t) => {
    const { publishCompletedImport } = require('../src/main/events/importCompletion');
    const logged = t.mock.method(console, 'error', () => {});
    t.mock.method(electron.webContents, 'getAllWebContents', () => [
      { isDestroyed: () => false, send: () => { throw new Error('private body'); } }, window,
    ]);
    t.after(events.subscribe(unavailable));
    const later = [];
    t.after(events.subscribe(({ channel, payload }) => later.push({ channel, payload })));
    const run = { state: 'completed', runId: 'run', targetNovelId: 'n', result: { receipt: { resources: [
      { path: 'chapters/chapter-001.md', beforeHash: 'old', afterHash: 'missing' },
    ] } } };
    assert.equal(publishCompletedImport(run), run);
    assert.equal(later.length, 2);
    assert.equal(later[0].payload.source, 'import');
    assert.deepEqual(later[1], { channel: 'mana:chapter:changed', payload: {
      novelId: 'n', name: 'chapter-001.md', action: 'delete',
    } });
    assert.deepEqual(desktop.slice(-2), later);
    assert.equal(logged.mock.callCount(), 4);
    const sends = logged.mock.calls.filter(call => call.arguments[0] === '[clientEvents] renderer send failed');
    assert.deepEqual(sends.map(call => call.arguments), later.map(({ channel }) =>
      ['[clientEvents] renderer send failed', channel, 'unknown']));
  });

  await t.test('a committed configuration survives a renderer enumeration failure', async (t) => {
    t.mock.method(electron.webContents, 'getAllWebContents', unavailable);
    const result = await save('saved');
    const config = await require('../src/main/modelConfig').load();
    assert.ok(config.credentials.some(item => item.id === 'saved'));
    assert.equal(received.at(-1).payload.action, 'credential_saved');
    assert.equal(result.ok, true, result.error);
  });

  await t.test('all recipients see one change timestamp', async (t) => {
    let clock = Date.now();
    t.mock.method(Date, 'now', () => ++clock);
    assert.equal((await save('second')).ok, true);
    assert.equal(desktop.at(-1).channel, 'mana:modelConfig:changed');
    assert.deepEqual(desktop.at(-1), received.at(-1));
  });

  await t.test('setup progress remains public while task progress stays with its sender', async (t) => {
    const { ModelSetupService } = require('../src/main/modelConfig/setupService');
    const operation = { id: 'setup', status: 'running' };
    t.mock.method(ModelSetupService.prototype, 'start', async function () {
      this.notify(operation);
      return operation;
    });
    const start = desktop.length;
    const offset = received.length;
    assert.deepEqual(await invoke('modelConfig:startSetup', {}), { ok: true, value: operation });
    const own = [];
    const requestId = '00000000-0000-0000-0000-000000000000';
    events.progressReporter({ senderFrame: { send: (...args) => own.push(args) } }, requestId)({ taskId: 'world' });
    assert.deepEqual(own, [['mana:task:progress', { requestId, summary: { taskId: 'world' } }]]);
    assert.deepEqual(desktop.slice(start), received.slice(offset));
    assert.deepEqual(desktop.slice(start).map(item => item.channel), [
      'mana:modelConfig:setupProgress', 'mana:modelConfig:changed', 'mana:modelConfig:changed',
    ]);
    assert.deepEqual(desktop[start].payload, operation);
  });

  await t.test('style review still runs when desktop enumeration fails', async (t) => {
    t.mock.method(electron.webContents, 'getAllWebContents', unavailable);
    t.mock.method(require('../src/main/store/novels'), 'pathsFor', async () => ({ root }));
    t.mock.method(require('../src/main/import/styleRegeneration'), 'prepare', async () => ({ reviewId: 'review' }));
    const result = await invoke('novel:regenerateStyle', { id: 'n' });
    assert.deepEqual(result, { ok: true, value: { reviewId: 'review' } });
    assert.deepEqual(received.slice(-2), ['running', 'review'].map(state => ({
      channel: 'mana:novel:styleRegeneration',
      payload: { novelId: 'n', state, ...(state === 'review' ? { reviewId: 'review' } : {}) },
    })));
  });

  await t.test('only the internal listener gets the original thread', async (t) => {
    const history = require('../src/main/store/chatHistory');
    const local = [];
    t.after(history.subscribe(change => local.push(change)));
    const thread = await history.createThread({ novelId: 'n', title: 'Fixture' });
    assert.deepEqual(local[0].thread, thread);
    assert.deepEqual(received.at(-1), { channel: 'chatHistory:changed', payload: {
      type: 'create', threadId: thread.id, novelId: 'n', messageId: null, title: 'Fixture', updatedAt: thread.updatedAt,
    } });
    assert.deepEqual(desktop.at(-1), received.at(-1));
  });
});
