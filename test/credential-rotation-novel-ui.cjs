'use strict';
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const root = path.resolve(__dirname, '..');
const dataRoot = process.env.MANA_USER_DATA_ROOT;
assert.ok(path.basename(dataRoot || '').startsWith('mana-credential-novel-ui-'));
const output = path.join(root, 'artifacts/chat-chain-audit/credential-rotation-2026-10-20/recovery');
const phase = process.env.MANA_CREDENTIAL_NOVEL_PHASE;
app.setPath('userData', dataRoot);
app.commandLine.appendSwitch('mute-audio');
app.commandLine.appendSwitch('host-resolver-rules', 'MAP mana-credential-novel.invalid 127.0.0.1');
app.on('web-contents-created', (_event, wc) => wc.setAudioMuted(true));
app.on('window-all-closed', () => {});
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const windows = [];
const evidence = { checks: [], rendererErrors: [], muted: true };
let service, remote;
function controls(win) {
 const js = async source => { try { return await win.webContents.executeJavaScript(source, true); } catch (e) { console.error('UI_SOURCE', source); throw e; } };
 const wait = async expression => { const until = Date.now() + 75000; while (Date.now() < until) { if (await js(expression)) return; await pause(80); } throw Error('UI timeout '+expression+'\n'+await js('document.body.innerText.slice(-2000)')); };
 const click = text => js(`{const button=[...document.querySelectorAll('button')].find(b=>b.offsetParent!==null&&b.textContent.trim()===${JSON.stringify(text)});if(!button||button.disabled)throw Error('missing/disabled button '+${JSON.stringify(text)});button.click();}`);
 const set = (label, value) => js(`{const el=document.querySelector('[aria-label="'+${JSON.stringify(label)}+'"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,${JSON.stringify(value)});el.dispatchEvent(new Event('input',{bubbles:true}));}`);
 const shot = async name => { await js('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))'); await pause(150); await fs.writeFile(path.join(output, name+'.png'), (await win.capturePage()).toPNG()); };
 const chat = async text => {
   await js(`{const button=document.querySelector('[title="AI 聊天"]');if(!button.classList.contains('text-white'))button.click();}`);
   await wait(`document.querySelector('[data-testid="codex-input"]')?.getBoundingClientRect().left < innerWidth - 50 && !document.querySelector('[data-testid="codex-input"]').disabled`);
   await js(`{const el=document.querySelector('[data-testid="codex-input"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,${JSON.stringify(text)});el.dispatchEvent(new Event('input',{bubbles:true}));}`);
   await wait(`document.querySelector('[aria-label="发送"]') && !document.querySelector('[aria-label="发送"]').disabled`);
   await js(`document.querySelector('[aria-label="发送"]').click()`);
 };
 return { js, wait, click, set, shot, chat };
}
async function makeWindow(surface, lan) {
 const win = new BrowserWindow({ width: 1500, height: 1050, webPreferences: { preload: surface === 'desktop' ? path.join(root, 'preload.js') : undefined, contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } });
 windows.push(win); win.webContents.setAudioMuted(true);
 win.webContents.on('console-message', e => { if (e.level === 'error') evidence.rendererErrors.push({ surface, message: e.message }); });
 const ui = controls(win);
 if (surface === 'desktop') await win.loadFile(path.join(root, 'dist/index.html'));
 else { await win.loadURL(`http://mana-credential-novel.invalid:${lan.port}`); await ui.js(`document.querySelector('#code').value=${JSON.stringify(lan.accessCode)};document.querySelector('form').requestSubmit()`); }
 await ui.wait(`!!document.querySelector('[title="模型配置"]')`);
 return { win, ...ui };
}
app.whenReady().then(async () => {
 try {
  await session.defaultSession.setProxy({ mode: 'direct' });
  const config = require('../src/main/modelConfig');
  const novelData = require('../src/main/store/novelData');
  const novels = require('../src/main/store/novels');
  const appConfig = require('../src/main/store/appConfig');
  await require('../src/main/index').initBackend();
  service = require('../src/main/codex-runtime').getCodexSessionService();
  if (phase === 'recover') {
    const receipt = JSON.parse(await fs.readFile(path.join(dataRoot, 'formal-receipt.json'), 'utf8'));
    const novel = await novels.getNovelById(receipt.novelId);
    assert.equal(await novelData.readChapter(novel.dir, 'chapter-001.md'), '门前亮着两盏灯。\n');
    assert.equal(hash(await fs.readFile(path.join(novel.dir, 'chapters/chapter-001.md'))), receipt.rawHash);
    const route = await config.activeRoute();
    assert.equal(route.credentialRevision, 3);
    assert.equal(route.model.verification.credentialRevision, 3);
    for (const saved of receipt.runs) { const snapshot = await service.getRunState({ runId: saved.runId }); assert.equal(snapshot.status, 'completed'); assert.equal(snapshot.savedResources.length, 1); }
    const ui = await makeWindow('desktop');
    await ui.wait(`document.querySelector('[data-testid="writing-authorization-toggle"]')?.innerText.includes('逐次确认')`);
    await ui.js(`{const buttons=[...document.querySelectorAll('button')];const chapter=buttons.find(b=>b.textContent.includes('第一章'));if(chapter)chapter.click();}`);
    await ui.wait(`document.body.innerText.includes('门前亮着两盏灯。') || document.querySelector('[data-testid="chapter-editor-compat-textarea"]')?.value.includes('门前亮着两盏灯。')`);
    await ui.shot('novel-restarted-readback');
    assert.equal(await ui.js(`!!document.querySelector('[data-testid="codex-confirmation-card"]')`), false);
    await fs.writeFile(path.join(output, 'novel-restart-results.json'), JSON.stringify({ formalHashPreserved: true, completedRunsPreserved: receipt.runs.length, credentialRevision: 3, obsoleteApprovalAbsent: true }, null, 2));
    assert.deepEqual(evidence.rendererErrors, []);
    console.log('CREDENTIAL_NOVEL_RECOVERED');
  } else {
    const novel = await novels.createNovel({ title: '凭据轮换正式保存验收', dir: path.join(dataRoot, 'novel') });
    await novelData.writeChapterWithMeta(novel.dir, 'chapter-001.md', '门前有一盏灯。', { title: '第一章' }, { baseContent: '' });
    await appConfig.save({ lastNovelId: novel.id, lastNovelDir: novel.dir });
    await config.saveCredential({ id: 'fixture', name: '隔离小说轮换凭据', apiKey: 'FAKE-NOVEL-INITIAL' });
    await config.saveConnection({ id: 'fixture', name: '隔离小说轮换连接', credentialId: 'fixture', templateId: 'deepseek', baseUrl: process.env.MANA_CREDENTIAL_FIXTURE_ORIGIN, discovery: { status: 'ok' }, models: [{ id: 'deepseek-v4-flash', name: '隔离模型' }] });
    for (const mode of ['responses', 'tools']) await service.verifyModel({ connectionId: 'fixture', modelId: 'deepseek-v4-flash', mode });
    await config.setActive({ connectionId: 'fixture', modelId: 'deepseek-v4-flash' });
    remote = require('../src/main/lan/remoteServer');
    const lan = await remote.start({ host: '127.0.0.1', port: 0 });
    const runs = [];
    for (const surface of ['desktop', 'lan']) {
      const ui = await makeWindow(surface, lan);
      await ui.wait(`document.querySelector('[data-testid="writing-authorization-toggle"]')?.innerText.includes('逐次确认')`);
      await pause(300);
      console.log('NOVEL_UI',surface,'open model settings');
      await ui.js(`document.querySelector('[title="模型配置"]').click()`);
      await ui.wait(`!!document.querySelector('[data-testid="responses-config-v8"]')`);
      await ui.js(`[...document.querySelectorAll('summary')].find(s=>s.textContent.includes('高级：API')).click()`);
      console.log('NOVEL_UI',surface,'rotate');
      await ui.click('改名 / 轮换'); await ui.set('新 API Key', 'FAKE-NOVEL-'+surface); await pause(80); await ui.click('保存凭据');
      await ui.wait(`document.body.innerText.includes('凭据已保存，关联模型需重新验证。')`);
      await assert.rejects(config.activeRoute(), { code: 'responses_provider_required' });
      await ui.js(`[...document.querySelectorAll('summary')].find(s=>s.textContent.includes('1 个模型')).click();document.querySelector('[data-testid="select-model-deepseek-v4-flash"]').click()`);
      await ui.wait(`!!document.querySelector('[data-testid="setup-editor"] [data-testid="model-list"]')`);
      await ui.click('验证并使用');
      await ui.wait(`document.querySelector('[data-testid="setup-progress"]')?.innerText.includes('已完成')`);
      const route = await config.activeRoute();
      assert.equal(route.credentialRevision, surface === 'desktop' ? 2 : 3);
      assert.equal(route.model.verification.tools, 'ok');
      await ui.js(`document.querySelector('[aria-label="关闭配置"]').click()`);
      await ui.wait(`document.querySelector('[data-testid="writing-authorization-toggle"]')?.innerText.includes('逐次确认')`);
      const before = surface === 'desktop' ? '门前有一盏灯。' : '门前亮起一盏灯。';
      const after = surface === 'desktop' ? '门前亮起一盏灯。' : '门前亮着两盏灯。';
      const request = `修改 chapter:chapter-001.md，将“${before}”精确改成“${after}”。`;
      const rawBefore = await fs.readFile(path.join(novel.dir, 'chapters/chapter-001.md'));
      console.log('NOVEL_UI',surface,'send chapter edit');
      await ui.chat(request);
      await ui.wait(`!!document.querySelector('[data-testid="codex-confirmation-card"]')`);
      assert.deepEqual(await fs.readFile(path.join(novel.dir, 'chapters/chapter-001.md')), rawBefore, 'patch must remain uncommitted before actual approval');
      const card = await ui.js(`document.querySelector('[data-testid="codex-confirmation-card"]').innerText`);
      assert.ok(card.includes(after));
      await ui.shot(`${surface}-novel-approval`);
      console.log('NOVEL_UI',surface,'approve actual patch');
      await ui.js(`[...document.querySelectorAll('[data-testid="codex-confirmation-card"] button')].find(b=>b.innerText.includes('确认写入')).click()`);
      await ui.wait(`document.body.innerText.includes('已保存并读回 1 项资源。') && document.querySelector('[data-testid="codex-chat-panel"]')?.dataset.runState === 'completed' && !document.querySelector('[data-testid="codex-confirmation-card"]')`);
      assert.equal(await novelData.readChapter(novel.dir, 'chapter-001.md'), after+'\n');
      const run = [...service.runRecords.values()].findLast(r => r.requestText === request);
      assert.ok(run);
      const state = await service.getRunState({ runId: run.runId });
      assert.equal(state.savedResources.length, 1);
      assert.equal(state.taskResult.goalStatus, 'completed', 'saved result must satisfy the requested exact edit');
      assert.equal(state.savedResources[0].resourceRef, 'chapter:chapter-001.md');
      runs.push({ surface, runId: run.runId, credentialRevision: route.credentialRevision, resourceRef: state.savedResources[0].resourceRef, rawHash: hash(await fs.readFile(path.join(novel.dir, 'chapters/chapter-001.md'))) });
      await ui.shot(`${surface}-novel-saved`);
      evidence.checks.push(`${surface}: rotate via UI; native text/tools reverify; activate; natural chapter edit; native approval shown; disk unchanged before approval; click approve; formal save receipt; production readback`);
      ui.win.destroy();
    }
    assert.deepEqual(evidence.rendererErrors, []);
    await fs.writeFile(path.join(dataRoot, 'formal-receipt.json'), JSON.stringify({ novelId: novel.id, runs, rawHash: hash(await fs.readFile(path.join(novel.dir, 'chapters/chapter-001.md'))) }));
    await fs.writeFile(path.join(output, 'novel-ui-results.json'), JSON.stringify({ ...evidence, runs }, null, 2));
    await fs.writeFile(path.join(dataRoot, 'runtime-owned-pid.json'), JSON.stringify({ pid: service.processManager?.child?.pid || null }));
    console.log('CREDENTIAL_NOVEL_CRASH_READY');
    setInterval(() => {}, 1000);
    await new Promise(() => {});
  }
 } catch (e) { console.error(e); const w=windows.findLast(w=>!w.isDestroyed());if(w) { console.error('RENDERER_ERRORS',JSON.stringify(evidence.rendererErrors));await controls(w).shot('novel-failure').catch(()=>{}); } process.exitCode = 1; }
 finally { for (const w of windows) if (!w.isDestroyed()) w.destroy(); await service?.dispose(); await remote?.stop(); app.exit(process.exitCode || 0); }
});
