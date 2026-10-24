'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const source = fs.readFileSync(path.join(__dirname, '../src/App.jsx'), 'utf8');
const start = source.indexOf('  const supplementActiveChapter =');
const end = source.indexOf('  const manualSave =', start);
function harness() {
  let release, reject;
  const saved = new Promise((resolve, fail) => { release = resolve; reject = fail; });
  const chapter = { id: 'chapter-one', fileName: 'chapter-one.md', isContentLoaded: true, isDirty: true };
  const calls = [];
  const context = { activeNovelId: 'novel-one', activeChapterId: chapter.id,
    chapterMap: new Map([[chapter.id, { chapter }]]),
    preparingChapterScanRef: { current: false }, currentProjectRef: { current: 'novel-one' },
    editorNavigationVersionRef: { current: 3 },
    currentNovelRef: { current: { volumes: [{ sections: [{ chapters: [chapter] }] }] } },
    useCallback: fn => fn, setPreparingChapterScan: value => calls.push(['busy', value]),
    flushActiveChapterToDisk: async options => { calls.push(['save', options]); await saved; },
    setInitialChapterScan: value => calls.push(['request', value]),
    loadExistingNovels: () => calls.push(['novels']), setShowImportPanel: value => calls.push(['open', value]),
    showSaveToast: (...args) => calls.push(['error', ...args]),
  };
  vm.createContext(context);
  vm.runInContext(source.slice(start, end) + '\nthis.run = supplementActiveChapter;', context);
  return { context, chapter, calls, complete: () => { chapter.isDirty = false; release(); }, reject };
}
(async () => {
  let count = 0;
  const test = async (name, fn) => { await fn(); count++; console.log('TEST_PASS', name); };
  await test('manual post-write action saves before passing only the selected chapter to the shared review flow', async () => {
    const h = harness(); const run = h.context.run();
    assert.equal(h.calls.some(c => c[0] === 'open'), false);
    assert.equal(h.calls.find(c => c[0] === 'save')[1].resourceRef, 'chapter:chapter-one.md');
    h.complete(); await run;
    assert.deepEqual(JSON.parse(JSON.stringify(h.calls.find(c => c[0] === 'request')[1])), { novelId: 'novel-one', chapterNames: ['chapter-one.md'] });
    assert.equal(h.calls.find(c => c[0] === 'open')[1], true);
    assert.equal(h.context.preparingChapterScanRef.current, false);
  });
  await test('double click cannot start a second pending save or scan', async () => {
    const h = harness(); const run = h.context.run(); await h.context.run(); h.complete(); await run;
    assert.equal(h.calls.filter(c => c[0] === 'save').length, 1);
    assert.equal(h.calls.filter(c => c[0] === 'request').length, 1);
  });
  for (const transition of ['project', 'navigation']) await test(transition + ' change during save suppresses a late scan panel', async () => {
    const h = harness(); const run = h.context.run();
    if (transition === 'project') h.context.currentProjectRef.current = 'novel-two';
    else h.context.editorNavigationVersionRef.current++;
    h.complete(); await run;
    assert.equal(h.calls.some(c => c[0] === 'open' || c[0] === 'request'), false);
  });
  await test('failed save keeps the scan unopened and restores the action', async () => {
    const h = harness(); const run = h.context.run(); h.reject(new Error('snapshot mismatch')); await run;
    assert.equal(h.calls.some(c => c[0] === 'open'), false);
    assert.equal(h.calls.find(c => c[0] === 'error')[2], 'snapshot mismatch');
    assert.equal(h.context.preparingChapterScanRef.current, false);
  });
  await test('typing again while a save is pending cannot scan stale disk content as the current draft', async () => {
    const h = harness(); const run = h.context.run(); h.complete(); h.chapter.isDirty = true; await run;
    assert.equal(h.calls.some(c => c[0] === 'open'), false);
    assert.ok(h.calls.find(c => c[0] === 'error')[2].includes('未保存'));
  });
  await test('deleted or renamed target cannot be silently scanned', async () => {
    const h = harness(); const run = h.context.run(); h.complete(); h.chapter.fileName = 'renamed.md';
    // The initial object is a render snapshot; the current tree receives another object.
    h.context.currentNovelRef.current.volumes[0].sections[0].chapters = [{ ...h.chapter, fileName: 'different.md' }];
    await run; assert.equal(h.calls.some(c => c[0] === 'open'), false);
  });
  console.log(`TEST_SUMMARY ${count}/${count} passed, 0 failed`);
})().catch(error => { console.error(error); process.exitCode = 1; });
