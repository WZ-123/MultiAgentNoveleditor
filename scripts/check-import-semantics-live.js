'use strict';
// Live model and live network evidence remain separate from deterministic UI QA.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
async function main() {
  const out = path.resolve('artifacts/data-import-safety-audit/semantic-live-results.json');
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-import-semantics-live-'));
  process.env.MANA_USER_DATA_ROOT = temp;
  const runtime = require('../src/main/codex-runtime');
  const { CodexProcessManager } = require('../src/main/codex-runtime/processManager');
  if (process.env.MANA_STUDY_CODEX_BINARY) {
    const start = CodexProcessManager.prototype._start;
    CodexProcessManager.prototype._start = function () { this.binary = process.env.MANA_STUDY_CODEX_BINARY; return start.call(this); };
  }
  const service = runtime.getCodexSessionService();
  const receipt = { at: new Date().toISOString(), runtimeOverride: !!process.env.MANA_STUDY_CODEX_BINARY, modelCases: [], web: null };
  try {
    await fs.mkdir(path.join(temp, 'codex-home'), { recursive: true, mode: 0o700 });
    await fs.copyFile(path.join(os.homedir(), '.codex/auth.json'), path.join(temp, 'codex-home/auth.json'));
    await fs.chmod(path.join(temp, 'codex-home/auth.json'), 0o600);
    const account = await service.accountStatus();
    if (account.account?.type !== 'chatgpt') throw new Error('live subscription unavailable');
    const route = service._subscriptionBootstrapRoute(); receipt.model = route.model.id;
    const run = service.runOneShot.bind(service);
    service.runOneShot = (request) => run({ ...request, route });
    const { assess } = require('../src/main/import/semanticEvidence');
    const cases = [
      ['same-meaning', '比较两个版本。等义equivalent，矛盾contradicted。', { field: 'gender' }, '现有：性别女。导入：性别女性。', 'equivalent'],
      ['contradiction', '比较两个版本。等义equivalent，矛盾contradicted。', { field: 'rule' }, '现有：城门全天允许通行。导入：城门全天禁止通行。', 'contradicted'],
      ['negation', '判断目标字段是否获支持。', { character: '甲', field: 'hairColor', value: '红发' }, '甲不是红发，而是黑发。', 'contradicted'],
      ['quotation', '判断目标字段是否获支持。', { character: '甲', field: 'hairColor', value: '红发' }, '乙谎称：“甲是红发。”实际上甲是黑发。', 'contradicted'],
      ['multi-subject', '判断目标字段是否获支持。', { character: '甲', field: 'hairColor', value: '红发' }, '乙是红发。甲是黑发。', 'contradicted'],
      ['wrong-page', '页面主体身份', { character: '王明', work: '河岸故事' }, '本页介绍《医院故事》的医生王明。请勿与《河岸故事》的渔夫王明混淆。', 'contradicted'],
      ['right-page', '页面主体身份', { character: '王明', work: '河岸故事' }, '王明是小说《河岸故事》中的渔夫，住在东岸。', 'supported'],
      ['adaptation-context', '识别原作创作来源，不能以改编地替代。value只能western-en/east-asian-jp。', { work: 'River Story' }, 'River Story is an American novel. A Japanese anime adaptation was later produced. The original work is not Japanese.', 'supported'],
    ];
    for (const [name, task, subject, text, expected] of cases) {
      const opinion = await assess(task, subject, text);
      const ok = opinion.status === expected && (name !== 'adaptation-context' || opinion.value === 'western-en');
      receipt.modelCases.push({ name, task, subject, text, opinion, ok });
      await fs.writeFile(out, JSON.stringify(receipt, null, 2) + '\n');
      console.log(`${ok ? 'PASS' : 'FAIL'} ${name}: ${opinion.status}`);
    }
    try {
      const search = require('../src/main/import/searchEngine');
      const text = await search.SOURCES.wikipedia.fetchPage('Billy Butcher', 'en');
      const opinion = await assess('页面主体身份', { character: 'Billy Butcher', work: 'The Boys' }, text);
      receipt.web = { source: 'live-wikipedia', title: 'Billy Butcher', url: 'https://en.wikipedia.org/wiki/Billy_Butcher', fetched: !!text, chars: text.length, text, opinion, ok: !!text && opinion.status === 'supported' };
    } catch (error) { receipt.web = { ok: false, error: error.message }; }
    console.log(`${receipt.web.ok ? 'PASS' : 'FAIL'} live-web`);
  } catch (error) { receipt.error = error.message; console.log('FAIL live-environment: ' + error.message); }
  finally { await fs.writeFile(out, JSON.stringify(receipt, null, 2) + '\n'); await runtime.disposeCodexSessionService(); await fs.rm(temp, { recursive: true, force: true }); }
  if (receipt.error || receipt.modelCases.some((item) => !item.ok) || !receipt.web?.ok) process.exitCode = 1;
}
main().catch((error) => { console.error(error.message); process.exitCode = 1; });
