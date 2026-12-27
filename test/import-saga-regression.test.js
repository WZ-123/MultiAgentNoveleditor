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

    const bindingStore = new ImportRunStore({ root: path.join(root, 'binding-runs') });
    const bindingSessions = new Map(['merge-old', 'merge-new', 'merge-recovery'].map((id) => [id, {
      id, stagingId: id === 'merge-recovery' ? 'recovery-import' : 'binding-import', novelId: 'target-novel', items: [],
    }]));
    const mergeWrites = [], decisionWrites = [];
    const bindingMerge = {
      getMergeSession: async (id) => bindingSessions.get(id) || null,
      applyDecision: async (id) => { decisionWrites.push(id); },
      getMergeSummary: async () => ({ total: 1, resolved: 1, disputed: 0, pending: 0 }),
      executeMerge: async (id, authority) => {
        mergeWrites.push(id);
        await authority.decide({ id, kind: 'merge', sessionId: id, novelId: authority.target.id, importId: authority.target.importId, targetDir: authority.target.root, plan: { id, changes: [] } });
        return { written: 1, sessionId: id };
      },
    };
    const bindingService = new ImportSagaService({ store: bindingStore, merge: bindingMerge, stagingRoot: path.join(root, 'binding-staging') });
    const bindingTarget = path.join(root, 'binding-target');
    const createdBinding = await bindingStore.create({ runId: 'binding-run', importId: 'binding-import', state: 'review', targetNovelId: 'target-novel' });
    const bound = await bindingStore.command(createdBinding.runId, 'mergePrepared', { novelId: 'target-novel', sessionId: 'merge-old', targetDir: bindingTarget }, { expectedRevision: createdBinding.revision });
    const originalBindingFinalize = bindingService.finalize.bind(bindingService);
    let replaceDuringFinalize = true;
    bindingService.finalize = async (id, input) => {
      if (replaceDuringFinalize) {
        replaceDuringFinalize = false;
        await bindingStore.command(id, 'mergePrepared', { novelId: 'target-novel', sessionId: 'merge-new', targetDir: bindingTarget }, { expectedRevision: bound.revision });
      }
      return originalBindingFinalize(id, input);
    };
    await assert.rejects(bindingService.finalizeSession('merge-old'), { code: 'import_target_mismatch' });
    bindingService.finalize = originalBindingFinalize;
    const replacement = await bindingStore.get(createdBinding.runId);
    assert.equal(replacement.mergeSessionId, 'merge-new');
    assert.deepEqual(mergeWrites, [], 'an old session submit cannot write the replacement session');
    assert.deepEqual(await bindingStore.get(createdBinding.runId), replacement, 'a stale session submit cannot change the replacement run');
    await assert.rejects(bindingService.finalizeSession('merge-old'), { code: 'import_target_mismatch' });
    assert.deepEqual(mergeWrites, [], 'an initially mismatched session cannot write the current session');
    await assert.rejects(bindingService.resolveConflict(createdBinding.runId, { itemId: 'item-a', decision: 'left', expectedSessionId: 'merge-old' }), { code: 'import_target_mismatch' });
    assert.deepEqual(decisionWrites, [], 'a mismatched dual-ID choice cannot write the replacement session');
    assert.deepEqual(await bindingStore.get(createdBinding.runId), replacement, 'a mismatched dual-ID choice cannot change the replacement run');
    const bindingReceipt = await bindingService.finalizeSession('merge-new');
    assert.equal(bindingReceipt.sessionId, 'merge-new');
    assert.deepEqual(mergeWrites, ['merge-new']);
    assert.deepEqual(await bindingService.finalizeSession('merge-new'), bindingReceipt, 'completed session retries return the original receipt');
    assert.deepEqual(mergeWrites, ['merge-new']);

    const recovery = await bindingStore.create({ runId: 'recovery-run', importId: 'recovery-import', state: 'review', targetNovelId: 'target-novel' });
    const recoveryBound = await bindingStore.command(recovery.runId, 'mergePrepared', { novelId: 'target-novel', sessionId: 'merge-recovery', targetDir: bindingTarget }, { expectedRevision: recovery.revision });
    await bindingStore.command(recovery.runId, 'fail', { error: { code: 'EIO', message: 'retry me', retryable: true } }, { expectedRevision: recoveryBound.revision });
    const recoveryReceipt = await bindingService.finalizeSession('merge-recovery');
    assert.equal(recoveryReceipt.sessionId, 'merge-recovery');
    assert.equal((await bindingStore.get(recovery.runId)).state, 'completed');
    assert.deepEqual(await bindingService.finalizeSession('merge-recovery'), recoveryReceipt, 'completed recovery remains idempotent');
    assert.deepEqual(mergeWrites, ['merge-new', 'merge-recovery']);

    const Module = require('node:module');
    const originalLoad = Module._load;
    const ipcPath = require.resolve('../src/main/ipc/import');
    const ipcHandlers = new Map(), sagaResolveCalls = [], legacyResolveCalls = [], legacyResetItemCalls = [], legacyResetAllCalls = [];
    const sagaDouble = { createMerge: async (...args) => args, resolveConflict: async (...args) => { sagaResolveCalls.push(args); return { state: 'merging' }; } };
    const legacyMergeDouble = {
      getMergeSession: async (...args) => args,
      resolveConflict: async (...args) => { legacyResolveCalls.push(args); return { id: args[1] }; },
      resetItem: async (...args) => { legacyResetItemCalls.push(args); },
      resetAll: async (...args) => { legacyResetAllCalls.push(args); },
    };
    delete require.cache[ipcPath];
    Module._load = function (request, parent, isMain) {
      if (request === 'electron') return { ipcMain: { handle: (channel, handler) => ipcHandlers.set(channel, handler) }, dialog: {}, webContents: { getAllWebContents: () => [] } };
      if (parent?.filename === ipcPath && request === '../import/importSaga') return { ImportSagaService: class { constructor() { return sagaDouble; } } };
      if (parent?.filename === ipcPath && request === '../import/mergeEngine') return legacyMergeDouble;
      return originalLoad.call(this, request, parent, isMain);
    };
    try {
      require(ipcPath).registerImportIpc();
      const resolve = ipcHandlers.get('mana:import:resolveConflict');
      const decision = { itemId: 'item-a', decision: 'left', resolvedContent: '候选', userNote: '备注', matchCharacterId: 'character-a' };
      assert.equal((await resolve({}, { runId: 'run-bound', sessionId: 'merge-old', ...decision })).ok, true);
      assert.equal(sagaResolveCalls.length, 1);
      assert.equal(sagaResolveCalls[0][0], 'run-bound');
      assert.equal(sagaResolveCalls[0][1].expectedSessionId, 'merge-old', 'dual-ID IPC retains the reviewed session binding');
      await resolve({}, { runId: 'run-only', ...decision });
      assert.equal(sagaResolveCalls.length, 2);
      assert.equal(Object.hasOwn(sagaResolveCalls[1][1], 'expectedSessionId'), false, 'runId-only IPC remains compatible');
      await resolve({}, { sessionId: 'merge-only', ...decision });
      assert.equal(sagaResolveCalls.length, 2);
      assert.equal(legacyResolveCalls.length, 1);
      assert.equal(legacyResolveCalls[0][0], 'merge-only', 'sessionId-only IPC retains the legacy session route');
      const shared = { sharedCharacters: true };
      const create = ipcHandlers.get('mana:import:createMerge');
      const get = ipcHandlers.get('mana:import:getMerge');
      assert.deepEqual((await create({}, { importId: 'source', novelId: 'novel', legacy: true, ...shared })).value, ['source', 'novel', shared]);
      assert.deepEqual((await get({}, { sessionId: 'merge-only', ...shared })).value, ['merge-only', shared]);
      await resolve({}, { sessionId: 'merge-only', ...decision, ...shared });
      assert.equal(legacyResolveCalls[1][3].sharedCharacters, true);
      const reset = ipcHandlers.get('mana:import:resetMerge');
      assert.equal((await reset({}, { sessionId: 'merge-only', itemId: 'item-a' })).ok, true);
      assert.deepEqual(legacyResetItemCalls, [['merge-only', 'item-a']], 'single-item IPC must retain the reviewed item identity');
      assert.deepEqual(legacyResetAllCalls, [], 'single-item IPC cannot degrade into resetAll');
      assert.equal((await reset({}, { sessionId: 'merge-only' })).ok, true);
      assert.deepEqual(legacyResetAllCalls, [['merge-only']], 'no-itemId IPC retains the legacy global reset route');
    } finally {
      Module._load = originalLoad;
      delete require.cache[ipcPath];
    }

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
