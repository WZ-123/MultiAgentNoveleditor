'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
async function runCharacterViewLayoutUi(win) {
  const data = require('../src/main/store/novelData');
  const out = path.resolve('artifacts/data-import-safety-audit/character-view-layout-2026-10-21');
  const baselineRun = process.env.MANA_CHARACTER_VIEW_BASELINE === '1';
  const prefix = baselineRun ? 'before' : 'after';
  await fs.mkdir(out,{recursive:true});
  const novel = await require('../src/main/store/novels').createNovel({title:'角色查看排版验收',dir:path.join(process.env.MANA_USER_DATA_ROOT,'view-novel')});
  const prose='她沿着雨后的街道寻找失散的同伴。旅途让她学会倾听，也让她重新思考自己的责任。';
  const card={id:'view-long',name:'一位拥有很长姓名与称号的旅行者'+ 'LongUnbrokenCharacterName'.repeat(5),aliases:['旧日旅人','AlternateName'.repeat(15)],gender:'女',age:'成年',role:prose.repeat(2)+'定位末尾',faction:'跨越多个地区的旅人组织\n第二行组织',sourceWork:'合成测试作品',isOriginal:false,appearance:prose+'\n第二段外貌：'+ 'UnbrokenAppearanceToken'.repeat(20)+'外貌末尾',personality:prose.repeat(2)+'\n性格第二段，保留换行。性格末尾',background:prose.repeat(8)+'背景末尾',quotes:'第一句台词。\n第二句台词；仍保留原有标点。台词末尾',storyArc:prose+'角色弧末尾',bio:prose.repeat(4)+'档案末尾',relationships:[{with:'同行者'+ 'CompanionName'.repeat(10),type:prose.repeat(2)+'关系末尾'}],skins:[{name:'雨夜形态'+ 'RainForm'.repeat(12),outfit:prose+'服装末尾',story:prose+'形态背景末尾',quotes:'形态对白\n第二句对白。皮肤台词末尾'}],attributes:{['很长的自定义字段名称'.repeat(6)]:{备注:prose.repeat(3)+'细节末尾'},零值:0,开关:false}};
  const figure={id:'figure-only',name:'仅填写体型的角色',figure:'体型也应该显示'};
  const legacy={id:'legacy-relations',name:'旧对象关系角色',relationships:{'同伴甲':{summary:prose+'旧关系末尾'},'同伴乙':'信任'}};
  for(const c of [card,figure,legacy]) await data.writeCharacter(novel.dir,c);
  const original=await data.listCharacters(novel.dir);
  const js=(fn,...args)=>win.webContents.executeJavaScript(`(${fn.toString()})(...${JSON.stringify(args)})`);
  const sleep=ms=>new Promise(r=>setTimeout(r,ms));
  const wait=async(fn,label)=>{const end=Date.now()+15000;while(Date.now()<end){if(await fn())return;await sleep(80);}throw Error(label||'UI wait timed out');};
  const click=selector=>js(s=>{const el=document.querySelector(s);if(!el)throw Error('Missing '+s);el.click();},selector);
  const shot=async name=>{await sleep(180);await fs.writeFile(path.join(out,prefix+'-'+name+'.png'),(await win.capturePage()).toPNG());};
  try {
    assert(!win.isVisible());assert(win.webContents.isAudioMuted());
    await win.webContents.reload();
    await wait(()=>js(()=>!!document.querySelector('[data-testid="workspace-switcher-trigger"]')));
    await click('[data-testid="workspace-switcher-trigger"]');
    await wait(()=>js(id=>!!document.querySelector(`[data-novel-id="${id}"] [data-testid="switch-novel"]`),novel.id));
    await click(`[data-novel-id="${novel.id}"] [data-testid="switch-novel"]`);
    await wait(()=>js(()=>!!document.querySelector('button[title="在编辑器中打开角色卡"]')));
    await click('button[title="在编辑器中打开角色卡"]');
    await wait(()=>js(()=>!!document.querySelector('[data-resource-id="view-long"]')));
    // Close chat through its normal toolbar control, leaving the actual document pane responsive.
    await js(()=>{const b=document.querySelector('[data-testid="editor-fixed-actions"] > button');if(b?.className.includes('text-white'))b.click();});
    const metrics=[];
    for(const [width,height] of [[1600,1000],[1100,850],[700,850]]) {
      win.setContentSize(width,height);await sleep(400);
      await js(()=>{document.querySelector('[data-resource-id="view-long"]').parentElement.parentElement.scrollTop=0;});
      const m=await js(()=>{
        const card=document.querySelector('[data-resource-id="view-long"]');const grid=card.parentElement;const pane=grid.parentElement;
        const r=e=>{const b=e.getBoundingClientRect();return{left:b.left,right:b.right,top:b.top,bottom:b.bottom,width:b.width,height:b.height};};
        const descendants=[...card.querySelectorAll('*')];
        return{viewport:[innerWidth,innerHeight],pane:r(pane),card:r(card),columns:getComputedStyle(grid).gridTemplateColumns,horizontal:pane.scrollWidth-pane.clientWidth,escaped:descendants.filter(e=>{const b=r(e);return b.width>0&&(b.left<r(card).left-1||b.right>r(card).right+1);}).map(e=>e.tagName+':'+e.textContent.slice(0,30)),clipped:descendants.filter(e=>e.clientHeight&&((e.scrollWidth>e.clientWidth+1&&['hidden','clip'].includes(getComputedStyle(e).overflowX))||getComputedStyle(e).webkitLineClamp!=='none')).map(e=>e.tagName)};
      });metrics.push(m);await shot(`${width}-top`);
      await js(()=>document.querySelector('[data-resource-id="view-long"]').scrollIntoView({block:'start'}));
      await shot(`${width}-card-header`);
      if(baselineRun){await fs.writeFile(path.join(out,'before-metrics.json'),JSON.stringify(metrics,null,2));assert(m.horizontal<=1&&m.escaped.length===0,'Baseline reproduces overflow in character view');}
      assert(m.horizontal<=1,JSON.stringify(m));assert.deepEqual(m.escaped,[]);assert.deepEqual(m.clipped,[]);
      assert(await js(()=>{
        const card=document.querySelector('[data-resource-id="view-long"]');
        const sections=[...card.querySelectorAll(':scope > div:last-child > *')];
        const header=card.firstElementChild;const name=header.firstElementChild.getBoundingClientRect();const actions=header.lastElementChild.getBoundingClientRect();
        const overlap=name.left<actions.right&&name.right>actions.left&&name.top<actions.bottom&&name.bottom>actions.top;
        return !overlap&&sections.every((el,i)=>i===0||el.getBoundingClientRect().top>=sections[i-1].getBoundingClientRect().bottom-1);
      }),'card header or neighboring fields overlap');
      if(width===700)assert(m.card.width>300,'narrow pane should keep a readable single card');
      for(const key of ['appearance','relationships','skins','attributes']) {
        await js(key=>{const el=document.querySelector(`[data-resource-id="view-long"] [data-character-field="${key}"]`);if(!el)throw Error('Missing field '+key);el.scrollIntoView({block:'start'});},key);
        await shot(`${width}-${key}`);
      }
    }
    console.log('TEST_PASS character_view_three_pane_widths_no_clipping_or_overlap');
    const content=await js(()=>document.querySelector('[data-resource-id="view-long"]').innerText);
    for(const marker of ['定位末尾','外貌末尾','性格末尾','背景末尾','台词末尾','角色弧末尾','档案末尾','关系末尾','服装末尾','形态背景末尾','皮肤台词末尾','细节末尾'])assert(content.includes(marker),'Missing '+marker);
    assert(await js(()=>document.querySelector('[data-resource-id="figure-only"]').innerText.includes('体型也应该显示')));
    assert(await js(()=>document.querySelector('[data-resource-id="legacy-relations"]').innerText.includes('旧关系末尾')));
    assert(await js(()=>{const e=document.querySelector('[data-character-field="attributes"]');return e.innerText.includes('0')&&e.innerText.includes('false');}));
    assert(await js(()=>getComputedStyle(document.querySelector('[data-character-field="appearance"] p')).whiteSpace==='pre-wrap'));
    console.log('TEST_PASS full_text_markers_newlines_relationship_formats_and_falsy_attributes');
    await js(()=>document.querySelector('[data-resource-id="figure-only"]').scrollIntoView({block:'center'}));await shot('figure-and-legacy');
    // Sidebar preview uses the same long character, with wrapping rather than ellipsis.
    win.setContentSize(1100,850);await sleep(250);
    await js(()=>{const buttons=[...document.querySelectorAll('button')];const b=buttons.find(b=>b.textContent.trim()==='角色卡'&&!b.title);if(!b)throw Error('Sidebar character section missing');b.click();});
    await wait(()=>js(()=>[...document.querySelectorAll('[data-character-preview]')].length===3),'sidebar preview missing');
    assert(await js(()=>[...document.querySelectorAll('[data-character-preview]')].every(e=>e.scrollWidth<=e.clientWidth+1&&![...e.querySelectorAll('*')].some(c=>getComputedStyle(c).textOverflow==='ellipsis'))));
    await shot('sidebar-preview');
    await js(()=>{const preview=document.querySelector('[data-character-preview="view-long"]');preview.parentElement.scrollTop=preview.parentElement.scrollHeight;});
    assert(await js(()=>{const preview=document.querySelector('[data-character-preview="view-long"]');const box=preview.parentElement.getBoundingClientRect();const range=document.createRange();range.selectNodeContents(preview.lastElementChild);const rects=[...range.getClientRects()];return preview.innerText.includes('性格末尾')&&rects.at(-1).bottom<=box.bottom+1;}),'sidebar personality ending must be scroll-accessible');
    await shot('sidebar-preview-end');
    win.setContentSize(1600,1000);await sleep(300);
    await click('[data-testid="editor-fixed-actions"] > button');await sleep(400);
    await js(()=>document.querySelector('[data-resource-id="view-long"]').scrollIntoView({block:'start'}));
    const chatLayout=await js(()=>{const card=document.querySelector('[data-resource-id="view-long"]');const grid=card.parentElement;const pane=grid.parentElement;return{paneWidth:pane.clientWidth,cardWidth:card.getBoundingClientRect().width,columns:getComputedStyle(grid).gridTemplateColumns,horizontal:pane.scrollWidth-pane.clientWidth};});
    assert(chatLayout.paneWidth<1000&&chatLayout.horizontal<=1&&chatLayout.cardWidth>400,JSON.stringify(chatLayout));
    await shot('with-chat-panel');
    await click('[data-testid="editor-fixed-actions"] > button');
    // Open/cancel editing from the normal card and ensure reading has not changed disk data.
    await js(()=>{const c=document.querySelector('[data-resource-id="view-long"]');c.scrollIntoView({block:'start'});c.querySelector('button[title="编辑角色卡"]').click();});
    await wait(()=>js(()=>!!document.querySelector('[role="dialog"][aria-labelledby="character-edit-title"]')));
    await click('[aria-label="关闭角色编辑"]');
    assert.deepEqual(await data.listCharacters(novel.dir),original);
    await win.webContents.reload();await wait(()=>js(()=>!!document.querySelector('button[title="在编辑器中打开角色卡"]')));await click('button[title="在编辑器中打开角色卡"]');await wait(()=>js(()=>document.querySelector('[data-resource-id="view-long"]')?.innerText.includes('关系末尾')));
    console.log('TEST_PASS sidebar_wrapping_editor_return_reload_and_disk_unchanged');
    await fs.writeFile(path.join(out,'after-metrics.json'),JSON.stringify({metrics,hidden:!win.isVisible(),muted:win.webContents.isAudioMuted()},null,2));
    console.log('TEST_SUMMARY 3/3 passed');console.log('TEST_DONE');return{failed:0};
  } catch(error){await shot('failure');throw error;}
}
module.exports={runCharacterViewLayoutUi};
