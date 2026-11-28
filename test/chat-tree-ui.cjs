'use strict';
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const ROOT = path.resolve(__dirname, '..');
const out = path.join(path.resolve(process.env.MANA_CHAT_TREE_EVIDENCE_ROOT || path.join(ROOT, 'artifacts/chat-chain-audit/chat-tree')), 'ui');
const checks = [], requests = [];
let temp, win, service, failNext = false, calls = 0;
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
  throw new Error('UI timeout: ' + code + '\n' + await js('document.body.innerText.slice(-3500)'));
}
async function click(selector) {
  const element = `document.querySelector(${JSON.stringify(selector)})`;
  await wait(`${element} && !${element}.disabled`);
  await js(`${element}.click()`);
}
async function value(selector, text) {
  await js(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,${JSON.stringify(text)});el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
}
async function shot(name) {
  await js('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
  await fs.writeFile(path.join(out, name + '.png'), (await win.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG());
}
const row = id => `[data-message-id="${id}"]`;
const action = (id, label) => `${row(id)} button[aria-label="${label}"]`;
async function settle(text) {
  await wait(`document.querySelector('button[aria-label="停止"]')`);
  const deadline = Date.now() + 10000;
  while (![...service.activeRuns.values()].some(run => run.turnId)) {
    if (Date.now() > deadline) throw new Error('No native turn');
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  const run = [...service.activeRuns.values()][0];
  await service._onNotification({ method: 'item/agentMessage/delta', params: { threadId: run.threadId, turnId: run.turnId, delta: text } });
  await service._onNotification({ method: 'turn/completed', params: { threadId: run.threadId, turn: { id: run.turnId, status: 'completed' } } });
  await wait(`!document.querySelector('button[aria-label="停止"]') && document.body.innerText.includes(${JSON.stringify(text)})`);
  return `run-message-${run.runId}`;
}
async function openDelete(id) {
  await click(action(id, '更多回复操作'));
  await click('[data-testid="chat-delete-reply"]');
  await wait(`document.querySelector('[data-testid="chat-delete-dialog"]')`);
}
app.whenReady().then(async () => {
  await fs.mkdir(out, { recursive: true });
  temp = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-tree-ui-'));
  process.env.MANA_USER_DATA_ROOT = path.join(temp, 'data'); process.env.MANA_AUTOMATED_TEST = '1';
  app.setPath('userData', process.env.MANA_USER_DATA_ROOT);
  const novel = await require('../src/main/store/novels').createNovel({ title: '对话树隔离验收', dir: path.join(temp, 'novel') });
  const data = require('../src/main/store/novelData');
  await data.writeChapterWithMeta(novel.dir, 'chapter-001.md', '正式章节保持不变。', {}, { baseContent: '' });
  await require('../src/main/store/appConfig').save({ lastNovelId: novel.id, lastNovelDir: novel.dir });
  const history = require('../src/main/store/chatHistory');
  const thread = await history.createThread({ novelId: novel.id, title: '对话树编辑验收' });
  for (const [id, role, text] of [['u0', 'user', '共同前文'], ['a0', 'assistant', '共同回答'], ['u1', 'user', '原用户要求甲'], ['a1', 'assistant', '原回复甲'], ['u2', 'user', '后续秘密乙'], ['a2', 'assistant', '旧链末尾乙']]) await history.appendMessage(thread.id, { id, role, text, timestamp: Date.now() - 10000,
    ...(id === 'a2' ? { runtimeTaskRunId: 'seed-run', execution: { version: 1, status: 'completed' } } : {}) });
  await require('../src/main/index').initBackend();
  service = require('../src/main/codex-runtime').getCodexSessionService();
  service.status = async () => ({ ready: true, connectionName: '本地测试', modelId: '本地协议替身', toolStatus: 'failed' });
  require('../src/main/modelConfig').activeRoute = async () => ({ fingerprint: 'tree-ui', connection: { kind: 'api', baseUrl: 'https://example.invalid' }, model: { id: 'fixture', verification: { tools: 'failed' } } });
  service._ensureProcess = async () => ({ request: async (method, params) => { requests.push({ method, params }); return {}; } });
  service._startThread = async () => 'native-' + calls;
  service._resumeThread = async () => {};
  service._startNativeTurn = async params => {
    if (failNext) { failNext = false; throw new Error('模拟供应商启动失败'); }
    requests.push({ method: 'turn/start', params });
    calls++; return { turn: { id: 'turn-' + calls } };
  };
  win = new BrowserWindow({ show: false, skipTaskbar: true, width: 1440, height: 1000, webPreferences: { preload: path.join(ROOT, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } });
  await win.loadFile(path.join(process.env.MANA_TEST_RENDERER_ROOT || path.join(ROOT, 'dist'), 'index.html'));
  await wait(`document.querySelector(${JSON.stringify(row('a2'))})`);
  assert.equal(win.isVisible(), false);
  assert.equal(win.webContents.isAudioMuted(), true);
  await shot('initial'); pass('production renderer loads hidden and muted with full original chain');

  // Deliver an old IPC response after a newer checkpoint at the SAME tree
  // revision. A structural revision check alone cannot prevent this regression.
  const originalGet = history.getThread;
  let releaseOld, markCaptured, held = false;
  const oldResponse = new Promise(resolve => { releaseOld = resolve; });
  const captured = new Promise(resolve => { markCaptured = resolve; });
  history.getThread = async threadId => {
    const result = await originalGet(threadId);
    if (threadId === thread.id && !held) { held = true; markCaptured(); await oldResponse; }
    return result;
  };
  win.webContents.send('chatHistory:changed', { type: 'runtime-checkpoint', threadId: thread.id, novelId: novel.id });
  await captured;
  history.getThread = originalGet;
  await history.saveRunMessage(thread.id, { id: 'a2', parentId: 'u2', role: 'assistant', text: '旧链末尾乙（检查点更新）', runtimeTaskRunId: 'seed-run', execution: { version: 2, status: 'completed' } });
  await wait(`document.querySelector('[data-message-id="a2"]')?.innerText.includes('检查点更新')`);
  releaseOld();
  await js('new Promise(r=>setTimeout(r,200))');
  assert.ok(await js(`document.querySelector('[data-message-id="a2"]').innerText.includes('检查点更新')`));
  pass('late IPC response cannot replace a newer checkpoint at the same tree revision');

  await value('[data-testid="codex-input"]', '输入框草稿保持');
  await click(action('u1', '编辑用户消息'));
  await value('[data-testid="chat-message-edit-input"]', '修订后的要求甲');
  await shot('user-edit');
  await click('[data-testid="chat-message-edit-save"]');
  await wait(`!document.querySelector('[data-testid="chat-message-edit-input"]') && document.body.innerText.includes('此回复基于编辑前')`);
  assert.equal(calls, 0);
  assert.equal((await history.getThread(thread.id)).messages.find(m => m.id === 'u1').text, '修订后的要求甲');
  assert.ok(await js(`document.querySelector(${JSON.stringify(row('a2'))})`));
  pass('user save edits in place without generating and marks old downstream replies');

  await click(action('u1', '编辑用户消息'));
  await value('[data-testid="chat-message-edit-input"]', '另一版要求丙');
  await click('[data-testid="chat-message-edit-send"]');
  await wait(`document.querySelector('button[aria-label="停止"]')`);
  assert.equal(await js(`document.querySelector(${JSON.stringify(action('u0', '从此生成回复'))}).disabled`), true);
  assert.ok(!JSON.stringify(requests.filter(r => r.method === 'thread/inject_items')).includes('后续秘密乙'));
  const newReply = await settle('新分支回答丙');
  let stored = await history.getThread(thread.id);
  const variant = stored.messages.find(m => m.role === 'user' && m.text === '另一版要求丙');
  assert.ok(variant); assert.equal(variant.parentId, 'a0');
  assert.equal(await js(`document.querySelector('[data-testid="codex-input"]').value`), '输入框草稿保持');
  await shot('user-variant'); pass('save-and-send branches, excludes old future, disables mutation during generation and keeps composer draft');

  await click(action(variant.id, '上一个版本'));
  await wait(`document.querySelector(${JSON.stringify(row('a2'))})`);
  assert.equal((await history.getThread(thread.id)).currentNodeId, 'a2');
  await click(action('u1', '下一个版本'));
  await wait(`document.querySelector(${JSON.stringify(row(newReply))})`);
  await win.reload();
  await wait(`document.querySelector(${JSON.stringify(row(newReply))})`);
  assert.equal(await js(`document.querySelector('[data-testid="codex-input"]').value`), '输入框草稿保持');
  pass('user version switching restores complete future and persists across reload');

  const previousCalls = calls;
  await click(action(variant.id, '编辑用户消息'));
  await click('[data-testid="chat-message-edit-send"]');
  const sameTextReply = await settle('相同用户消息的另一个回复');
  assert.equal(calls, previousCalls + 1);
  assert.equal((await history.getThread(thread.id)).messages.filter(m => m.role === 'user' && m.text === '另一版要求丙').length, 1);
  await click(action(sameTextReply, '上一个版本'));
  await wait(`document.querySelector(${JSON.stringify(row(newReply))})`);
  pass('unchanged save-and-send creates only an assistant version');

  await click(action(variant.id, '上一个版本'));
  await wait(`document.querySelector(${JSON.stringify(row('a1'))})`);
  requests.length = 0;
  await click(action('a1', '重新生成回复'));
  const regenerated = await settle('重新生成后的回答甲');
  const imported = requests.filter(r => r.method === 'thread/inject_items');
  assert.ok(!JSON.stringify(imported).includes('原回复甲'));
  assert.ok(!JSON.stringify(imported).includes('后续秘密乙'));
  await shot('reply-versions');
  await click(action(regenerated, '上一个版本'));
  await wait(`document.querySelector(${JSON.stringify(row('a2'))})`);
  pass('assistant regeneration imports only prior context and preserves original descendants');

  await openDelete('a1');
  await shot('delete-choice');
  await click('[data-testid="chat-delete-message-only"]');
  await wait(`!document.querySelector('[data-testid="chat-delete-dialog"]') && !document.querySelector(${JSON.stringify(row('a1'))}) && document.querySelector(${JSON.stringify(row('a2'))})`);
  assert.equal((await history.getThread(thread.id)).messages.find(m => m.id === 'u2').parentId, 'a1');
  await shot('single-deleted');
  await click(action('u1', '查看其他回复版本'));
  await wait(`document.querySelector(${JSON.stringify(row(regenerated))})`);
  await click('[data-testid="chat-undo-delete"]');
  await wait(`!document.querySelector('[data-testid="chat-undo-delete"]')`);
  await click(action(regenerated, '上一个版本'));
  await wait(`document.querySelector(${JSON.stringify(row('a1'))})`);
  pass('single deletion keeps descendants; sibling remains reachable from parent user; undo restores reply');

  await openDelete('a1');
  await click('[data-testid="chat-delete-branch"]');
  await wait(`document.querySelector(${JSON.stringify(row(regenerated))}) && !document.querySelector(${JSON.stringify(row('a2'))})`);
  await shot('branch-deleted');
  await win.reload();
  await wait(`document.querySelector('[data-testid="chat-undo-delete"]')`);
  await click('[data-testid="chat-undo-delete"]');
  await wait(`document.querySelector(${JSON.stringify(row('a2'))})`);
  await shot('undo-reloaded'); pass('subtree deletion selects sibling and durable undo restores complete original chain after reload');

  failNext = true;
  await click(action('u1', '从此生成回复'));
  await wait(`document.querySelector('[data-testid="codex-error"]')?.textContent.includes('模拟供应商启动失败')`);
  const usersBeforeRetry = (await history.getThread(thread.id)).messages.filter(m => m.role === 'user').length;
  await wait(`document.querySelector('[data-testid="codex-error"] button') && !document.querySelector('[data-testid="codex-error"] button').disabled`);
  await js(`[...document.querySelectorAll('[data-testid="codex-error"] button')].find(b=>b.innerText.includes('重试')).click()`);
  await settle('失败后重试成功');
  assert.equal((await history.getThread(thread.id)).messages.filter(m => m.role === 'user').length, usersBeforeRetry);
  assert.equal(await js(`document.querySelector('[data-testid="codex-input"]').value`), '输入框草稿保持');
  pass('historical generation failure retries through production UI without duplicated user or lost draft');

  const actualStart = service.startTurn.bind(service);
  service.startTurn = async payload => {
    const started = await actualStart(payload);
    const active = service.activeRuns.get(started.runId);
    await service._onNotification({ method: 'item/agentMessage/delta', params: { threadId: active.threadId, turnId: active.turnId, delta: '已经完成，仅回包丢失' } });
    await service._onNotification({ method: 'turn/completed', params: { threadId: active.threadId, turn: { id: active.turnId, status: 'completed' } } });
    throw new Error('模拟完成后的回包丢失');
  };
  await click(action('u1', '从此生成回复'));
  await wait(`document.querySelector('[data-testid="codex-error"]')?.textContent.includes('模拟完成后的回包丢失')`);
  service.startTurn = actualStart;
  const completedCalls = calls;
  await wait(`document.querySelector('[data-testid="codex-error"] button') && !document.querySelector('[data-testid="codex-error"] button').disabled`);
  await js(`[...document.querySelectorAll('[data-testid="codex-error"] button')].find(b=>b.innerText.includes('重试')).click()`);
  await wait(`!document.querySelector('[data-testid="codex-error"]') && !document.querySelector('button[aria-label="停止"]')`);
  assert.equal(calls, completedCalls);
  pass('lost acknowledgement of a completed run queries its result without another model call');

  // Simulate a second client switching branches while the history response is
  // held. The renderer must apply the matching run after applying that history.
  let releaseSelected, selectedCaptured, skipMutationRead = true, selectedHeld = false;
  const selectedGate = new Promise(resolve => { releaseSelected = resolve; });
  const selectedRead = new Promise(resolve => { selectedCaptured = resolve; });
  history.getThread = async threadId => {
    const result = await originalGet(threadId);
    if (threadId !== thread.id) return result;
    if (skipMutationRead) { skipMutationRead = false; return result; }
    if (!selectedHeld) { selectedHeld = true; selectedCaptured(); await selectedGate; }
    return result;
  };
  await history.selectBranch(thread.id, regenerated);
  await selectedRead;
  await new Promise(resolve => setTimeout(resolve, 100));
  history.getThread = originalGet; releaseSelected();
  const selectedRunId = regenerated.slice('run-message-'.length);
  await wait(`document.querySelector('[data-testid="codex-chat-panel"]')?.dataset.runId === ${JSON.stringify(selectedRunId)}`);
  await shot('external-branch-snapshot');
  pass('external branch switch atomically restores its matching run even when history response is delayed');

  // Trigger an actual host-side race, then keep the failed edit visible.
  await click(action('u1', '编辑用户消息'));
  await value('[data-testid="chat-message-edit-input"]', '不能丢失的编辑草稿');
  service.threadRuns.set(thread.id, 'fixture-active');
  await click('[data-testid="chat-message-edit-save"]');
  await wait(`document.querySelector('[data-testid="codex-error"]')?.textContent.includes('仍在生成')`);
  assert.equal(await js(`document.querySelector('[data-testid="chat-message-edit-input"]').value`), '不能丢失的编辑草稿');
  service.threadRuns.delete(thread.id);
  await js(`[...document.querySelectorAll('[data-testid="chat-edit-dialog"] button')].find(b=>b.innerText==='取消').click()`);
  pass('host active-run race rejects editing and retains the user draft');

  await click(action('u1', '编辑用户消息'));
  await value('[data-testid="chat-message-edit-input"]', '我的并发编辑草稿');
  await history.editMessage(thread.id, 'u1', '另一客户端的新文字');
  await wait(`document.querySelector('[data-testid="chat-edit-conflict"]')`);
  await click('[data-testid="chat-message-edit-save"]');
  await wait(`document.querySelector('[data-testid="codex-error"]')?.textContent.includes('历史已变化')`);
  assert.equal(await js(`document.querySelector('[data-testid="chat-message-edit-input"]').value`), '我的并发编辑草稿');
  await js(`document.querySelector('[data-testid="chat-edit-conflict"] details').open=true`);
  await shot('edit-conflict');
  await click('[data-testid="chat-edit-rebase"]');
  assert.equal((await history.getThread(thread.id)).messages.find(message => message.id === 'u1').text, '另一客户端的新文字', 'rebase acknowledgement must not save implicitly');
  await click('[data-testid="chat-message-edit-save"]');
  await wait(`!document.querySelector('[data-testid="chat-message-edit-input"]')`);
  assert.equal((await history.getThread(thread.id)).messages.find(message => message.id === 'u1').text, '我的并发编辑草稿');
  pass('stale edit keeps draft, shows latest text, and retries only after explicit baseline acknowledgement');

  win.setSize(560, 900);
  await click(action('u1', '编辑用户消息'));
  await value('[data-testid="chat-message-edit-input"]', '窄屏长文本编辑。'.repeat(35));
  await win.reload();
  await wait(`document.querySelector('[data-testid="chat-message-edit-input"]')?.value === ${JSON.stringify('窄屏长文本编辑。'.repeat(35))}`);
  await shot('narrow-edit');
  const bounds = await js(`(()=>{const r=document.querySelector('[data-testid="chat-edit-dialog"]').getBoundingClientRect();return {left:r.left,right:r.right,bottom:r.bottom,width:innerWidth,height:innerHeight};})()`);
  assert.ok(bounds.left >= 0 && bounds.right <= bounds.width && bounds.bottom <= bounds.height);
  assert.equal(await data.readChapter(novel.dir, 'chapter-001.md'), '正式章节保持不变。');
  pass('unsaved message draft survives reload; narrow editor stays inside viewport; formal chapter unchanged');

  await js(`[...document.querySelectorAll('[data-testid="chat-edit-dialog"] button')].find(b=>b.innerText==='取消').click()`);
  await click('button[aria-label="对话列表"]');
  await click(`[data-thread-id="${thread.id}"] button[aria-label="删除对话"]`);
  await wait(`!document.querySelector('[data-thread-id="${thread.id}"]') && !document.querySelector('[data-message-id]')`);
  await click('button[aria-label="关闭对话列表"]');
  win.setSize(1440,1000);
  const input = '[data-testid="codex-input"]';
  const sendEnter = options => js(`document.querySelector('[data-testid="codex-input"]').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true,...${JSON.stringify(options)}}))`);
  const originalCreate = history.createThread;
  let releaseCreate, signalCreate;
  const creating = new Promise(resolve=>{signalCreate=resolve;});
  const createGate = new Promise(resolve=>{releaseCreate=resolve;});
  history.createThread = async request => { signalCreate(); await createGate; return originalCreate(request); };
  await value(input,'首条已提交要求');
  failNext = true;
  await sendEnter({});
  await creating;
  await value(input,'建对话时写的新要求');
  history.createThread = originalCreate;
  releaseCreate();
  await wait(`document.querySelector('[data-testid="codex-error"]')?.innerText.includes('模拟供应商启动失败')`);
  const migrated = await js(`document.querySelector('${input}').value`);
  await win.reload();
  await wait(`document.querySelector('[data-testid="codex-error"] button')`);
  const recovered = await js(`document.querySelector('${input}').value`);
  await click('[data-testid="codex-error"] button');
  await settle('首条请求重试成功');
  const afterRetry = await js(`document.querySelector('${input}').value`);
  const first = (await history.listThreads(novel.id))[0];
  assert.deepEqual((await history.getThread(first.id)).messages.filter(m=>m.role==='user').map(m=>m.text),['首条已提交要求']);

  // Keep the IPC acknowledgement in flight after the host has accepted the request.
  let releaseAck, signalAck;
  const ackGate = new Promise(resolve=>{releaseAck=resolve;});
  const accepted = new Promise(resolve=>{signalAck=resolve;});
  const realStart = service.startTurn.bind(service);
  service.startTurn = async request => { const result=await realStart(request); signalAck(); await ackGate; return result; };
  await value(input,'已发出的第二条要求');
  await click('button[aria-label="发送"]');
  await accepted;
  await value(input,'回执前写好的下一条');
  releaseAck();
  service.startTurn = realStart;
  await settle('第二条处理完成');
  await click('button[aria-label="对话列表"]');
  await click('button[title="新对话"]');
  await wait(`!document.querySelector('aside')&&!document.querySelector('[data-message-id]')`);
  await value(input,'另一对话的草稿');
  await click('button[aria-label="对话列表"]');
  await click(`[data-thread-id="${first.id}"] button:first-child`);
  await win.reload();
  await wait(`document.body.innerText.includes('第二条处理完成')`);
  const afterSwitch = await js(`document.querySelector('${input}').value`);
  await shot('pending-draft-reloaded');
  const beforeIme=calls;
  await value(input,'正在确认候选字');
  const imeAccepted = await sendEnter({isComposing:true});
  if (!imeAccepted) await settle('误发的输入法确认键');
  const observations={migrated,recovered,afterRetry,afterSwitch,imeAccepted,imeCalls:calls-beforeIme};
  await fs.writeFile(path.join(out,'draft-observations.json'),JSON.stringify(observations,null,2));
  assert.deepEqual(observations,{migrated:'建对话时写的新要求',recovered:'建对话时写的新要求',afterRetry:'建对话时写的新要求',afterSwitch:'回执前写好的下一条',imeAccepted:true,imeCalls:0});
  assert.equal(await sendEnter({keyCode:229}),true);
  assert.equal(await sendEnter({shiftKey:true}),true);
  assert.equal(await data.readChapter(novel.dir,'chapter-001.md'),'正式章节保持不变。');
  pass('first-send migration and failed startup preserve newer input across reload and retry');
  pass('delayed acknowledgement preserves the next draft through conversation switching and reload');
  pass('IME confirmation and Shift+Enter leave the composer editable; ordinary Enter submitted once');

  // A second hidden client's IPC changes must be visible without reopening the sidebar.
  const peer = new BrowserWindow({show:false,skipTaskbar:true,webPreferences:{preload:path.join(ROOT,'preload.js'),contextIsolation:true,sandbox:true}});
  peer.webContents.setAudioMuted(true);
  await peer.loadURL('about:blank');
  const remote = code=>peer.webContents.executeJavaScript(code);
  await click('button[aria-label="对话列表"]');
  const extra = await remote(`window.mana.chatHistory.createThread({novelId:${JSON.stringify(novel.id)},title:'另一窗口创建'})`);
  const item = `[data-thread-id="${extra.id}"]`;
  await wait(`document.querySelector('${item}')?.innerText.includes('另一窗口创建')`);
  await remote(`window.mana.chatHistory.renameThread(${JSON.stringify(extra.id)},'另一窗口改名')`);
  await wait(`document.querySelector('${item}')?.innerText.includes('另一窗口改名')`);
  await remote(`window.mana.chatHistory.deleteThread(${JSON.stringify(extra.id)})`);
  await wait(`!document.querySelector('${item}')`);
  await click('button[aria-label="关闭对话列表"]');
  pass('second client create, rename and delete appear immediately in the open list');
  const user=(await history.getThread(first.id)).messages.find(m=>m.role==='user');
  await click(action(user.id,'编辑用户消息'));
  await value('[data-testid="chat-message-edit-input"]','删除前尚未保存的修改');
  await click('button[aria-label="对话列表"]');
  assert.equal(await js(`document.querySelector('[data-thread-id="${first.id}"] button[aria-label="删除对话"]').disabled`),true);
  await remote(`window.mana.chatHistory.deleteThread(${JSON.stringify(first.id)})`);
  await wait(`document.querySelector('[aria-label="保留的消息编辑草稿"]')?.value==='删除前尚未保存的修改'`);
  await win.reload();
  await wait(`document.querySelector('[aria-label="保留的消息编辑草稿"]')?.value==='删除前尚未保存的修改'`);
  assert.equal(await js(`document.querySelector('${input}').value`),'正在确认候选字');
  assert.equal(await js(`document.querySelectorAll('[data-message-id]').length`),0);
  assert.equal(await history.getThread(first.id),null);
  await shot('removed-thread-drafts');
  peer.destroy();
  pass('editing blocks local deletion; external deletion detaches both drafts and reload preserves them');

  await service.dispose();
  await fs.rm(temp, { recursive: true, force: true });
  await fs.writeFile(path.join(out, 'result.json'), JSON.stringify({ passed: true, checks, realProvider: false, temporaryDataRemoved: true }, null, 2));
  console.log('TEST_DONE'); app.exit(0);
}).catch(async error => {
  console.error(error);
  await fs.mkdir(out, { recursive: true });
  if (win && !win.isDestroyed()) await shot('failure').catch(() => {});
  if (service) await service.dispose().catch(() => {});
  if (temp) await fs.rm(temp, { recursive: true, force: true }).catch(() => {});
  await fs.writeFile(path.join(out, 'result.json'), JSON.stringify({ passed: false, checks, error: error.stack, realProvider: false }, null, 2));
  app.exit(1);
});
