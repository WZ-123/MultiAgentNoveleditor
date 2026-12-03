'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const merge = require('../src/main/import/mergeEngine');

async function run() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mana-import-merge-reset-'));
  const previousRoot = process.env.MANA_USER_DATA_ROOT;
  process.env.MANA_USER_DATA_ROOT = path.join(root, 'user-data');
  try {
    const createdStaging = await require('../src/main/import/stagingProject').createStagingProject({ chapters: [], metadata: { title: '兼容入口测试' } });
    const staging = path.join(process.env.MANA_USER_DATA_ROOT, 'import-staging', createdStaging.importId);
    const targetNovel = await require('../src/main/store/novels').createNovel({ dir: path.join(root, 'novel'), title: '目标' });
    const novel = targetNovel.dir;
    fs.mkdirSync(path.join(staging, 'world'), { recursive: true });
    fs.mkdirSync(path.join(staging, 'style'), { recursive: true });
    fs.mkdirSync(path.join(staging, 'outlines'), { recursive: true });
    fs.mkdirSync(path.join(novel, 'world'), { recursive: true });
    fs.mkdirSync(path.join(novel, 'style'), { recursive: true });
    fs.mkdirSync(path.join(novel, 'outlines'), { recursive: true });
    fs.writeFileSync(path.join(staging, 'world', 'lore.md'), '导入 lore', 'utf8');
    fs.writeFileSync(path.join(staging, 'style', 'memory.md'), '导入文风', 'utf8');
    fs.writeFileSync(path.join(novel, 'world', 'lore.md'), '原小说 lore', 'utf8');
    fs.writeFileSync(path.join(novel, 'style', 'memory.md'), '原小说文风', 'utf8');

    const created = await merge.createMergeSession(staging, targetNovel.id, novel);
    assert.ok(created.items.length >= 2);
    const [target, retained] = created.items;
    await merge.resolveConflict(created.sessionId, target.id, 'left', { userNote: '重置这一条的批注' });
    await merge.resolveConflict(created.sessionId, retained.id, 'right', { userNote: '必须保留的批注' });
    assert.equal((await merge.getMergeSummary(created.sessionId)).resolved, 2);

    await merge.resetItem(created.sessionId, target.id);
    const itemReset = await merge.getMergeSession(created.sessionId);
    const resetTarget = itemReset.items.find((item) => item.id === target.id);
    const untouched = itemReset.items.find((item) => item.id === retained.id);
    assert.deepEqual(
      { resolution: resetTarget.resolution, resolvedContent: resetTarget.resolvedContent, userNote: resetTarget.userNote, status: resetTarget.status },
      { resolution: null, resolvedContent: null, userNote: '', status: 'pending' },
    );
    assert.equal(untouched.status, 'resolved');
    assert.equal(untouched.resolution, 'right');
    assert.equal(untouched.userNote, '必须保留的批注');
    assert.deepEqual(await merge.getMergeSummary(created.sessionId), { total: created.items.length, resolved: 1, disputed: 0, pending: created.items.length - 1 });
    console.log('IMPORT-T10A passed: resetItem clears only its reviewed item and preserves the other durable decision.');

    const beforeInvalid = await merge.getMergeSession(created.sessionId);
    for (const itemId of [null, '', 0, {}, [], 'item-from-another-session']) {
      await assert.rejects(merge.resetItem(created.sessionId, itemId), { code: 'invalid_merge_item' });
      assert.deepEqual(await merge.getMergeSession(created.sessionId), beforeInvalid);
    }
    console.log('IMPORT-T10B passed: malformed and unknown item identities are rejected without clearing any decision.');

    await merge.resetAll(created.sessionId);
    const reset = await merge.getMergeSession(created.sessionId);
    assert.ok(reset.items.every((item) => item.resolution === null && item.resolvedContent === null && item.userNote === '' && item.status === 'pending'));
    assert.deepEqual(await merge.getMergeSummary(created.sessionId), { total: created.items.length, resolved: 0, disputed: 0, pending: created.items.length });
    assert.equal(fs.readFileSync(path.join(novel, 'world', 'lore.md'), 'utf8'), '原小说 lore');
    console.log('IMPORT-T10C passed: resetAll remains the legacy no-itemId operation and leaves the target novel unchanged before finalization.');
  } finally {
    if (previousRoot === undefined) delete process.env.MANA_USER_DATA_ROOT; else process.env.MANA_USER_DATA_ROOT = previousRoot;
    fs.rmSync(root, { recursive: true, force: true });
  }
}

if (require.main === module) run().catch((error) => { console.error(error); process.exitCode = 1; });
module.exports = { run };
