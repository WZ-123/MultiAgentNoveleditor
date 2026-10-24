'use strict';
const fs = require('node:fs/promises'), path = require('node:path'), assert = require('node:assert/strict');
const repo = path.resolve(__dirname, '..');
const output = path.join(repo, 'artifacts/data-import-safety-audit/postwrite-supplement');
async function runStructureSearchUi(win) {
  const data = require('../src/main/store/novelData'), novels = require('../src/main/store/novels');
  const scan = require('../src/main/import/existingChapterScan');
  const original = scan.scanExistingChapters;
  const calls = [];
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const js = async (fn, ...args) => win.webContents.executeJavaScript(`(${fn.toString()})(...${JSON.stringify(args)})`);
  const wait = async (fn, label) => { const end = Date.now() + 20000; while (Date.now() < end) { if (await fn()) return; await sleep(70); } throw Error(label); };
  const click = async selector => { await wait(() => js(s => !!document.querySelector(s), selector), 'missing ' + selector); await js(s => document.querySelector(s).click(), selector); };
  const shot = async name => { await sleep(250); await fs.writeFile(path.join(output, name + '.png'), (await win.capturePage()).toPNG()); };
  try {
    await fs.mkdir(output, { recursive: true });
    assert.equal(win.isVisible(), false); assert.equal(win.webContents.isAudioMuted(), true);
    const novel = await novels.createNovel({ title: '写后资料补充入口', dir: path.join(process.env.MANA_USER_DATA_ROOT, 'postwrite-fixture') });
    const before = '原始正文。';
    const after = '青禾把钥匙交给巡尉，向他解释河谷的门禁规则。这是作者刚写入的新正文。';
    await data.writeChapterWithMeta(novel.dir, 'chapter-001.md', before, { volume: 1, section: 1 });
    await data.writeChapterWithMeta(novel.dir, 'chapter-002.md', '未选择的第二章正文。', { volume: 1, section: 1 });
    await novels.saveNovelMeta(novel.id, { structure: { version: 2, volumes: [{ id: 'v', name: '第一卷', sections: [{ id: 's', name: '第一节', chapterFiles: ['chapter-001.md', 'chapter-002.md'] }] }] } });
    scan.scanExistingChapters = async (novelId, options) => {
      calls.push({ novelId, options, disk: await data.readChapter(novel.dir, 'chapter-001.md') });
      throw Error('模拟运输已接收，未启动模型');
    };
    await new Promise(resolve => { win.webContents.once('did-finish-load', resolve); win.webContents.reload(); });
    await click('[data-testid="workspace-switcher-trigger"]');
    await click(`[data-novel-id="${novel.id}"] [data-testid="switch-novel"]`);
    await click('[data-chapter-file="chapter-001.md"]');
    await wait(() => js(() => !!window.__manaChapterEditorView), 'editor missing');
    await wait(() => js(() => window.__manaChapterEditorView.state.doc.toString() === '原始正文。'), 'wrong chapter');
    await js(text => { const view = window.__manaChapterEditorView; view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } }); }, after);
    await wait(() => js(() => !document.querySelector('[data-testid="supplement-chapter-data"]').disabled), 'action disabled');
    await shot('postwrite-chapter-entry');
    await click('[data-testid="supplement-chapter-data"]');
    await wait(() => calls.length === 1, 'single chapter API not reached');
    assert.equal(calls[0].novelId, novel.id); assert.deepEqual(calls[0].options, { chapterNames: ['chapter-001.md'] });
    assert.equal(calls[0].disk, after, 'scan must read formally saved latest draft');
    assert.equal(await data.readChapter(novel.dir, 'chapter-002.md'), '未选择的第二章正文。');
    await wait(() => js(() => document.body.innerText.includes('模拟运输已接收')), 'model transport fixture result missing');
    console.log('TEST_PASS postwrite UI saves latest draft and passes selected chapter to shared scanning API');
    // Close the initial one-chapter request, then use the visible all-chapter action.
    await js(() => document.querySelector('[data-testid="scan-existing-chapters"]').closest('.shadow-xl').querySelector('.border-b button').click());
    await click('[data-testid="workspace-switcher-trigger"]');
    await js(() => [...document.querySelectorAll('button')].find(button => button.textContent.trim() === '导入外部小说文件').click());
    await wait(() => js(() => !!document.querySelector('[data-testid="scan-existing-chapters"]')), 'all chapters entry missing');
    await shot('all-chapters-scan-entry');
    await click('[data-testid="scan-existing-chapters"]');
    await wait(() => calls.length === 2, 'all chapter API not reached');
    assert.equal(calls[1].novelId, novel.id); assert.deepEqual(calls[1].options, {});
    console.log('TEST_PASS reopening normal import clears prior chapter scope and exposes current novel all-chapter scan');
    await fs.writeFile(path.join(output, 'ui-results.json'), JSON.stringify({ transport: 'deterministic interception before model', muted: true, hidden: true, calls }, null, 2));
    console.log('TEST_SUMMARY 2/2 passed, 0 failed; entry handoff only, model and review/merge tested separately');
    console.log('TEST_DONE'); return { failed: 0 };
  } catch (error) { await shot('failure').catch(() => {}); throw error; }
  finally { scan.scanExistingChapters = original; }
}
module.exports = { runStructureSearchUi };
