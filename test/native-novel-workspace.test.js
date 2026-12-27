'use strict';

const assert = require('node:assert/strict');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

async function run() {
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'mana-native-workspace-'));
  process.env.MANA_USER_DATA_ROOT = path.join(tmp, 'user-data');
  try {
    await checkMirrorOwnership(tmp);
    await checkWorkspace(tmp);
    await checkMirrorIdentity(tmp);
    console.log('native-novel-workspace: ok');
  } finally {
    await fsp.rm(tmp, { recursive: true, force: true });
  }
}

async function checkMirrorOwnership(tmp) {
  const novels = require('../src/main/store/novels');
  const data = require('../src/main/store/novelData');
  const { collectNativeNovelChanges, refreshTimelineMirrors, syncNativeNovelWorkspace } = require('../src/main/codex-runtime/nativeNovelWorkspace');
  const book = await novels.createNovel({ title: '镜像归属', dir: path.join(tmp, 'ownership') });
  const parent = path.join(tmp, 'protected-workspaces');
  const sync = () => syncNativeNovelWorkspace(book, parent);
  const chapter = 'chapter-001.md';
  await data.writeChapter(book.dir, chapter, '原文');
  const initial = await sync();
  const chapterFile = path.join(initial.root, 'chapters', chapter);
  await fsp.writeFile(chapterFile, Buffer.from([0xe9, 0x65]));
  await assert.rejects(collectNativeNovelChanges(initial), { code: 'invalid_utf8' });
  await fsp.writeFile(chapterFile, '原文\uFFFD');
  assert.equal((await collectNativeNovelChanges(initial))[0].content, '原文\uFFFD');
  await fsp.unlink(chapterFile);
  assert.deepEqual((await collectNativeNovelChanges(initial)).map(c => [c.resourceRef, c.mode]), [['chapter:' + chapter, 'delete']]);

  const moved = initial.root + '-moved';
  await fsp.rename(initial.root, moved);
  await assert.rejects(collectNativeNovelChanges(initial), { code: 'workspace_unavailable' });
  await fsp.mkdir(initial.root);
  await assert.rejects(collectNativeNovelChanges(initial), { code: 'workspace_unavailable' });
  await fsp.rmdir(initial.root);
  await fsp.rename(moved, initial.root);

  const longId = 'x'.repeat(233);
  const rows = title => [{ id: 'A', title }, { id: longId, title }];
  await data.replaceTimeline(book.dir, rows('原始'));
  const workspace = await sync();
  const collect = () => collectNativeNovelChanges(workspace);
  const refresh = () => refreshTimelineMirrors(book, workspace, ['timeline:all']);
  const dir = path.join(workspace.root, 'timeline');
  const file = path.join(dir, 'event-A.json');
  const original = await fsp.readFile(file);
  const external = path.join(tmp, 'other-record.json');
  await fsp.link(file, external);
  await data.replaceTimeline(book.dir, rows('正式更新'));
  const snapshots = new Map(workspace.snapshots);
  await assert.rejects(collect, { code: 'invalid_resource_name' });
  await assert.rejects(refresh, { code: 'invalid_resource_name', details: { stage: 'workspace_refresh' } });
  assert.deepEqual(await fsp.readFile(external), original);
  assert.deepEqual(workspace.snapshots, snapshots);
  await fsp.unlink(external);
  await fsp.writeFile(file, Buffer.from([0xff]));
  await assert.rejects(refresh, { code: 'invalid_utf8' });
  assert.deepEqual(await fsp.readFile(file), Buffer.from([0xff]));
  await fsp.writeFile(file, original);

  for (const target of [dir, workspace.root, parent]) {
    const held = target + '-held';
    await fsp.rename(target, held);
    await fsp.symlink(held, target, 'junction');
    try {
      await assert.rejects(collect);
      await assert.rejects(refresh, { details: { stage: 'workspace_refresh' } });
      if (target !== dir) await assert.rejects(sync, { code: 'invalid_resource_name' });
      assert.deepEqual(await fsp.readFile(file), original);
    } finally {
      await fsp.unlink(target);
      await fsp.rename(held, target);
    }
  }
  // Another link made after a clean read still cannot observe the replacement.
  const read = fsp.readFile;
  fsp.readFile = async (target, ...args) => {
    const bytes = await read(target, ...args);
    if (target === file) await fsp.link(file, external);
    return bytes;
  };
  try { await refresh(); } finally { fsp.readFile = read; }
  assert.deepEqual(await read(external), original);
  for (const { id } of rows()) {
    const updated = path.join(dir, 'event-' + id + '.json');
    assert.equal(JSON.parse(await fsp.readFile(updated, 'utf8')).title, '正式更新');
    if (process.platform !== 'win32') assert.equal((await fsp.stat(updated)).mode & 0o077, 0);
  }
}

async function checkWorkspace(tmp) {
  const novels = require('../src/main/store/novels');
  const novelData = require('../src/main/store/novelData');
  const {
    collectNativeNovelChanges,
    refreshTimelineMirrors,
    resourceRefFromRelativePath,
    resourceRelativePath,
    syncNativeNovelWorkspace,
  } = require('../src/main/codex-runtime/nativeNovelWorkspace');

  const novel = await novels.createNovel({ title: '工作区映射测试', dir: path.join(tmp, 'novel') });
  await novelData.writeChapterWithMeta(novel.dir, 'chapter-001.md', '原文。', {}, { baseContent: '' });
  const { readResource, searchResources } = require('../src/main/mcp/novelResources');
  const size = 12;
  const cards = path.join(novel.dir, 'characters');
  const items = path.join(novel.dir, 'assets', 'items');
  for (let i = 0; i < size; i++) {
    await fsp.writeFile(path.join(cards, i + '.json'), JSON.stringify({ id: 'c' + i, name: '甲' + i, bio: '合成样本' }));
    await fsp.writeFile(path.join(items, i + '.json'), JSON.stringify({ id: 'a' + i, name: '乙' + i, description: '合成样本' }));
  }
  async function countReads(operation, expected) {
    const original = fsp.readFile;
    const reads = { characters: 0, assets: 0 };
    fsp.readFile = async (file, ...args) => {
      if (path.dirname(file) === cards && !file.endsWith('.memory.json')) reads.characters++;
      if (path.dirname(file) === items) reads.assets++;
      return original(file, ...args);
    };
    try {
      const result = await operation();
      assert.deepEqual(reads, { characters: expected, assets: expected });
      return result;
    } finally {
      fsp.readFile = original;
    }
  }
  const workspace = await countReads(() => syncNativeNovelWorkspace(novel, path.join(tmp, 'workspaces')), size);
  const options = { query: '合成样本', kinds: ['character', 'asset'] };
  const found = await countReads(() => searchResources(novel, options), size);
  assert.equal(found.total, 2 * size);
  for (const ref of ['asset:a0', 'character:c0']) {
    const current = await readResource(novel, ref);
    const relativePath = resourceRelativePath(ref);
    assert.deepEqual(workspace.snapshots.get(ref), { ...current, relativePath });
    assert.equal(await fsp.readFile(path.join(workspace.root, relativePath), 'utf8'), current.content);
    assert.equal(found.data.find(item => item.resourceRef === ref).sourceHash, current.sourceHash);
  }
  await countReads(() => refreshTimelineMirrors(novel, workspace, ['timeline:all']), 0);
  await fsp.writeFile(path.join(cards, '0.json'), JSON.stringify({ id: 'c0', name: '修改后' }));
  assert.notEqual((await readResource(novel, 'character:c0')).sourceHash, workspace.snapshots.get('character:c0').sourceHash);
  assert.equal((await searchResources(novel, options)).total, 2 * size - 1);

  assert.equal(await fsp.readFile(path.join(workspace.root, 'chapters/chapter-001.md'), 'utf8'), '原文。');
  assert.equal(resourceRelativePath('chapter:chapter-001.md'), 'chapters/chapter-001.md');
  assert.equal(resourceRelativePath('outline:chapter:1:2:3'), 'outlines/chapter-v001-s002-c003.md');
  assert.equal(resourceRefFromRelativePath('outlines/chapter-v001-s002-c003.md'), 'outline:chapter:1:2:3');
  assert.equal(resourceRelativePath('timeline:event:black-tide-01'), 'timeline/event-black-tide-01.json');
  assert.equal(resourceRefFromRelativePath('timeline/event-black-tide-01.json'), 'timeline:event:black-tide-01');
  assert.equal(resourceRefFromRelativePath('characters/lin-ji.json'), 'character:lin-ji');

  await fsp.writeFile(path.join(workspace.root, 'chapters/chapter-001.md'), '修改后。\n', 'utf8');
  await fsp.mkdir(path.join(workspace.root, 'characters'), { recursive: true });
  await fsp.writeFile(path.join(workspace.root, 'characters/lin-ji.json'), '{"id":"lin-ji","name":"林霁"}\n', 'utf8');
  const changes = await collectNativeNovelChanges(workspace);
  assert.deepEqual(changes.map((item) => [item.resourceRef, item.mode]), [
    ['chapter:chapter-001.md', 'replace'],
    ['character:lin-ji', 'create'],
  ]);

  await fsp.writeFile(path.join(workspace.root, 'unexpected.txt'), '不得提交', 'utf8');
  await assert.rejects(() => collectNativeNovelChanges(workspace), /未知小说文件/u);
  assert.throws(() => resourceRefFromRelativePath('../novel-secret'), /未知小说文件/u);
}

async function checkMirrorIdentity(tmp) {
  const novels = require('../src/main/store/novels');
  const data = require('../src/main/store/novelData');
  const { collectNativeNovelChanges, refreshTimelineMirrors, resourceRelativePath,
    syncNativeNovelWorkspace, workspaceKey } = require('../src/main/codex-runtime/nativeNovelWorkspace');
  const root = path.join(tmp, 'workspaces');
  const sync = novel => syncNativeNovelWorkspace(novel, root);

  // Probe this volume rather than assuming a platform's case/Unicode rules.
  async function aliases(first, second) {
    const dir = await fsp.mkdtemp(path.join(tmp, 'probe-'));
    await fsp.writeFile(path.join(dir, first + '.json'), '');
    return fsp.stat(path.join(dir, second + '.json')).then(() => true, error => {
      if (error.code === 'ENOENT') return false;
      throw error;
    });
  }

  const cases = [['A', 'a'], ['é', 'e\u0301'], ['Ａ', 'A', '月亮']];
  if (process.platform !== 'win32') {
    cases[0].push('a:b', 'a_b', '月亮');
    cases.push(['a:b', 'a_b', '月亮']);
  }
  for (const [i, ids] of cases.entries()) {
    const novel = await novels.createNovel({ title: '名称映射' + i, dir: path.join(tmp, 'names' + i) });
    for (const id of ids) await data.upsertAsset(novel.dir, { id, name: id });
    const expected = await data.listAssets(novel.dir);
    if (await aliases(ids[0], ids[1])) {
      await assert.rejects(sync(novel), { code: 'workspace_path_conflict' });
      const assets = path.join(root, workspaceKey(novel.id), 'assets');
      const [stored] = (await fsp.readdir(assets)).filter(name => ids.slice(0, 2).includes(name.slice(0, -5)));
      assert.equal(JSON.parse(await fsp.readFile(path.join(assets, stored), 'utf8')).id, stored.slice(0, -5));
    } else {
      const workspace = await sync(novel);
      assert.deepEqual(await collectNativeNovelChanges(workspace), []);
      const ref = 'asset:' + ids[1];
      await fsp.writeFile(path.join(workspace.root, resourceRelativePath(ref)), '{"name":"修改"}');
      const changes = await collectNativeNovelChanges(workspace);
      assert.deepEqual(changes.map(item => [item.resourceRef, item.mode]), [[ref, 'replace']]);
    }
    assert.deepEqual(await data.listAssets(novel.dir), expected);
  }

  const novel = await novels.createNovel({ title: '时间线映射', dir: path.join(tmp, 'events') });
  const duplicate = [{ id: 0, title: '甲' }, { id: '0', title: '乙' }];
  const rows = await data.replaceTimeline(novel.dir, duplicate);
  const formal = require('../src/main/store/paths').novelPaths(novel.dir).timelineEvents;
  const before = await fsp.readFile(formal, 'utf8');
  const legacy = await sync(novel);
  const timelineDir = path.join(legacy.root, 'timeline');
  assert.deepEqual((await fsp.readdir(timelineDir)).sort(), ['event-0.json', 'events.json']);
  assert.deepEqual(JSON.parse(await fsp.readFile(path.join(timelineDir, 'events.json'), 'utf8')), rows);
  assert.deepEqual(JSON.parse(await fsp.readFile(path.join(timelineDir, 'event-0.json'), 'utf8')), rows[0]);
  assert.deepEqual(await collectNativeNovelChanges(legacy), []);
  await refreshTimelineMirrors(novel, legacy, ['timeline:all']);
  assert.deepEqual(await collectNativeNovelChanges(legacy), []);
  assert.equal(await fsp.readFile(formal, 'utf8'), before);

  await data.replaceTimeline(novel.dir, [{ id: 'A', title: '原始' }]);
  const workspace = await sync(novel);
  const events = path.join(workspace.root, 'timeline/events.json');
  const first = path.join(workspace.root, 'timeline/event-A.json');
  const original = await fsp.readFile(first, 'utf8');
  await fsp.writeFile(events, JSON.stringify(duplicate));
  assert.deepEqual((await collectNativeNovelChanges(workspace)).map(item => item.resourceRef), ['timeline:all']);
  const pair = [{ id: 'A', title: '甲' }, { id: 'a', title: '乙' }];
  await fsp.writeFile(events, JSON.stringify(pair));
  const samePath = await aliases('event-A', 'event-a');
  if (samePath) {
    await assert.rejects(collectNativeNovelChanges(workspace), { code: 'workspace_path_conflict' });
    await data.replaceTimeline(novel.dir, pair);
    await assert.rejects(refreshTimelineMirrors(novel, workspace, ['timeline:all']), {
      code: 'workspace_path_conflict', details: { stage: 'workspace_refresh' },
    });
    assert.equal(await fsp.readFile(first, 'utf8'), original);
  } else {
    assert.equal((await collectNativeNovelChanges(workspace))[0].resourceRef, 'timeline:all');
  }
  await fsp.writeFile(events, workspace.snapshots.get('timeline:all').content);
  await fsp.writeFile(path.join(workspace.root, 'timeline/event-%41.json'), original);
  await assert.rejects(collectNativeNovelChanges(workspace), /重复映射/);
  await data.replaceTimeline(novel.dir, [{ id: 'A', title: '更新后' }]);
  const snapshots = new Map(workspace.snapshots);
  await assert.rejects(refreshTimelineMirrors(novel, workspace, ['timeline:all']), { code: 'workspace_path_conflict' });
  assert.deepEqual(workspace.snapshots, snapshots);
  assert.equal(await fsp.readFile(first, 'utf8'), original);
  await fsp.unlink(path.join(workspace.root, 'timeline/event-%41.json'));
  await fsp.rename(first, path.join(workspace.root, 'timeline/event-%41.json'));
  assert.deepEqual(await collectNativeNovelChanges(workspace), []);
  await refreshTimelineMirrors(novel, workspace, ['timeline:all']);
  assert.deepEqual(await collectNativeNovelChanges(workspace), []);
  assert.equal(workspace.snapshots.get('timeline:event:A').relativePath, 'timeline/event-%41.json');
  assert.equal(JSON.parse(await fsp.readFile(path.join(workspace.root, 'timeline/event-%41.json'), 'utf8')).title, '更新后');
  await fsp.writeFile(path.join(workspace.root, 'timeline/event-%41.json'), '{"id":"A","title":"真变更"}');
  assert.deepEqual((await collectNativeNovelChanges(workspace)).map(item => item.resourceRef), ['timeline:event:A']);

  await data.replaceTimeline(novel.dir, [pair[1]]);
  await refreshTimelineMirrors(novel, workspace, ['timeline:all']);
  assert.equal(JSON.parse(await fsp.readFile(path.join(timelineDir, 'event-%41.json'), 'utf8')).title, '真变更');
  assert(workspace.snapshots.has('timeline:event:a'));

  // Only the new ID is in the approved collection. The old spelling can
  // release its path if clean; an unapproved edit must keep its baseline.
  for (const dirty of [false, true]) {
    await data.replaceTimeline(novel.dir, [pair[0]]);
    const renamed = await sync(novel);
    const old = renamed.snapshots.get('timeline:event:A');
    if (dirty) await fsp.writeFile(first, '未批准的修改');
    await data.replaceTimeline(novel.dir, [pair[1]]);
    const refresh = refreshTimelineMirrors(novel, renamed, ['timeline:all']);
    if (dirty && samePath) {
      await assert.rejects(refresh, { code: 'workspace_path_conflict', message: /已保存/ });
      assert(!renamed.snapshots.has('timeline:event:a'));
    } else {
      await refresh;
      const next = renamed.snapshots.get('timeline:event:a');
      assert.equal(JSON.parse(await fsp.readFile(path.join(renamed.root, next.relativePath), 'utf8')).id, 'a');
    }
    if (dirty) {
      assert.equal(await fsp.readFile(first, 'utf8'), '未批准的修改');
      assert.deepEqual(renamed.snapshots.get('timeline:event:A'), old);
    } else {
      assert(!renamed.snapshots.has('timeline:event:A'));
      assert.deepEqual((await fsp.readdir(timelineDir)).sort(), ['event-a.json', 'events.json']);
    }
  }
  assert.equal((await fsp.readdir(root)).some(name => name.startsWith('.event-paths-')), false);
}

run().catch((error) => { console.error(error); process.exitCode = 1; });
