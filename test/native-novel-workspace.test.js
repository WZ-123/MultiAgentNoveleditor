'use strict';

const assert = require('node:assert/strict');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

async function run() {
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'mana-native-workspace-'));
  process.env.MANA_USER_DATA_ROOT = path.join(tmp, 'user-data');
  try {
    await checkWorkspace(tmp);
  } finally {
    await fsp.rm(tmp, { recursive: true, force: true });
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
  console.log('native-novel-workspace: ok');
}

run().catch((error) => { console.error(error); process.exitCode = 1; });
