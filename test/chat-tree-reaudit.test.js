'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
async function main() {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-tree-reaudit-'));
  process.env.MANA_USER_DATA_ROOT = path.join(temp, 'data');
  const history = require('../src/main/store/chatHistory');
  const runs = require('../src/main/store/chatRuns');
  const { CodexSessionService } = require('../src/main/codex-runtime/codexSessionService');
  const failures = [], checks = [];
  let service;
  const check = async (name, fn) => {
    try { await fn(); checks.push(name); console.log('PASS ' + name); }
    catch (error) { failures.push({ name, error: error.message }); console.error('FAIL ' + name + ': ' + error.message); }
  };
  try {
    await check('switching back restores an explicit stop at a user message', async () => {
      const thread = await history.createThread();
      await history.appendMessage(thread.id, { id: 'u', role: 'user', text: '原用户版本' });
      await history.appendMessage(thread.id, { id: 'a', role: 'assistant', text: '旧后续不应展开' });
      await history.prepareGeneration(thread.id, { runId: 'user-variant', userMessageId: 'uv', text: '另一用户版本', historyAction: { kind: 'edit-send', messageId: 'u' } });
      await history.selectBranch(thread.id, 'u');
      await history.prepareGeneration(thread.id, { runId: 'paused-generation', userMessageId: 'unused', text: '原用户版本', historyAction: { kind: 'regenerate', messageId: 'u' } });
      await history.selectBranch(thread.id, 'uv');
      await history.selectBranch(thread.id, 'u');
      assert.deepEqual(history.getBranch(await history.getThread(thread.id)).map(m => m.id), ['u']);
    });
    await check('restart fills an older missing checkpoint without selecting it over a new prepared branch', async () => {
      const thread = await history.createThread();
      await history.ensureUserMessage(thread.id, null, { id: 'recover-u', text: '当前消息' });
      await runs.save({ runId: 'older-missing', persistence: 'chat', conversationId: thread.id, novelId: null, userMessageId: 'recover-u', messageStored: true,
        status: 'completed', version: 3, text: '旧检查点', items: [], savedResources: [], startedAt: '2026-10-20T00:00:00.000Z' });
      await history.prepareGeneration(thread.id, { runId: 'new-prepared', userMessageId: 'unused2', text: '当前消息', historyAction: { kind: 'regenerate', messageId: 'recover-u' } });
      service = new CodexSessionService();
      await service._recoverRuns();
      const restored = await history.getThread(thread.id);
      assert.ok(restored.messages.some(m => m.runtimeTaskRunId === 'older-missing'), 'journal must still be repaired');
      assert.equal(restored.currentNodeId, 'recover-u');
      assert.deepEqual(history.getBranch(restored).map(m => m.id), ['recover-u']);
      await service.dispose(); service = null;
    });
    await check('legacy revert invalidates native context and undo cannot select a removed node', async () => {
      const thread = await history.createThread();
      for (const [id, role] of [['revert-u', 'user'], ['revert-a', 'assistant'], ['revert-u2', 'user'], ['revert-a2', 'assistant']]) await history.appendMessage(thread.id, { id, role, text: id });
      const deleted = await history.deleteReply(thread.id, 'revert-a2', 'message');
      await history.updateCodexBinding(thread.id, { threadId: 'stale-native' });
      await history.revertToNode(thread.id, 'revert-u2');
      let current = await history.getThread(thread.id);
      assert.equal(current.codexBinding, null);
      await history.undoDelete(thread.id, deleted.undoDeletes[0].id);
      current = await history.getThread(thread.id);
      assert.equal(current.currentNodeId, 'revert-a');
      assert.deepEqual(history.getBranch(current).map(m => m.id), ['revert-u', 'revert-a']);
    });
    await check('nested single/subtree deletions undo independently and rebind only visible text', async () => {
      const thread = await history.createThread();
      for (const [id, role] of [['n-u', 'user'], ['n-a', 'assistant'], ['n-u2', 'user'], ['n-a2', 'assistant']]) await history.appendMessage(thread.id, { id, role, text: id });
      const imports = [];
      let nativeStarts = 0;
      service = new CodexSessionService();
      service._ensureProcess = async () => ({ request: async (method, params) => { if (method === 'thread/inject_items') imports.push(params.items); return {}; } });
      service._startThread = async () => 'matrix-' + ++nativeStarts;
      service._resumeThread = async () => { throw new Error('mutated branch reused stale native context'); };
      const route = { fingerprint: 'matrix', connection: { kind: 'api', baseUrl: 'https://example.invalid' }, model: { id: 'fixture' } };
      const bind = async expected => {
        imports.length = 0;
        await service._bindConversation(route, { persistence: 'chat', novelId: null, conversationId: thread.id, userMessageId: 'future-user' }, await history.getThread(thread.id));
        assert.deepEqual(imports.flat().map(item => item.content[0].text), expected);
      };
      await bind(['n-u', 'n-a', 'n-u2', 'n-a2']);
      let view = await history.deleteReply(thread.id, 'n-a2', 'branch');
      const childOp = view.undoDeletes.at(-1).id;
      view = await history.deleteReply(thread.id, 'n-a', 'message');
      const parentOp = view.undoDeletes.at(-1).id;
      await bind(['n-u', 'n-u2']);
      await history.undoDelete(thread.id, childOp);
      await bind(['n-u', 'n-u2', 'n-a2']);
      await history.undoDelete(thread.id, parentOp);
      await bind(['n-u', 'n-a', 'n-u2', 'n-a2']);
      assert.equal(nativeStarts, 4);
      await service.dispose(); service = null;
    });
    await check('retry cannot replay a completed or deleted source; valid failure starts exactly once', async () => {
      const thread = await history.createThread();
      await history.ensureUserMessage(thread.id, null, { id: 'retry-u', text: '重试请求' });
      const source = { runId: 'retry-source', persistence: 'chat', conversationId: thread.id, novelId: null, userMessageId: 'retry-u', messageStored: true,
        requestText: '重试请求', status: 'completed', version: 1, text: '旧结果', items: [], savedResources: [], startedAt: '2026-10-21T00:00:00.000Z' };
      await runs.save(source);
      await history.saveRunMessage(thread.id, { id: 'run-message-retry-source', parentId: 'retry-u', role: 'assistant', text: '旧结果', runtimeTaskRunId: source.runId, execution: { version: 1, status: 'completed' } });
      service = new CodexSessionService();
      let calls = 0;
      require('../src/main/modelConfig').activeRoute = async () => ({ connection: { kind: 'api', baseUrl: 'https://example.invalid' }, model: { id: 'fixture', verification: { tools: 'failed' } } });
      service._bindConversation = async () => 'retry-native';
      service._startNativeTurn = async () => { calls++; return { turn: { id: 'retry-turn' } }; };
      const payload = { persistence: 'chat', conversationId: thread.id, novelId: null, userMessageId: 'retry-u', text: '重试请求', retryFromRunId: source.runId };
      await assert.rejects(service.startTurn({ ...payload, runId: 'forbidden-completed' }), error => error.code === 'retry_source_changed');
      source.status = 'failed'; source.version = 2;
      await runs.save(source);
      // The service's source validation must consult the durable journal.
      await history.deleteReply(thread.id, 'run-message-retry-source', 'message');
      await assert.rejects(service.startTurn({ ...payload, runId: 'forbidden-deleted' }), error => error.code === 'retry_source_changed');
      await history.undoDelete(thread.id, history.getThreadView(await history.getThread(thread.id)).undoDeletes.at(-1).id);
      const stale = (await history.getThread(thread.id)).revision;
      await history.editMessage(thread.id, 'run-message-retry-source', '编辑后的历史');
      await assert.rejects(service.startTurn({ ...payload, runId: 'forbidden-stale', expectedHistoryRevision: stale }), /历史已变化/u);
      assert.equal(calls, 0);
      const retry = { ...payload, runId: 'allowed-retry', expectedHistoryRevision: (await history.getThread(thread.id)).revision };
      await Promise.all([service.startTurn(retry), service.startTurn(retry)]);
      assert.equal(calls, 1);
      await service._finalizeRun(service.activeRuns.get(retry.runId), { type: 'turn_interrupted', runId: retry.runId, conversationId: thread.id });
      const state = await service.getConversationState({ conversationId: thread.id });
      assert.equal(state.run.retryRequest.text, '重试请求');
      assert.deepEqual(require('../src/main/codex-runtime/taskRequirements').validateExplicitConstraints(state.run.retryRequest.taskConstraints), {});
      assert.equal(state.historyRevision, (await history.getThread(thread.id)).revision);
      await service.dispose(); service = null;
    });
    await check('committed history is acknowledged even if list timestamp cannot be updated', async () => {
      const thread = await history.createThread();
      await history.appendMessage(thread.id, { id: 'index-u', role: 'user', text: '原文' });
      const transactions = require('../src/main/store/projectTransactions');
      const write = transactions.writeFile;
      transactions.writeFile = async (file, ...args) => {
        if (path.basename(file) === 'index.json' && path.basename(path.dirname(file)) === 'chat-threads') throw new Error('模拟列表索引写入失败');
        return write(file, ...args);
      };
      try {
        await history.editMessage(thread.id, 'index-u', '已提交的新文字');
        assert.equal((await history.getThread(thread.id)).messages[0].text, '已提交的新文字');
      } finally { transactions.writeFile = write; }
    });
    await check('actual history write failure leaves the old branch intact and retry creates one variant', async () => {
      const thread = await history.createThread();
      await history.appendMessage(thread.id, { id: 'disk-u', role: 'user', text: '原文' });
      const before = await history.getThread(thread.id);
      const payload = { runId: 'disk-generation', userMessageId: 'disk-variant', text: '新分支', historyAction: { kind: 'edit-send', messageId: 'disk-u', expectedRevision: before.revision } };
      const transactions = require('../src/main/store/projectTransactions');
      const write = transactions.writeFile;
      transactions.writeFile = async (file, ...args) => {
        if (path.basename(file) === thread.id + '.json') throw new Error('模拟历史写入失败');
        return write(file, ...args);
      };
      try { await assert.rejects(history.prepareGeneration(thread.id, payload), /模拟历史写入失败/u); }
      finally { transactions.writeFile = write; }
      assert.deepEqual(await history.getThread(thread.id), before);
      await history.prepareGeneration(thread.id, payload);
      await history.prepareGeneration(thread.id, payload);
      assert.equal((await history.getThread(thread.id)).messages.filter(message => message.id === 'disk-variant').length, 1);
    });
    await check('terminal checkpoint is presented as finalizing until the conversation reservation is released', async () => {
      const thread = await history.createThread();
      service = new CodexSessionService();
      service._bindConversation = async () => 'lifecycle-native';
      service._startNativeTurn = async () => ({ turn: { id: 'lifecycle-turn' } });
      const payload = { runId: 'lifecycle-run', conversationId: thread.id, text: '生命周期检查' };
      await service.startTurn(payload);
      const originalPersist = service._persistRecord.bind(service);
      let release, reached;
      const gate = new Promise(resolve => { release = resolve; });
      const terminalSaved = new Promise(resolve => { reached = resolve; });
      service._persistRecord = async record => {
        await originalPersist(record);
        if (record.runId === payload.runId && record.status === 'completed') { reached(); await gate; }
      };
      const finalizing = service._finalizeRun(service.activeRuns.get(payload.runId), { type: 'turn_completed', runId: payload.runId, conversationId: thread.id });
      await terminalSaved;
      try {
        assert.equal((await runs.get(payload.runId)).status, 'completed');
        assert.equal((await service.getRunState({ runId: payload.runId })).status, 'finalizing');
        assert.equal((await service.getConversationState({ conversationId: thread.id })).run.status, 'finalizing');
      } finally { release(); await finalizing; }
      assert.equal((await service.getRunState({ runId: payload.runId })).status, 'completed');
      await service.dispose(); service = null;
    });
    const result = { passed: !failures.length, checks, failures };
    const out = process.env.MANA_TREE_REAUDIT_RESULT;
    if (out) await fs.writeFile(out, JSON.stringify(result, null, 2));
    if (failures.length) process.exitCode = 1;
  } finally {
    if (service) await service.dispose();
    await fs.rm(temp, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
