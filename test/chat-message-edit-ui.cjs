'use strict';
// Production renderer/preload/IPC/store. Native context import uses a local fake client.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const ROOT = path.resolve(__dirname, '..');
const out = path.resolve(process.env.MANA_MESSAGE_EDIT_EVIDENCE_DIR || path.join(ROOT, 'artifacts/chat-chain-audit/message-edit'));
let temp, win, service;
const checks = [];
app.commandLine.appendSwitch('mute-audio');
if (process.platform === 'darwin') app.setActivationPolicy('accessory');
app.on('web-contents-created', (_, c) => c.setAudioMuted(true));
const js = code => win.webContents.executeJavaScript(code);
async function wait(code) {
  const until = Date.now() + 15000;
  while (Date.now() < until) { if (await js(`Boolean(${code})`)) return; await new Promise(r => setTimeout(r, 60)); }
  throw new Error('UI timeout: ' + code);
}
const pass = name => { checks.push(name); console.log('TEST_PASS ' + name); };
const value = (selector, text) => js(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,${JSON.stringify(text)});el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
const click = selector => js(`document.querySelector(${JSON.stringify(selector)}).click()`);
async function shot(name) {
  await js('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
  await fs.writeFile(path.join(out, name + '.png'), (await win.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG());
}
app.whenReady().then(async () => {
  await fs.mkdir(out, { recursive: true });
  temp = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-message-edit-'));
  process.env.MANA_USER_DATA_ROOT = path.join(temp, 'data');
  process.env.MANA_AUTOMATED_TEST = '1';
  app.setPath('userData', process.env.MANA_USER_DATA_ROOT);
  const novel = await require('../src/main/store/novels').createNovel({ title: '消息编辑验收', dir: path.join(temp, 'novel') });
  const data = require('../src/main/store/novelData');
  await data.writeChapterWithMeta(novel.dir, 'chapter-001.md', '正式章节保持原文。', {}, { baseContent: '' });
  await require('../src/main/store/appConfig').save({ lastNovelId: novel.id, lastNovelDir: novel.dir });
  const history = require('../src/main/store/chatHistory');
  const thread = await history.createThread({ novelId: novel.id, title: '编辑模型回复' });
  await history.appendMessage(thread.id, { id: 'u1', role: 'user', text: '讨论人物对白' });
  await history.appendMessage(thread.id, { id: 'a1', role: 'assistant', text: '原始模型回复。', codexTurnId: 'turn-old' });
  await history.updateCodexBinding(thread.id, { schemaVersion: 1, threadId: 'native-old' });
  await require('../src/main/index').initBackend();
  service = require('../src/main/codex-runtime').getCodexSessionService();
  service.status = async () => ({ ready: true, connectionName: '本地测试', modelId: '测试模型', toolStatus: 'ok' });
  win = new BrowserWindow({ show:false, skipTaskbar:true, width: 1280, height: 900, webPreferences: { preload: path.join(ROOT, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } });
  await win.loadFile(path.join(ROOT, 'dist/index.html'));
  await wait(`document.querySelector('[data-chapter-file="chapter-001.md"]')`);
  await click('[data-chapter-file="chapter-001.md"]');
  const edit = 'button[aria-label="编辑模型回复"]';
  await wait(`document.querySelector(${JSON.stringify(edit)})`);
  await click(edit);
  await value('[data-testid="chat-message-edit-input"]', '取消的临时修改');
  await js(`[...document.querySelectorAll('button')].find(b=>b.textContent==='取消').click()`);
  assert.equal((await history.getThread(thread.id)).messages.find(m => m.id === 'a1').text, '原始模型回复。');
  pass('reply edit entry and cancel preserve original history');
  await click(edit);
  const updated = '莉音放下茶杯，笑着反问：\n\n“你希望我一直等着你？”';
  await value('[data-testid="chat-message-edit-input"]', updated);
  await shot('editing');
  // Real host guard rejects a raced active turn; keep the unsaved draft visible.
  service.threadRuns.set(thread.id, 'fixture-active');
  await click('[data-testid="chat-message-edit-save"]');
  await wait(`document.querySelector('[data-testid="codex-error"]')?.textContent.includes('仍在生成')`);
  assert.equal(await js(`document.querySelector('[data-testid="chat-message-edit-input"]').value`), updated);
  assert.equal((await history.getThread(thread.id)).messages.find(m => m.id === 'a1').text, '原始模型回复。');
  service.threadRuns.delete(thread.id);
  pass('active-turn race is rejected without losing the edit draft');
  await click('[data-testid="chat-message-edit-save"]');
  await wait(`!document.querySelector('[data-testid="chat-message-edit-input"]') && document.body.innerText.includes('已编辑')`);
  let stored = await history.getThread(thread.id);
  assert.equal(stored.messages.find(m => m.id === 'a1').text, updated);
  assert.equal(stored.codexBinding, null);
  assert.equal(await data.readChapter(novel.dir, 'chapter-001.md'), '正式章节保持原文。');
  pass('save persists edited reply, invalidates stale native context, leaves chapter unchanged');
  await shot('saved');
  await win.reload();
  await wait(`document.querySelector('button[aria-label="编辑模型回复"]') && document.body.innerText.includes('你希望我一直等着你')`);
  pass('reload reads the edited reply from disk');
  // Exercise the real next-turn context binding, with transport substituted only.
  const requests = [];
  service._ensureProcess = async () => ({ request: async (method, params) => { requests.push({ method, params }); return {}; } });
  service._startThread = async () => 'native-new';
  const bound = await service._bindConversation({ fingerprint: 'fixture', connection: {}, model: { id: 'fixture' } }, { persistence: 'chat', conversationId: thread.id, novelId: novel.id, userMessageId: 'next-user' }, await history.getThread(thread.id));
  assert.equal(bound, 'native-new');
  const imported = requests.find(r => r.method === 'thread/inject_items').params.items;
  assert.equal(imported.find(m => m.role === 'assistant').content[0].text, updated);
  assert.ok(!JSON.stringify(imported).includes('原始模型回复'));
  pass('next native conversation imports the corrected reply instead of the old turn');
  await service.dispose();
  await fs.rm(temp, { recursive: true, force: true });
  await fs.writeFile(path.join(out, 'result.json'), JSON.stringify({ passed: true, checks, realProvider: false, temporaryDataRemoved: true }, null, 2));
  app.exit(0);
}).catch(async error => {
  console.error(error);
  await fs.mkdir(out, { recursive: true });
  await fs.writeFile(path.join(out, 'result.json'), JSON.stringify({ passed: false, checks, error: error.stack }, null, 2));
  if (temp) await fs.rm(temp, { recursive: true, force: true }).catch(() => {});
  app.exit(1);
});
