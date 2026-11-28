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
    let batches = 0, bodyReads = 0;
    const novel = {
      async listChapterMetas(id) { assert.equal(id, entry.id); batches++; return novelData.listChapterMetas(tmpNovelDir); },
      async readChapter(id, file) { assert.equal(id, entry.id); bodyReads++; return novelData.readChapter(tmpNovelDir, file); },
      async computeChapterDisplayName(id, index, title) { assert.equal(id, entry.id); return '项目名规则 ' + index + ' ' + title; },
    };
    const context = {
      window: { mana: { novel, fs: { readFile: fs.readFile } } },
      currentProjectRef: { current: entry.id }, currentNovelRef: tree, treeRefreshVersionRef: { current: 0 },
      chapterRefreshVersionsRef: { current: new Map() }, chapterSaveQueueRef: { current: { drain: async () => {} } },
      structureSaveQueuesRef: { current: new Map() }, restoreNovelStructure, setNovel(value) { tree.current = value; },
      resolveChapterTitle: ({ metadataTitle }) => metadataTitle, console,
    };
    vm.runInNewContext(appStatements(['readNovelTreeFromDisk']) + '\nthis.refresh = readNovelTreeFromDisk;', context);
    assert.equal(await context.refresh(entry), true);
    assert.equal(batches, 1); assert.equal(bodyReads, 0);
    const chapter = tree.current.volumes[0].sections[0].chapters[0];
    assert.equal(chapter.isContentLoaded, false); assert.equal(chapter.displayName, '项目名规则 1 序章');
    chapter.isContentLoaded = true;
    assert.equal(await context.refresh(entry), true); assert.equal(bodyReads, 1);
    pass('SOR2_cold_tree_uses_metadata_and_reloads_only_open_text');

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
