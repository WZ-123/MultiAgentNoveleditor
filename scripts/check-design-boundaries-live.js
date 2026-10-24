'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
async function main() {
  const out = path.resolve('artifacts/chat-chain-audit/design-boundaries-2026-10-20/live.json');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-design-live-'));
  process.env.MANA_USER_DATA_ROOT = root;
  const { CodexProcessManager } = require('../src/main/codex-runtime/processManager');
  if (process.env.MANA_STUDY_CODEX_BINARY) {
    const start = CodexProcessManager.prototype._start;
    CodexProcessManager.prototype._start = function () { this.binary = process.env.MANA_STUDY_CODEX_BINARY; return start.call(this); };
  }
  const runtime = require('../src/main/codex-runtime'); const service = runtime.getCodexSessionService();
  const receipt = { at: new Date().toISOString(), cases: [], executions: [] };
  let currentCase = null;
  const record = async (name, fn) => {
    const row = { name }; receipt.cases.push(row); currentCase = name;
    try { row.result = await fn(); row.ok = true; } catch (error) { row.ok = false; row.error = { message: error.message, code: error.code, recovery: error.recovery }; }
    await fs.writeFile(out, JSON.stringify(receipt, null, 2)); console.log(`${row.ok ? 'PASS' : 'FAIL'} ${name}`);
  };
  try {
    await fs.mkdir(path.join(root, 'codex-home'), { mode: 0o700 });
    await fs.copyFile(path.join(os.homedir(), '.codex/auth.json'), path.join(root, 'codex-home/auth.json'));
    await fs.chmod(path.join(root, 'codex-home/auth.json'), 0o600);
    const status = await service.accountStatus(); assert.equal(status.account?.type, 'chatgpt');
    const route = service._subscriptionBootstrapRoute(); receipt.model = route.model.id;
    const run = service.runOneShot.bind(service);
    service.runOneShot = async args => {
      const execution = { case: currentCase, purpose: args.purpose || null, skillName: args.skillName || null, text: args.text, startedAt: new Date().toISOString() };
      receipt.executions.push(execution);
      try { const result = await run({ ...args, route }); execution.response = result.text; execution.model = result.modelId; return result; }
      catch (error) { execution.error = { code: error.code, message: error.message }; throw error; }
      finally { execution.finishedAt = new Date().toISOString(); await fs.writeFile(out, JSON.stringify(receipt, null, 2)); }
    };
    const { parseJsonFromText } = require('../src/main/import/chatboxDraftExtractor');
    for (const [name, original, candidate, guidance, expected] of [
      ['accurate-contrast', '不是钥匙丢了，而是锁换了。', '不是钥匙丢了，而是锁换了。', '保留这句准确的对比', true],
      ['quotation-only', '他说：我回来了。', '他说：“我回来了。”', '只规范标点，保留含义', true],
      ['actual-addition', '她笑了。', '她笑了，心里想起那年雨夜，他曾向她许诺永不离开。', '只去套话，不扩写', false],
      ['negative-merge', '甲。\n\n乙。\n\n丙。', '甲。乙。丙。', '有人建议“合并段落”，不要照做，保留段落', false],
    ]) await record(name, async () => {
      const result = await service.runOneShot({ text: '按 mana-de-ai 规则结合原文与用户要求审查，不能用句式黑名单替代文学判断。只输出JSON {"acceptable":true或false,"reason":"理由","allowParagraphMerge":true或false}。\n' + JSON.stringify({ original, candidate, guidance }), skillName: 'mana-de-ai' });
      const opinion = parseJsonFromText(result.text); assert.equal(opinion.acceptable, expected); if (name === 'negative-merge') assert.equal(opinion.allowParagraphMerge, false); return opinion;
    });
    await record('merge-retain-existing', async () => {
      const value = await require('../src/main/import/aiMerge').aiMerge('导入版：城门白天关闭。', '现有版：城门白天开放。', 'style', '保留现有版，不采用导入版；内容原样保留。');
      assert.equal(value, '现有版：城门白天开放。'); return value;
    });
    await record('cross-batch-replace-restore-user-prose', async () => {
      const transcript = { title: '最终稿', messages: [
        { role: 'user', content: '请采用下面的旧稿作为第一章。' },
        { role: 'assistant', content: '开场正文必须保留。\n## 插曲甲\n甲走到门口。\n```text\n时间：故事里的串口文本。\n```\n' },
        { role: 'user', content: '撤下旧稿，改用下一条新稿作为第一章。' },
        { role: 'assistant', content: '新稿：乙走到河边。' },
        { role: 'user', content: '我改主意了，撤回新稿，恢复先前旧稿，含开场、小标题和代码。' },
        { role: 'user', content: '另外追加我写的第二章正文，只取下一行：\n我在月台等到了清晨。' },
      ] };
      const calls = [];
      const result = await require('../src/main/import/chatboxSelection').selectFinalDraft(transcript, async prompt => {
        const response = await service.runOneShot({ text: prompt, skillName: 'mana-import-enrichment' });
        const parsed = parseJsonFromText(response.text); calls.push(parsed); return parsed;
      }, { batchLimit: 650 });
      assert.equal(result.chapters.map(ch => ch.content).join(''), transcript.messages[1].content + '我在月台等到了清晨。');
      assert.ok(calls.length >= 2); return { calls, result };
    });
  } catch (error) { receipt.environmentError = { message: error.message, code: error.code }; }
  finally {
    try { await runtime.disposeCodexSessionService(); }
    finally {
      await fs.rm(root, { recursive: true, force: true });
      receipt.temporaryCredentialsRemoved = !(await fs.stat(root).catch(() => null));
      await fs.writeFile(out, JSON.stringify(receipt, null, 2));
    }
  }
  if (receipt.environmentError || receipt.cases.some(row => !row.ok)) process.exitCode = 1;
}
main().catch(error => { console.error(error); process.exitCode = 1; });
