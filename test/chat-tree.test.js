'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

async function main() {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-chat-tree-'));
  process.env.MANA_USER_DATA_ROOT = path.join(temp, 'data');
  const history = require('../src/main/store/chatHistory');
  const tree = require('../src/main/store/chatTree');
  const { CodexSessionService } = require('../src/main/codex-runtime/codexSessionService');
  const checks = [];
  const pass = name => { checks.push(name); console.log('PASS ' + name); };
  let service;
  try {
    const legacyTree = {
      messages: [
        { id: 'u', role: 'user', parentId: 'missing' },
        { id: 'a', role: 'assistant', parentId: 'u' },
        { id: 'hidden', role: 'assistant', parentId: 'u', deletedBy: 'op', deletedScope: 'message' },
        { id: 'b', role: 'assistant', parentId: 'u' },
        { id: 'next', role: 'user', parentId: 'hidden' },
      ],
    };
    const orphanPath = tree.view(legacyTree).branch;
    assert.deepEqual(orphanPath.map(item => item.id), ['u', 'next']);
    assert.deepEqual(orphanPath[0].tree.availableReplies, ['a', 'b']);
    assert.deepEqual(orphanPath.map(item => item.tree.deleteCount), [4, 1]);
    tree.selectVersion(legacyTree, 'b');
    const selected = tree.view(legacyTree).branch;
    assert.deepEqual(selected[0].tree.availableReplies, []);
    assert.deepEqual(selected[1].tree.versions, ['a', 'b']);
    assert.equal(selected[1].tree.sourceUserId, 'u');
    legacyTree.messages[0].parentId = 'b';
    assert.throws(() => tree.view(legacyTree), /循环/u);
    assert.equal(tree.descendants(legacyTree, 'u').size, 5);
    pass('orphan paths, hidden replies, sibling order and cycles survive reindexing');

    const length = 12000;
    const longThread = {
      messages: Array.from({ length }, (_, i) => ({
        id: 'm' + i, parentId: i ? 'm' + (i - 1) : null, role: i % 2 ? 'assistant' : 'user',
      })),
      currentNodeId: null,
    };
    tree.selectVersion(longThread, 'm0');
    const longBranch = tree.view(longThread).branch;
    assert.equal(longBranch.length, length);
    assert.equal(longBranch[0].tree.deleteCount, length);
    assert.equal(longBranch[length / 2].tree.deleteCount, length / 2);
    assert.equal(longBranch.at(-1).tree.deleteCount, 1);
    pass('deep conversation selection and visible subtree counts stay iterative');

    const thread = await history.createThread({ novelId: 'project-a' });
    const read = async () => history.getThreadView(await history.getThread(thread.id));
    const opts = async () => ({ novelId: 'project-a', expectedRevision: (await read()).revision });
    for (const [id, role, text] of [['u1', 'user', '第一轮'], ['a1', 'assistant', '旧回复'], ['u2', 'user', '第二轮'], ['a2', 'assistant', '旧后续']]) await history.appendMessage(thread.id, { id, role, text, timestamp: 1, ...(id === 'a1' ? { runtimeTaskRunId: 'old' } : {}) });
    const original = (await read()).messages;
    const generation = { novelId: 'project-a', text: '第一轮', userMessageId: 'unused', historyAction: { kind: 'regenerate', messageId: 'u1', expectedRevision: (await read()).revision } };
    assert.equal((await history.prepareGeneration(thread.id, generation)).id, 'u1');
    assert.equal((await history.prepareGeneration(thread.id, generation)).id, 'u1', 'lost startup response must reuse durable preparation');
    assert.deepEqual((await read()).branch.map(m => m.id), ['u1']);
    await history.saveRunMessage(thread.id, { id: 'a-new', parentId: 'u1', role: 'assistant', text: '新回复', runtimeTaskRunId: 'new', execution: { version: 1 } });
    let view = await read();
    assert.deepEqual(view.branch.map(m => m.id), ['u1', 'a-new']);
    assert.deepEqual(view.branch[1].tree.versions, ['a1', 'a-new']);
    assert.deepEqual(view.messages.slice(0, 4), original);

    const file = path.join(require('../src/main/store/paths').paths().root, 'chat-threads', thread.id + '.json');
    const legacy = {
      pendingRoleplayWorkflow: { id: 'old-scene', roles: ['甲', '乙'] },
      pendingChapterTransaction: { id: 'old-draft', chapterId: 'chapter-1' },
    };
    await fs.writeFile(file, JSON.stringify({ ...await history.getThread(thread.id), ...legacy }));
    await history.renameThread(thread.id, '旧会话改名');
    const renamed = await history.getThread(thread.id);
    assert.equal(renamed.title, '旧会话改名');
    assert.deepEqual(renamed.pendingRoleplayWorkflow, legacy.pendingRoleplayWorkflow);
    assert.deepEqual(renamed.pendingChapterTransaction, legacy.pendingChapterTransaction);
    await history.selectBranch(thread.id, 'a1', await opts());
    const switched = await history.getThread(thread.id);
    assert.equal(switched.pendingRoleplayWorkflow, null);
    assert.equal(switched.pendingChapterTransaction, null);
    pass('rename preserves legacy pending state and changing branches invalidates it');
    assert.deepEqual((await read()).branch.map(m => m.id), ['u1', 'a1', 'u2', 'a2']);
    await history.selectBranch(thread.id, 'a-new', await opts());
    assert.deepEqual((await read()).branch.map(m => m.id), ['u1', 'a-new']);
    pass('regeneration preserves old chain, selected descendants and sibling navigation');

    const revision = view.revision;
    await assert.rejects(history.selectBranch(thread.id, 'a1', { expectedRevision: revision }), /已变化/u);
    await assert.rejects(history.deleteReply(thread.id, 'a-new', 'branch', { novelId: 'other' }), /目标小说/u);
    await assert.rejects(history.editMessage(thread.id, 'a2', 'wrong'), /当前分支/u);
    pass('stale revisions, cross-project and off-branch mutations rejected');

    const before = (await read()).revision;
    await history.editMessage(thread.id, 'a-new', '手工修订', await opts());
    await history.saveRunMessage(thread.id, { id: 'a-new', parentId: 'u1', role: 'assistant', text: '迟到的旧检查点', runtimeTaskRunId: 'new', execution: { version: 4 } });
    view = await read();
    assert.equal(view.branch[1].text, '手工修订');
    assert.equal(view.branch[1].editHistory[0].text, '新回复');
    assert.equal(view.branch[1].execution.version, 4);
    assert.equal(view.codexBinding, null);
    assert.equal(view.revision, before + 1);
    pass('late runtime checkpoint retains manual text and updates execution evidence');

    await history.selectBranch(thread.id, 'a1', await opts());
    await history.deleteReply(thread.id, 'a1', 'message', await opts());
    view = await read();
    assert.deepEqual(view.branch.map(m => m.id), ['u1', 'u2', 'a2']);
    assert.equal(view.messages.find(m => m.id === 'u2').parentId, 'a1');
    await history.undoDelete(thread.id, view.undoDeletes.at(-1).id, await opts());
    assert.deepEqual((await read()).branch.map(m => m.id), ['u1', 'a1', 'u2', 'a2']);
    await history.deleteReply(thread.id, 'a1', 'branch', await opts());
    view = await read();
    assert.deepEqual(view.branch.map(m => m.id), ['u1', 'a-new']);
    assert.equal(view.undoDeletes.at(-1).count, 3);
    const deletion = view.undoDeletes.at(-1).id;
    await history.saveRunMessage(thread.id, { id: 'a1', parentId: 'u1', role: 'assistant', text: '旧终态', runtimeTaskRunId: 'old', execution: { version: 20 } });
    assert.deepEqual((await read()).branch.map(m => m.id), ['u1', 'a-new']);
    await history.ensureUserMessage(thread.id, 'project-a', { id: 'u3', text: '删除后新对话' });
    await history.undoDelete(thread.id, deletion, await opts());
    assert.equal((await read()).currentNodeId, 'u3', 'undo must not discard new conversation');
    pass('single deletion keeps descendants; subtree deletion preserves siblings; undo retains new conversation');

    const leaf = await history.createThread();
    await history.appendMessage(leaf.id, { id: 'root', role: 'user', text: '根消息' });
    await history.appendMessage(leaf.id, { id: 'reply', role: 'assistant', text: '回复' });
    await history.deleteReply(leaf.id, 'reply', 'branch');
    assert.deepEqual(history.getBranch(await history.getThread(leaf.id)).map(m => m.id), ['root']);
    assert.deepEqual(tree.getBranch({ messages: [{ id: 'hidden', role: 'user' }], currentNodeId: null }), []);
    assert.equal(tree.getBranch({ messages: [{ id: 'legacy', role: 'user' }] })[0].id, 'legacy');
    pass('empty path is explicit and legacy history remains readable');

    await history.prepareGeneration(thread.id, { ...generation, text: '修改后的第一轮', userMessageId: 'u-edited', historyAction: { kind: 'edit-send', messageId: 'u1', expectedRevision: (await read()).revision } });
    assert.deepEqual((await read()).branch.map(m => m.id), ['u-edited']);
    assert.equal((await read()).branch[0].parentId, null);
    await history.selectBranch(thread.id, 'u1', await opts());
    assert.equal((await read()).currentNodeId, 'u3');
    pass('edited root creates a sibling and restores original selected chain');

    const concurrencyRevision = (await read()).revision;
    const concurrent = await Promise.allSettled(['甲', '乙'].map(text => history.editMessage(thread.id, 'u1', text, { expectedRevision: concurrencyRevision })));
    assert.equal(concurrent.filter(item => item.status === 'fulfilled').length, 1);
    pass('two clients cannot overwrite the same revision');

    const { spawnSync } = require('node:child_process');
    const restarted = spawnSync(process.execPath, ['-e', `
      const history = require('./src/main/store/chatHistory');
      Promise.all([history.getThread(${JSON.stringify(thread.id)}), history.getThread(${JSON.stringify(leaf.id)})]).then(([selected, deleted]) => {
        console.log(JSON.stringify({ node: selected.currentNodeId, branch: history.getBranch(selected).map(m => m.id), undo: history.getThreadView(deleted).undoDeletes.length, deletedBranch: history.getBranch(deleted).map(m => m.id) }));
      }).catch(error => { console.error(error); process.exitCode = 1; });
    `], { cwd: path.resolve(__dirname, '..'), env: process.env, encoding: 'utf8' });
    assert.equal(restarted.status, 0, restarted.stderr);
    assert.deepEqual(JSON.parse(restarted.stdout), { node: (await read()).currentNodeId, branch: (await read()).branch.map(m => m.id), undo: 1, deletedBranch: ['root'] });
    pass('fresh host process reads persisted version selection and undoable deletion');

    const runtimeThread = await history.createThread();
    for (const [id, role, text] of [['ru', 'user', '只回答口令甲'], ['ra', 'assistant', '口令甲'], ['later', 'user', '后续秘密乙']]) await history.appendMessage(runtimeThread.id, { id, role, text });
    const requests = [];
    require('../src/main/modelConfig').activeRoute = async () => ({ fingerprint: 'tree-fixture', connection: { kind: 'api', baseUrl: 'https://example.invalid' }, model: { id: 'fixture', verification: { tools: 'failed' } } });
    service = new CodexSessionService();
    let calls = 0;
    service._ensureProcess = async () => ({ request: async (method, params) => { requests.push({ method, params }); return {}; } });
    service._startThread = async () => 'native-' + calls;
    service._startNativeTurn = async () => { calls++; return { turn: { id: 'turn-' + calls } }; };
    const payload = { runId: 'regen', persistence: 'chat', conversationId: runtimeThread.id, text: '只回答口令甲', userMessageId: 'ignored-new-user', historyAction: { kind: 'regenerate', messageId: 'ru', expectedRevision: (await history.getThread(runtimeThread.id)).revision } };
    await Promise.all([service.startTurn(payload), service.startTurn(payload)]);
    assert.equal(calls, 1);
    assert.equal(service.activeRuns.get('regen').userMessageId, 'ru');
    assert.equal(service.activeRuns.get('regen').taskId, 'regen');
    assert.ok(!JSON.stringify(requests.filter(item => item.method === 'thread/inject_items')).includes('后续秘密乙'));
    await assert.rejects(history.selectBranch(runtimeThread.id, 'ra'), /运行|启动/u);
    await service._finalizeRun(service.activeRuns.get('regen'), { type: 'turn_completed', runId: 'regen', conversationId: runtimeThread.id });
    let runtimeHistory = await history.getThread(runtimeThread.id);
    assert.equal(runtimeHistory.messages.filter(m => m.role === 'user').length, 2);
    assert.equal(runtimeHistory.selectedRunId, 'regen');
    assert.equal(runtimeHistory.pendingRoleplayWorkflow, null);
    assert.equal(runtimeHistory.pendingChapterTransaction, null);
    await history.selectBranch(runtimeThread.id, 'ra');
    assert.equal((await service.getConversationState({ conversationId: runtimeThread.id })).run, null);
    pass('production runtime reserves once, truncates context, uses a fresh task and scopes conversation state');

    const nativeStart = service._startNativeTurn;
    service._startNativeTurn = async () => { throw new Error('模拟启动失败'); };
    await assert.rejects(service.startTurn({ ...payload, runId: 'edit-fail', userMessageId: 'new-root', text: '修改后的口令丙', historyAction: { kind: 'edit-send', messageId: 'ru', expectedRevision: (await history.getThread(runtimeThread.id)).revision } }), /模拟启动失败/u);
    const failed = await service.getRunState({ runId: 'edit-fail' });
    assert.equal(failed.historyPrepared, true);
    assert.equal(failed.userMessageId, 'new-root');
    assert.equal((await history.getThread(runtimeThread.id)).messages.filter(m => m.id === 'new-root').length, 1);
    service._startNativeTurn = nativeStart;
    await service.startTurn({ runId: 'edit-retry', conversationId: runtimeThread.id, userMessageId: 'new-root', text: '修改后的口令丙' });
    await service._finalizeRun(service.activeRuns.get('edit-retry'), { type: 'turn_completed', runId: 'edit-retry', conversationId: runtimeThread.id });
    runtimeHistory = await history.getThread(runtimeThread.id);
    assert.equal(runtimeHistory.messages.filter(m => m.id === 'new-root').length, 1);
    pass('save-and-send startup failure keeps durable user variant and retries without duplicate users');

    const { requestEdited } = require('../src/main/codex-runtime/chatTaskContext');
    assert.equal(requestEdited([{ id: 'u', role: 'user', text: '新要求', edited: true }], { userMessageId: 'u', requestText: '旧要求' }), true);
    assert.equal(requestEdited([{ id: 'u', role: 'user', text: '新要求', edited: true }], { userMessageId: 'u', requestText: '新要求' }), false);
    pass('edited original request invalidates old continuation but permits new attempts');
    console.log(`chat-tree: ok (${checks.length} groups)`);
  } finally {
    if (service) await service.dispose();
    await fs.rm(temp, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
