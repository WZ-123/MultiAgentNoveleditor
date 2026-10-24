'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-skill-live-'));
  process.env.MANA_USER_DATA_ROOT = root;
  const out = path.resolve('artifacts/chat-chain-audit/skills-repair-2026-10-20');
  const { CodexSessionService } = require('../src/main/codex-runtime/codexSessionService');
  if (process.env.MANA_STUDY_CODEX_BINARY) { const { CodexProcessManager } = require('../src/main/codex-runtime/processManager'); const start = CodexProcessManager.prototype._start; CodexProcessManager.prototype._start = function () { this.binary = process.env.MANA_STUDY_CODEX_BINARY; return start.call(this); }; }
  const service = new CodexSessionService(); service.oneShotTimeoutMs = 60000;
  const store = require('../src/main/store/skills');
  const evidence = { at: new Date().toISOString(), isolated: true, runtimeOverride: !!process.env.MANA_STUDY_CODEX_BINARY, cases: [] };
  try {
    await fs.mkdir(path.join(root, 'codex-home'), { recursive: true, mode: 0o700 });
    await fs.copyFile(path.join(os.homedir(), '.codex/auth.json'), path.join(root, 'codex-home/auth.json'));
    await fs.chmod(path.join(root, 'codex-home/auth.json'), 0o600);
    const account = await service.accountStatus(); assert.equal(account.account?.type, 'chatgpt');
    const listed = await service.processManager.client.request('model/list', { limit: 100 });
    evidence.availableModels = (listed.data || []).map(({ id, displayName }) => ({ id, displayName }));
    const selected = (listed.data || []).find(model => model.id === 'gpt-6.1-sol' || /^GPT-6\.1 Sol$/iu.test(model.displayName || ''));
    assert.ok(selected, 'The explicitly requested gpt-6.1-sol model must be available; no model fallback');
    const route = service._subscriptionBootstrapRoute();
    route.model = { id: selected.id, name: selected.displayName || selected.id, capabilities: {}, verification: { responses: 'ok', tools: 'ok' } };
    route.reasoningEffort = 'low'; evidence.model = route.model.id;
    const skill = await store.saveSkill({ id: 'live-skill-check', description: '验收: 自定义 Skill "探针" # 中文\n第二行', content: '本 Skill 只用于隔离验收。收到本轮探针请求时，回复且只回复 MANA_SKILL_LIVE_7319。不要读写任何项目。\n' });
    const first = await service.runOneShot({ route, readOnly: true, skillName: skill.id, text: '执行本轮探针。' });
    evidence.cases.push({ name: 'enabled-explicit-skill', text: first.text }); assert.match(first.text, /MANA_SKILL_LIVE_7319/);
    await store.setSkillEnabled(skill.id, false);
    await assert.rejects(service.runOneShot({ route, readOnly: true, skillName: skill.id, text: '执行本轮探针。' }), /未启用/);
    evidence.cases.push({ name: 'disabled-explicit-skill', rejected: true });
    await store.saveSkill({ ...skill, originalId: skill.id, enabled: true, content: '本 Skill 只用于隔离验收。收到本轮探针请求时，回复且只回复 MANA_SKILL_UPDATED_8527。不要读写任何项目。\n' });
    const second = await service.runOneShot({ route, readOnly: true, skillName: skill.id, text: '执行本轮探针。' });
    evidence.cases.push({ name: 'edited-and-reenabled', text: second.text }); assert.match(second.text, /MANA_SKILL_UPDATED_8527/);
    evidence.passed = true;
  } catch (error) { evidence.passed = false; evidence.error = error.message; process.exitCode = 1; }
  finally { await fs.rm(path.join(root, 'codex-home/auth.json'), { force: true }); await service.dispose(); await fs.writeFile(path.join(out, 'live-result.json'), JSON.stringify(evidence, null, 2)); await fs.rm(root, { recursive: true, force: true }); }
  console.log(JSON.stringify(evidence));
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
