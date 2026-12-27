'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
async function main() {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-chat-contract-'));
  process.env.MANA_USER_DATA_ROOT = path.join(tmp, 'data');
  const novels = require('../src/main/store/novels');
  const history = require('../src/main/store/chatHistory');
  const offline = require('../src/main/store/offlineLog');
  const { syncEntry } = require('../src/main/sync/offlineSync');
  const modelConfig = require('../src/main/modelConfig');
  const { CodexSessionService } = require('../src/main/codex-runtime/codexSessionService');
  const a = await novels.createNovel({ title: '甲', dir: path.join(tmp, 'a') });
  const b = await novels.createNovel({ title: '乙', dir: path.join(tmp, 'b') });
  const t = await history.createThread({ title: '甲对话', novelId: a.id });
  modelConfig.activeRoute = async () => ({ connection: { kind: 'api' }, model: { id: 'fixture', verification: { tools: 'ok' } } });
  const service = new CodexSessionService();
  let calls = 0;
  service.processManager = { workspacesDirectory: path.join(tmp, 'workspaces'), request: async () => ({}), stop: async () => {} };
  service._ensureProcess = async () => service.processManager;
  service.runOneShot=async options=>{assert.equal(options.purpose,'task_intent');return {...require('./fixtures/fake-responses-server').taskIntentFixture([{text:options.text}]),modelId:'fixture'};};
  service._bindConversation = async () => 'native-thread';
  service._startNativeTurn = async () => { calls++; return { turn: { id: 'native-turn-' + calls } }; };
  await assert.rejects(service.startTurn({ runId: 'wrong', persistence: 'chat', conversationId: t.id, novelId: b.id, userMessageId: 'wrong-user', text: '改写' }), e => e.code === 'conversation_project_mismatch');
  assert.equal(calls, 0);
  const payload = { runId: 'first', persistence: 'chat', conversationId: t.id, novelId: a.id, userMessageId: 'user-1', text: '读取人物卡' };
  const [one, duplicate] = await Promise.all([service.startTurn(payload), service.startTurn(payload)]);
  assert.equal(one.runId, duplicate.runId);
  assert.equal(calls, 1);
  assert.equal((await history.getThread(t.id)).messages.filter(m => m.id === 'user-1').length, 1);
  assert.ok(service.activeRuns.get('first').workspace, 'project chat must mount tools without a Skill');
  await assert.rejects(history.deleteThread(t.id), /进行|运行|启动/u);
  await assert.rejects(history.updateThreadNovelId(t.id, b.id), /进行|运行|启动/u);
  await history.enforceQuota(1);
  assert.ok(await history.getThread(t.id), 'quota must retain the active conversation');
  await assert.rejects(service.startTurn({ ...payload, text: '不同内容' }), e => e.code === 'run_identity_conflict');
  await assert.rejects(service.startTurn({ ...payload, runId: 'other', userMessageId: 'user-2' }), e => e.code === 'chat_turn_active');
  const state = await service.getConversationState({ conversationId: t.id });
  assert.equal(state.run.runId, 'first');
  await service._onNotification({ method: 'item/agentMessage/delta', params: { threadId: 'native-thread', turnId: one.turnId, delta: '保留这段文字' } });
  await service._onNotification({ method: 'turn/completed', params: { threadId: 'native-thread', turn: { id: one.turnId, status: 'interrupted' } } });
  const stored = (await history.getThread(t.id)).messages.find(m => m.role === 'assistant');
  assert.equal(stored.text, '保留这段文字');
  assert.equal(stored.execution.status, 'interrupted');
  assert.equal((await service.getRunState({ runId: 'first' })).status, 'interrupted');
  assert.equal(service.threadRuns.has(t.id), false);
  const savedUser = history.ensureUserMessage;
  history.ensureUserMessage = async () => { throw new Error('模拟消息落盘失败'); };
  await assert.rejects(service.startTurn({ ...payload, runId: 'save-failure', userMessageId: 'save-failure' }), /落盘失败/u);
  assert.equal(calls, 1, 'message failure must not call the model');
  assert.equal(service.threadRuns.has(t.id), false);
  history.ensureUserMessage = savedUser;

  const nativeStart = service._startNativeTurn;
  service._startNativeTurn = async () => { throw new Error('模拟模型启动失败'); };
  await assert.rejects(service.startTurn({ ...payload, runId: 'start-failure', userMessageId: 'retry-user' }), /启动失败/u);
  assert.equal(service.threadRuns.has(t.id), false);
  service._startNativeTurn = nativeStart;
  const retry = await service.startTurn({ ...payload, runId: 'retry', userMessageId: 'retry-user' });
  assert.equal((await history.getThread(t.id)).messages.filter(m => m.id === 'retry-user').length, 1);
  const projectedEvents = [];
  const recordProjectedEvent = event => projectedEvents.push(event);
  service.on('event', recordProjectedEvent);
  const nativeReasoning = { id: 'reasoning-active', type: 'reasoning', summary: ['PRIVATE_FIXTURE'], content: ['PRIVATE_FIXTURE'] };
  await service._onNotification({ method: 'item/completed', params: { threadId: 'native-thread', turnId: retry.turnId, item: nativeReasoning } });
  await service._onNotification({ method: 'item/agentMessage/delta', params: { threadId: 'native-thread', turnId: retry.turnId, delta: '公开回复' } });
  const activeState = await service.getRunState({ runId: retry.runId });
  const activeConversation = await service.getConversationState({ conversationId: t.id });
  for (const projection of [activeState, activeConversation, projectedEvents]) {
    assert.equal(JSON.stringify(projection).includes('PRIVATE_FIXTURE'), false);
  }
  assert.ok(activeState.text.includes('公开回复'), 'visible agent commentary remains a positive control');
  assert.ok(JSON.stringify(projectedEvents).includes('公开回复'));
  service.off('event', recordProjectedEvent);
  const storeRun = history.saveRunMessage;
  let failTerminalOnce = true;
  history.saveRunMessage = async (...args) => {
    if (failTerminalOnce && args[1].execution.status === 'completed') { failTerminalOnce = false; throw new Error('模拟终态落盘失败'); }
    return storeRun(...args);
  };
  const event = { type: 'turn_completed', runId: 'retry', conversationId: t.id };
  const retryRun = service.activeRuns.get('retry');
  await service._finalizeRun(retryRun, event);
  assert.equal((await service.getRunState({ runId: 'retry' })).status, 'finalizing');
  clearTimeout(service.checkpointTimers.get('retry'));
  service.checkpointTimers.delete('retry');
  retryRun.finalizing = null;
  await service._finalizeRun(retryRun, event);
  assert.equal((await service.getRunState({ runId: 'retry' })).status, 'completed');
  assert.equal(calls, 2, 'retry finalization must not rerun the model');
  assert.equal((await history.getThread(t.id)).messages.filter(m => m.runtimeTaskRunId === 'retry').length, 1);
  history.saveRunMessage = storeRun;

  const novelData = require('../src/main/store/novelData');
  await novelData.writeChapterWithMeta(a.dir, 'chapter-scope.md', '甲乙丙\n', {}, { baseContent: '' });
  const context = await service.getResourceContext({ novelId: a.id, resourceRef: 'chapter:chapter-scope.md' });
  await assert.rejects(service.startTurn({ ...payload, runId: 'stale-scope', userMessageId: 'stale-user',
    editScope: { mode: 'selection', resourceRef: 'chapter:chapter-scope.md', baseHash: 'old-version', start: 0, end: 1 } }), /版本/u);
  assert.equal(calls, 2);
  const scoped = await service.startTurn({ ...payload, runId: 'scope', userMessageId: 'scope-user',
    editScope: { mode: 'insertion', ...context, start: 1, end: 1 } });
  assert.deepEqual(service.activeRuns.get('scope').selectionState.range, { start: 1, end: 1 });
  assert.deepEqual(service.activeRuns.get('scope').taskConstraints.allowedWriteResourceRefs, ['chapter:chapter-scope.md']);
  await service._finalizeRun(service.activeRuns.get('scope'), { type: 'turn_interrupted', runId: scoped.runId, conversationId: t.id });

  modelConfig.activeRoute = async () => ({ connection: { kind: 'api' }, model: { id: 'text-only', verification: { tools: 'failed' } } });
  const plain = await service.startTurn({ ...payload, runId: 'plain', userMessageId: 'plain-user' });
  assert.equal(service.activeRuns.get('plain').workspace, null);
  assert.equal((await service.getRunState({ runId: plain.runId })).capability, 'text-only');
  await service._finalizeRun(service.activeRuns.get('plain'), { type: 'turn_completed', runId: plain.runId, conversationId: t.id });

  const { mergeRunState } = await import('../src/components/chatRunState.mjs');
  const newer = { runId: 'new', startedAt: '2026-09-22', version: 4 };
  assert.equal(mergeRunState(newer, { ...newer, version: 3 }), newer);
  assert.equal(mergeRunState(newer, { runId: 'old', startedAt: '2026-09-21', version: 99 }), newer);
  const events = require('../src/main/events/clientEvents');
  const changes = [];
  const off = events.subscribe(({ channel, payload }) => {
    if (channel === 'mana:novel:dataChanged') changes.push(payload);
  });
  events.emitCodexEvent({ novelId: a.id, committedResources: [{ resourceRef: 'character:a' }, { resourceRef: 'world:lore' }] });
  off();
  assert.deepEqual(changes, [{ novelId: a.id, sections: ['characters', 'world'] }]);
  const editedHistoryMessage = (await history.getThread(t.id)).messages.find(m => m.runtimeTaskRunId === 'plain');
  await history.updateCodexBinding(t.id, { schemaVersion: 1, threadId: 'stale-native-thread' });
  await history.editMessage(t.id, editedHistoryMessage.id, '用户事后修正的历史文字');
  const editedThread = await history.getThread(t.id);
  assert.equal(editedThread.codexBinding, null, 'editing must durably invalidate immutable native history');
  assert.deepEqual(editedThread.messages.find(m => m.id === editedHistoryMessage.id).execution, editedHistoryMessage.execution, 'editing text must preserve host execution evidence');
  await service.dispose();
  const journal = require('../src/main/store/chatRuns');
  const finishedPlain = await journal.get('plain');
  await journal.save({ ...finishedPlain, items: [
    { id: 'old-reason', type: 'reasoning', summary: ['PRIVATE_LEGACY_RETRY'], content: ['PRIVATE_LEGACY_RETRY'] },
    { id: 'old-tool', type: 'mcpToolCall', server: 'mana', tool: 'read_resource', status: 'completed', arguments: { resourceRef: 'character:a' } }
  ] });
  const replay = new CodexSessionService();
  let replayNativeStarts = 0;
  replay._startNativeTurn = async () => { replayNativeStarts++; return { turn: { id: 'unexpected-native-turn' } }; };
  const plainRequest = { ...payload, runId: 'plain', userMessageId: 'plain-user' };
  const coldReplay = await replay.startTurn(plainRequest);
  const warmReplay = await replay.startTurn(plainRequest);
  assert.equal(coldReplay.runId, 'plain');
  assert.equal(warmReplay.runId, coldReplay.runId);
  for (const result of [coldReplay, warmReplay]) {
    assert.ok(!JSON.stringify(result).includes('PRIVATE_LEGACY_RETRY'));
    assert.ok(result.items.some(item => item.id === 'old-tool'), 'idempotent replies must preserve visible tools');
  }
  assert.equal(replayNativeStarts, 0);
  await assert.rejects(replay.startTurn({ ...plainRequest, text: '不同内容' }), e => e.code === 'run_identity_conflict');
  await replay.dispose();
  await journal.save({ schemaVersion: 1, runId: 'crashed', conversationId: t.id, novelId: a.id, persistence: 'chat',
    userMessageId: 'plain-user', messageStored: true, status: 'waiting-approval', version: 5,
    startedAt: new Date().toISOString(), text: '崩溃前检查点', items: [], savedResources: [], confirmation: { confirmationId: 'expired' } });
  await journal.save({ schemaVersion: 1, runId: 'archived-reasoning', conversationId: t.id, novelId: a.id, persistence: 'chat',
    userMessageId: 'plain-user', messageStored: true, status: 'completed', version: 1,
    startedAt: new Date().toISOString(), text: '历史公开回复', items: [{ ...nativeReasoning, id: 'reasoning-archived' }], savedResources: [] });
  const recovered = new CodexSessionService();
  const archivedState = await recovered.getRunState({ runId: 'archived-reasoning' });
  assert.equal(archivedState.text, '历史公开回复');
  assert.equal(JSON.stringify(archivedState).includes('PRIVATE_FIXTURE'), false);
  const crashState = await recovered.getRunState({ runId: 'crashed' });
  assert.equal(crashState.status, 'interrupted');
  assert.equal(crashState.confirmation, null);
  assert.equal((await history.getThread(t.id)).messages.find(m => m.id === editedHistoryMessage.id).text, '用户事后修正的历史文字', 'recovery must not overwrite edited terminal history');
  assert.equal(mergeRunState({ ...crashState, generation: 0, version: 9999, status: 'waiting-approval' }, crashState).status, 'interrupted', 'recovery supersedes unpersisted pre-crash events');
  assert.equal((await history.getThread(t.id)).messages.find(m => m.runtimeTaskRunId === 'crashed').text, '崩溃前检查点');
  await assert.rejects(recovered.resolveConfirmation({ runId: 'crashed', confirmationId: 'expired', accept: true }), /过期|不存在|失效/u);
  await recovered.dispose();
  const oldThread = await history.createThread({ title: '旧版对话', novelId: a.id });
  const oldPath = path.join(process.env.MANA_USER_DATA_ROOT, 'chat-threads', `${oldThread.id}.json`);
  const {publicChatThread} = require('../src/domain/nativeChatItems.mjs');
  const genuineTool = {type: 'mcpToolCall', id: 'synthetic-tool-1', name: 'synthetic_echo'};
  const oldUser = history.createMessage({
    role: 'user', text: '旧问题', parentId: oldThread.currentNodeId,
  });
  const oldAssistant = history.createMessage({
    role: 'assistant', text: '旧回答', parentId: oldUser.id, toolCalls: [nativeReasoning, genuineTool],
  });
  const oldRaw = { ...oldThread, currentNodeId: oldAssistant.id, messages: [oldUser, oldAssistant] };
  await fs.writeFile(oldPath, JSON.stringify(oldRaw));
  const oldBytes = await fs.readFile(oldPath, 'utf8');
  const oldView = publicChatThread(await history.getThreadView(await history.getThread(oldThread.id)));
  assert.deepEqual(oldView.messages.map(message => message.text), ['旧问题', '旧回答']);
  assert.deepEqual(oldView.branch.map(message => message.text), ['旧问题', '旧回答']);
  for (const viewMessages of [oldView.messages, oldView.branch]) {
    const assistant = viewMessages.find(message => message.id === oldAssistant.id);
    assert.equal(assistant?.text, '旧回答');
    assert.equal(assistant?.toolCalls?.some(toolCall => toolCall.id === genuineTool.id), true);
    assert.equal(JSON.stringify(viewMessages).includes('PRIVATE_FIXTURE'), false);
  }
  assert.equal(await fs.readFile(oldPath, 'utf8'), oldBytes, 'old chat reads must not rewrite raw history');

  for (const thread of await history.listThreads()) await history.deleteThread(thread.id);
  const quotaThreads = [];
  for (const [index, marker] of ['甲', '乙', '丙', '丁'].entries()) {
    const thread = await history.createThread({ title: `配额对话${marker}`, novelId: a.id });
    const text = `${marker}${'原始正文'.repeat(256)}`;
    await history.appendMessage(thread.id, history.createMessage({ role: 'user', text }));
    quotaThreads.push({ id: thread.id, text });
    if (index < 3) await new Promise(resolve => setTimeout(resolve, 10));
  }
  const quotaDir = path.join(process.env.MANA_USER_DATA_ROOT, 'chat-threads');
  const beforeQuota = await history.getStorageStats();
  for (const cap of [beforeQuota.totalBytes + 1, beforeQuota.totalBytes]) {
    assert.deepEqual(await history.enforceQuota(cap), { deleted: 0 });
  }
  assert.equal((await history.listThreads()).length, quotaThreads.length);
  const oldestBytes = (await fs.stat(path.join(quotaDir, `${quotaThreads[0].id}.json`))).size;
  // Ignoring the index shrink would leave one byte above target and delete again.
  const targetBytes = beforeQuota.totalBytes - oldestBytes - 1;
  const limit = Math.floor(targetBytes / 0.9) + 1;
  assert.equal(Math.floor(limit * 0.9), targetBytes);
  assert.ok(limit < beforeQuota.totalBytes, 'quota fixture must really overflow the cap');
  const receipts = await Promise.all([
    history.enforceQuota(limit),
    history.enforceQuota(limit),
    history.enforceQuota(limit),
  ]);
  assert.deepEqual(receipts.map(receipt => receipt.deleted).sort((x, y) => x - y), [0, 0, 1]);
  assert.ok((await history.getStorageStats()).totalBytes <= targetBytes, 'actual index shrink must be included');
  assert.equal(await history.getThread(quotaThreads[0].id), null);
  const survivors = quotaThreads.slice(1);
  assert.deepEqual((await history.listThreads()).map(thread => thread.id), survivors.map(thread => thread.id).reverse());
  for (const expected of survivors) {
    const stored = await history.getThread(expected.id);
    assert.equal(stored.messages.length, 1);
    assert.equal(stored.messages[0].text, expected.text);
  }
  const quotaIndex = JSON.parse(await fs.readFile(path.join(quotaDir, 'index.json'), 'utf8'));
  assert.deepEqual(quotaIndex.threads.map(thread => thread.id), survivors.map(thread => thread.id));

  for (const thread of await history.listThreads()) await history.deleteThread(thread.id);
  const partialThreads = [];
  for (const [index, marker] of ['一', '二'].entries()) {
    const thread = await history.createThread({ title: `部分索引写入${marker}`, novelId: a.id });
    await history.appendMessage(thread.id, history.createMessage({ role: 'user', text: `${marker}${'部分写入正文'.repeat(256)}` }));
    partialThreads.push(thread);
    if (index === 0) await new Promise(resolve => setTimeout(resolve, 10));
  }
  const beforePartial = await history.getStorageStats();
  const partialOldestBytes = (await fs.stat(path.join(quotaDir, `${partialThreads[0].id}.json`))).size;
  const partialTarget = beforePartial.totalBytes - partialOldestBytes - 1;
  const partialLimit = Math.floor(partialTarget / 0.9) + 1;
  assert.equal(Math.floor(partialLimit * 0.9), partialTarget);
  assert.ok(partialLimit < beforePartial.totalBytes, 'partial-write fixture must really overflow the cap');
  const quotaIndexPath = path.join(quotaDir, 'index.json');
  await fs.stat(quotaIndexPath);
  const canonicalQuotaIndexPath = await fs.realpath(quotaIndexPath);
  const originalRename = fs.rename;
  let injectedIndexFailure = false;
  fs.rename = async (source, destination) => {
    if (!injectedIndexFailure && path.resolve(destination) === canonicalQuotaIndexPath) {
      injectedIndexFailure = true;
      const error = new Error('injected partial index write');
      error.code = 'EIO';
      throw error;
    }
    return originalRename(source, destination);
  };
  let partialReceipt;
  try {
    partialReceipt = await history.enforceQuota(partialLimit);
  } finally {
    fs.rename = originalRename;
  }
  assert.ok(injectedIndexFailure, 'the existing index rename must fail exactly once');
  assert.deepEqual(partialReceipt, { deleted: 1 }, 'the physically committed deletion must be receipted');
  await assert.rejects(fs.stat(path.join(quotaDir, `${partialThreads[0].id}.json`)), { code: 'ENOENT' });
  await fs.stat(path.join(quotaDir, `${partialThreads[1].id}.json`));
  assert.deepEqual((await history.listThreads()).map(thread => thread.id), [partialThreads[1].id]);
  const repairedPartialIndex = JSON.parse(await fs.readFile(quotaIndexPath, 'utf8'));
  assert.deepEqual(repairedPartialIndex.threads.map(thread => thread.id), [partialThreads[1].id]);
  const partialStats = await history.getStorageStats();
  assert.equal(partialStats.threadCount, 1);
  assert.ok(partialStats.totalBytes <= partialTarget, 'the first deletion alone must reach the target');
  let partialDiskTotal = 0;
  for (const name of await fs.readdir(quotaDir)) {
    if (name.endsWith('.json')) partialDiskTotal += (await fs.stat(path.join(quotaDir, name))).size;
  }
  assert.equal(partialStats.totalBytes, partialDiskTotal, 'public stats must be measured after index repair');

  for (const thread of await history.listThreads()) await history.deleteThread(thread.id);
  const overlapA = await history.createThread({ title: '配额并发旧对话', novelId: a.id });
  await history.appendMessage(overlapA.id, history.createMessage({ role: 'user', text: 'A'.repeat(1200) }));
  await new Promise(resolve => setTimeout(resolve, 10));
  const overlapB = await history.createThread({ title: '配额并发新对话', novelId: a.id });
  await history.appendMessage(overlapB.id, history.createMessage({ role: 'user', text: 'B'.repeat(9000) }));
  const beforeOverlap = await history.getStorageStats();
  const overlapLimit = beforeOverlap.totalBytes - 1;
  const overlapTarget = Math.floor(overlapLimit * 0.9);
  let releaseOverlapGuard;
  let markOverlapGuardEntered;
  const overlapBarrier = new Promise(resolve => { releaseOverlapGuard = resolve; });
  const overlapGuardEntered = new Promise(resolve => { markOverlapGuardEntered = resolve; });
  history.setBranchMutationGuard(async ({ threadId, kind }) => {
    if (kind === 'quota' && threadId === overlapA.id) {
      markOverlapGuardEntered();
      await overlapBarrier;
    }
  });
  let overlapQuota;
  try {
    overlapQuota = history.enforceQuota(overlapLimit);
    let overlapGuardTimeout;
    await Promise.race([
      overlapGuardEntered,
      overlapQuota.then(
        () => assert.fail('enforceQuota resolved before entering the overlap guard'),
        error => assert.fail(`enforceQuota rejected before entering the overlap guard: ${error}`)
      ),
      new Promise((_, reject) => {
        overlapGuardTimeout = setTimeout(() => reject(new Error('timed out waiting for the overlap guard')), 1000);
      }),
    ]).finally(() => clearTimeout(overlapGuardTimeout));
    await history.deleteThread(overlapB.id);
    const duringOverlap = await history.getStorageStats();
    assert.ok(duringOverlap.totalBytes <= overlapTarget, 'the explicit deletion must make another deletion unnecessary');
    releaseOverlapGuard();
    assert.deepEqual(await overlapQuota, { deleted: 0 });
    const preservedA = await history.getThread(overlapA.id);
    assert.equal(preservedA.messages[0].text, 'A'.repeat(1200));
    assert.equal(await history.getThread(overlapB.id), null);
  } finally {
    releaseOverlapGuard();
    history.setBranchMutationGuard(null);
    if (overlapQuota) overlapQuota.catch(() => {});
    for (const thread of await history.listThreads()) await history.deleteThread(thread.id);
  }

  const offlineIds = {
    oldest: 'offline_quota_oldest',
    newer: 'offline_quota_newer',
    pending: 'offline_quota_pending',
  };
  const offlineEntries = {};
  for (const [key, novelId] of Object.entries(offlineIds)) {
    const entry = await offline.appendEntry({
      novelId,
      persistence: 'local_committed',
      payload: { marker: key, text: key === 'oldest' ? '已确认日志'.repeat(2048) : key },
    });
    offlineEntries[key] = entry;
    if (key !== 'pending') await syncEntry(novelId, entry.id);
  }
  const offlineDir = path.join(process.env.MANA_USER_DATA_ROOT, 'offline-logs');
  const offlineIndexPath = path.join(offlineDir, 'index.json');
  const offlineIndex = JSON.parse(await fs.readFile(offlineIndexPath, 'utf8'));
  const offlinePaths = {};
  for (const [key, entry] of Object.entries(offlineEntries)) {
    const indexed = offlineIndex.entries.find(item => item.id === entry.id);
    offlinePaths[key] = path.join(offlineDir, `${indexed.novelId}-${indexed.date}.jsonl`);
  }
  for (const [index, key] of ['oldest', 'newer', 'pending'].entries()) {
    const mtime = new Date(Date.now() - (3 - index) * 10000);
    await fs.utimes(offlinePaths[key], mtime, mtime);
  }
  const beforeOffline = await offline.getStorageStats();
  for (const cap of [beforeOffline.totalBytes + 1, beforeOffline.totalBytes]) {
    assert.deepEqual(await offline.enforceQuota(cap), { deleted: 0 });
  }
  const oldestOfflineBytes = (await fs.stat(offlinePaths.oldest)).size;
  const offlineTarget = beforeOffline.totalBytes - oldestOfflineBytes;
  const offlineLimit = Math.floor(offlineTarget / 0.9) + 1;
  assert.equal(Math.floor(offlineLimit * 0.9), offlineTarget);
  assert.ok(offlineLimit < beforeOffline.totalBytes, 'offline fixture must really overflow the cap');
  assert.deepEqual(await offline.enforceQuota(offlineLimit), { deleted: 1 });
  assert.equal((await offline.getStorageStats()).totalBytes, offlineTarget, 'overflow must stop exactly at 90%');
  await assert.rejects(fs.stat(offlinePaths.oldest), { code: 'ENOENT' });
  await fs.stat(offlinePaths.newer);
  await fs.stat(offlinePaths.pending);
  assert.deepEqual(await offline.enforceQuota(1), { deleted: 1 });
  await assert.rejects(fs.stat(offlinePaths.newer), { code: 'ENOENT' });
  await fs.stat(offlinePaths.pending);
  const finalOfflineIndex = JSON.parse(await fs.readFile(offlineIndexPath, 'utf8'));
  assert.equal(finalOfflineIndex.entries.find(entry => entry.id === offlineEntries.pending.id).synced, false);
  await require('./storage-quota-contract')();
  console.log('chat-chain-contract: ok');
}
main().catch(e => { console.error(e); process.exitCode = 1; });
