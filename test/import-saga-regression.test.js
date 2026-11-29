'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ImportRunStore } = require('../src/main/import/importRunStore');
const { ImportSagaService } = require('../src/main/import/importSaga');
const realFileParser = require('../src/main/import/fileParser');

async function run() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mana-import-saga-'));
  const staged = new Map();
  let importSeq = 0;
  let analysisStarts = 0;
  let analysisFinalizes = 0;
  let capturedSignal = null;
  const analysisSelections=[],analysisFeedbacks=[];
  let promotionCalls = 0;
  const conflicts = new Map();
  const staging = {
    createStagingProject: async ({ chapters, targetNovelId }) => {
      const importId = `import-${++importSeq}`;
      staged.set(importId, { importId, chapters, characters: [], world: { lore: '' }, outline: '', novelMeta: { importMeta: { targetNovelId } } });
      return { importId, chapterCount: chapters.length };
    },
    getStagingProject: async (id) => staged.get(id) || null,
    promoteToNovel: async (id, target) => { promotionCalls += 1; return { id: `novel-${id}`, title: target.title, dir: target.dir }; },
  };
  const analyzer = {
    startAnalyses: async (_dir, { abortSignal, forceDomains, reviewFeedback, onProgress }) => {
      analysisSelections.push(forceDomains);
      analysisFeedbacks.push(reviewFeedback);
      onProgress?.({ taskId: 'world', status: 'running', sourceText: 'private source' });
      onProgress?.({ taskId: 'author supplied name', status: 'running' });
      analysisStarts += 1; capturedSignal = abortSignal; return { runIds: ['role-1'], taskIds: ['world'] };
    },
    finalizeAnalyses: async () => { analysisFinalizes += 1; return { characters: 1, outline: 'ok' }; },
  };
  const merge = {
    createMergeSession: async () => {
      conflicts.set('merge-1', [{ id: 'a', status: 'pending' }, { id: 'b', status: 'pending' }]);
      return { sessionId: 'merge-1', summary: { total: 2, resolved: 0, disputed: 0, pending: 2 } };
    },
    getMergeSummary: (id) => {
      const items = conflicts.get(id) || [];
      return { total: items.length, resolved: items.filter((item) => item.status === 'resolved').length, disputed: items.filter((item) => item.status === 'disputed').length, pending: items.filter((item) => item.status === 'pending').length };
    },
    resolveConflict: (id, itemId) => { conflicts.get(id).find((item) => item.id === itemId).status = 'resolved'; },
    finalizeMerge: async (id) => {
      const summary = await merge.getMergeSummary(id);
      if (summary.pending || summary.disputed) throw Object.assign(new Error('unresolved'), { code: 'unresolved_conflicts' });
      return { written: 2 };
    },
  };
  const novels = { pathsFor: async () => ({ root: path.join(root, 'target') }) };
  const store = new ImportRunStore({ root: path.join(root, 'runs') });
  const makeService = () => new ImportSagaService({
    store, staging, analyzer, merge, novels, stagingRoot: path.join(root, 'staging'),
    fileParser: { parseNovelFiles: async () => ({ chapters: [{ title: '一', content: '正文' }], metadata: { title: '书' } }) },
    deadlines: { parse: 100, analyze: 100, promote: 100 },
  });

  try {
    const actualSource = path.join(root, 'book.md');
    fs.writeFileSync(actualSource, '# 书\n\n## 一\n\n正文\n', 'utf8');
    const realParsed = await realFileParser.parseNovelFiles([actualSource]);
    const service = makeService();
    let snapshot = await service.start({ filePaths: [actualSource], parsed: realParsed });
    assert.equal(snapshot.state, 'staged');
    assert.ok(snapshot.inputFingerprint);
    assert.equal(snapshot.inputFingerprint, realParsed.metadata.sourceCapture.fingerprint);
    assert.deepEqual(snapshot.checkpoints.map((item) => item.phase), ['parsed', 'staged']);

    snapshot = await service.resume(snapshot.runId);
    assert.equal(snapshot.state, 'analyzing');
    assert.equal(analysisStarts, 1);
    const progress = [];
    snapshot = await service.resume(snapshot.runId, item => progress.push(item));
    assert.deepEqual(progress, [{ taskId: 'world', status: 'running' }]);
    assert.equal(snapshot.state, 'review');
    assert.equal(analysisFinalizes, 1);

    const concurrent = makeService();
    concurrent.deadlines.analyze = 5000;
    let publish;
    const finished = Promise.withResolvers();
    concurrent.analyzer = {
      startAnalyses: async (_dir, { onProgress }) => {
        publish = onProgress;
        publish({ taskId: 'world', status: 'running' });
        return { runIds: ['isolated'], taskIds: ['world'] };
      },
      finalizeAnalyses: () => finished.promise,
    };
    const observedRun = await concurrent.start({ filePaths: ['/source/isolated.md'] });
    await concurrent.resume(observedRun.runId);
    const joined = Promise.withResolvers(), observed = [];
    let brokenCalls = 0;
    const broken = concurrent.resume(observedRun.runId, () => {
      brokenCalls++;
      joined.resolve();
      throw new Error('consumer failed');
    });
    await joined.promise;
    const ready = Promise.withResolvers();
    const healthy = concurrent.resume(observedRun.runId, (item) => {
      observed.push(item);
      ready.resolve();
    });
    await ready.promise;
    publish({ taskId: 'world', status: 'done' });
    finished.resolve({ characters: 0 });
    assert.equal((await broken).state, 'review');
    assert.equal((await healthy).state, 'review');
    assert.equal(brokenCalls, 2);
    assert.deepEqual(observed.map(item => item.status), ['running', 'done']);

    const restarted = makeService();
    snapshot = await restarted.get(snapshot.runId);
    assert.equal(snapshot.state, 'review');
    assert.equal(analysisStarts, 1, 'a durable review checkpoint is not charged/analyzed again after restart');
    snapshot = await restarted.finalize(snapshot.runId, { target: { title: '新书', dir: path.join(root, 'promoted') } });
    assert.equal(snapshot.state, 'completed');
    assert.equal(promotionCalls, 1);
    assert.deepEqual(snapshot.phases.map((item) => item.phase), ['picked', 'parsed', 'staged', 'analyzing', 'review', 'merging', 'promoting', 'completed']);
    assert.ok(snapshot.phases.every((item) => Number.isInteger(item.revision) && Object.hasOwn(item, 'inputFingerprint') && item.checkpoint && item.startedAt && item.completedAt));

    let cancelRun = await service.start({ filePaths: ['/source/cancel.md'] });
    cancelRun = await service.resume(cancelRun.runId);
    assert.equal(cancelRun.state, 'analyzing');
    cancelRun = await service.cancel(cancelRun.runId);
    assert.equal(cancelRun.state, 'cancelled');
    assert.equal(capturedSignal.aborted, true, 'cancel propagates to the root AbortSignal');

    let recoveryRun = await service.start({ filePaths: ['/source/recover.md'] });
    recoveryRun = await service.resume(recoveryRun.runId);
    assert.equal(recoveryRun.state, 'analyzing');
    const resumedService = makeService();
    recoveryRun = await resumedService.get(recoveryRun.runId);
    assert.equal(recoveryRun.state, 'analyzing', 'another service reading cannot declare the active owner dead');
    const startsBeforeJoin = analysisStarts;
    recoveryRun = await resumedService.resume(recoveryRun.runId);
    assert.equal(recoveryRun.state, 'review', 'same-process services join the original analysis');
    assert.equal(analysisStarts, startsBeforeJoin, 'joining a live analysis cannot start another generation');
    recoveryRun = await resumedService.cancel(recoveryRun.runId);
    await service.cancel(recoveryRun.runId);
    assert.equal((await resumedService.resume(recoveryRun.runId)).state, 'cancelled', 'cancelled imports cannot silently restart');

    let mergeRun = await service.start({ filePaths: ['/source/merge.md'], targetNovelId: 'target-novel' });
    mergeRun = await service.resume(mergeRun.runId);
    mergeRun = await service.resume(mergeRun.runId);
    mergeRun = await service.finalize(mergeRun.runId);
    assert.equal(mergeRun.state, 'merging');
    assert.equal(mergeRun.error.code, 'unresolved_conflicts');
    mergeRun = await service.resolveConflict(mergeRun.runId, { itemId: 'a', decision: 'left' });
    mergeRun = await service.resolveConflict(mergeRun.runId, { itemId: 'b', decision: 'right' });
    mergeRun = await service.finalize(mergeRun.runId);
    assert.equal(mergeRun.state, 'completed');
    assert.equal(mergeRun.checkpoints.at(-1).mergeReceipt.written, 2);
    assert.deepEqual(mergeRun.phases.map((item) => item.phase), ['picked', 'parsed', 'staged', 'analyzing', 'review', 'merging', 'promoting', 'completed']);

    let completenessRun=await service.start({filePaths:['/source/completeness.md']});
    completenessRun=await service.resume(completenessRun.runId);completenessRun=await service.resume(completenessRun.runId);assert.equal(completenessRun.state,'review');
    const retry=await service.analyzeImport(completenessRun.runId,{forceDomains:['characters'],reviewFeedback:'请回查人物身份，不是新事实。'});assert.equal(analysisFeedbacks.at(-1),'请回查人物身份，不是新事实。');assert.equal(retry.importRun.state,'analyzing');assert.deepEqual(analysisSelections.at(-1),['characters']);
    completenessRun=await service.resume(completenessRun.runId);assert.equal(completenessRun.state,'review');assert(completenessRun.checkpoints.some(c=>c.explicitAnalysisRestart&&c.forceDomains?.[0]==='characters'&&c.reviewFeedback==='请回查人物身份，不是新事实。'));
    const revision=completenessRun.revision;await assert.rejects(service.analyzeImport(completenessRun.runId,{reviewFeedback:'x'.repeat(4001)}),{code:'invalid_analysis_feedback'});assert.equal((await service.get(completenessRun.runId)).revision,revision);await assert.rejects(service.analyzeImport(completenessRun.runId,{forceDomains:['unsafe-domain']}),{code:'invalid_analysis_domains'});assert.equal((await service.get(completenessRun.runId)).revision,revision);

    const missing = await store.create({ importId: 'missing-staging', state: 'staged' });
    const missingSnapshot = await service.resume(missing.runId);
    assert.equal(missingSnapshot.state, 'interrupted');
    assert.equal(missingSnapshot.error.code, 'staging_missing');
    assert.equal(missingSnapshot.phases.at(-1).phase, 'interrupted');

    const timeoutService = new ImportSagaService({
      store: new ImportRunStore({ root: path.join(root, 'timeout-runs') }), staging,
      fileParser: { parseNovelFiles: async () => new Promise(() => {}) },
      analyzer, merge, novels, stagingRoot: path.join(root, 'staging'), deadlines: { parse: 15 },
    });
    const timedOut = await timeoutService.start({ filePaths: ['/source/timeout.md'] });
    assert.equal(timedOut.state, 'interrupted');
    assert.equal(timedOut.error.code, 'import_timeout');
    assert.equal(timedOut.checkpoints.length, 0, 'parse timeout cannot create a staging checkpoint');
    assert.deepEqual(timedOut.phases.map((item) => item.phase), ['picked', 'interrupted']);
    console.log('TEST_PASS import-saga-regression');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

if (require.main === module) run().catch((error) => { console.error(`TEST_FAIL import-saga-regression: ${error.stack || error}`); process.exitCode = 1; });
module.exports = { run };
