'use strict';

const assert = require('node:assert/strict');
const vm = require('node:vm');
const appStatements = require('./fixtures/app-statements.cjs');

async function runChapterDisplaynameReindexRegressionTest() {
  const results = { total: 0, passed: 0, failed: 0 };
  const pass = name => { results.total++; results.passed++; console.log('TEST_PASS ' + name); };
  try {
    const { computeChapterDisplayName } = await import('../src/domain/chapterNaming.mjs');
    const { mergeChapterIntoNovelTree } = await import('../src/components/chapterTreeSync.mjs');
    const { chapterLocationMetadata } = await import('../src/domain/novelStructure.mjs');
    const chapter = (id, title) => ({ id, fileName: 'chapter-' + id + '.md', _title: title, content: '', displayName: '旧名称' });
    const tree = chapters => ({ volumes: [{ id: 'v', sections: [{ id: 's', chapters }] }] });
    const currentNovelRef = { current: tree([chapter('010', '尾声'), chapter('001', '')]) };
    const chapters = () => currentNovelRef.current.volumes[0].sections[0].chapters;
    const naming = { rule: '节{cn}', separator: ' / ' };
    const calls = [];
    let pushed;
    const api = {
      getChapterNaming(id) { calls.push(id); return naming; },
      onChapterChanged(fn) { pushed = fn; },
      async readChapterSnapshot(_, file) {
        return file === 'chapter-003.md' ? { exists: false } : { exists: true, metadata: { title: '推送标题' }, content: '磁盘正文' };
      },
      async deleteChapter() { return { treeChanged: true }; },
    };
    const context = {
      window: { mana: { novel: api }, confirm: () => true, alert: assert.fail },
      currentNovelRef, currentProjectRef: { current: 'A' }, activeNovelId: 'A',
      chapterRefreshVersionsRef: { current: new Map() }, treeRefreshVersionRef: { current: 0 },
      useRef: current => ({ current }), useCallback: fn => fn, useEffect: fn => fn(),
      computeChapterDisplayName, mergeChapterIntoNovelTree, chapterLocationMetadata,
      setNovel: update => { currentNovelRef.current = typeof update === 'function' ? update(currentNovelRef.current) : update; },
      resolveChapterTitle: ({ metadataTitle }) => metadataTitle, retainDeletedChapterDraft() {}, removeDeletedChapterIdsFromTabs() {},
      novel: currentNovelRef.current, chapterEntries: chapters().map(chapter => ({ chapter })), chapterMap: new Map(),
      makeId: () => '003', t: key => key, syncStructureToMeta() {}, setOpenChapterIds() {}, activateEditorTab() {},
      TAB_PREFIX: 'chapter:', console,
    };
    vm.runInNewContext(appStatements(['chapterNamingVersionRef', 'refreshAllChapterDisplayNames', 'removeMissingChapter',
      'createChapter', 'deleteChapter', 'watchChapterChanges']) +
      '\nthis.refresh = refreshAllChapterDisplayNames; this.create = createChapter; this.remove = deleteChapter;', context);
    const settle = () => new Promise(resolve => setImmediate(resolve));
    context.create('v', 's');
    await settle();
    assert.deepEqual(calls, ['A']);
    assert.deepEqual(Array.from(chapters(), ch => ch.displayName), ['节三 / 尾声', '节一', '节二']);
    pass('CDR1_creation_uses_one_rule_and_filename_order_without_reordering_tree');

    context.chapterMap.set('003', { chapter: chapters().at(-1) });
    await context.remove('003');
    await settle();
    assert.deepEqual(calls, ['A', 'A']);
    assert.deepEqual(Array.from(chapters(), ch => ch.displayName), ['节二 / 尾声', '节一']);
    await pushed({ novelId: 'A', action: 'updated', name: 'chapter-001.md' });
    assert.equal(calls.length, 3);
    assert.equal(chapters()[1].displayName, '节一 / 推送标题');
    assert.equal(chapters()[1].content, '磁盘正文');
    await pushed({ novelId: 'A', action: 'deleted', name: 'chapter-003.md' });
    assert.equal(calls.length, 3);
    pass('CDR2_delete_and_push_reindex_once_and_repeated_missing_notice_does_nothing');

    const pending = Promise.withResolvers();
    api.getChapterNaming = () => pending.promise;
    const old = context.refresh('A');
    currentNovelRef.current = tree([{ ...chapters()[0], _title: '新标题', isDirty: true, content: '输入中的正文' }]);
    pending.resolve(naming);
    await old;
    assert.equal(chapters()[0].displayName, '节一 / 新标题');
    assert.equal(chapters()[0].content, '输入中的正文');
    assert.equal(chapters()[0].isDirty, true);
    pass('CDR3_in_flight_naming_uses_current_title_membership_and_draft');

    const late = Promise.withResolvers();
    api.getChapterNaming = () => late.promise;
    const first = context.refresh('A');
    api.getChapterNaming = () => ({ rule: '新{n}', separator: '-' });
    await context.refresh('A');
    late.resolve(naming);
    await first;
    assert.equal(chapters()[0].displayName, '新1-新标题');
    const other = Promise.withResolvers();
    api.getChapterNaming = () => other.promise;
    const stale = context.refresh('A');
    context.currentProjectRef.current = 'B';
    currentNovelRef.current = tree([chapter('010', '另一项目')]);
    other.resolve(naming);
    await stale;
    assert.equal(chapters()[0].displayName, '旧名称');
    pass('CDR4_late_rules_cannot_replace_newer_rules_or_another_project');
  } catch (error) {
    results.total++;
    results.failed++;
    console.error('TEST_FAIL CDR_harness', error);
  }
  console.log('TEST_SUMMARY ' + results.passed + '/' + results.total + ' passed, ' + results.failed + ' failed');
  console.log('TEST_DONE');
  return results;
}

module.exports = { runChapterDisplaynameReindexRegressionTest };

if (require.main === module) {
  runChapterDisplaynameReindexRegressionTest().then(result => { if (result.failed) process.exitCode = 1; })
    .catch(error => { console.error(error); process.exitCode = 1; });
}
