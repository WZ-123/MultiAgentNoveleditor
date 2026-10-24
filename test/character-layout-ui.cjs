'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
async function runCharacterLayoutUi(win) {
  const data = require('../src/main/store/novelData');
  const out = path.resolve('artifacts/data-import-safety-audit/character-layout-2026-10-21');
  await fs.mkdir(out, { recursive: true });
  const novel = await require('../src/main/store/novels').createNovel({ title: '角色排版验收', dir: path.join(process.env.MANA_USER_DATA_ROOT, 'layout-novel') });
  const long = '她在旅途中结识同伴，经历考验后承担新的责任。';
  const card = { id: 'layout-person', name: '长档案角色', aliases: ['Asuma Toki', '另一个名字'], gender: '女', age: '15岁', role: long.repeat(5), faction: long.repeat(3), figure: '纤细，动作敏捷', appearance: long.repeat(15), personality: long.repeat(8), background: long.repeat(80), bio: '完整备注结尾', isOriginal: false, sourceWork: '合成测试作品', relationships: [{ with: '同行者', type: long.repeat(4) }], skins: [{ name: '旅途服装', outfit: long.repeat(5), story: long.repeat(4) }], attributes: { ['很长的自定义字段名称'.repeat(4)]: long.repeat(10) } };
  await data.writeCharacter(novel.dir, card);
  const baseline = await data.readCharacter(novel.dir, card.id);
  const js = (fn, ...args) => win.webContents.executeJavaScript(`(${fn.toString()})(...${JSON.stringify(args)})`);
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const wait = async fn => { const end = Date.now() + 15000; while(Date.now() < end) { if(await fn()) return; await sleep(80); } throw Error('UI wait timed out'); };
  const click = selector => js(s => { const el = document.querySelector(s); if (!el) throw Error('Missing '+s); el.click(); }, selector);
  const shot = async name => { await sleep(250); await fs.writeFile(path.join(out, name+'.png'), (await win.capturePage()).toPNG()); };
  const button = text => js(t => { const b = [...document.querySelectorAll('[role="dialog"] button')].find(b => b.textContent.trim() === t); if(!b) throw Error('button missing '+t); b.click(); }, text);
  const field = (label, value) => js((label, value) => { const el = [...document.querySelectorAll('[role="dialog"] label')].find(l => l.firstElementChild?.textContent === label)?.querySelector('input,textarea'); if(!el) throw Error('field missing '+label); Object.getOwnPropertyDescriptor(el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype,'value').set.call(el,value); el.dispatchEvent(new Event('input',{bubbles:true})); }, label, value);
  const open = async () => { await click('[aria-label="编辑角色卡 长档案角色"]'); await wait(() => js(() => !!document.querySelector('[role="dialog"]'))); };
  try {
    assert.equal(win.isVisible(), false); assert.equal(win.webContents.isAudioMuted(), true);
    await win.webContents.reload();
    await wait(() => js(() => !!document.querySelector('[data-testid="workspace-switcher-trigger"]')));
    await click('[data-testid="workspace-switcher-trigger"]');
    await wait(() => js(id => !!document.querySelector(`[data-novel-id="${id}"] [data-testid="switch-novel"]`), novel.id));
    await click(`[data-novel-id="${novel.id}"] [data-testid="switch-novel"]`);
    await wait(() => js(() => !!document.querySelector('button[title="在编辑器中打开角色卡"]')));
    await click('button[title="在编辑器中打开角色卡"]');
    await wait(() => js(() => !!document.querySelector('[aria-label="编辑角色卡 长档案角色"]')));
    await open();
    const metrics = [];
    for(const [width,height] of [[1440,900],[900,650],[390,700],[640,480]]) {
      win.setContentSize(width,height); await sleep(350);
      const m = await js(() => {
        const dialog = document.querySelector('[role="dialog"]'); const body = dialog.querySelector('.character-edit-scroll'); const footer = dialog.lastElementChild;
        const r = e => { const b = e.getBoundingClientRect(); return {top:b.top,bottom:b.bottom,left:b.left,right:b.right,width:b.width,height:b.height}; };
        const controls = [...dialog.querySelectorAll('input:not([type="radio"]):not([type="checkbox"]),textarea,select')];
        return { dialog:r(dialog), body:r(body),footer:r(footer), viewport:[innerWidth,innerHeight], scrollable:body.scrollHeight>body.clientHeight, horizontal:body.scrollWidth-body.clientWidth, escaped:controls.filter(e=>{const b=r(e); return b.left<r(body).left || b.right>r(body).right+1;}).length, roleTag:[...dialog.querySelectorAll('label')].find(l=>l.firstElementChild?.textContent==='故事定位')?.querySelector('textarea')?.tagName };
      });
      metrics.push(m);
      assert(m.dialog.top>=0 && m.dialog.bottom<=m.viewport[1]+1); assert(m.body.bottom<=m.footer.top+1,'body overlaps footer'); assert(m.scrollable,'body must scroll'); assert(m.horizontal<=1,'horizontal overflow'); assert.equal(m.escaped,0); assert.equal(m.roleTag,'TEXTAREA');
      await shot(`layout-${width}x${height}-top`);
      await js(() => {
        const b=document.querySelector('.character-edit-scroll');
        const appearance=[...b.querySelectorAll('label')].find(l=>l.firstElementChild?.textContent==='外貌');
        b.scrollTop += appearance.getBoundingClientRect().top-b.getBoundingClientRect().top-12;
      });
      await shot(`layout-${width}x${height}-appearance`);
      assert(await js(() => {
        const labels=[...document.querySelectorAll('.character-edit-scroll label')];
        const bg=labels.find(l=>l.firstElementChild?.textContent==='背景').querySelector('textarea');
        bg.scrollTop=bg.scrollHeight;
        return bg.scrollHeight>bg.clientHeight && bg.scrollTop>0 && bg.getBoundingClientRect().height<=290;
      }),'very long field must retain bounded internal scrolling');
      await js(() => { const b=document.querySelector('.character-edit-scroll'); b.scrollTop=b.scrollHeight; });
      await sleep(100);
      assert(await js(() => { const b=document.querySelector('.character-edit-scroll'); const last=b.querySelector('fieldset').lastElementChild.getBoundingClientRect(); return last.bottom<=b.getBoundingClientRect().bottom+1; }),'last section unreachable');
      await shot(`layout-${width}x${height}-bottom`);
      await js(() => { document.querySelector('.character-edit-scroll').scrollTop=0; });
    }
    console.log('TEST_PASS responsive_long_fields_scroll_and_footer');
    win.setContentSize(1200,800); await button('保存角色卡');
    await wait(() => js(() => !document.querySelector('[role="dialog"]'))); assert.deepEqual(await data.readCharacter(novel.dir,card.id),baseline);
    console.log('TEST_PASS no_edit_roundtrip_preserves_long_and_structured_fields');
    await open(); await field('故事定位', '修改后的定位\n保留换行'); await field('完整档案/备注','最后一项也能编辑'); await button('保存角色卡');
    await wait(() => js(() => !document.querySelector('[role="dialog"]')));
    const saved=await data.readCharacter(novel.dir,card.id); assert.equal(saved.role,'修改后的定位\n保留换行'); assert.equal(saved.bio,'最后一项也能编辑'); assert.equal(saved.background,baseline.background); assert.deepEqual(saved.attributes,baseline.attributes);
    await open(); await field('角色姓名 *',''); await button('保存角色卡'); await wait(()=>js(()=>document.querySelector('[role="dialog"]').innerText.includes('角色姓名不能为空')));
    assert.equal((await data.readCharacter(novel.dir,card.id)).name,card.name);
    await field('角色姓名 *',card.name); await field('故事定位','取消的修改'); await button('取消');
    await open(); assert.equal(await js(()=>[...document.querySelectorAll('[role="dialog"] label')].find(l=>l.firstElementChild?.textContent==='故事定位').querySelector('textarea').value),saved.role);
    await button('取消'); await win.webContents.reload(); await wait(()=>js(()=>!!document.querySelector('button[title="在编辑器中打开角色卡"]'))); await click('button[title="在编辑器中打开角色卡"]'); await wait(()=>js(()=>!!document.querySelector('[aria-label="编辑角色卡 长档案角色"]'))); await open();
    assert.equal(await js(()=>[...document.querySelectorAll('[role="dialog"] label')].find(l=>l.firstElementChild?.textContent==='故事定位').querySelector('textarea').value),saved.role);
    await shot('saved-reopened');
    console.log('TEST_PASS edit_save_readback_validation_cancel_reload');
    await fs.writeFile(path.join(out,'layout-metrics.json'),JSON.stringify({metrics,muted:win.webContents.isAudioMuted(),hidden:!win.isVisible()},null,2));
    console.log('TEST_SUMMARY 3/3 passed'); console.log('TEST_DONE'); return {failed:0};
  } catch(error) { await shot('failure'); throw error; }
}
module.exports={runCharacterLayoutUi};
