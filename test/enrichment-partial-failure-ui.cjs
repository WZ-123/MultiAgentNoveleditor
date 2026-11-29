'use strict';
const fs = require('node:fs/promises'), path = require('node:path'), assert = require('node:assert/strict');
const output = path.join(__dirname, '../artifacts/data-import-safety-audit/enrichment-partial-failure');
async function runStructureSearchUi(win) {
  const data = require('../src/main/store/novelData'), novels = require('../src/main/store/novels');
  const enricher = require('../src/main/import/characterEnricher');
  const original = enricher.enrichCharacters;
  let calls = 0;
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const js = async (fn, ...args) => win.webContents.executeJavaScript(`(${fn.toString()})(...${JSON.stringify(args)})`);
  const wait = async (fn, label) => { const end = Date.now() + 20000; while (Date.now() < end) { if (await fn()) return; await sleep(60); } throw Error(label); };
  const click = async selector => { await wait(() => js(s => !!document.querySelector(s), selector), 'missing ' + selector); await js(s => document.querySelector(s).click(), selector); };
  const clickText = async text => { await wait(() => js(t => [...document.querySelectorAll('button')].some(b => b.textContent.trim() === t && !b.disabled), text), 'missing ' + text); await js(t => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === t).click(), text); };
  const reload = () => new Promise(resolve => { win.webContents.once('did-finish-load', resolve); win.webContents.reload(); });
  const shot = async name => { await sleep(700); await win.capturePage(); await sleep(150); await fs.writeFile(path.join(output, name + '.png'), (await win.capturePage()).toPNG()); };
  try {
    await fs.mkdir(output, { recursive: true }); assert.equal(win.isVisible(), false); assert.equal(win.webContents.isAudioMuted(), true);
    const novel = await novels.createNovel({ title: '部分失败恢复测试', dir: path.join(process.env.MANA_USER_DATA_ROOT, 'partial-failure-fixture') });
    // Identical names prove transport restoration uses characterId rather than display text.
    for (const id of ['success', 'failure']) await data.writeCharacter(novel.dir, { id, name: '同名角色', isOriginal: false, sourceWork: '测试作品', background: '作者原资料' });
    const failedBefore = await data.readCharacter(novel.dir, 'failure');
    const failureMessage = '受控验收故障：503 service unavailable\n原始运输错误保留';
    enricher.enrichCharacters = async cards => {
      calls++;
      // Deliberately emit no progress: only the IPC result can restore status.
      return cards.map(card => card.id === 'failure' ? { ...card, _enrichmentStatus: 'failed', _enrichmentError: failureMessage }
        : { ...card, background: '作者原资料\n候选新资料', _enrichmentStatus: 'success' });
    };
    await reload(); await click('[data-testid="workspace-switcher-trigger"]'); await click(`[data-novel-id="${novel.id}"] [data-testid="switch-novel"]`);
    const open = async () => { await click('button[title="在编辑器中打开角色卡"]'); await clickText('联网补全人设'); };
    await open(); await clickText('启动联网补全');
    await wait(() => js(() => !!document.querySelector('[data-testid="enrichment-review-failure"]')), 'persisted review failure missing');
    const visible = await js(() => document.querySelector('[data-testid="enrichment-review-failure"]').innerText);
    assert.ok(visible.includes('同名角色') && visible.includes('503 service unavailable') && visible.includes('原始运输错误保留') && visible.includes('原角色卡保留'));
    assert.equal(await js(() => document.querySelector('[data-enrichment-character-id="failure"]').innerText.includes('失败')), true);
    assert.equal(await js(() => document.querySelector('[data-enrichment-character-id="success"]').innerText.includes('失败')), false);
    assert.equal(await js(() => document.querySelector('[data-enrichment-character-id="failure"] span[title]').title), failureMessage);
    await shot('partial-failure-review'); console.log('TEST_PASS failure visible in review and IPC restores correct same-named card without events');
    await reload(); await open();
    await wait(() => js(() => !!document.querySelector('[data-testid="enrichment-review-failure"]')), 'reopened durable failure missing');
    assert.equal(calls, 1, 'reopen must not repeat research');
    assert.equal(await js(() => document.querySelector('[data-testid="enrichment-review-failure"]').innerText.includes('503 service unavailable')), true);
    await shot('partial-failure-reopened');
    const selectors = await js(() => [...document.querySelectorAll('[data-testid="fact-review"] select')].map(e => e.dataset.reviewFieldId));
    for (const id of selectors) {
      await js(fieldId => { const el = [...document.querySelectorAll('[data-testid="fact-review"] select')].find(e => e.dataset.reviewFieldId === fieldId); el.value = '0'; el.dispatchEvent(new Event('change', { bubbles: true })); }, id);
      await wait(() => js(fieldId => [...document.querySelectorAll('[data-testid="fact-review"] select')].find(e => e.dataset.reviewFieldId === fieldId)?.value === '0' && ![...document.querySelectorAll('[data-testid="fact-review"] select')].find(e => e.dataset.reviewFieldId === fieldId)?.disabled, id), 'decision not saved');
    }
    await clickText('确认并保存已审阅内容');
    await wait(() => js(() => !document.querySelector('[data-testid="fact-review"]')), 'review not closed');
    assert.equal((await data.readCharacter(novel.dir, 'success')).background, '作者原资料\n候选新资料');
    assert.deepEqual(await data.readCharacter(novel.dir, 'failure'), failedBefore);
    assert.equal(calls, 1);
    console.log('TEST_PASS reopened persistent failure retains original error and card while successful candidate commits');
    await fs.writeFile(path.join(output, 'ui-results.json'), JSON.stringify({ passed: 2, modelCalls: 0, researchFixtureCalls: calls, sameNamedCards: true, rawFailure: failureMessage, failedCardUnchanged: true }, null, 2));
    console.log('TEST_SUMMARY 2/2 passed, 0 failed'); console.log('TEST_DONE'); return { failed: 0 };
  } catch (error) { await shot('failure').catch(() => {}); throw error; }
  finally { enricher.enrichCharacters = original; }
}
module.exports = { runStructureSearchUi };
