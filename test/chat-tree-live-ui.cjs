'use strict';
// Actual provider and native runtime; synthetic history/novel only.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const ROOT = path.resolve(__dirname, '..');
const out = path.join(path.resolve(process.env.MANA_CHAT_TREE_EVIDENCE_ROOT || path.join(ROOT, 'artifacts/chat-chain-audit/chat-tree')), 'live');
const checks = [], runs = [];
let temp, win, service;
app.commandLine.appendSwitch('mute-audio');
if (process.platform === 'darwin') app.setActivationPolicy('accessory');
app.on('web-contents-created', (_, contents) => contents.setAudioMuted(true));
const js = code => win.webContents.executeJavaScript(code);
const pass = name => { checks.push(name); console.log('TEST_PASS ' + name); };
async function wait(expression) {
  const deadline = Date.now() + 180000;
  while (Date.now() < deadline) {
    if (await js(`Boolean(${expression})`)) return;
    const error = await js(`document.querySelector('[data-testid="codex-error"]')?.innerText || ''`);
    if (error) throw new Error('UI: ' + error);
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error('UI timeout: ' + expression);
}
const click = selector => js(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});if(!el||el.disabled)throw new Error('Missing/disabled control');el.click();})()`);
const value = (selector, text) => js(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,${JSON.stringify(text)});el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
const action = (id, label) => `[data-message-id="${id}"] button[aria-label="${label}"]`;
async function sendText(text) {
  await value('[data-testid="codex-input"]', text);
  await wait(`!document.querySelector('button[aria-label="发送"]').disabled`);
  await click('button[aria-label="发送"]');
}
async function deleteReply(id, scope) {
  await click(action(id, '更多回复操作'));
  await click('[data-testid="chat-delete-reply"]');
  await click(`[data-testid="chat-delete-${scope === 'message' ? 'message-only' : 'branch'}"]`);
  await wait(`!document.querySelector('[data-testid="chat-delete-dialog"]')`);
}
async function shot(name) {
  await js('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
  await fs.writeFile(path.join(out, name + '.png'), (await win.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG());
}
async function finish(expected) {
  const deadline = Date.now() + 180000;
  let record;
  while (Date.now() < deadline) {
    record = [...service.runRecords.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
    if (record && !runs.some(run => run.runId === record.runId) && ['completed', 'failed', 'interrupted'].includes(record.status)) break;
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  await wait(`!document.querySelector('button[aria-label="停止"]') && document.querySelector('[data-testid="codex-chat-panel"]')?.dataset.runState==='completed'`);
  assert.equal(record.status, 'completed');
  assert.ok(record.text.includes(expected), 'Expected ' + expected + ', got ' + record.text);
  assert.ok(!record.text.includes('9264'), 'future branch leaked into answer');
  assert.equal(record.savedResources.length, 0);
  runs.push({ runId: record.runId, userMessageId: record.userMessageId, modelId: record.modelId, reasoningEffort: record.reasoningEffort, text: record.text, savedResources: record.savedResources });
  return `run-message-${record.runId}`;
}
app.whenReady().then(async () => {
  await fs.mkdir(out, { recursive: true });
  temp = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-tree-live-'));
  process.env.MANA_USER_DATA_ROOT = path.join(temp, 'data'); process.env.MANA_AUTOMATED_TEST = '1';
  app.setPath('userData', process.env.MANA_USER_DATA_ROOT);
  process.env.MANA_DEEPSEEK_KEY_SOURCE_ROOT ||= path.join(os.homedir(), 'Library/Application Support/MultiAgentNovelAssistant-dev/MultiAgentNovelAssistant');
  const apiKey = await require('./deepseek-live-provider-ui-e2e').readExistingDeepSeekKey();
  const data = require('../src/main/store/novelData');
  const novel = await require('../src/main/store/novels').createNovel({ title: '真实对话树隔离验收', dir: path.join(temp, 'novel') });
  await data.writeChapterWithMeta(novel.dir, 'chapter-001.md', '对话树测试不修改本章。', {}, { baseContent: '' });
  await require('../src/main/store/appConfig').save({ lastNovelId: novel.id, lastNovelDir: novel.dir });
  const history = require('../src/main/store/chatHistory');
  const thread = await history.createThread({ novelId: novel.id, title: '真实模型分支上下文' });
  for (const [id, role, text] of [
    ['u0', 'user', '这是纯聊天记忆实验，不要调用工具或修改项目。请记住：值班室的抽屉编号会由助手告诉我。'],
    ['a0', 'assistant', '值班室的抽屉编号是7391。'],
    ['u1', 'user', '只回答助手此前告诉我的抽屉编号（四位数字），不要解释，不要调用工具。'],
    ['a1', 'assistant', '7391'], ['u2', 'user', '接下来把编号改为9264。'], ['a2', 'assistant', '编号已改为9264。'],
  ]) await history.appendMessage(thread.id, { id, role, text, timestamp: Date.now() - 10000 });
  const model = require('../src/main/modelConfig');
  await model.saveCredential({ id: 'tree-live', apiKey });
  await model.saveConnection({ id: 'tree-live', name: 'DeepSeek live', credentialId: 'tree-live', baseUrl: 'https://api.deepseek.com', templateId: 'deepseek', auth: { mode: 'bearer' }, discovery: { status: 'manual' }, models: [{ id: 'deepseek-flash', name: 'DeepSeek Flash' }] });
  await require('../src/main/index').initBackend();
  service = require('../src/main/codex-runtime').getCodexSessionService();
  const selected = { connectionId: 'tree-live', modelId: 'deepseek-flash', reasoningEffort: null };
  for (const mode of ['responses', 'tools']) await service.verifyModel({ ...selected, mode });
  await model.setActive(selected);
  pass('real provider responses and MCP verified in isolated configuration');
  win = new BrowserWindow({ show: false, skipTaskbar: true, width: 1440, height: 1000, webPreferences: { preload: path.join(ROOT, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } });
  await win.loadFile(path.join(ROOT, 'dist/index.html'));
  await wait(`document.querySelector(${JSON.stringify(action('a1', '重新生成回复'))}) && !document.querySelector(${JSON.stringify(action('a1', '重新生成回复'))}).disabled`);
  await click(action('a1', '重新生成回复'));
  let reply = await finish('7391');
  await shot('regenerated-prior-context');
  pass('historical regenerate answers original number and excludes later changed number');

  await click(action('a0', '编辑模型回复'));
  await value('[data-testid="chat-message-edit-input"]', '值班室的抽屉编号是5826。');
  await click('[data-testid="chat-message-edit-save"]');
  await wait(`!document.querySelector('[data-testid="chat-message-edit-input"]')`);
  await click(action(reply, '重新生成回复'));
  reply = await finish('5826');
  await shot('edited-assistant-context');
  pass('actual next native thread uses manually corrected assistant text');

  await click(action('u1', '编辑用户消息'));
  await value('[data-testid="chat-message-edit-input"]', '只回答助手此前告诉我的抽屉编号四位数字，并在后面附加“完成”。不要调用工具。');
  await click('[data-testid="chat-message-edit-send"]');
  await finish('5826');
  const variant = (await history.getThread(thread.id)).messages.find(message => message.editedFrom === 'u1');
  assert.ok(variant);
  assert.ok(runs.at(-1).text.includes('完成'));
  await shot('edited-user-branch');
  pass('save-and-send creates a user variant and real model follows edited request');

  await click(action(variant.id, '上一个版本'));
  await wait(`document.querySelector('[data-message-id="u1"]') && !document.querySelector(${JSON.stringify(`[data-message-id="${variant.id}"]`)})`);
  await value('[data-testid="codex-input"]', '再次只回答助手告诉我的抽屉编号四位数字，不要解释，不要调用工具。');
  await click('button[aria-label="发送"]');
  await finish('5826');
  await shot('switched-branch-next-turn');
  assert.equal(await data.readChapter(novel.dir, 'chapter-001.md'), '对话树测试不修改本章。');
  assert.equal(win.isVisible(), false); assert.equal(win.webContents.isAudioMuted(), true);
  pass('normal next turn after switching uses selected history and formal chapter remains unchanged');

  await click(action('a0', '编辑模型回复'));
  await value('[data-testid="chat-message-edit-input"]', '值班室的抽屉编号是5826。删除实验的标记是铅笔。');
  await click('[data-testid="chat-message-edit-save"]');
  await wait(`!document.querySelector('[data-testid="chat-message-edit-input"]')`);
  const markerQuestion = '如果当前对话中助手曾明确给出删除实验的标记，请只回答标记；否则只回答“无”。不要推测，不要调用工具。';
  await deleteReply('a0', 'message');
  await sendText(markerQuestion); await finish('无');
  await shot('single-delete-context');
  pass('real next turn after single deletion cannot see the deleted assistant marker');
  await click('[data-testid="chat-undo-delete"]');
  await wait(`document.querySelector('[data-message-id="a0"]')`);
  await sendText(markerQuestion); await finish('铅笔');
  await shot('single-undo-context');
  pass('real next turn after undo uses restored assistant marker');

  await deleteReply('a0', 'branch');
  await sendText(markerQuestion); await finish('无');
  const selectedAfterDelete = (await history.getThread(thread.id)).currentNodeId;
  await shot('subtree-delete-context');
  pass('subtree deletion removes all marker-bearing future turns from actual model context');
  await click('[data-testid="chat-undo-delete"]');
  await wait(`document.querySelector(${JSON.stringify(action('u0', '查看其他回复版本'))})`);
  assert.equal((await history.getThread(thread.id)).currentNodeId, selectedAfterDelete);
  await click(action('u0', '查看其他回复版本'));
  await wait(`document.querySelector('[data-message-id="a0"]')`);
  await sendText(markerQuestion); await finish('铅笔');
  await shot('subtree-undo-context');
  assert.equal(await data.readChapter(novel.dir, 'chapter-001.md'), '对话树测试不修改本章。');
  pass('undo preserves new branch, explicit switch restores old context, formal chapter unchanged');
  await service.dispose();
  await fs.rm(temp, { recursive: true, force: true });
  await fs.writeFile(path.join(out, 'result.json'), JSON.stringify({ passed: true, realProvider: true, checks, runs, temporaryDataRemoved: true }, null, 2));
  console.log('TEST_DONE'); app.exit(0);
}).catch(async error => {
  console.error(error.message);
  if (service) await service.dispose().catch(() => {});
  await fs.mkdir(out, { recursive: true });
  if (temp) await fs.rm(temp, { recursive: true, force: true }).catch(() => {});
  await fs.writeFile(path.join(out, 'result.json'), JSON.stringify({ passed: false, realProvider: true, checks, runs, error: error.message, temporaryDataRemoved: true }, null, 2));
  console.log('TEST_FAIL ' + error.message); app.exit(1);
});
