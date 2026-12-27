'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-task-completion-'));
  process.env.MANA_USER_DATA_ROOT = path.join(root, 'data');
  const novels = require('../src/main/store/novels');
  const novelData = require('../src/main/store/novelData');
  const history = require('../src/main/store/chatHistory');
  const model = require('../src/main/modelConfig');
  const { readResource } = require('../src/main/mcp/novelResources');
  const { evaluateTaskResult, wordCountCheck } = require('../src/main/codex-runtime/taskCompletion');
  const { normalizeTaskConstraints } = require('../src/main/codex-runtime/taskLedger');
  const { prepareTaskContinuation } = require('../src/main/codex-runtime/taskContinuation');
  const { CodexSessionService } = require('../src/main/codex-runtime/codexSessionService');
  const service = new CodexSessionService();
  let checks = 0;
  const test = async (name, fn) => { await fn(); checks++; console.log('PASS task-completion ' + name); };
  try {
    const novel = await novels.createNovel({ title: '完成状态验收', dir: path.join(root, 'novel') });
    const ref = 'chapter:chapter-001.md';
    await novelData.writeChapterWithMeta(novel.dir, 'chapter-001.md', '甲'.repeat(95), {}, { baseContent: '' });
    const resource = await readResource(novel, ref);
    const commit = { resourceRef: ref, mode: 'replace', newHash: resource.sourceHash };
    const run = { entry: novel, taskConstraints: { operation: 'write', targetResourceRefs: [ref], minBodyCjk: 100, maxBodyCjk: 100 }, committedResources: [commit], items: [] };
    await test('saved chapter is the review target and five contextual reads remain sources', async () => {
      const references = ['outline:hierarchy','outline:master','world:lore','world:places','style:memory'];
      const sources = await Promise.all([ref,...references].map(id => readResource(novel,id)));
      const items = sources.map(source => ({type:'reviewSourceDelivery',origin:'host',status:'completed',
        result:{structuredContent:{resourceRef:source.resourceRef,mode:'content',hash:source.sourceHash,content:source.content}}}));
      const taskConstraints = {operation:'edit',reviewRequired:true,reviewScope:'observed_resources'};
      const text = JSON.stringify({coveredResourceRefs:[ref],issues:[]});
      const sample = {...run,items,taskConstraints,text};
      sample.reviewRecord = await require('../src/main/codex-runtime/reviewLedger').assessReview(novel,{...sample,text:'```json\n'+text+'\n```'});
      const result = await evaluateTaskResult(sample,true);
      assert.deepEqual(result.checks.review.missingResourceRefs,[]);
      assert.deepEqual(result.checks.review.expectedResourceRefs,[ref]);
      assert.equal(result.goalVerified,true);
      const standalone = await evaluateTaskResult({...sample,committedResources:[],taskConstraints:{...taskConstraints,operation:'review'}},true);
      assert.deepEqual(standalone.checks.review.missingResourceRefs,references);
      const explicit = await evaluateTaskResult({...sample,taskConstraints:{...taskConstraints,reviewTargetResourceRefs:[references[0]]}},true);
      assert.deepEqual(explicit.checks.review.missingResourceRefs,[references[0]]);
      const missingSource = await evaluateTaskResult({...sample,taskConstraints:{...taskConstraints,reviewSourceKinds:['character']}},true);
      assert.deepEqual(missingSource.checks.review.missingSourceKinds,['character']);
    });
    await test('5 percent tolerance and exact boundaries', async () => {
      const constraints = normalizeTaskConstraints(run.taskConstraints);
      for (const count of [95, 100, 105]) assert.equal(wordCountCheck(count, constraints).status, 'met');
      assert.equal(wordCountCheck(94, constraints).status, 'below_target');
      assert.equal(wordCountCheck(106, constraints).status, 'over_target');
      assert.equal(wordCountCheck(99, normalizeTaskConstraints({ minBodyCjk: 100, wordCountToleranceRatio: 0 })).status, 'below_target');
      const result = await evaluateTaskResult(run, true);
      assert.equal(result.goalVerified, true);
      assert.equal(result.persistence.status, 'saved');
      assert.equal(result.contentReview.characterConsistency.status, 'not_evaluated');
    });
    await test('large shortfall and excess change acceptance without rollback', async () => {
      for (const minimum of [200, 40]) {
        const result = await evaluateTaskResult({ ...run, taskConstraints: { ...run.taskConstraints, minBodyCjk: minimum, maxBodyCjk: minimum } }, true);
        assert.equal(result.goalVerified, false);
        assert.equal(result.goalStatus, 'incomplete');
        assert.equal(result.modelTurnCompleted, true);
        assert.equal(result.savedResources.length, 1);
        assert.equal(result.checks.wordCount.blocking, false);
        assert.equal(await novelData.readChapter(novel.dir, 'chapter-001.md'), '甲'.repeat(95));
      }
    });
    await test('partial target commits remain incomplete', async () => {
      await novelData.writeChapterWithMeta(novel.dir, 'chapter-002.md', '乙', {}, { baseContent: '' });
      const result = await evaluateTaskResult({ ...run, taskConstraints: { operation: 'edit', targetResourceRefs: [ref, 'chapter:chapter-002.md'] } }, true);
      assert.equal(result.goalVerified, false);
      assert.ok(result.objective.unmet.includes('targets_not_saved'));
    });
    await test('normal model ending without a write is not a completed writing task', async () => {
      const result = await evaluateTaskResult({ ...run, committedResources: [] }, true);
      assert.equal(result.goalVerified, false);
      assert.ok(result.objective.unmet.includes('no_current_commit'));
    });
    await test('formal version changes invalidate commit evidence', async () => {
      const result = await evaluateTaskResult({ ...run, committedResources: [{ ...commit, newHash: 'obsolete' }] }, true);
      assert.equal(result.goalVerified, false);
      assert.ok(result.objective.unmet.includes('saved_version_changed'));
    });
    await test('interruption preserves saved evidence and marks partial persistence', async () => {
      const result = await evaluateTaskResult({ ...run, interruptionRequested: true }, false);
      assert.equal(result.goalVerified, false);
      assert.equal(result.execution.status, 'interrupted');
      assert.equal(result.persistence.status, 'partial');
      assert.equal(result.savedResources.length, 1);
    });
    await test('original memory preservation requires actual historical baseline evidence', async () => {
      const taskConstraints = { ...run.taskConstraints, preserveOriginalMemories: true };
      const missing = await evaluateTaskResult({ ...run, taskConstraints, memoryBaselines: undefined, memoryBaselinesAvailable: false }, true);
      assert.equal(missing.checks.originalMemoryBaseline.status, 'missing');
      assert.ok(missing.objective.unmet.includes('memory_baseline_unavailable'));
      assert.equal(missing.goalVerified, false);
      const empty = await evaluateTaskResult({ ...run, taskConstraints, memoryBaselines: {}, memoryBaselinesAvailable: true }, true);
      assert.equal(empty.checks.originalMemoryBaseline.status, 'available');
    });
    await test('complete ending requires independent review after objective checks pass', async () => {
      const result = await evaluateTaskResult({ ...run, taskConstraints: { ...run.taskConstraints, requiresCompleteEnding: true } }, true);
      assert.equal(result.objective.status, 'met');
      assert.equal(result.goalStatus, 'awaiting-review');
      assert.equal(result.goalVerified, false);
      assert.equal(result.contentReview.ending.status, 'required_not_evaluated');
    });
    const read = { id: 'read', type: 'mcpToolCall', name: 'read_novel_resource', arguments: { resourceRef: ref }, status: 'completed', result: { isError: false, structuredContent: { resourceRef: ref, hash: resource.sourceHash, mode: 'content', offset: 0, content: resource.content } } };
    await test('reading requires actual successful resource reads', async () => {
      const reading = { ...run, committedResources: [], taskConstraints: { operation: 'read', targetResourceRefs: [ref] } };
      assert.equal((await evaluateTaskResult(reading, true)).goalVerified, false);
      assert.equal((await evaluateTaskResult({ ...reading, items: [{ ...read, result: { isError: true } }] }, true)).goalVerified, false);
      assert.equal((await evaluateTaskResult({ ...reading, items: [read] }, true)).goalVerified, true);
      assert.equal((await evaluateTaskResult({ ...reading, items: [{ ...read, result: { structuredContent: { ...read.result.structuredContent, mode: 'metadata', content: undefined } } }] }, true)).goalVerified, false);
      assert.equal((await evaluateTaskResult({ ...reading, items: [{ ...read, result: { structuredContent: { ...read.result.structuredContent, content: '甲' } } }] }, true)).goalVerified, false);
      const pages = [0, 45].map((offset, index) => ({ ...read, id: 'page-' + index, result: { structuredContent: { ...read.result.structuredContent, offset: offset * 3, content: '甲'.repeat(index ? 50 : 45) } } }));
      assert.equal((await evaluateTaskResult({ ...reading, items: pages }, true)).goalVerified, true);
    });
    await test('review requires covered report while quality remains unevaluated', async () => {
      const review = { ...run, committedResources: [], taskConstraints: { operation: 'review', targetResourceRefs: [ref] }, items: [read], text: '审校报告' };
      assert.equal((await evaluateTaskResult(review, true)).goalVerified, false);
      const result = await evaluateTaskResult({ ...review, reviewRecord: { coverageVerified: true, coverageClaimed: [ref] } }, true);
      assert.equal(result.goalVerified, true);
      assert.equal(result.contentReview.style.status, 'not_evaluated');
      assert.equal((await evaluateTaskResult({ ...review, reviewRecord: { coverageVerified: true, coverageClaimed: [] } }, true)).goalVerified, false);
    });
    await test('roleplay and plain text do not invent objective acceptance', async () => {
      const roleplay = await evaluateTaskResult({ ...run, committedResources: [], taskConstraints: { operation: 'roleplay' } }, true);
      assert.equal(roleplay.objective.status, 'incomplete');
      assert.equal(roleplay.goalVerified, false);
      assert.equal((await evaluateTaskResult({ ...run, committedResources: [], taskConstraints: { operation: 'unspecified' } }, true)).objective.status, 'not_evaluated');
    });
    const thread = await history.createThread({ novelId: novel.id, title: '继续目标' });
    model.activeRoute = async () => ({ connection: { kind: 'api', baseUrl: 'https://example.invalid' }, model: { id: 'fixture', verification: { tools: 'ok' } } });
    service.processManager = { workspacesDirectory: path.join(root, 'workspaces'), request: async () => ({}), stop: async () => {} };
    service._ensureProcess = async () => service.processManager;
    service._bindConversation = async () => 'fixture-thread';
    service.runOneShot=async options=>{assert.equal(options.purpose,'task_intent');return {...require('./fixtures/fake-responses-server').taskIntentFixture([{text:options.text}]),modelId:'fixture'};};
    let inputs;
    service._startNativeTurn = async value => { inputs = value; return { turn: { id: 'fixture-turn' } }; };
    // This fixture isolates the native lifecycle; the staged ordinary writing
    // entrance has its own storage and dispatch tests.
    const first = { runId: 'first', conversationId: thread.id, novelId: novel.id, skillName:'mana-novel-workspace', text: '写作目标200字', taskConstraints: { operation: 'write', targetResourceRefs: [ref], minBodyCjk: 200 } };
    await service.startTurn(first);
    service.activeRuns.get(first.runId).committedResources = [commit];
    await service._finalizeRun(service.activeRuns.get(first.runId), { type: 'turn_completed', runId: first.runId, conversationId: thread.id });
    await test('persisted task result and progress agree after incomplete turn', async () => {
      const state = await service.getRunState({ runId: first.runId });
      assert.equal(state.status, 'completed');
      assert.equal(state.taskResult.goalStatus, 'incomplete');
      assert.equal(state.progress.goalStatus, 'incomplete');
      const message = (await history.getThread(thread.id)).messages.find(message => message.runtimeTaskRunId === first.runId);
      assert.equal(message.execution.taskResult.goalStatus, 'incomplete');
    });
    await test('explicit continuation inherits target and stable task identity', async () => {
      await service.startTurn({ runId: 'continue', conversationId: thread.id, novelId: novel.id,skillName:'mana-novel-workspace', text: '继续未完成任务，保留已保存内容', continueFromRunId: first.runId });
      const continuing = service.activeRuns.get('continue');
      assert.equal(continuing.taskConstraints.minBodyCjk, 200);
      assert.equal(continuing.taskId, service.runRecords.get('first').taskId);
      assert.equal(continuing.reusedSavedResources.length, 1);
      assert.ok(inputs.additionalContext.taskContinuation.value.includes('保留已完成内容'));
      await service._finalizeRun(continuing, { type: 'turn_completed', runId: 'continue', conversationId: thread.id });
      assert.equal((await service.getRunState({ runId: 'continue' })).taskResult.goalVerified, false);
    });
    await test('valid prior commits allow completion without rewriting finished content', async () => {
      await service.startTurn({ runId: 'tolerated', conversationId: thread.id, novelId: novel.id,skillName:'mana-novel-workspace', text: '继续未完成任务，目标95字', continueFromRunId: 'continue', taskConstraints: { minBodyCjk: 95 } });
      await service._finalizeRun(service.activeRuns.get('tolerated'), { type: 'turn_completed', runId: 'tolerated', conversationId: thread.id });
      const result = (await service.getRunState({ runId: 'tolerated' })).taskResult;
      assert.equal(result.goalVerified, true);
      assert.equal(result.savedResources.length, 0);
      assert.equal(result.reusedSavedResources.length, 1);
      assert.equal(await novelData.readChapter(novel.dir, 'chapter-001.md'), '甲'.repeat(95));
    });
    await test('continuation rejects completed goals and other conversations', async () => {
      const another = await history.createThread({ novelId: novel.id, title: '其他对话' });
      await assert.rejects(prepareTaskContinuation({ conversationId: another.id, novelId: novel.id, text: '继续未完成任务', continueFromRunId: first.runId }), error => error.code === 'continuation_mismatch');
      await assert.rejects(prepareTaskContinuation({ conversationId: thread.id, novelId: novel.id, text: '继续未完成任务', continueFromRunId: 'tolerated' }), error => error.code === 'continuation_unavailable');
    });
    await test('ordinary new messages do not inherit an unrelated target', async () => {
      await service.startTurn({ runId: 'ordinary', conversationId: thread.id, novelId: novel.id, text: '普通问题' });
      const ordinary = service.activeRuns.get('ordinary');
      assert.equal(ordinary.taskConstraints.minBodyCjk, null);
      assert.equal(ordinary.progress,null,'readonly discussion must not show a writing target or progress from a previous task');
      assert.equal(ordinary.reusedSavedResources.length, 0);
      await service._finalizeRun(ordinary, { type: 'turn_completed', runId: 'ordinary', conversationId: thread.id });
    });
    // The previous logical task completed in "tolerated". Later continuation
    // scenarios need their own genuinely unfinished task, not its stale ancestor.
    await assert.rejects(prepareTaskContinuation({ conversationId: thread.id, novelId: novel.id, text: '继续未完成任务', continueFromRunId: first.runId }), error => error.code === 'continuation_unavailable');
    const resumableThread = await history.createThread({ novelId: novel.id, title: '独立未完成目标' });
    const resumable = { ...first, runId: 'resumable-first', conversationId: resumableThread.id };
    await service.startTurn(resumable);
    service.activeRuns.get(resumable.runId).committedResources = [commit];
    await service._finalizeRun(service.activeRuns.get(resumable.runId), { type: 'turn_completed', runId: resumable.runId, conversationId: resumableThread.id });
    await test('restricted selection continuation requires a fresh user selection', async () => {
      const store = require('../src/main/store/chatRuns');
      const source = await store.get(resumable.runId);
      await store.save({ ...source, version: source.version + 1, editScope: { mode: 'selection', resourceRef: ref } });
      try {
        await assert.rejects(prepareTaskContinuation({ conversationId: resumableThread.id, novelId: novel.id, text: '继续未完成任务', continueFromRunId: resumable.runId }), error => error.code === 'continuation_scope_required');
      } finally { await store.save({ ...source, version: source.version + 2 }); }
    });
    await test('continuation retains the logical task original memory baseline rather than freezing unreviewed draft entries',async()=>{
      const store=require('../src/main/store/chatRuns');const source=await store.get(resumable.runId);
      const baseline={'character-memory:he':{characterId:'he',factsKnown:[{id:'initial',summary:'任务开始前的事实'}]}};
      await store.save({...source,version:source.version+1,memoryBaselines:baseline});
      try {
        const payload=await prepareTaskContinuation({conversationId:resumableThread.id,novelId:novel.id,text:'继续未完成任务',continueFromRunId:resumable.runId});
        assert.deepEqual(payload.continuation.memoryBaselines,baseline);
      } finally {await store.save({...source,version:source.version+2});}
    });
    await test('continued evidence is invalidated when saved content changes', async () => {
      const payload = await prepareTaskContinuation({ conversationId: resumableThread.id, novelId: novel.id, text: '继续未完成任务', continueFromRunId: resumable.runId, taskConstraints: { minBodyCjk: 90 } });
      await novelData.writeChapterWithMeta(novel.dir, 'chapter-001.md', '乙'.repeat(95), {}, { baseContent: '甲'.repeat(95) });
      const result = await evaluateTaskResult({ entry: novel, taskConstraints: payload.taskConstraints, committedResources: [], reusedSavedResources: payload.continuation.savedResources }, true);
      assert.equal(result.goalVerified, false);
      assert.ok(result.objective.unmet.includes('saved_version_changed'));
    });
    await test('crash recovery retains partial saves and accurate progress', async () => {
      const source = await service.getRunState({ runId: resumable.runId });
      const current = await readResource(novel, ref);
      await history.ensureUserMessage(resumableThread.id, novel.id, { id: 'crash-user', text: '继续原写作目标' });
      await require('../src/main/store/chatRuns').save({ ...source, runId: 'crash', userMessageId: 'crash-user', status: 'running', version: 100,
        taskResult: null, savedResources: [{ ...commit, newHash: current.sourceHash }], progress: { ...source.progress, runId: 'crash', phase: 'waiting-model' } });
      const recoveredService = new CodexSessionService();
      try {
        const recovered = await recoveredService.getRunState({ runId: 'crash' });
        assert.equal(recovered.status, 'interrupted');
        assert.equal(recovered.taskResult.savedResources.length, 1);
        assert.equal(recovered.taskResult.persistence.status, 'partial');
        assert.equal(recovered.progress.goalStatus, 'interrupted');
        const continuing = await prepareTaskContinuation({ conversationId: resumableThread.id, novelId: novel.id, text: '继续未完成任务', continueFromRunId: 'crash' });
        assert.equal(continuing.taskConstraints.minBodyCjk, 200);
      } finally { await recoveredService.dispose(); }
    });
    await test('stop during native thread binding prevents dialogue dispatch',async()=>{
      const originalBind=service._bindConversation,originalStart=service._startNativeTurn;
      let starts=0;service._startNativeTurn=async()=>{starts++;return {turn:{id:'must-not-start'}};};
      try {
        let release,entered;
        const ready=new Promise(resolve=>{entered=resolve;});
        service._bindConversation=async()=>{entered();await new Promise(resolve=>{release=resolve;});return 'fixture-thread';};
        const runId='cancel-direct-start';
        const pending=service.startTurn({runId,conversationId:thread.id,novelId:novel.id,text:'写下一章并保存，写后自查'});
        const rejected=assert.rejects(pending,e=>e.code==='turn_interrupted');
        await ready;await service.interrupt({runId});release();await rejected;
        assert.equal((await service.getRunState({runId})).status,'interrupted');
        assert.equal(starts,0);
      } finally {service._bindConversation=originalBind;service._startNativeTurn=originalStart;}
    });
    const book = await novels.createNovel({ title: '类别隔离', dir: path.join(root, 'scoped') });
    await novelData.writeChapterWithMeta(book.dir, 'chapter-001.md', '甲'.repeat(95), {}, { baseContent: '' });
    await novelData.writeCharacter(book.dir, { id: 'a', name: '甲' });
    const workspace = await require('../src/main/codex-runtime/nativeNovelWorkspace').syncNativeNovelWorkspace(book, path.join(root, 'scoped-workspaces'));
    const bad = path.join(book.dir, 'assets', 'assets.json');
    await fs.writeFile(bad, '{broken asset');
    const { listResourceDescriptors } = require('../src/main/mcp/novelResources');
    await assert.rejects(listResourceDescriptors(book), SyntaxError);
    const whole = { operation: 'write', savePolicy: 'project', wordCountScope: 'whole_novel', minBodyCjk: 95 };
    const scoped = { entry: book, workspace, runId: 'scoped-run', conversationId: 'scoped-thread', taskConstraints: whole, items: [] };

    await test('whole-book progress reads only chapter bodies', async () => {
      const progress = await service._ensureWritingProgress(scoped);
      assert.equal(progress.initialTotalBodyCjk, 95);
      assert.equal((await service.getWritingProgress({ novelId: book.id, conversationId: scoped.conversationId })).totalSavedBodyCjk, 95);
    });
    await test('whole-book acceptance counts only chapters', async () => {
      const result = await evaluateTaskResult(scoped, true);
      assert.equal(result.checks.wordCount.actual, 95);
      assert.equal(result.goalVerified, false, 'a count alone cannot prove a save');
    });
    await test('whole-book read without a word target still requires chapter evidence', async () => {
      const result = await evaluateTaskResult({ ...scoped, taskConstraints: { operation: 'read', wordCountScope: 'whole_novel' } }, true);
      assert.deepEqual(result.evidence.targetResourceRefs, [ref]);
      assert.equal(result.goalVerified, false);
    });
    await test('unbound whole-book review requires coverage of every chapter', async () => {
      const result = await evaluateTaskResult({ ...scoped, taskConstraints: { operation: 'review', reviewScope: 'whole_novel' } }, true);
      assert.deepEqual(result.checks.review.missingResourceRefs, [ref]);
    });
    await test('whole-book preparation counts the new draft and leaves formal chapters unchanged', async () => {
      await require('../src/main/store/chatRuns').save({
        runId: scoped.runId, novelId: book.id, status: 'running', version: 1, workspaceRoot: workspace.root, taskConstraints: whole,
      });
      const result = await require('../src/main/mcp/writingTools').prepareNovelPatch({
        changes: [{ resourceRef: 'chapter:chapter-002.md', content: '乙'.repeat(12) }],
      }, { novel: book, novelDir: book.dir, expectedRunId: scoped.runId });
      assert.equal(result.candidateChecks.wordCount.actual, 107);
      assert.equal(result.saved, false);
      assert.deepEqual((await novelData.listChapters(book.dir)).map(item => item.name), ['chapter-001.md']);
    });
    const bind = id => require('../src/main/codex-runtime/writingScope').bindCandidateScope(book, whole, {
      participantCharacterRefs: ['character:' + id], resourceRefs: [ref],
    });
    await test('participant scope still requires a known character', async () => {
      assert.deepEqual((await bind('a')).participantCharacterRefs, ['character:a']);
      await assert.rejects(bind('missing'), { code: 'invalid_participant_scope' });
    });
    const draft = await readResource(book, ref);
    const review = async reviewSourceKinds => {
      const taskConstraints = normalizeTaskConstraints({ operation: 'edit', targetResourceRefs: [ref], reviewRequired: true, reviewSourceKinds });
      const host = { runOneShot: async options => require('./fixtures/fake-responses-server').candidateReviewFixture({
        text: { format: { schema: options.outputSchema } }, input: options.text,
      }) };
      const material = { id: 'draft', revision: 1, contents: { [ref]: draft.content }, expectedResources: [{ resourceRef: ref, hash: draft.sourceHash }] };
      const result = await require('../src/main/codex-runtime/narrativeReviewJobs').reviewCandidate(host,
        { ...scoped, taskConstraints, preparationStage: { dependencies: [] } }, material, { assertCurrent() {} });
      return result.deliveries.map(item => item.result.structuredContent.resourceRef);
    };
    await test('no additional review kinds means no catalogue expansion', async () => {
      assert.deepEqual(await review([]), [ref]);
    });
    await test('a scoped review includes exactly the required character sources', async () => {
      assert.deepEqual(await review(['character']), [ref, 'character:a']);
      await fs.writeFile(path.join(book.dir, 'characters', 'a.json'), '{broken character');
      await assert.rejects(bind('a'), SyntaxError);
      await assert.rejects(review(['character']), SyntaxError);
      assert.deepEqual(await review([]), [ref]);
      assert.equal(await fs.readFile(bad, 'utf8'), '{broken asset');
    });

    console.log(`task-completion-state: ok (${checks} scenarios)`);
  } finally { await service.dispose(); await fs.rm(root, { recursive: true, force: true, maxRetries: 3 }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
