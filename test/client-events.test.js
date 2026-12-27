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
      { channel: 'mana:novel:dataChanged', payload: { novelId: 'n', sections: ['world'] } },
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

  await t.test('an outline commit notifies both transports once, conflicts do not publish', async t => {
    const project = await require('../src/main/store/novels').createNovel({ title: '隔离资料', dir: path.join(root, 'outline') });
    const id = project.id;
    const resourcePath = path.join(project.dir, 'outlines/outline.md');
    const draft = { novelId: id, draftId: 'fixture-draft', revision: 1, dataType: 'outline',
      resourcePath, baseline: '', value: '不能广播的原文' };
    const first = desktop.length, second = received.length;
    const off = events.subscribe(unavailable);
    t.mock.method(console, 'error', () => {});
    const result = await invoke('novel:commitManualDraft', { id, draft });
    off();
    assert.equal(result.ok, true, result.error);
    assert.equal(await fs.readFile(resourcePath, 'utf8'), draft.value);
    const stale = await invoke('novel:commitManualDraft', { id, draft: { ...draft, revision: 2 } });
    assert.equal(stale.errorCode, 'stale_manual_draft');
    const expected = [{ channel: 'mana:novel:dataChanged', payload: {
      novelId: id, sections: ['outline'], draftId: 'fixture-draft',
    } }];
    assert.deepEqual(desktop.slice(first), expected);
    assert.deepEqual(received.slice(second), expected);
  });

  await t.test('one invalidation per changed section, without replaying private resources', () => {
    const all = [];
    const off = events.subscribe(packet => { if (packet.channel === 'mana:novel:dataChanged') all.push(packet.payload); });
    const committedResources = ['character:a', 'character-memory:a', 'asset:secret', 'world:lore', 'world:places',
      'timeline:event:id', 'outline:master', 'style:memory', 'novel:meta', 'constructor:unknown'].map(resourceRef => ({ resourceRef }));
    events.emitCodexEvent({ novelId: 'n', committedResources });
    events.emitCodexEvent({ novelId: 'n', committedResources: [null, {}, { resourceRef: 'world:lore', changed: false }] });
    off();
    events.emitCodexEvent({ novelId: 'n', committedResources });
    assert.deepEqual(all, [{ novelId: 'n', sections: ['characters', 'assets', 'world', 'timeline', 'outline', 'style'] }]);
  });

  await t.test('direct project writes publish exactly their own section after success', async () => {
    const { id } = await require('../src/main/store/novels').createNovel({ title: '资料变更', dir: path.join(root, 'direct') });
    const payload = { assetId: 'key', charId: 'c' };
    for (const [method, args, section] of [
      ['writeCharacter', { character: { id: 'c', name: '姓名' } }, 'characters'],
      ['upsertAsset', { asset: { id: 'key', name: '钥匙' } }, 'assets'],
      ['grantAsset', { payload }, 'assets'], ['revokeAsset', { payload }, 'assets'],
      ['applyAssetPatch', { patch: { edits: [{ assetId: 'key', operations: [{ action: 'grant', charId: 'c' }] }] } }, 'assets'],
      ['deleteAsset', { assetId: 'key' }, 'assets'], ['deleteCharacter', { charId: 'c' }, 'characters'],
      ['appendTimeline', { event: { id: 'e', title: '事件' } }, 'timeline'], ['replaceTimeline', { events: [] }, 'timeline'],
      ['writeWorld', { world: { lore: '正文' } }, 'world'], ['writeStyleMemory', { text: '文风' }, 'style'],
    ]) {
      const start = received.length;
      const result = await invoke('novel:' + method, { id, ...args });
      assert.equal(result.ok, true, method + ': ' + result.error);
      assert.deepEqual(received.slice(start), [{ channel: 'mana:novel:dataChanged', payload: { novelId: id, sections: [section] } }]);
    }
    const start = received.length;
    assert.equal((await invoke('novel:deleteCharacter', { id, charId: 'absent' })).value, null);
    assert.equal((await invoke('novel:upsertAsset', { id, asset: {} })).ok, false);
    assert.equal(received.length, start);
  });

  await t.test('style reviews publish only a committed change, not a decision or cancellation', async () => {
    const { id, dir } = await require('../src/main/store/novels').createNovel({ title: '审阅', dir: path.join(root, 'reviews') });
    const relative = 'style/memory.md';
    const reviewStore = require('../src/main/import/reviewStore');
    const start = received.length;
    for (const [choice, approved] of [[0, false], ['reject', true], [0, true]]) {
      const before = await require('../src/main/import/resourcePlan').snapshot(dir, relative);
      const review = await reviewStore.create(dir, { kind: 'style-regeneration', sourceFiles: [],
        plan: { changes: [{ ...before, after: '待确认' }] },
        fields: [{ id: 'field', relative, keys: [], text: true, candidates: [{ value: '待确认' }] }] });
      const reviewId = review.id;
      assert.equal((await invoke('novel:decideReview', { id, reviewId, decisions: { field: choice } })).ok, true);
      assert.equal(received.length, start);
      const finished = await invoke('novel:finishReview', { id, reviewId, approved });
      assert.equal(finished.ok, true, finished.error);
    }
    assert.equal(await fs.readFile(path.join(dir, relative), 'utf8'), '待确认');
    assert.deepEqual(received.slice(start), [{ channel: 'mana:novel:dataChanged', payload: { novelId: id, sections: ['style'] } }]);
  });

  await t.test('offline transaction notifies once even if acknowledgement is lost', async t => {
    const novel = await require('../src/main/store/novels').createNovel({ title: '离线', dir: path.join(root, 'offline') });
    const novelId = novel.id;
    const offline = require('../src/main/store/offlineLog');
    const { syncEntry } = require('../src/main/sync/offlineSync');
    const { hash } = require('../src/main/codex-runtime/contracts');
    const data = require('../src/main/store/novelData');
    await data.writeStyleMemory(novel.dir, '原文');
    const local = await offline.appendEntry({ novelId, type: 'style', persistence: 'local_committed', payload: {} });
    const pending = await offline.appendEntry({ novelId, type: 'style',
      change: { resourceRef: 'style:memory', mode: 'replace', baseHash: hash('原文'), content: '待同步' } });
    const start = received.length;
    await syncEntry(novelId, local.id);
    const [entry] = await offline.listUnsyncedEntries(novelId);
    t.mock.method(offline, 'confirmEntry', async (_id, _key, commit) => {
      await commit(entry);
      throw new Error('lost acknowledgement');
    }, { times: 1 });
    await assert.rejects(syncEntry(novelId, pending.id), /lost acknowledgement/);
    assert.equal(await data.readStyleMemory(novel.dir), '待同步');
    assert.equal(received.length, start + 1);
    await syncEntry(novelId, pending.id);
    await syncEntry(novelId, pending.id);
    assert.deepEqual(received.slice(start), [{ channel: 'mana:novel:dataChanged', payload: { novelId, sections: ['style'] } }]);
  });

  await t.test('offline chapter writes preserve chapter routing and skip duplicate receipts', async () => {
    const project = await require('../src/main/store/novels').createNovel({ title: '离线章节', dir: path.join(root, 'chapter') });
    const novelId = project.id;
    const offline = require('../src/main/store/offlineLog');
    const { syncEntry } = require('../src/main/sync/offlineSync');
    const data = require('../src/main/store/novelData');
    const name = 'chapter-001.md';
    const resourceRef = 'chapter:' + name;
    await data.writeChapter(project.dir, name, '原章节');
    const { sourceHash } = await require('../src/main/mcp/novelResources').readResource(project, resourceRef);
    const entry = await offline.appendEntry({ novelId, type: 'chapter',
      change: { resourceRef, mode: 'replace', baseHash: sourceHash, content: '改后章节' } });
    const start = received.length;
    await syncEntry(novelId, entry.id);
    await syncEntry(novelId, entry.id);
    assert.equal(await data.readChapter(project.dir, name), '改后章节');
    assert.deepEqual(received.slice(start), [{ channel: 'mana:chapter:changed', payload: { novelId, name, action: 'update' } }]);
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
