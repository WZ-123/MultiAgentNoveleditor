'use strict';
// Isolated production renderer, desktop IPC, authenticated LAN and native runtime.
const { app, BrowserWindow, session } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const output = path.join(root, 'artifacts/chat-chain-audit/credential-rotation-2026-10-20');
process.env.MANA_AUTOMATED_TEST = '1';
app.commandLine.appendSwitch('mute-audio');
app.commandLine.appendSwitch('host-resolver-rules', 'MAP mana-rotation-test.invalid 127.0.0.1');
let remote, fake, data, service;
app.on('window-all-closed', () => {});
const windows = [];
const evidence = { checks: [], rendererErrors: [] };
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
app.whenReady().then(async () => {
 try {
  data = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-rotation-ui-'));
  process.env.MANA_USER_DATA_ROOT = data;
  await session.defaultSession.setProxy({ mode: 'direct' });
  await require('../src/main/index').initBackend();
  const config = require('../src/main/modelConfig');
  service = require('../src/main/codex-runtime').getCodexSessionService();
  const { createFakeResponsesServer, requestInputText } = require('./fixtures/fake-responses-server');
  fake = await createFakeResponsesServer({ models: [{ id: 'rotation-model' }], respond: body => {
    if (body.input?.some(item => item.type === 'function_call_output')) return { text: 'MANA_TOOLS_OK' };
    return requestInputText(body.input).includes('connection_probe') ? { namespace: 'mcp__novel_tools', toolName: 'connection_probe', arguments: {} } : { text: 'MANA_ROTATION_CHAT_OK' };
  } });
  await config.saveCredential({ id: 'fixture', name: '隔离轮换凭据', apiKey: 'FAKE-INITIAL' });
  await config.saveConnection({ id: 'fixture', name: '隔离轮换连接', credentialId: 'fixture', baseUrl: fake.origin, discovery: { status: 'ok' }, models: [{ id: 'rotation-model' }] });
  for (const mode of ['responses', 'tools']) await service.verifyModel({ connectionId: 'fixture', modelId: 'rotation-model', mode });
  await config.setActive({ connectionId: 'fixture', modelId: 'rotation-model' });
  remote = require('../src/main/lan/remoteServer');
  const novel = await require('../src/main/store/novels').createNovel({ title: '隔离凭据工具验收', dir: path.join(data, 'fixture-novel') });
  const lan = await remote.start({ host: '127.0.0.1', port: 0 });
  assert.equal((await fetch(`http://127.0.0.1:${lan.port}/api/lan/status`)).status, 401);
  for (const surface of ['desktop', 'lan']) {
   const win = new BrowserWindow({ width: 1280, height: 900, webPreferences: { preload: surface === 'desktop' ? path.join(root, 'preload.js') : undefined, contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } });
   windows.push(win); win.webContents.setAudioMuted(true);
   win.webContents.on('console-message', e => { if (e.level === 'error') evidence.rendererErrors.push({ surface, message: e.message }); });
   const js = async source => { try { return await win.webContents.executeJavaScript(source, true); } catch(error) { console.error('UI_SCRIPT',source); console.error('UI_ERRORS',JSON.stringify(evidence.rendererErrors)); throw error; } };
   const wait = async source => { const until = Date.now() + 60000; while (Date.now() < until) { if (await js(source)) return; await pause(80); } throw new Error('Timeout '+source+'\n'+await js('document.body.innerText.slice(-1800)')); };
   if (surface === 'desktop') await win.loadFile(path.join(root, 'dist/index.html'));
   else { await win.loadURL(`http://mana-rotation-test.invalid:${lan.port}`); await js(`document.querySelector('#code').value=${JSON.stringify(lan.accessCode)};document.querySelector('form').requestSubmit()`); }
   await wait(`!!document.querySelector('[title="模型配置"]')`);
   await js(`document.querySelector('[title="模型配置"]').click()`);
   await wait(`!!document.querySelector('[data-testid="responses-config-v8"]')`);
   await js(`window.qa={click(text){const el=[...document.querySelectorAll('button')].find(b=>b.offsetParent!==null&&b.textContent.trim()===text);if(!el||el.disabled)throw Error('button '+text);el.click()},set(label,value){const el=document.querySelector('[aria-label="'+label+'"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,value);el.dispatchEvent(new Event('input',{bubbles:true}))}};[...document.querySelectorAll('summary')].find(s=>s.textContent.includes('高级：API')).click();qa.click('改名 / 轮换')`);
   // Freeze the form revision; another host edit must be rejected without losing input.
   const other = new BrowserWindow({ width: 1100, height: 850, webPreferences: { preload: path.join(root, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } });
   windows.push(other); other.webContents.setAudioMuted(true);
   await other.loadFile(path.join(root, 'dist/index.html'));
   const otherJs = source => other.webContents.executeJavaScript(source, true);
   const otherUntil = Date.now() + 30000;
   while (!await otherJs(`!!document.querySelector('[title="模型配置"]')`)) { if (Date.now() > otherUntil) throw Error('second window failed to load'); await pause(80); }
   await otherJs(`document.querySelector('[title="模型配置"]').click()`);
   while (!await otherJs(`!!document.querySelector('[data-testid="responses-config-v8"]')`)) { if (Date.now() > otherUntil) throw Error('second settings failed to load'); await pause(80); }
   await otherJs(`[...document.querySelectorAll('summary')].find(s=>s.textContent.includes('高级：API')).click();[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='改名 / 轮换').click()`);
   await pause(100);
   await otherJs(`{const el=document.querySelector('[aria-label="凭据名称"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,'并发改名保留');el.dispatchEvent(new Event('input',{bubbles:true}));}`);
   await pause(100);
   await otherJs(`[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='保存凭据').click()`);
   while (!await otherJs(`document.body.innerText.includes('凭据名称已保存。')`)) { if (Date.now() > otherUntil) throw Error('second settings save failed'); await pause(80); }
   other.destroy();

   await js(`qa.set('新 API Key','FAKE-REJECTED');`); await pause(100); await js(`qa.click('保存凭据')`);
   await wait(`document.querySelector('[role="alert"]')?.innerText.includes('配置已更新')`);
   await fs.writeFile(path.join(output, `${surface}-stale.png`), (await win.capturePage()).toPNG());
   assert.equal((await config.credentialSecret('fixture')).value, surface === 'desktop' ? 'FAKE-INITIAL' : 'FAKE-desktop');
   assert.equal(await js(`document.querySelector('[aria-label="新 API Key"]').value`), 'FAKE-REJECTED');
   // Reopen the form after a renderer refresh, then save through the same button.
   await win.webContents.reload();
   await wait(`!!document.querySelector('[title="模型配置"]')`); await js(`document.querySelector('[title="模型配置"]').click()`);
   await wait(`!!document.querySelector('[data-testid="responses-config-v8"]')`);
   await js(`window.qa={click(text){const el=[...document.querySelectorAll('button')].find(b=>b.offsetParent!==null&&b.textContent.trim()===text);if(!el||el.disabled)throw Error('button '+text);el.click()},set(label,value){const el=document.querySelector('[aria-label="'+label+'"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,value);el.dispatchEvent(new Event('input',{bubbles:true}))}};[...document.querySelectorAll('summary')].find(s=>s.textContent.includes('高级：API')).click();qa.click('改名 / 轮换')`);
   await js(`qa.set('新 API Key',${JSON.stringify('FAKE-'+surface)})`); await pause(100); await js(`qa.click('保存凭据')`);
   await wait(`document.body.innerText.includes('凭据已保存，关联模型需重新验证。')`);
   assert.equal((await config.credentialSecret('fixture')).value, 'FAKE-'+surface);
   assert.equal((await config.load()).credentials[0].name, '并发改名保留');
   await assert.rejects(service.runOneShot({ text: 'should not reach transport' }), { code: 'responses_provider_required' });
   const blockedThread = await require('../src/main/store/chatHistory').createThread({ title: 'Blocked rotation fixture' });
   await assert.rejects(service.startTurn({ text: 'blocked chat', conversationId: blockedThread.id, persistence: 'chat' }), { code: 'responses_provider_required' });
   await fs.writeFile(path.join(output, `${surface}-rotated.png`), (await win.capturePage()).toPNG());
   await js(`[...document.querySelectorAll('summary')].find(s=>s.textContent.includes('1 个模型')).click();document.querySelector('[data-testid="select-model-rotation-model"]').click()`);
   await wait(`!!document.querySelector('[data-testid="setup-editor"] [data-testid="model-list"]')`);
   await js(`qa.click('验证并使用')`);
   await wait(`document.querySelector('[data-testid="setup-progress"]')?.innerText.includes('已完成')`);
   const route = await config.activeRoute();
   assert.equal(route.model.verification.tools, 'ok');
   assert.equal(route.model.verification.credentialRevision, route.credentialRevision);
   const chat = await service.runOneShot({ text: 'Reply with MANA_ROTATION_CHAT_OK' });
   assert.ok(chat.text.trim());
   const tools = await service.runOneShot({ novelId: novel.id, text: 'Call connection_probe exactly once, then reply.' });
   assert.ok(tools.items.some(item => item.type === 'mcpToolCall' && item.tool === 'connection_probe' && item.status === 'completed'));
   await fs.writeFile(path.join(output, `${surface}-reverified.png`), (await win.capturePage()).toPNG());
   await js(`{const button=[...document.querySelectorAll('button')].find(b=>b.title==='AI 聊天');if(!button.classList.contains('text-white'))button.click();}`);
   await wait(`document.querySelector('[data-testid="codex-input"]').getBoundingClientRect().left < innerWidth - 50`);
   await wait(`document.querySelector('[data-testid="codex-input"]') && !document.querySelector('[data-testid="codex-input"]').disabled`);
   await js(`{const el=document.querySelector('[data-testid="codex-input"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,'Reply with MANA_ROTATION_CHAT_OK');el.dispatchEvent(new Event('input',{bubbles:true}));}`);
   await wait(`document.querySelector('[aria-label="发送"]') && !document.querySelector('[aria-label="发送"]').disabled`);
   const beforeMessages = await js(`document.querySelectorAll('[data-testid="codex-message-assistant"]').length`);
   await js(`document.querySelector('[aria-label="发送"]').click()`);
   await wait(`document.querySelectorAll('[data-testid="codex-message-assistant"]').length > ${beforeMessages} && [...document.querySelectorAll('[data-testid="codex-message-assistant"]')].at(-1)?.innerText.includes('MANA_ROTATION_CHAT_OK') && !document.querySelector('[aria-label="停止"]') && document.querySelector('[data-testid="codex-input"]').value === ''`);
   await pause(250);
   await fs.writeFile(path.join(output, `${surface}-chat.png`), (await win.capturePage()).toPNG());
   evidence.checks.push(`${surface}: second desktop window renames via UI; stale form retains input and old key; rotate; saved feedback; chat/one-shot blocked; UI native text/tool revalidation; activate; native one-shot text and project MCP tool; UI send and completed reply`);
   win.destroy();
  }
  assert.deepEqual(evidence.rendererErrors, []);
  evidence.muted = true;
  await fs.writeFile(path.join(output, 'ui-results.json'), JSON.stringify(evidence, null, 2));
  console.log('credential-rotation-ui: ok', evidence.checks);
 } catch (error) { console.error(error); process.exitCode = 1; }
 finally { for (const win of windows) if (!win.isDestroyed()) win.destroy(); await service?.dispose(); await remote?.stop(); await fake?.close(); if (data) await fs.rm(data, { recursive: true, force: true }); app.exit(process.exitCode || 0); }
});
