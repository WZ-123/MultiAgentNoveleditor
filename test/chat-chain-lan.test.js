'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-chat-lan-'));
  process.env.MANA_USER_DATA_ROOT = root;
  const bridge = require('../src/main/lan/ipcBridge');
  const remote = require('../src/main/lan/remoteServer');
  const { CodexSessionService } = require('../src/main/codex-runtime/codexSessionService');
  const service = new CodexSessionService();
  const history = require('../src/main/store/chatHistory');
  const model = require('../src/main/modelConfig');
  const thread = await history.createThread({ title: 'LAN 两个客户端' });
  model.activeRoute = async () => ({ connection: { kind: 'api', baseUrl: 'https://example.invalid' }, model: { id: 'fixture', verification: { tools: 'failed' } } });
  service._bindConversation = async () => { await new Promise(resolve => setTimeout(resolve, 30)); return 'native'; };
  let calls = 0;
  service._startNativeTurn = async () => { calls++; return { turn: { id: 'turn' } }; };
  const methods = { startTurn: payload => service.startTurn(payload), getRunState: payload => service.getRunState(payload), getConversationState: payload => service.getConversationState(payload),
    getThread: async payload => history.getThreadView(await history.getThread(payload.threadId)),
    selectBranch: payload => history.selectBranch(payload.threadId, payload.messageId, payload.options),
    deleteReply: payload => history.deleteReply(payload.threadId, payload.messageId, payload.scope, payload.options),
    undoDelete: payload => history.undoDelete(payload.threadId, payload.operationId, payload.options) };
  bridge.hasHandler = channel => !!methods[channel.split(':').at(-1)];
  bridge.invoke = async (channel, payload) => {
    try { return { ok: true, value: await methods[channel.split(':').at(-1)](payload) }; }
    catch (error) { return { ok: false, error: error.message, code: error.code }; }
  };
  try {
    const status = await remote.start({ host: '127.0.0.1', port: 0 });
    const origin = `http://127.0.0.1:${status.port}`;
    const auth = await fetch(origin + '/api/lan/auth', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: status.accessCode }), redirect: 'manual' });
    const cookie = auth.headers.get('set-cookie').split(';')[0];
    const rpc = async (method, payload) => (await fetch(origin + '/api/rpc', { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ channel: 'mana:codex:' + method, payload }) })).json();
    const script = await (await fetch(origin + '/__mana_remote_bridge.js', { headers: { Cookie: cookie } })).text();
    for (const method of ['getRunState', 'getConversationState', 'getResourceContext', 'getWritingAuthorization', 'selectBranch', 'deleteReply', 'undoDelete', 'chatHistory:changed']) assert.ok(script.includes(method));
    const [first, second] = await Promise.all(['a', 'b'].map(runId => rpc('startTurn', { runId, conversationId: thread.id, novelId: null, text: '并发消息' })));
    assert.equal([first, second].filter(result => result.ok).length, 1);
    assert.equal(calls, 1);
    const winner = first.ok ? 'a' : 'b';
    assert.equal((await rpc('getConversationState', { conversationId: thread.id })).value.run.runId, winner);
    assert.equal((await rpc('getRunState', { runId: winner })).value.status, 'running');
    const historyRpc = async (method, payload) => (await fetch(origin + '/api/rpc', { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ channel: 'mana:chatHistory:' + method, payload }) })).json();
    const replyId = `run-message-${winner}`;
    assert.equal((await historyRpc('deleteReply', { threadId: thread.id, messageId: replyId, scope: 'branch' })).ok, false, 'remote mutation must obey runtime guard');
    await service._finalizeRun(service.activeRuns.get(winner), { type: 'turn_completed', runId: winner, conversationId: thread.id });
    const revision = (await history.getThread(thread.id)).revision;
    const deleted = await historyRpc('deleteReply', { threadId: thread.id, messageId: replyId, scope: 'message', options: { expectedRevision: revision, novelId: null } });
    assert.equal(deleted.ok, true);
    assert.equal(deleted.value.branch.some(message => message.id === replyId), false);
    const staleUndo = await historyRpc('undoDelete', { threadId: thread.id, operationId: deleted.value.undoDeletes[0].id, options: { expectedRevision: revision } });
    assert.equal(staleUndo.ok, false);
    const restored = await historyRpc('undoDelete', { threadId: thread.id, operationId: deleted.value.undoDeletes[0].id, options: { expectedRevision: deleted.value.revision } });
    assert.equal(restored.ok, true);
    assert.equal(restored.value.branch.at(-1).id, replyId);
    const blocked = await fetch(origin + '/api/rpc', { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ channel: 'mana:novel:create', payload: {} }) });
    assert.equal((await blocked.json()).ok, false, 'existing remote restrictions must remain');
    console.log('chat-chain-lan: ok');
  } finally { await service.dispose(); await remote.stop(); await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
