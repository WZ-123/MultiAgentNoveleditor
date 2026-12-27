'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

async function runChapterSaveSnapshotRegressionTest() {
  const ROOT = path.resolve(__dirname, '..');
  const results = { total: 0, passed: 0, failed: 0 };

  function pass(name, detail) {
    results.total += 1;
    results.passed += 1;
    console.log(`TEST_PASS ${name}${detail ? ': ' + detail : ''}`);
  }

  function fail(name, reason) {
    results.total += 1;
    results.failed += 1;
    console.log(`TEST_FAIL ${name}: ${reason}`);
  }

  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'chapter-save-snapshot-'));
  const previousUserDataRoot = process.env.MANA_USER_DATA_ROOT;
  const originalLoad = Module._load;
  const handlers = new Map();
  const notifications = [];
  let transaction;
  let originalAppendFile;

  try {
    process.env.MANA_USER_DATA_ROOT = path.join(root, 'app');
    Module._load = function (request, ...args) {
      if (request === 'electron') {
        return {
          ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
          webContents: {
            getAllWebContents: () => [{
              send: (channel, payload) => notifications.push({ channel, payload }),
            }],
          },
        };
      }
      return originalLoad.call(this, request, ...args);
    };

    const novelsStore = require(path.join(ROOT, 'src/main/store/novels'));
    const novelData = require(path.join(ROOT, 'src/main/store/novelData'));
    transaction = require(path.join(ROOT, 'src/main/store/projectTransactions'));
    originalAppendFile = transaction.appendFile;
    require(path.join(ROOT, 'src/main/ipc/novel')).registerNovelIpc();

    const novel = await novelsStore.createNovel({ dir: path.join(root, 'novel'), title: '章节验收' });
    const name = 'chapter-001.md';
    await novelData.writeChapterWithMeta(novel.dir, name, '最初正文', {
      title: '最初标题',
      volume: 2,
      section: 4,
      extensionField: '保留字段',
    });
    const chapterFile = path.join(novel.dir, 'chapters', name);
    const snapshotDir = path.join(require('../src/main/store/paths').novelPaths(novel.dir).chapterRevisions, name);
    const listSnapshots = async () => {
      try { return (await fs.readdir(snapshotDir)).sort(); }
      catch (error) { if (error.code === 'ENOENT') return []; throw error; }
    };

    const beforeRaw = await fs.readFile(chapterFile, 'utf8');
    const beforeRevisions = await novelData.listChapterRevisions(novel.dir, name);
    const beforeSnapshots = await listSnapshots();
    const payload = {
      id: novel.id,
      name,
      content: '用户新正文',
      metadata: { title: '用户新标题', volume: null },
      options: { createRevision: true, baseContent: '最初正文', expectedExists: true },
    };
    const submit = () => handlers.get('mana:novel:saveChapter')({}, payload);

    let injected = false;
    transaction.appendFile = (file, ...args) => {
      if (String(file).endsWith('.jsonl') && String(file).includes(`${path.sep}revisions${path.sep}chapters${path.sep}`)) {
        injected = true;
        throw Object.assign(new Error('修订索引临时不可写'), { code: 'EIO' });
      }
      return originalAppendFile(file, ...args);
    };

    let failed;
    try { failed = await submit(); }
    finally { transaction.appendFile = originalAppendFile; }

    assert.ok(injected, 'the revision index append was exercised');
    assert.equal(failed.ok, false);
    assert.equal(failed.errorCode, 'EIO');
    assert.match(failed.error, /修订索引临时不可写/u);
    assert.equal(await fs.readFile(chapterFile, 'utf8'), beforeRaw, 'failed revision creation rolls back chapter bytes');
    assert.deepEqual(await novelData.listChapterRevisions(novel.dir, name), beforeRevisions);
    assert.deepEqual(await listSnapshots(), beforeSnapshots, 'failed revision creation leaves no new snapshot');
    assert.equal(notifications.length, 0, 'failed saves do not emit change events');

    const retried = await submit();
    assert.equal(retried.ok, true, `same-input retry failed: ${retried.error || ''}`);
    const saved = retried.value;
    assert.equal(saved.name, name);
    assert.equal(saved.title, '用户新标题');
    assert.equal(saved.volume, 2);
    assert.equal(saved.section, 4);
    assert.equal(saved.seq, 1);
    const naming = await novelsStore.getChapterNamingRule(novel.id);
    assert.equal(saved.displayName, novelData.computeChapterDisplayName(naming.rule, 1, naming.separator, '用户新标题'));
    assert.deepEqual(saved.metadata, {
      title: '用户新标题',
      volume: 2,
      section: 4,
      extensionField: '保留字段',
    });
    assert.equal(typeof saved.contentHash, 'string');
    assert.ok(saved.bytes > 0);
    assert.ok(saved.revision?.id);

    const stored = await novelData.readChapterWithMeta(novel.dir, name);
    assert.equal(stored.content, '用户新正文');
    assert.deepEqual(stored.metadata, saved.metadata);
    const revisions = await novelData.listChapterRevisions(novel.dir, name);
    assert.equal(revisions.length, beforeRevisions.length + 1);
    assert.equal(revisions[0].id, saved.revision.id);
    assert.equal((await novelData.readChapterRevision(novel.dir, name, saved.revision.id)).content, '用户新正文');
    assert.equal((await listSnapshots()).length, beforeSnapshots.length + 1);
    assert.equal(notifications.length, 1);
    assert.deepEqual(notifications[0], {
      channel: 'mana:chapter:changed',
      payload: { name, action: 'updated', title: '用户新标题', novelId: novel.id },
    });

    const withoutOptions = await handlers.get('mana:novel:saveChapter')({}, {
      id: novel.id, name, content: '未传选项保存', metadata: { title: '用户新标题' },
    });
    assert.equal(withoutOptions.ok, true);
    assert.equal(withoutOptions.value.revision, null);
    assert.equal((await novelData.listChapterRevisions(novel.dir, name)).length, 1);

    const disabled = await handlers.get('mana:novel:saveChapter')({}, {
      id: novel.id, name, content: '禁用快照保存', metadata: { title: '用户新标题' }, options: { createRevision: false },
    });
    assert.equal(disabled.ok, true);
    assert.equal(disabled.value.revision, null);
    assert.equal((await novelData.listChapterRevisions(novel.dir, name)).length, 1);

    const enabled = await handlers.get('mana:novel:saveChapter')({}, {
      id: novel.id,
      name,
      content: '启用快照保存',
      metadata: { title: '用户新标题' },
      options: { createRevision: true, source: 'autosave', revisionLabel: '测试快照' },
    });
    assert.equal(enabled.ok, true);
    assert.equal(enabled.value.revision.source, 'autosave');
    assert.equal(enabled.value.revision.label, '测试快照');
    assert.equal((await novelData.listChapterRevisions(novel.dir, name)).length, 2);
    pass('CSS1_ipc_save_is_atomic_with_revision', 'index failure preserves bytes/revisions/snapshots and the identical request retries successfully with canonical metadata');

    const other = await novelData.createChapterRevision(novel.dir, 'chapter-002.md', '另一章正文');
    const first = saved.revision;
    const index = snapshotDir + '.jsonl';
    const originalIndex = await fs.readFile(index, 'utf8');
    const originalChapter = await fs.readFile(chapterFile);
    const originalSnapshots = await listSnapshots();
    const snapshot = path.join(snapshotDir, first.snapshotFile);
    const otherFile = path.join(path.dirname(snapshotDir), other.chapterName, other.snapshotFile);
    const preview = () => novelData.readChapterRevision(novel.dir, name, first.id);
    const badRows = [
      { ...first, chapterName: other.chapterName },
      { ...first, snapshotFile: '../' + other.chapterName + '/' + other.snapshotFile },
      { ...first, snapshotFile: enabled.value.revision.snapshotFile },
    ];
    const invalid = badRows.map(row => JSON.stringify(row));
    invalid.push(originalIndex + JSON.stringify(first), originalIndex + '{broken', originalIndex + 'null');
    for (const text of invalid) {
      await fs.writeFile(index, text);
      await assert.rejects(preview, { code: 'invalid_revision_index' });
      await assert.rejects(novelData.listChapterRevisions(novel.dir, name), { code: 'invalid_revision_index' });
      await assert.rejects(novelData.saveChapterWithRevision(novel.dir, name, '不应保存', {}, { createRevision: true }), { code: 'invalid_revision_index' });
      await assert.rejects(novelData.deleteChapter(novel.dir, name, { confirmed: true }), { code: 'invalid_revision_index' });
      assert.equal(await fs.readFile(index, 'utf8'), text);
      assert.deepEqual(await fs.readFile(chapterFile), originalChapter);
      assert.deepEqual(await listSnapshots(), originalSnapshots);
    }
    await fs.writeFile(index, originalIndex);
    pass('CSS3_invalid_revision_index', 'foreign chapter, redirected filename, duplicate id and malformed rows block reads and roll back saves and deletes');

    const bytes = await fs.readFile(snapshot);
    await fs.unlink(snapshot);
    await fs.symlink(otherFile, snapshot);
    await assert.rejects(preview, { code: 'invalid_resource_name' });
    await fs.unlink(snapshot);
    await fs.link(otherFile, snapshot);
    await assert.rejects(preview, { code: 'invalid_resource_name' });
    await fs.unlink(snapshot);
    await fs.writeFile(snapshot, bytes);
    const baseline = await preview();
    assert.equal(baseline.previewHash, first.snapshotHash);
    await fs.writeFile(snapshot, '替换后的快照');
    await assert.rejects(preview, { code: 'revision_snapshot_mismatch' });
    await assert.rejects(novelData.restoreChapterRevision(novel.dir, name, first.id, {
      previewHash: baseline.previewHash, targetHash: baseline.targetHash, baseContent: '启用快照保存',
    }), { code: 'revision_snapshot_mismatch' });
    assert.deepEqual(await fs.readFile(chapterFile), originalChapter);
    await fs.writeFile(snapshot, bytes);
    await fs.unlink(index);
    await fs.symlink(path.join(path.dirname(snapshotDir), other.chapterName + '.jsonl'), index);
    await assert.rejects(preview, { code: 'invalid_resource_name' });
    await fs.unlink(index);
    pass('CSS4_revision_files', 'linked files and modified snapshots cannot substitute revision bytes');

    const legacy = JSON.stringify({ id: first.id, snapshotFile: first.snapshotFile, extension: '保留' });
    await fs.writeFile(index, legacy);
    assert.equal((await preview()).previewHash, baseline.previewHash);
    const added = await novelData.createChapterRevision(novel.dir, name, '继续保存');
    assert.ok((await fs.readFile(index, 'utf8')).startsWith(legacy + '\n'));
    assert.deepEqual((await novelData.listChapterRevisions(novel.dir, name)).map(row => row.id), [added.id, first.id]);
    assert.equal((await preview()).content, '用户新正文');
    pass('CSS5_legacy_revision', 'a legacy index without chapterName, hash or trailing newline stays readable and appends without rewriting old fields');

    const getTime = Date.prototype.getTime;
    const random = Math.random;
    const previousIndex = await fs.readFile(index);
    await transaction.exclusive(novel.dir, async () => {
      try {
        Date.prototype.getTime = () => 1700000000000;
        Math.random = () => 0.5;
        const collision = await novelData.createChapterRevision(novel.dir, name, '固定编号的旧快照');
        await assert.rejects(novelData.createChapterRevision(novel.dir, name, '不可覆盖'), { code: 'resource_name_conflict' });
        assert.equal((await novelData.readChapterRevision(novel.dir, name, collision.id)).content, '固定编号的旧快照');
        await fs.writeFile(index, previousIndex);
        await assert.rejects(novelData.createChapterRevision(novel.dir, name, '不可覆盖孤立文件'), { code: 'resource_name_conflict' });
        assert.deepEqual(await fs.readFile(index), previousIndex);
      } finally {
        Date.prototype.getTime = getTime;
        Math.random = random;
      }
    });
    pass('CSS6_revision_collision', 'an existing identifier or unindexed snapshot cannot be overwritten');

    const appCode = await fs.readFile(path.join(ROOT, 'src/App.jsx'), 'utf8');
    assert.ok(appCode.includes('const applySavedChapterSnapshot = useCallback('));
    assert.match(appCode, /const saved = await window\.mana\.novel\.saveChapter\(\s*novelId,\s*name,\s*content,\s*\{ title: chapTitle \}/u);
    assert.ok(appCode.includes('content, expectedContent, novelId, isContentLoaded: true, isDirty: false,'));
    assert.ok(appCode.includes('saveChapterContentToDisk(chapterId, ch.content, {'));
    assert.ok(appCode.includes('next.lastSavedContent = content;'));
    assert.ok(appCode.includes('next.isDirty = next.content !== content;'));
    pass('CSS2_renderer_reconciles_after_save', 'manual save, autosave, and close-tab save all reapply the canonical title/displayName snapshot');
  } catch (err) {
    fail('CSS_harness', err?.stack || String(err));
    process.exitCode = 1;
  } finally {
    if (transaction && originalAppendFile) transaction.appendFile = originalAppendFile;
    Module._load = originalLoad;
    if (previousUserDataRoot === undefined) delete process.env.MANA_USER_DATA_ROOT;
    else process.env.MANA_USER_DATA_ROOT = previousUserDataRoot;
    await fs.rm(root, { recursive: true, force: true });
  }

  console.log('');
  console.log(`TEST_SUMMARY ${results.passed}/${results.total} passed, ${results.failed} failed`);
  console.log('TEST_DONE');
  return results;
}

module.exports = { runChapterSaveSnapshotRegressionTest };

if (require.main === module) {
  runChapterSaveSnapshotRegressionTest().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
