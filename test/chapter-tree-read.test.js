'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

test('chapter tree reads use a registered project snapshot', { timeout: 10000 }, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-chapter-tree-'));
  const previous = process.env.MANA_USER_DATA_ROOT;
  process.env.MANA_USER_DATA_ROOT = path.join(root, 'data');
  t.after(async () => {
    if (previous === undefined) delete process.env.MANA_USER_DATA_ROOT;
    else process.env.MANA_USER_DATA_ROOT = previous;
    await fs.rm(root, { recursive: true, force: true });
  });

  const handlers = new Map();
  const ipcMain = { handle: (channel, handler) => handlers.set(channel, handler) };
  const load = Module._load;
  t.mock.method(Module, '_load', function (name, ...args) {
    if (name === 'electron') return { ipcMain };
    return load.call(this, name, ...args);
  });
  const bridge = require('../src/main/lan/ipcBridge');
  bridge.install();
  require('../src/main/ipc/novel').registerNovelIpc();
  const remote = require('../src/main/lan/remoteServer')._debug;
  const novels = require('../src/main/store/novels');
  const data = require('../src/main/store/novelData');
  const storage = require('../src/main/store/projectTransactions');
  let desktop;
  const calls = [];
  const ipcRenderer = { invoke: (channel, input) => {
    calls.push(channel);
    return handlers.get(channel)({}, input);
  } };
  vm.runInNewContext(await fs.readFile(require.resolve('../preload.js'), 'utf8'), {
    require: () => ({ contextBridge: { exposeInMainWorld: (_, api) => { desktop = api.novel; } }, ipcRenderer }),
  });
  const window = {};
  vm.runInNewContext(remote.bridgeScript(), { window, fetch: async (url, options) => {
    assert.equal(url, '/api/rpc');
    const { channel, payload } = JSON.parse(options.body);
    await remote.assertRpcAllowed(channel, payload);
    const result = await bridge.invoke(channel, payload);
    return Response.json(remote.sanitizeRpcResultForLan(channel, result));
  } });
  const browser = window.mana.novel;
  const first = await novels.createNovel({ dir: path.join(root, 'first'), title: '甲' });
  const second = await novels.createNovel({ dir: path.join(root, 'second'), title: '乙' });
  const name = 'chapter-002.md';
  const empty = { version: 2, volumes: [{ id: 'empty', name: '空卷', sections: [] }] };
  const structure = { version: 2, volumes: [...empty.volumes,
    { id: 'v', name: '有章', sections: [{ id: 's', name: '一节', chapterFiles: [name] }] }] };
  await data.writeChapterWithMeta(first.dir, name, '不传正文', { title: '原章', volume: 2, section: 1 });
  await novels.saveNovelMeta(first.id, { structure, privateExtra: '不传元数据' });
  await novels.saveNovelMeta(second.id, { structure: empty });
  await novels.openNovel(second.id);

  await t.test('desktop and LAN preserve empty volumes and return only the requested metadata', async () => {
    const snapshot = await desktop.readChapterTree(first.id);
    assert.deepEqual(calls, ['mana:novel:readChapterTree']);
    assert.deepEqual(Object.keys(snapshot).sort(), ['chapters', 'structure']);
    assert.deepEqual(snapshot.structure, structure);
    assert.equal(snapshot.chapters.length, 1);
    assert.equal(snapshot.chapters[0].displayName, '第1章：原章');
    assert.equal(snapshot.chapters[0].generation, 'initial');
    assert.doesNotMatch(JSON.stringify(snapshot), /不传正文|不传元数据/);
    assert.deepEqual(await browser.readChapterTree(first.id), snapshot);
    assert.deepEqual(await browser.readChapterTree(second.id), { chapters: [], structure: empty });
    assert.deepEqual(await desktop.listChapterMetas(first.id), snapshot.chapters);
    await assert.rejects(browser.readChapterTree('missing'), /novel not found/);
  });

  await t.test('a concurrent edit cannot split the chapter list, structure and naming rule', async t => {
    const captured = Promise.withResolvers(), release = Promise.withResolvers();
    // Queue a writer after the metadata read, before chapter enumeration.
    // Without the outer project lock, that writer wins the next lease and the
    // first response mixes the old structure with the new chapter list.
    const readMetadata = novels.readNovelMetadata;
    t.mock.method(novels, 'readNovelMetadata', async (dir, options) => {
      const meta = await readMetadata(dir, options);
      captured.resolve();
      await release.promise;
      return meta;
    }, { times: 1 });
    const reading = desktop.readChapterTree(first.id);
    await Promise.race([captured.promise, reading.then(() => assert.fail('missing locked metadata read'))]);
    const writing = storage.exclusive(first.dir, async () => {
      const meta = await novels.readNovelMetadata(first.dir, { expectedId: first.id });
      await data.writeChapterWithMeta(first.dir, 'chapter-001.md', '新增', { title: '先章' });
      await storage.writeFile(path.join(first.dir, 'novel.json'), JSON.stringify({
        ...meta, structure: null, chapterNaming: { rule: '序{cn}', separator: '-' },
      }));
    });
    release.resolve();
    const [prior] = await Promise.all([reading, writing]);
    assert.deepEqual(prior.structure, structure);
    assert.deepEqual(prior.chapters.map(c => c.displayName), ['第1章：原章']);
    const next = await browser.readChapterTree(first.id);
    assert.equal(next.structure, null);
    assert.deepEqual(next.chapters.map(c => [c.fileName, c.seq, c.displayName]), [
      ['chapter-001.md', 1, '序一-先章'], [name, 2, '序二-原章'],
    ]);
    assert.deepEqual(await browser.listChapterMetas(first.id), next.chapters);
  });

  await t.test('naming uses registry defaults for malformed rules and preserves an explicit empty rule', async () => {
    await novels.saveNovelMeta(first.id, { chapterNaming: { rule: false, separator: '/' } });
    assert.equal((await desktop.readChapterTree(first.id)).chapters[0].displayName, '第1章：先章');
    await novels.setChapterNamingRule(first.id, '', '/');
    assert.equal((await browser.listChapterMetas(first.id))[0].displayName, '/先章');
  });

  await t.test('a replaced project identity fails closed for both public methods', async () => {
    await fs.writeFile(path.join(first.dir, 'novel.json'), JSON.stringify({ id: second.id }));
    await assert.rejects(desktop.readChapterTree(first.id), { code: 'recovery_required' });
    await assert.rejects(browser.listChapterMetas(first.id), { code: 'recovery_required' });
  });
});
