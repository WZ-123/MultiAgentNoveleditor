'use strict';
const { chatTreeRoute } = require('./fixtures/chat-tree-route.cjs');
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const ROOT = path.resolve(__dirname, '..');
const shared = process.env.MANA_TREE_RESTART_ROOT;
const phase = process.env.MANA_TREE_RESTART_PHASE;
const out = path.join(path.resolve(process.env.MANA_CHAT_TREE_EVIDENCE_ROOT), 'restart');
const checks = [], requests = [];
let win, service, serial = 0;
app.commandLine.appendSwitch('mute-audio');
if (process.platform === 'darwin') app.setActivationPolicy('accessory');
app.on('web-contents-created', (_, contents) => contents.setAudioMuted(true));
const js = code => win.webContents.executeJavaScript(code);
const pass = name => { checks.push(name); console.log('TEST_PASS ' + name); };
async function wait(code) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (await js(`Boolean(${code})`)) return;
    await new Promise(resolve => setTimeout(resolve, 80));
  }
  throw new Error('UI timeout: ' + code + '\n' + await js('document.body.innerText.slice(-2000)'));
}
const click = selector => js(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});if(!el||el.disabled)throw new Error('Missing/disabled control');el.click();})()`);
const action = (id, label) => `[data-message-id="${id}"] button[aria-label="${label}"]`;
async function shot(name) {
  await js('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
  await fs.writeFile(path.join(out, name + '.png'), (await win.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG());
}
async function deleteReply(id, scope) {
  await click(action(id, '更多回复操作')); await click('[data-testid="chat-delete-reply"]');
  await click(`[data-testid="chat-delete-${scope === 'message' ? 'message-only' : 'branch'}"]`);
  await wait(`!document.querySelector('[data-testid="chat-delete-dialog"]')`);
}
async function activeRun() {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const run = [...service.activeRuns.values()].find(item => item.turnId);
    if (run) return run;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  const error = await js(`document.querySelector('[data-testid="codex-error"]')?.innerText`);
  throw new Error(error ? 'No active turn: ' + error : 'No active turn');
}
async function delta(run, text) {
  await service._onNotification({ method: 'item/agentMessage/delta', params: { threadId: run.threadId, turnId: run.turnId, delta: text } });
}
async function complete(text) {
  const run = await activeRun(); await delta(run, text);
  await service._onNotification({ method: 'turn/completed', params: { threadId: run.threadId, turn: { id: run.turnId, status: 'completed' } } });
  await wait(`!document.querySelector('button[aria-label="停止"]') && document.body.innerText.includes(${JSON.stringify(text)})`);
  return run;
}
app.whenReady().then(async () => {
  await fs.mkdir(out, { recursive: true });
  process.env.MANA_USER_DATA_ROOT = path.join(shared, 'data'); process.env.MANA_AUTOMATED_TEST = '1';
  app.setPath('userData', process.env.MANA_USER_DATA_ROOT);
  const history = require('../src/main/store/chatHistory');
  const data = require('../src/main/store/novelData');
  let state;
  if (phase === 'save') {
    const novel = await require('../src/main/store/novels').createNovel({ title: '对话树双进程恢复验收', dir: path.join(shared, 'novel') });
    await data.writeChapterWithMeta(novel.dir, 'chapter-001.md', '正式章节不可被聊天删除回滚。', {}, { baseContent: '' });
    await require('../src/main/store/appConfig').save({ lastNovelId: novel.id, lastNovelDir: novel.dir });
    const thread = await history.createThread({ novelId: novel.id, title: '删除后中断与重启' });
    for (const [id, role, text] of [['u0', 'user', '共同前文'], ['a0', 'assistant', '共同回答'], ['u1', 'user', '原用户消息'], ['a1', 'assistant', '仅删目标'], ['u2', 'user', '后续消息'], ['a2', 'assistant', '分支删除目标']]) await history.appendMessage(thread.id, { id, role, text });
    state = { novel, threadId: thread.id };
  } else state = JSON.parse(await fs.readFile(path.join(shared, 'state.json'), 'utf8'));
  await require('../src/main/index').initBackend();
  service = require('../src/main/codex-runtime').getCodexSessionService();
  service.status = async () => ({ ready: true, connectionName: '隔离恢复', modelId: '协议替身', toolStatus: 'failed' });
  require('../src/main/modelConfig').activeRoute = async () => chatTreeRoute('restart');
  service._ensureProcess = async () => ({ request: async (method, params) => { requests.push({ method, params }); return {}; } });
  service._startThread = async () => `${phase}-native-${++serial}`;
  service._resumeThread = async () => {};
  service._startNativeTurn = async params => { requests.push({ method: 'turn/start', params }); return { turn: { id: `${phase}-turn-${++serial}` } }; };
  win = new BrowserWindow({ show: false, skipTaskbar: true, width: 1440, height: 1000, webPreferences: { preload: path.join(ROOT, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false } });
  await win.loadFile(path.join(ROOT, 'dist/index.html'));
  if (phase === 'save') {
    await wait(`document.querySelector('[data-message-id="a2"]')`);
    await deleteReply('a1', 'message'); await deleteReply('a2', 'branch');
    assert.equal(history.getThreadView(await history.getThread(state.threadId)).undoDeletes.length, 2);
    pass('both deletion scopes persisted from real UI before process shutdown');
    await click(action('u2', '从此生成回复'));
    const active = await activeRun(); await delta(active, '重启前的部分回复');
    // Wait for the normal periodic checkpoint, rather than manually persisting.
    const deadline = Date.now() + 10000;
    while (!(await require('../src/main/store/chatRuns').get(active.runId))?.text.includes('重启前的部分回复')) {
      if (Date.now() > deadline) throw new Error('Partial text checkpoint not durable');
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    state.runId = active.runId;
    await fs.writeFile(path.join(shared, 'state.json'), JSON.stringify(state));
    await shot('before-shutdown');
    pass('active run partial text reaches disk before abrupt application exit');
    await fs.writeFile(path.join(out, 'save.json'), JSON.stringify({ passed: true, pid: process.pid, checks }, null, 2));
    console.log('TEST_DONE');
    // Deliberately skip dispose/finalization: the next process must recover it.
    app.exit(0);
    return;
  }
  await js('sessionStorage.clear()');
  await new Promise(resolve => { win.webContents.once('did-finish-load', resolve); win.reload(); });
  await wait(`document.querySelector('[data-testid="codex-chat-panel"]')?.dataset.runState === 'interrupted' && document.querySelector('[data-testid="codex-error"] button')`);
  let current = history.getThreadView(await history.getThread(state.threadId));
  assert.equal(current.undoDeletes.length, 2);
  assert.ok(current.branch.some(message => message.text === '重启前的部分回复'));
  assert.ok(!current.branch.some(message => ['a1', 'a2'].includes(message.id)));
  assert.equal(service.pendingConfirmations.size, 0);
  await shot('recovered-interrupted');
  pass('independent Electron process restores deleted paths, interrupted text and retry without sessionStorage');
  requests.length = 0;
  await wait(`!document.querySelector('[data-testid="codex-error"] button').disabled`);
  await click('[data-testid="codex-error"] button');
  const retried = await complete('重启后重试完成');
  const imported = JSON.stringify(requests.filter(item => item.method === 'thread/inject_items'));
  for (const text of ['仅删目标', '分支删除目标', '重启前的部分回复']) assert.ok(!imported.includes(text), 'retry imported hidden/old response: ' + text);
  assert.equal((await history.getThread(state.threadId)).messages.filter(message => message.id === 'u2').length, 1);
  await shot('recovered-retried');
  pass('durable retry reuses user identity and imports only selected nondeleted ancestors');
  await click('[data-testid="chat-undo-delete"]');
  await wait(`document.querySelector(${JSON.stringify(action(`run-message-${retried.runId}`, '上一个版本'))})`);
  assert.equal((await history.getThread(state.threadId)).currentNodeId, `run-message-${retried.runId}`);
  await wait(`document.querySelector('[data-testid="chat-undo-delete"]') && !document.querySelector('[data-testid="chat-undo-delete"]').disabled`);
  await click('[data-testid="chat-undo-delete"]');
  await wait(`document.querySelector('[data-message-id="a1"]')`);
  assert.equal((await history.getThread(state.threadId)).currentNodeId, `run-message-${retried.runId}`);
  await shot('recovered-undo');
  pass('both deletions undo after restart without replacing the newly generated branch');
  requests.length = 0;
  await js(`(()=>{const el=document.querySelector('[data-testid="codex-input"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,'撤销后继续检查');el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await wait(`!document.querySelector('button[aria-label="发送"]').disabled`);
  await click('button[aria-label="发送"]'); await complete('撤销后的上下文已核对');
  const afterUndo = JSON.stringify(requests.filter(item => item.method === 'thread/inject_items'));
  assert.ok(afterUndo.includes('仅删目标'));
  assert.ok(!afterUndo.includes('分支删除目标'), 'restored sibling must not leak into current branch');
  assert.ok(!afterUndo.includes('重启前的部分回复'));
  assert.equal(await data.readChapter(state.novel.dir, 'chapter-001.md'), '正式章节不可被聊天删除回滚。');
  pass('next turn after undo imports restored ancestor, excludes sibling and preserves formal chapter');
  await service.dispose();
  await fs.writeFile(path.join(out, 'restore.json'), JSON.stringify({ passed: true, pid: process.pid, checks }, null, 2));
  console.log('TEST_DONE'); app.exit(0);
}).catch(async error => {
  console.error(error);
  if (win && !win.isDestroyed()) await shot(phase + '-failure').catch(() => {});
  if (service) await service.dispose().catch(() => {});
  await fs.mkdir(out, { recursive: true });
  await fs.writeFile(path.join(out, phase + '.json'), JSON.stringify({ passed: false, pid: process.pid, checks, error: error.message,
    panelState: win && !win.isDestroyed() ? await js(`({...document.querySelector('[data-testid="codex-chat-panel"]')?.dataset})`).catch(() => null) : null }, null, 2));
  console.log('TEST_FAIL ' + error.message); app.exit(1);
});
