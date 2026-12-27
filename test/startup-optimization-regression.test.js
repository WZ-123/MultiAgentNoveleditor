'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { parse } = require('espree');
const appStatements = require('./fixtures/app-statements.cjs');

const ROOT = path.resolve(__dirname, '..');
const novelData = require(path.join(ROOT, 'src/main/store/novelData.js'));

async function runStartupOptimizationRegressionTest() {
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

  let tmpNovelDir = null;
  try {
    tmpNovelDir = await fs.mkdtemp(path.join(os.tmpdir(), 'startup-opt-reg-'));
    await fs.mkdir(path.join(tmpNovelDir, 'chapters'), { recursive: true });
    await fs.writeFile(
      path.join(tmpNovelDir, 'chapters', 'chapter-001.md'),
      `# 序章\n\n${'正文段落。'.repeat(5000)}`,
      'utf8'
    );

    const legacyMeta = await novelData.readChapterMeta(tmpNovelDir, 'chapter-001.md');
    assert.ok(legacyMeta);
    assert.equal(legacyMeta.metadata, null);
    assert.equal(legacyMeta.headingTitle, '序章');
    pass('SOR1_read_chapter_meta_extracts_heading_without_frontmatter', 'lightweight chapter metadata reads can now recover the leading H1 for legacy files');

    const batchMeta = await novelData.listChapterMetas(tmpNovelDir);
    assert.equal(batchMeta.length, 1);
    assert.equal(batchMeta[0].fileName, 'chapter-001.md');
    assert.equal(batchMeta[0].headingTitle, '序章');
    assert.equal(batchMeta[0].title, '序章');
    assert.equal(batchMeta[0].volume, null);
    assert.equal(batchMeta[0].section, null);
    pass('SOR1b_list_chapter_metas_batches_startup_reads', 'chapter metadata can now be collected in one main-process sweep for startup hydration');

    const { restoreNovelStructure } = await import('../src/domain/novelStructure.mjs');
    const entry = { id: 'startup-test', dir: tmpNovelDir };
    const tree = { current: { volumes: [] } };
    const files = [batchMeta[0], ...Array.from({ length: 499 }, (_, i) => ({
      fileName: 'chapter-' + String(i + 2).padStart(3, '0') + '.md', title: '',
    }))];
    const structure = { version: 2, volumes: [{ id: 'v', sections: [
      { id: 'empty', chapterFiles: [] },
      { id: 's', chapterFiles: files.map(ch => ch.fileName) },
    ] }] };
    const snapshot = { structure, chapters: files.map((ch, i) => ({ ...ch, seq: i + 1, displayName: '宿主名称 ' + (i + 1) })) };
    let batches = 0;
    const bodyReads = [], unexpected = [], removed = [], retained = [];
    const novel = {
      async readChapterTree(id) { assert.equal(id, entry.id); batches++; return snapshot; },
      async readChapter(id, file) { assert.equal(id, entry.id); bodyReads.push(file); return novelData.readChapter(tmpNovelDir, file); },
      computeChapterDisplayName() { unexpected.push('per-chapter IPC'); },
      getChapterNaming() { unexpected.push('redundant naming request'); },
    };
    const context = {
      window: { mana: { novel, fs: { readFile() { unexpected.push('raw project read'); } } } },
      currentProjectRef: { current: entry.id }, currentNovelRef: tree, chapterNamingVersionRef: { current: 0 }, treeRefreshVersionRef: { current: 0 },
      chapterRefreshVersionsRef: { current: new Map() }, chapterSaveQueueRef: { current: { drain: async () => {} } },
      structureSaveQueuesRef: { current: new Map() }, restoreNovelStructure, setNovel(value) { tree.current = value; },
      retainDeletedChapterDraft(id, ch) { retained.push([id, ch.content]); }, removeDeletedChapterIdsFromTabs(ids) { removed.push(...ids); },
      resolveChapterTitle: ({ metadataTitle }) => metadataTitle, setSaveToast() {}, console: { error() {} },
    };
    vm.runInNewContext(appStatements(['readNovelTreeFromDisk']) + '\nthis.refresh = readNovelTreeFromDisk;', context);
    const first = () => tree.current.volumes[0].sections[1].chapters[0];
    assert.equal(await context.refresh(entry), true);
    assert.equal(batches, 1);
    assert.deepEqual(bodyReads, []);
    assert.equal(tree.current.volumes[0].sections[0].id, 'empty');
    assert.equal(tree.current.volumes[0].sections[1].chapters[499].displayName, '宿主名称 500');
    assert.equal(first().isContentLoaded, false);
    assert.equal(first().displayName, '宿主名称 1');
    const chapterId = first().id;
    first().isContentLoaded = true;
    assert.equal(await context.refresh(entry), true);
    assert.deepEqual(bodyReads, ['chapter-001.md']);
    assert.equal(first().id, chapterId);
    assert.ok(first().content.startsWith('# 序章'));
    assert.deepEqual(unexpected, []);
    pass('SOR2_cold_tree_uses_one_host_snapshot_and_reloads_only_open_text');

    const tick = () => new Promise(resolve => setImmediate(resolve));
    const renamed = Promise.withResolvers();
    let reads = 0;
    novel.readChapter = () => { reads++; return renamed.promise; };
    const earlier = context.refresh(entry);
    await tick();
    assert.equal(reads, 1);
    const edited = { ...first(), _title: '新标题', displayName: '第一章 / 新标题', content: '新正文', lastSavedContent: '新正文' };
    tree.current.volumes[0].sections[1].chapters[0] = edited;
    renamed.resolve('陈旧的正文');
    assert.equal(await earlier, true);
    assert.equal(first(), edited);
    pass('SOR2a_old_tree_cannot_replace_a_completed_save_or_new_title');

    const late = Promise.withResolvers();
    novel.readChapter = () => { reads++; return late.promise; };
    const refreshing = context.refresh(entry);
    await tick();
    assert.equal(reads, 2);
    Object.assign(first(), { content: '输入中的草稿', isDirty: true });
    late.resolve('旧正文');
    assert.equal(await refreshing, true);
    assert.equal(first().content, '输入中的草稿');
    novel.readChapterTree = async () => ({ chapters: [], structure });
    assert.equal(await context.refresh(entry), true);
    assert.deepEqual(retained, [[entry.id, '输入中的草稿']]);
    assert.ok(removed.includes(chapterId));
    assert.equal(tree.current.volumes[0].sections.length, 2);
    pass('SOR2b_typing_and_deleted_drafts_survive_tree_refresh');

    const old = Promise.withResolvers();
    let entered = false;
    novel.readChapterTree = () => { entered = true; return old.promise; };
    const errors = [];
    const delayed = context.refresh(entry, err => errors.push(err.message));
    await tick();
    assert.ok(entered);
    novel.readChapterTree = async () => { throw new Error('目录不可读'); };
    assert.equal(await context.refresh(entry, err => errors.push(err.message)), false);
    old.reject(new Error('过期请求'));
    assert.equal(await delayed, false);
    assert.deepEqual(errors, ['目录不可读']);
    pass('SOR2c_only_current_tree_failure_notifies_the_deletion_caller');

    // Electron can deliver delete, the command receipt, then structure-deleted.
    // The second read may be the only one that can publish a result.
    for (const latestSucceeds of [false, true]) {
      const { serializeNovelStructure } = await import('../src/domain/novelStructure.mjs');
      const reads = [], toasts = [];
      let push, toast;
      const owner = entry.id;
      const remaining = { version: 2, volumes: [{ id: 'kept', sections: [] }] };
      tree.current = { volumes: [{ id: 'removed', sections: [{ id: 's', chapters: [{ id: 'one', fileName: 'chapter-001.md' }] }] }, ...remaining.volumes] };
      const api = {
        onChapterChanged(fn) { push = fn; },
        async readChapterSnapshot() { return { exists: false }; },
        async deleteStructure() {
          push({ novelId: owner, name: 'chapter-001.md', action: 'delete' });
          return { novelId: owner, removedFiles: ['chapter-001.md'], structure: remaining };
        },
        readChapterTree() {
          const read = Promise.withResolvers();
          reads.push(read);
          return read.promise;
        },
      };
      const harness = {
        ...context, activeNovelId: owner, window: { confirm: () => true, mana: { novel: api } },
        treeRefreshPendingRef: { current: null }, structureDeletionRef: { current: null },
        flushProjectSavesRef: { current: async () => {} }, serializeNovelStructure, crypto, t: key => key,
        setDeletingStructure() {}, setSaveToast(value) {
          const next = typeof value === 'function' ? value(toast) : value;
          if (next !== toast) toasts.push(next);
          toast = next;
        },
        useCallback: fn => fn, activeRefreshVersionRef: { current: 0 }, setActiveNovel() {}, resetNovelUiState() {},
        useEffect(fn) { fn(); }, refreshAllChapterDisplayNames: async () => {},
        console: { error() {} },
      };
      vm.runInNewContext(appStatements(['syncNovelTreeFromDisk', 'refreshCommittedTree', 'readNovelTreeFromDisk', 'removeMissingChapter',
        'watchChapterChanges', 'deleteStructureNode', 'refreshActiveNovelState']) +
        '\nthis.remove = deleteStructureNode; this.switchTo = refreshActiveNovelState;', harness);
      const deleting = harness.remove('removed');
      await tick();
      assert.equal(reads.length, 1);
      const pushed = push({ novelId: owner, action: 'structure-deleted' });
      await tick();
      assert.equal(reads.length, 2);
      reads[0].reject(new Error('过期请求'));
      await tick();
      assert.deepEqual(toasts.map(toast => toast.type), ['success']);
      if (latestSucceeds) {
        reads[1].resolve({ chapters: [], structure: { version: 2, volumes: [{ id: 'other-client', sections: [] }] } });
      } else {
        reads[1].reject(new Error('注入名称刷新失败'));
      }
      await Promise.all([deleting, pushed]);
      if (latestSucceeds) {
        assert.equal(tree.current.volumes[0].id, 'other-client');
        assert.deepEqual(toasts.map(toast => toast.type), ['success']);
      } else {
        assert.deepEqual(toasts.map(toast => toast.type), ['success', 'warning']);
        assert.equal(toasts[1].message, '删除已完成，显示名称刷新失败：注入名称刷新失败');
        const warning = toast;
        api.readChapterTree = async () => ({ chapters: [], structure: remaining });
        await push({ novelId: owner, action: 'structure-deleted' });
        assert.equal(toast, null);
        const newer = { type: 'warning', message: '其他操作的新警告' };
        harness.setSaveToast(newer);
        await push({ novelId: owner, action: 'structure-deleted' });
        assert.equal(toast, newer);
        api.active = async () => null;
        harness.setSaveToast(warning);
        await harness.switchTo(null);
        assert.equal(toast, null);
        context.currentProjectRef.current = owner;
        harness.setSaveToast(newer);
        await harness.switchTo(null);
        assert.equal(toast, newer);
        context.currentProjectRef.current = owner;
      }
    }
    pass('SOR2d_post_delete_refresh_follows_the_latest_notification_success_or_failure');

    const mainIndexCode = await fs.readFile(path.join(ROOT, 'src/main/index.js'), 'utf8');
    const functions = parse(mainIndexCode, { ecmaVersion: 'latest' }).body.filter(node => node.type === 'FunctionDeclaration');
    const functionSource = name => {
      const node = functions.find(item => item.id.name === name);
      assert.ok(node, 'missing backend entry point ' + name);
      return mainIndexCode.slice(node.start, node.end);
    };
    const deferred = functionSource('startDeferredStartup');
    const initialize = functionSource('initBackend');
    for (const task of ['migrateSkills()', 'enforceQuota(', 'feedbackSyncWorker.start()', 'cleanupExpiredProjects()']) {
      assert.ok(deferred.includes(task), 'expected deferred task ' + task);
      assert.equal(initialize.includes(task), false);
    }

    const mainCode = await fs.readFile(path.join(ROOT, 'main.js'), 'utf8');
    const createWindowIndex = mainCode.indexOf('await createWindow();');
    const deferredIndex = mainCode.indexOf('backend.startDeferredStartup?.().catch');
    assert.ok(createWindowIndex >= 0);
    assert.ok(deferredIndex > createWindowIndex);
    pass('SOR3_main_process_defers_noncritical_startup_work', 'Skill migration, quota enforcement, feedback sync and staging cleanup run after createWindow instead of blocking initBackend');
  } catch (err) {
    fail('SOR_harness', err && err.stack ? err.stack : String(err));
  } finally {
    if (tmpNovelDir) {
      await fs.rm(tmpNovelDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  console.log('');
  console.log(`TEST_SUMMARY ${results.passed}/${results.total} passed, ${results.failed} failed`);
  console.log('TEST_DONE');
  return results;
}

module.exports = { runStartupOptimizationRegressionTest };

if (require.main === module) {
  runStartupOptimizationRegressionTest().then(result => { if (result.failed) process.exitCode = 1; }).catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
