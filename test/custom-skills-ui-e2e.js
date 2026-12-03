'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
async function runCustomSkillsUi(win) {
  const out = path.resolve('artifacts/chat-chain-audit/skills-repair-2026-10-20/ui');
  await fs.mkdir(out, { recursive: true });
  const store = require('../src/main/store/skills');
  const service = require('../src/main/codex-runtime').getCodexSessionService();
  const model = require('../src/main/modelConfig');
  let holdNext = false, releaseAuthor = null;
  const fake = await require('./fixtures/fake-responses-server').createFakeResponsesServer({ respond: async body => { if (JSON.stringify(body.input).includes('Call the connection_probe tool exactly once')) return (body.input || []).some(item => ['function_call_output', 'custom_tool_call_output'].includes(item.type)) ? { text: 'true' } : { namespace: 'mcp__novel_tools', toolName: 'connection_probe', arguments: {} }; if (holdNext) { holdNext = false; await new Promise(resolve => { releaseAuthor = resolve; }); } return { text: 'SKILL_UI_USED' }; } });
  const root = process.env.MANA_USER_DATA_ROOT;
  const js = (fn, ...args) => win.webContents.executeJavaScript(`(${fn.toString()})(...${JSON.stringify(args)})`);
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const wait = async (fn, label) => { const deadline = Date.now() + 30000; while (Date.now() < deadline) { if (await fn()) return; await sleep(80); } throw new Error(label); };
  const click = text => js(text => { const el = [...document.querySelectorAll('button')].find(el => el.textContent.trim() === text); if (!el || el.disabled) throw new Error('button missing/disabled: ' + text); el.click(); }, text);
  const selectorClick = selector => js(selector => { const el = document.querySelector(selector); if (!el || el.disabled) throw new Error('missing/disabled ' + selector); el.click(); }, selector);
  const type = (label, value) => js((label, value) => { const el = document.querySelector(`[aria-label="${label}"]`); const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })); }, label, value);
  const status = () => js(() => document.querySelector('[role="status"]')?.textContent || '');
  const shot = async name => {
    await js(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    for (let attempt = 0; attempt < 3; attempt++) {
      try { await fs.writeFile(path.join(out, name + '.png'), (await win.capturePage()).toPNG()); return; }
      catch (error) { if (attempt === 2) throw error; await sleep(200); }
    }
  };
  const pass = name => { evidence.checks.push(name); console.log('TEST_PASS skills_ui ' + name); };
  const evidence = { checks: [], errors: [], muted: win.webContents.isAudioMuted() };
  win.webContents.on('console-message', event => { if (event.level === 'error') evidence.errors.push(event.message); });
  const open = async () => {
    await wait(() => js(() => !!document.querySelector('[title="设置"]')), 'settings entry missing');
    await selectorClick('[title="设置"]');
    await wait(() => js(() => [...document.querySelectorAll('button')].some(b => b.textContent.includes('直接创建、启用'))), 'Skill entry missing');
    await js(() => [...document.querySelectorAll('button')].find(b => b.textContent.includes('直接创建、启用')).click());
    await wait(() => js(() => [...document.querySelectorAll('h2')].some(h => h.textContent === 'Codex Skills')), 'Skill page missing');
    await wait(() => js(() => document.querySelectorAll('[data-skill-id]').length >= 7), 'Skill list missing');
  };
  const saveDone = async () => { await click('保存'); await wait(async () => (await status()).includes('配置已保存'), 'save feedback missing: ' + await status()); };
  const native = async () => {
    await service._ensureProcess(await model.activeRoute());
    return (await service.processManager.client.request('skills/list', { cwds: [service.processManager.runDirectory], forceReload: true })).data.flatMap(g => g.skills || []);
  };
  try {
    assert.equal(evidence.muted, true);
    await model.saveCredential({ id: 'fixture-key', name: 'Test', apiKey: 'fixture-key' });
    await model.saveConnection({ id: 'fixture', name: 'Skill test Responses', credentialId: 'fixture-key', baseUrl: fake.origin, discovery: { status: 'manual' }, auth: { mode: 'bearer' }, models: [{ id: 'fixture-model', name: 'Fixture', verification: { responses: 'ok', tools: 'ok' } }] });
    await service.verifyModel({ connectionId: 'fixture', modelId: 'fixture-model', mode: 'responses' });
    await service.verifyModel({ connectionId: 'fixture', modelId: 'fixture-model', mode: 'tools' });
    await model.setActive({ connectionId: 'fixture', modelId: 'fixture-model', reasoningEffort: null });
    const novel = await require('../src/main/store/novels').createNovel({ title: 'Skill 隔离验收小说', dir: path.join(root, 'skill-ui-novel') });
    await require('../src/main/store/appConfig').save({ lastNovelId: novel.id });
    await new Promise(resolve => { win.webContents.once('did-finish-load', resolve); win.webContents.reload(); });
    await open();
    await click('创建'); await type('Skill 名称', 'plot review'); await type('Skill 说明', '用途: 检查 "大纲" # 说明\n第二行 🌊'); await type('Skill 正文', 'SKILL_BODY_SENTINEL\n只审查不改写\n'); await saveDone();
    const id = 'mana-user-plot-review';
    const first = await store.getSkill(id); assert.match(first.content, /SKILL_BODY_SENTINEL/);
    await fs.writeFile(path.join(out, 'native-discovered.json'), JSON.stringify(await native(), null, 2));
    assert.equal((await native()).find(s => s.name === id).enabled, true);
    pass('create_ui_ipc_disk_and_real_native_yaml_loader');
    await click('创建'); await type('Skill 名称', 'broken later'); await type('Skill 正文', '稍后损坏的正文'); await saveDone();
    const brokenId = 'mana-user-broken-later';
    const brokenFile = path.join(root, 'codex-home/skills', brokenId, 'SKILL.md');
    const validBroken = await fs.readFile(brokenFile, 'utf8');
    await fs.rm(brokenFile);
    await new Promise(resolve => { win.webContents.once('did-finish-load', resolve); win.webContents.reload(); });
    await open();
    await wait(() => js((healthyId, damagedId) => !!document.querySelector(`[data-skill-id="${healthyId}"]`) && !!document.querySelector(`[data-skill-id="${damagedId}"]`), id, brokenId), 'cold open did not list healthy and damaged Skills');
    await selectorClick(`[data-skill-id="${brokenId}"] input[type="checkbox"]`);
    await wait(async () => (await store.listSkills()).find(skill => skill.id === brokenId)?.enabled === false, 'damaged Skill could not be disabled after cold open');
    pass('cold_open_lists_and_manages_single_fault_and_healthy_skills');
    await wait(() => js(id => {
      const edit = [...document.querySelector(`[data-skill-id="${id}"]`).querySelectorAll('button')].find(b => b.textContent === '编辑');
      return !!edit && !edit.disabled;
    }, id), 'healthy Skill edit did not become interactive after damaged Skill disable');
    await js(id => [...document.querySelector(`[data-skill-id="${id}"]`).querySelectorAll('button')].find(b => b.textContent === '编辑').click(), id);
    await wait(() => js(id => {
      const edit = [...document.querySelector(`[data-skill-id="${id}"]`).querySelectorAll('button')].find(b => b.textContent === '编辑');
      const body = document.querySelector('[aria-label="Skill 正文"]');
      return !!edit && !edit.disabled && !!body && !body.disabled && body.value.includes('SKILL_BODY_SENTINEL');
    }, id), 'unrelated damage blocked a targeted good edit');
    await click('关闭');
    await js(id => [...document.querySelector(`[data-skill-id="${id}"]`).querySelectorAll('button')].find(b => b.textContent === '编辑').click(), brokenId);
    await wait(async () => (await status()).includes('正文') && (await status()).includes(brokenId), 'unreadable body was not shown instead of the editor');
    assert.equal(await js(() => !!document.querySelector('[aria-label="Skill 正文"]')), false);
    pass('targeted_edit_isolated_and_unreadable_body_visible_without_empty_placeholder');
    await fs.writeFile(brokenFile, validBroken);
    await new Promise(resolve => { win.webContents.once('did-finish-load', resolve); win.webContents.reload(); });
    await open();
    await fs.rm(brokenFile);
    await js(() => { HTMLAnchorElement.prototype.click = function () { window.__skillTestDownload = this.download; }; });
    await js(id => document.querySelector(`[data-skill-id="${id}"]`).querySelector('button').click(), brokenId);
    await wait(async () => (await status()).includes('正文') && (await status()).includes(brokenId), 'unreadable export error not visible');
    assert.equal(await js(() => window.__skillTestDownload || ''), '');
    pass('unreadable_export_is_visible_and_does_not_download_empty_content');
    await fs.writeFile(brokenFile, validBroken);
    await click('创建'); await type('Skill 名称', 'plot-review'); await type('Skill 正文', '不得覆盖'); await click('保存');
    await wait(async () => (await status()).includes('冲突'), 'conflict missing');
    assert.equal((await store.getSkill(id)).content, first.content); await js(() => document.querySelector('[role="status"]').scrollIntoView({ block: 'start' })); await shot('create-conflict'); pass('collision_visible_and_original_bytes_unchanged');
    await click('关闭');
    await js(id => [...document.querySelector(`[data-skill-id="${id}"]`).querySelectorAll('button')].find(b => b.textContent === '编辑').click(), id);
    await wait(() => js(() => !!document.querySelector('[aria-label="Skill 正文"]')), 'fresh skill editor missing');
    await type('Skill 名称', '剧情复核'); await saveDone(); assert.equal((await store.getSkill(id)).displayName, '剧情复核');
    await selectorClick(`[data-skill-id="${id}"] input[type="checkbox"]`); await wait(async () => (await store.getSkill(id)).enabled === false, 'disable not saved');
    assert.equal((await native()).find(s => s.name === id).enabled, false);
    await shot('renamed-disabled'); pass('display_rename_keeps_id_and_disable_syncs_existing_native_client');
    await assert.rejects(service.runOneShot({ text: 'check', skillName: id, readOnly: true }), /未启用/); pass('disabled_explicit_one_shot_rejected');
    await selectorClick(`[data-skill-id="${id}"] input[type="checkbox"]`); await wait(async () => (await store.getSkill(id)).enabled === true, 'enable not saved');
    assert.equal((await native()).find(s => s.name === id).enabled, true);
    const result = await service.runOneShot({ text: '检查这个 Skill 的说明。', skillName: id, readOnly: true });
    assert.match(JSON.stringify(result), /SKILL_UI_USED/);
    await fs.writeFile(path.join(out, 'provider-requests.json'), JSON.stringify(fake.requests.map(r => r.body), null, 2));
    assert.ok(fake.requests.some(r => JSON.stringify(r.body).includes('SKILL_BODY_SENTINEL'))); pass('enabled_skill_body_reaches_real_native_turn_fake_provider');
    await js(id => window.dispatchEvent(new CustomEvent('mana:codex-prompt', { detail: { text: '使用所选 Skill 只读回答，不修改项目。', skillName: id } })), id);
    await wait(() => js(() => document.querySelector('[data-testid="codex-input"]')?.value === '使用所选 Skill 只读回答，不修改项目。'), 'selected Skill chat draft missing');
    await wait(() => js(() => !document.querySelector('button[aria-label="发送"]')?.disabled), 'chat unavailable');
    await selectorClick('button[aria-label="发送"]');
    await wait(() => js(() => document.body.innerText.includes('SKILL_UI_USED') && !document.querySelector('[data-testid="codex-streaming-message"]')), 'chat Skill turn missing');
    const author = fake.requests.filter(r => JSON.stringify(r.body).includes('SKILL_BODY_SENTINEL'));
    assert.ok(author.length >= 2, 'UI chat and one-shot both inject selected Skill body');
    await shot('chat-selected-skill'); pass('chat_actual_send_with_explicit_skill_reaches_native_author');
    const skillFile = path.join(root, 'codex-home/skills', id, 'SKILL.md');
    const validSkill = await fs.readFile(skillFile, 'utf8');
    await fs.writeFile(skillFile, '---\nname: bad\ndescription: 用途: 检查\n---\n正文');
    await js(() => { const el = document.querySelector('[data-testid="codex-input"]'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, '普通问答：检查加载错误'); el.dispatchEvent(new Event('input', { bubbles: true })); });
    await wait(() => js(() => !document.querySelector('button[aria-label="发送"]')?.disabled), 'error turn send unavailable');
    await selectorClick('button[aria-label="发送"]');
    await wait(() => js(() => /Skill 原生(加载失败|同步未生效)/u.test(document.body.innerText)), 'native loader error not shown in chat');
    await shot('native-loader-error'); pass('real_native_yaml_error_is_visible_in_chat');
    await fs.writeFile(skillFile, validSkill);
    assert.equal((await native()).find(s => s.name === id).enabled, true); pass('restored_file_retries_sync_after_native_error');
    holdNext = true;
    const clientBefore = service.processManager.client;
    const active = service.runOneShot({ text: '活动回合探针', skillName: id, readOnly: true }); active.catch(() => {});
    await wait(() => !!releaseAuthor, 'active native request missing');
    await selectorClick(`[data-skill-id="${id}"] input[type="checkbox"]`);
    await wait(async () => (await store.getSkill(id)).enabled === false, 'active disable not saved');
    assert.equal(service.processManager.client, clientBefore); assert.ok(service.activeRuns.size > 0);
    releaseAuthor(); releaseAuthor = null; await active;
    assert.equal((await native()).find(s => s.name === id).enabled, false);
    await selectorClick(`[data-skill-id="${id}"] input[type="checkbox"]`); await wait(async () => (await store.getSkill(id)).enabled === true, 'active reenable not saved');
    assert.equal((await native()).find(s => s.name === id).enabled, true);
    pass('config_change_during_active_native_turn_preserves_turn_and_syncs_next_boundary');
    const bundle = await js(id => window.mana.config.exportSkill(id), id);
    const upload = async bundle => js(bundle => { const file = new File([JSON.stringify(bundle)], 'qa.codex-skill.json', { type: 'application/json' }); const transfer = new DataTransfer(); transfer.items.add(file); const el = document.querySelector('input[type="file"]'); el.files = transfer.files; el.dispatchEvent(new Event('change', { bubbles: true })); }, bundle);
    await upload(bundle); await wait(async () => (await status()).includes('冲突'), 'import conflict missing'); assert.equal((await store.getSkill(id)).content, first.content); pass('import_conflict_through_file_input_never_overwrites');
    await upload({ ...bundle, name: 'imported', displayName: '导入复核' });
    await wait(() => js(() => !!document.querySelector('[data-skill-id="mana-user-imported"]')), 'import missing'); pass('export_import_new_identity');
    // LAN uses the registered production IPC handlers, with real HTTP authentication.
    const remote = require('../src/main/lan/remoteServer'); const remoteStatus = await remote.start({ port: 0, host: '127.0.0.1' });
    try {
      const origin = `http://127.0.0.1:${remoteStatus.port}`;
      const auth = await fetch(origin + '/api/lan/auth', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: remoteStatus.accessCode }), redirect: 'manual' });
      const cookie = auth.headers.get('set-cookie').split(';')[0];
      const rpc = async (method, payload) => (await fetch(origin + '/api/rpc', { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ channel: 'mana:config:' + method, payload }) })).json();
      assert.equal((await rpc('saveSkill', { skill: { id: 'plot-review', content: 'LAN不得覆盖' } })).ok, false);
      assert.equal((await rpc('setSkillEnabled', { id, enabled: false })).ok, true);
      assert.equal((await native()).find(s => s.name === id).enabled, false); pass('lan_auth_rpc_conflict_and_enabled_share_store_runtime');
    } finally { await remote.stop(); }
    await js(id => window.dispatchEvent(new CustomEvent('mana:codex-prompt', { detail: { text: '禁用Skill显式选择检查', skillName: id } })), id);
    await wait(() => js(() => document.querySelector('[data-testid="codex-input"]')?.value === '禁用Skill显式选择检查'), 'disabled chat draft missing');
    await wait(() => js(() => !document.querySelector('button[aria-label="发送"]')?.disabled), 'disabled chat send unavailable');
    await selectorClick('button[aria-label="发送"]');
    await wait(() => js(() => document.body.innerText.includes('Skill 不存在或未启用')), 'disabled explicit chat not rejected');
    pass('disabled_explicit_chat_selection_rejected_before_author_turn');
    await selectorClick('[aria-label="删除 导入复核"]'); await wait(async () => !(await store.getSkill('mana-user-imported')), 'delete not saved');
    assert.equal((await native()).some(s => s.name === 'mana-user-imported'), false); pass('delete_removes_native_discovery');
    await new Promise(resolve => { win.webContents.once('did-finish-load', resolve); win.webContents.reload(); }); await open();
    await wait(() => js(id => document.querySelector(`[data-skill-id="${id}"]`)?.innerText.includes('已禁用'), id), 'disabled reload missing');
    await shot('reloaded-state'); pass('reload_preserves_identity_body_and_disabled_state');
    const index = JSON.parse(await fs.readFile(path.join(root, 'codex-home/skills/index.json'), 'utf8')); evidence.index = index;
    evidence.native = (await native()).filter(s => s.name.startsWith('mana-user-')).map(({ name, enabled, description }) => ({ name, enabled, description }));
    assert.deepEqual(evidence.errors, []); evidence.passed = true;
    await fs.writeFile(path.join(out, 'receipt.json'), JSON.stringify(evidence, null, 2)); console.log(`TEST_SUMMARY ${evidence.checks.length}/${evidence.checks.length} passed, 0 failed`); console.log('TEST_DONE'); return { failed: 0 };
  } catch (error) { try { await shot('failure'); } catch (captureError) { evidence.captureError = captureError.message; } evidence.error = error.stack; await fs.writeFile(path.join(out, 'failure.json'), JSON.stringify(evidence, null, 2)); throw error; }
  finally { releaseAuthor?.(); await service.dispose(); await fake.close(); }
}
module.exports = { runCustomSkillsUi };
