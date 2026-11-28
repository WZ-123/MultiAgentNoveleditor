'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');

async function main() {
  assert.ok(process.argv[2], 'Pass the previous installed Codex binary; this test never downloads or selects an account');
  const previous = path.resolve(process.argv[2]);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-runtime-upgrade-'));
  process.env.MANA_USER_DATA_ROOT = path.join(root, 'data');
  const { CodexProcessManager } = require('../src/main/codex-runtime/processManager');
  const originalStart = CodexProcessManager.prototype._start;
  let selected = previous;
  CodexProcessManager.prototype._start = function () { this.binary = selected; return originalStart.call(this); };
  const { createFakeResponsesServer } = require('./fixtures/fake-responses-server');
  let currentPrompt = '';
  const fake = await createFakeResponsesServer({ respond(body) {
    const inputs = body.input || [], text = JSON.stringify(inputs);
    if (text.includes('Reply with exactly: MANA_RESPONSES_OK')) return { text: 'MANA_RESPONSES_OK' };
    if (text.includes('Call the connection_probe tool exactly once')) return inputs.some(i => i.type === 'function_call_output')
      ? { text: 'true' } : { namespace: 'mcp__novel_tools', toolName: 'connection_probe', arguments: {} };
    const index = inputs.findLastIndex(i => i.role === 'user' && JSON.stringify(i.content).includes(currentPrompt));
    assert.ok(index >= 0);
    return inputs.slice(index).some(i => i.type === 'function_call_output')
      ? { text: '跨版本正式资料：城门夜间关闭。' }
      : { namespace: 'mcp__novel_tools', toolName: 'read_novel_resource', arguments: { resourceRef: 'world:lore' } };
  } });
  let service;
  try {
    const config = require('../src/main/modelConfig');
    const history = require('../src/main/store/chatHistory');
    const novel = await require('../src/main/store/novels').createNovel({ title: '运行时升级隔离验证', dir: path.join(root, 'novel') });
    await require('../src/main/store/novelData').writeWorld(novel.dir, { lore: '城门夜间关闭。' });
    const formal = await require('../src/main/mcp/novelResources').readResource(novel, 'world:lore');
    const thread = await history.createThread({ title: '跨版本会话', novelId: novel.id });
    await config.saveCredential({ id: 'upgrade', apiKey: 'local-fixture-only' });
    await config.saveConnection({ id: 'upgrade', name: 'Local upgrade fixture', credentialId: 'upgrade', baseUrl: fake.origin,
      auth: { mode: 'bearer' }, discovery: { status: 'manual' }, models: [{ id: 'fixture-model', name: 'Fixture' }] });
    const { CodexSessionService } = require('../src/main/codex-runtime/codexSessionService');
    service = new CodexSessionService();
    for (const mode of ['responses', 'tools']) await service.verifyModel({ connectionId: 'upgrade', modelId: 'fixture-model', mode });
    await config.setActive({ connectionId: 'upgrade', modelId: 'fixture-model', reasoningEffort: null });
    async function read(runId, text) {
      currentPrompt = text;
      const message = { id: runId+'-user', role: 'user', text, timestamp: Date.now() };
      await history.appendMessage(thread.id, message);
      await service.startTurn({ runId, conversationId: thread.id, persistence: 'chat', novelId: novel.id, userMessageId: message.id, text });
      const deadline = Date.now()+30000;
      while (service.activeRuns.has(runId) && Date.now()<deadline) await new Promise(resolve => setTimeout(resolve, 20));
      assert.ok(!service.activeRuns.has(runId), 'upgrade read must finish');
      const row = await service.getRunState({ runId });
      assert.equal(row.status, 'completed', row.error);
      assert.equal(row.savedResources.length, 0);
      assert.ok(row.items.some(item => item.type === 'mcpToolCall' && item.tool === 'read_novel_resource'
        && item.result?.structuredContent?.content === formal.content));
      return row;
    }
    const before = await read('old-cli-read', '升级前读取世界观正文，只读取。');
    const oldPid = service.processManager.child.pid;
    await service.dispose();
    selected = require('../src/main/codex-runtime/runtimeManifest').executablePath({ packaged: false });
    service = new CodexSessionService();
    const after = await read('new-cli-read', '升级后读取世界观正文，只读取。');
    assert.notEqual(service.processManager.child.pid, oldPid);
    assert.equal(after.threadId, before.threadId, '0.166 must resume the actual previous-version thread');
    assert.equal((await history.getThread(thread.id)).codexBinding.threadId, before.threadId);
    assert.equal((await require('../src/main/mcp/novelResources').readResource(novel, 'world:lore')).sourceHash, formal.sourceHash);
    const version = binary => execFileSync(binary, ['--version'], { env: { ...process.env, CODEX_HOME: path.join(root, 'data/codex-home') }, encoding: 'utf8' }).trim();
    console.log(JSON.stringify({ passed: true, previous: version(previous), current: version(selected), sameNativeThread: true, realToolReadback: true, formalHashPreserved: true }));
  } finally {
    await service?.dispose(); await fake.close();
    CodexProcessManager.prototype._start = originalStart;
    await fs.rm(root, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
