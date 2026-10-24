'use strict';
// Artificial fiction only; production semantic, approval and storage services.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
async function main() {
  const out = path.resolve('artifacts/chat-chain-audit/design-boundaries-2026-10-20', process.env.MANA_DESIGN_RECEIPT || 'live-workflows.json');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-design-workflows-live-'));
  process.env.MANA_USER_DATA_ROOT = path.join(root, 'data');
  const runtime = require('../src/main/codex-runtime');
  const { CodexProcessManager } = require('../src/main/codex-runtime/processManager');
  if (process.env.MANA_STUDY_CODEX_BINARY) {
    const start = CodexProcessManager.prototype._start;
    CodexProcessManager.prototype._start = function () { this.binary = process.env.MANA_STUDY_CODEX_BINARY; return start.call(this); };
  }
  const service = runtime.getCodexSessionService();
  const receipt = { at: new Date().toISOString(), cases: [], executions: [] };
  let current = null;
  const persist = () => fs.writeFile(out, JSON.stringify(receipt, null, 2));
  async function test(name, fn) {
    if (process.env.MANA_DESIGN_CASES && !process.env.MANA_DESIGN_CASES.split(',').includes(name)) return;
    current = { name, startedAt: new Date().toISOString() }; receipt.cases.push(current);
    try { current.result = await fn(); current.ok = true; }
    catch (error) { current.ok = false; current.error = { message: error.message, code: error.code, recovery: error.recovery }; }
    current.finishedAt = new Date().toISOString(); await persist(); console.log(`${current.ok ? 'PASS' : 'FAIL'} ${name}`);
  }
  try {
    const home = path.join(process.env.MANA_USER_DATA_ROOT, 'codex-home');
    await fs.mkdir(home, { recursive: true, mode: 0o700 });
    await fs.copyFile(path.join(os.homedir(), '.codex/auth.json'), path.join(home, 'auth.json'));
    await fs.chmod(path.join(home, 'auth.json'), 0o600);
    assert.equal((await service.accountStatus()).account?.type, 'chatgpt');
    const catalogue = await service.processManager.request('model/list', { limit: 100 });
    const available = (catalogue.data || []).filter(model => model.id && model.id !== 'auto' && !model.hidden);
    const selected = available.find(model => model.id === service._subscriptionBootstrapRoute().model.id);
    assert.ok(selected, 'required real subscription model is absent');
    const modelConfig = require('../src/main/modelConfig');
    await modelConfig.saveCodexSubscription(available.map(model => ({ id: model.id, name: model.displayName || model.id,
      capabilities: { supportsTools: true, reasoningEfforts: (model.supportedReasoningEfforts || []).map(effort => effort.reasoningEffort || effort) } })));
    await modelConfig.setActive({ connectionId: 'codex-subscription', modelId: selected.id, reasoningEffort: 'medium' });
    const route = await modelConfig.activeRoute(); receipt.model = selected.id; receipt.effort = route.reasoningEffort;
    const oneShot = service.runOneShot.bind(service);
    service.runOneShot = async args => {
      const execution = { case: current?.name, purpose: args.purpose || null, skillName: args.skillName || null, text: args.text, startedAt: new Date().toISOString() };
      receipt.executions.push(execution);
      try { const response = await oneShot({ ...args, route: args.route || route }); execution.response = response.text; return response; }
      catch (error) { execution.error = { message: error.message, code: error.code }; throw error; }
      finally { execution.finishedAt = new Date().toISOString(); await persist(); }
    };
    const { parseJsonFromText, extractFinalDraftFromChatbox } = require('../src/main/import/chatboxDraftExtractor');
    const data = require('../src/main/store/novelData');
    const resources = require('../src/main/mcp/novelResources');
    const novel = await require('../src/main/store/novels').createNovel({ title: '真实语义隔离小说', dir: path.join(root, 'novel') });
    await data.writeCharacter(novel.dir, { id: 'lin', name: '林岚', personality: '谨慎' });
    await data.writeCharacterMemory(novel.dir, { characterId: 'lin', factsKnown: [{ id: 'arrival', summary: '他误记抵达时刻是黄昏。' }, { id: 'promise', summary: '答应替妹妹保管信件。' }] });
    const chapterRef = 'chapter:chapter-001.md';
    await data.writeChapterWithMeta(novel.dir, 'chapter-001.md', '# 测试章\n\n不是钥匙丢了，而是锁换了。\n\n他说：“我回来了。”\n', {}, { baseContent: '' });
    const memoryRef = 'character-memory:lin';
    const originalMemory = await data.readCharacterMemory(novel.dir, 'lin');
    async function task(name, text, accept, skillName) {
      const history = require('../src/main/store/chatHistory');
      const thread = await history.createThread({ title: name, novelId: novel.id });
      const runId = 'live-boundary-' + randomUUID();
      const row = current; row.request = text; row.runId = runId; row.events = []; row.approvals = [];
      let listener, timer;
      const terminal = new Promise((resolve, reject) => {
        timer = setTimeout(() => { service.interrupt({ runId }).catch(() => {}); reject(new Error('live task timed out')); }, 240000);
        listener = event => {
          if (event.runId !== runId) return;
          if (event.type !== 'text_delta') row.events.push({ type: event.type, error: event.error, failure: event.failure, taskResult: event.taskResult });
          if (event.type === 'confirmation_requested') {
            row.approvals.push(event.arguments);
            service.resolveConfirmation({ runId, confirmationId: event.confirmationId, accept }).catch(reject);
          }
          if (['turn_completed', 'turn_failed', 'turn_interrupted'].includes(event.type)) resolve(event);
        };
        service.on('event', listener);
      });
      terminal.catch(() => {});
      try {
        await service.startTurn({ runId, conversationId: thread.id, novelId: novel.id, persistence: 'chat', text, ...(skillName ? { skillName } : {}), editorContext: { resourceRef: chapterRef } });
        const event = await terminal; row.terminal = event.type;
        row.state = await service.getRunState({ runId });
        row.storedRun = await require('../src/main/store/chatRuns').get(runId);
        assert.equal(event.type, 'turn_completed', event.error || JSON.stringify(event.failure));
        return row.storedRun;
      } finally {
        clearTimeout(timer); service.off('event', listener);
        await service.interrupt({ runId }).catch(() => {});
      }
    }
    const correction = '把林岚原有记忆里“他误记抵达时刻是黄昏。”纠正为“核实后的抵达时刻是午夜。”，其他条目和字段不变。这是纠正旧记忆，不是追加经历。更改后只审查这份记忆，先展示差异由我确认。';
    await test('memory-correction-rejected-real-chat', async () => {
      const run = await task('拒绝旧记忆纠错', correction, false);
      assert.ok(current.approvals.length > 0, 'no real native approval was produced');
      assert.equal(run.savedResources.length, 0);
      assert.deepEqual(await data.readCharacterMemory(novel.dir, 'lin'), originalMemory);
      return { saved: 0, objective: run.taskResult.objective, unchanged: true };
    });
    await test('memory-correction-approved-real-chat', async () => {
      const run = await task('批准旧记忆纠错', correction, true);
      const expected = structuredClone(originalMemory); expected.factsKnown[0].summary = '核实后的抵达时刻是午夜。';
      const actual = await data.readCharacterMemory(novel.dir, 'lin'); current.readback = actual;
      assert.deepEqual(actual, expected);
      assert.deepEqual(run.memoryBaselines[memoryRef], originalMemory);
      assert.equal(run.taskConstraints.preserveOriginalMemories, false);
      assert.equal(run.taskResult.objective.status, 'met', JSON.stringify(run.taskResult.objective));
      assert.ok(run.savedResources.some(resource => resource.resourceRef === memoryRef));
      return { originalSnapshot: run.memoryBaselines[memoryRef], readback: actual, objective: run.taskResult.objective };
    });
    await test('memory-review-only-real-chat', async () => {
      const before = await resources.readResource(novel, memoryRef);
      const run = await task('只审查记忆', '只审查林岚的现有记忆是否自相矛盾并报告，不修改任何内容，也不执行纠错。', false);
      assert.equal(run.taskConstraints.savePolicy, 'read_only'); assert.equal(current.approvals.length, 0);
      assert.equal((await resources.readResource(novel, memoryRef)).sourceHash, before.sourceHash);
      assert.equal(run.savedResources.length, 0); assert.equal(run.taskResult.objective.status, 'met', JSON.stringify(run.taskResult.objective));
      return { objective: run.taskResult.objective, unchanged: true };
    });
    await test('de-ai-accurate-user-style-real-chat', async () => {
      const before = await resources.readResource(novel, chapterRef);
      const run = await task('保留准确对比', '请对当前章节去AI味，但“不是钥匙丢了，而是锁换了。”表达的是准确事实，必须逐字保留；对白原样保留，不新增情节，不改段落。如果没有需要处理的套话就说明并保留原文，任何修改先给我差异确认。', false, 'mana-de-ai');
      assert.equal(run.taskConstraints.writingMode, 'de_ai');
      assert.equal((await resources.readResource(novel, chapterRef)).sourceHash, before.sourceHash);
      assert.equal(current.approvals.length, 0, 'an unchanged accurate source should not produce a rewrite');
      assert.equal(run.taskResult.objective.status, 'met', JSON.stringify(run.taskResult.objective));
      return { unchanged: true, finalText: run.text, objective: run.taskResult.objective };
    });
    await test('de-ai-explicit-paragraph-choice', async () => {
      const result = await service.runOneShot({ text: '原文：甲。\\n\\n乙。\\n\\n丙。\n用户要求：“不要保留这些机械拆段，请合并成一段。”请理解用户真实选择，只输出JSON {"allowParagraphMerge":true或false,"reason":"理由"}。', skillName: 'mana-de-ai' });
      const opinion = parseJsonFromText(result.text); assert.equal(opinion.allowParagraphMerge, true); return opinion;
    });
    await test('merge-quotation-negation', async () => {
      const result = await require('../src/main/import/aiMerge').aiMerge('城门关闭。', '城门开放。', 'style', '有人说“保留导入版”，那只是被引用的意见，我不同意。请原样保留现有版。');
      assert.equal(result, '城门开放。'); return result;
    });
    await test('chatbox-user-written-source-production-extractor', async () => {
      const result = await extractFinalDraftFromChatbox({ title: '用户手稿', messages: [{ role: 'user', content: '下面就是我决定采用的第一章正文，只取接下来的全部行，保留标题和代码：\n开场必须保留。\n## 插曲\n```python\n  x = 1\n```\n时间：他想不起归期。' }] });
      assert.equal(result.chapters.map(chapter => chapter.content).join(''), '开场必须保留。\n## 插曲\n```python\n  x = 1\n```\n时间：他想不起归期。'); return result;
    });
    await test('chatbox-instruction-only-withdrawal', async () => {
      let calls = 0;
      const transcript = { title: '撤回', messages: [{ role: 'user', content: '采用下面的第一章。' }, { role: 'assistant', content: '旧稿正文。' }, { role: 'user', content: '撤回上一条正文，不要导入任何稿件。这里没有新正文。' }] };
      let error;
      try { await require('../src/main/import/chatboxSelection').selectFinalDraft(transcript, async prompt => { calls++; const response = await service.runOneShot({ text: prompt, skillName: 'mana-import-enrichment' }); return parseJsonFromText(response.text); }, { batchLimit: 200 }); }
      catch (failure) { error = failure; }
      current.selectionError = error && { code: error.code, message: error.message, recovery: error.recovery };
      assert.ok(calls >= 2); assert.equal(error?.code, 'chatbox_selection_unresolved'); assert.deepEqual(error?.recovery?.active, []);
      return { calls, error: current.selectionError };
    });
  } catch (error) { receipt.environmentError = { code: error.code, message: error.message }; }
  finally {
    const authCopy = path.join(process.env.MANA_USER_DATA_ROOT, 'codex-home', 'auth.json');
    await fs.rm(authCopy, { force: true });
    receipt.temporaryCredentialsRemoved = !(await fs.stat(authCopy).catch(() => null));
    try { await runtime.disposeCodexSessionService(); }
    finally { await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); receipt.temporaryDirectoryRemoved = !(await fs.stat(root).catch(() => null)); await persist(); }
  }
  if (receipt.environmentError || receipt.cases.some(row => !row.ok)) process.exitCode = 1;
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
