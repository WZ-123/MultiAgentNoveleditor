'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
async function runSourceAuthorityUi(win) {
  if(process.env.MANA_SOURCE_UI_DEBUG==='1') {
    win.webContents.debugger.attach('1.3');
    win.webContents.debugger.on('message',(_event,method,params)=>{if(method==='Runtime.exceptionThrown')console.log('RUNTIME_EXCEPTION',JSON.stringify(params.exceptionDetails));});
    await win.webContents.debugger.sendCommand('Runtime.enable');
  }
  win.webContents.on('console-message', event => { if(event.level >= 2 || ['warning','error'].includes(event.level)) console.log('RENDERER', event.message, event.sourceId, event.lineNumber); });
  const novels=require('../src/main/store/novels'),data=require('../src/main/store/novelData');
  const root=process.env.MANA_USER_DATA_ROOT;
  const migration=require('../src/main/store/legacyMigration'), originalImport=migration.importLegacy;let resumedCalls=0;
  migration.importLegacy=async request=>{const receipt=await originalImport(request);if(request.resume)resumedCalls++;return receipt;};
  const out=path.resolve(process.env.MANA_SOURCE_UI_OUT||'artifacts/data-import-safety-audit/source-authority-2026-10-20/ui');
  await fs.mkdir(out,{recursive:true});
  const a=await novels.createNovel({title:'旧缓存指定作品',dir:path.join(root,'qa-a')});
  const b=await novels.createNovel({title:'不属于旧缓存的作品',dir:path.join(root,'qa-b')});
  const c=await novels.createNovel({title:'普通Markdown与角色',dir:path.join(root,'qa-c')});
  const letter='---\n这是一封必须保留的信。\n---\n后续正文。';
  await data.writeChapter(c.dir,'chapter-001.md',letter);
  await data.writeCharacter(c.dir,{id:'qa',name:'清空验证角色',bio:'当前简介',personality:'当前性格',quotes:'当前台词',aliases:['当前别名'],attributes:{语言特点:'低声说话'},__raw:{bio:'过时旧简介'.repeat(25),quotes:'旧台词',aliases:['旧别名']}});
  const js=(fn,...args)=>win.webContents.executeJavaScript(`(${fn.toString()})(...${JSON.stringify(args)})`);
  const sleep=ms=>new Promise(r=>setTimeout(r,ms));
  const wait=async(fn,label)=>{const until=Date.now()+20000;while(Date.now()<until){if(await fn())return;await sleep(100);}throw new Error(label);};
  const click=selector=>js(s=>{const el=document.querySelector(s);if(!el)throw new Error('missing '+s);el.click();},selector);
  const shot=async name=>{await sleep(250);await fs.writeFile(path.join(out,name+'.png'),(await win.capturePage()).toPNG());};
  let checks=0;
  const pass=name=>{checks++;console.log('TEST_PASS source_authority_ui '+name);};
  try {
    await js(()=>{localStorage.setItem('mana-chapters-v1',JSON.stringify([{content:'旧缓存正文：在确认归属后保存。'}]));localStorage.setItem('mana-style-memory-v1','旧文风');});
    // Reload lets the ordinary hook fetch newly registered isolated projects.
    await win.webContents.reload();
    await wait(()=>js(()=>!!document.querySelector('[data-testid="workspace-switcher-trigger"]')),'switcher missing');
    async function menu(){if(!await js(()=>!!document.querySelector('[data-testid="switch-novel"]')))await click('[data-testid="workspace-switcher-trigger"]');}
    async function switchTo(id){await menu();await wait(()=>js(id=>!!document.querySelector(`[data-novel-id="${id}"] [data-testid="switch-novel"]`),id),'target missing');await click(`[data-novel-id="${id}"] [data-testid="switch-novel"]`);await wait(async()=> (await require('../src/main/store/appConfig').load()).lastNovelId===id,'project not switched');await sleep(400);}
    await switchTo(b.id);assert.equal((await data.listChapters(b.dir)).length,0);assert.equal(await data.readStyleMemory(b.dir),'');pass('opening_other_project_does_not_claim_global_cache');
    const cacheBeforeClose = await js(() => localStorage.getItem('mana-chapters-v1'));
    assert.ok(cacheBeforeClose);
    await menu();
    await js(() => [...document.querySelectorAll('button')].find(button => button.textContent.trim() === '关闭当前').click());
    await wait(() => js(() => !document.querySelector('[data-testid="workspace-switcher-trigger"]').textContent.includes('不属于旧缓存的作品')), 'project did not close');
    assert.equal(await js(() => localStorage.getItem('mana-chapters-v1')), cacheBeforeClose);
    pass('closing_project_preserves_unclaimed_legacy_chapters');
    await switchTo(a.id);assert.equal((await data.listChapters(a.dir)).length,0);
    await menu();await wait(()=>js(()=>!!document.querySelector('[data-testid="legacy-import-confirm"]')),'explicit choice missing');await shot('legacy-destination-choice');
    await click('[data-testid="legacy-import-confirm"]');await wait(()=>js(()=>document.body.innerText.includes('旧缓存已导入：1 章。')),'receipt not shown');
    assert.equal(await data.readChapterRaw(a.dir,'chapter-001.md'),'旧缓存正文：在确认归属后保存。');assert.equal(await data.readStyleMemory(a.dir),'旧文风');await shot('legacy-import-receipt');pass('explicit_choice_imports_and_formally_reads_back');
    console.log('UI_IMPORT_STATE', JSON.stringify(await js(async()=>{const active=await window.mana.novel.active();return {active,metas:await window.mana.novel.listChapterMetas(active.id)};})));
    await click('[data-testid="workspace-switcher-trigger"]');
    await wait(()=>js(()=>!!document.querySelector('[data-chapter-file="chapter-001.md"]')),'imported chapter not listed');
    await click('[data-chapter-file="chapter-001.md"]');
    await wait(()=>js(()=>window.__manaChapterEditorView?.state.doc.toString()==='旧缓存正文：在确认归属后保存。'),'imported chapter not readable from tree');
    await shot('legacy-imported-chapter-open');pass('imported_chapter_appears_and_opens_without_project_switch');
    await js(()=>{localStorage.removeItem('mana-chapters-v1');localStorage.removeItem('mana-style-memory-v1');});
    const beforeResume=resumedCalls;
    await menu();await click('[data-testid="legacy-import-resume"]');
    await wait(async()=>resumedCalls>beforeResume,'saved source snapshot not resumed');
    assert.equal(await data.readChapterRaw(a.dir,'chapter-001.md'),'旧缓存正文：在确认归属后保存。');
    await shot('legacy-resumed-without-browser-cache');pass('explicit_resume_uses_host_source_when_browser_cache_is_absent');
    await js(()=>{localStorage.setItem('mana-chapters-v1',JSON.stringify([{content:'旧缓存正文：在确认归属后保存。'}]));localStorage.setItem('mana-style-memory-v1','旧文风');});
    await click('[data-testid="workspace-switcher-trigger"]');
    await switchTo(b.id);await menu();await click('[data-testid="legacy-import-confirm"]');await wait(()=>js(()=>document.body.innerText.includes('此旧缓存已绑定其他作品')),'second claim not rejected');assert.equal((await data.listChapters(b.dir)).length,0);await shot('legacy-second-project-rejected');pass('second_project_rejected_with_original_cache_intact');
    await click('[data-testid="workspace-switcher-trigger"]');await switchTo(c.id);
    await wait(()=>js(()=>!!document.querySelector('[data-chapter-file="chapter-001.md"]')),'letter chapter missing');await click('[data-chapter-file="chapter-001.md"]');
    await wait(()=>js(text=>window.__manaChapterEditorView?.state.doc.toString()===text,letter),'letter stripped in editor');await shot('markdown-letter-visible');pass('ordinary_markdown_visible_intact_in_editor');
    await wait(()=>js(()=>!!document.querySelector('button[title="在编辑器中打开角色卡"]')),'character entry missing');await click('button[title="在编辑器中打开角色卡"]');
    await wait(()=>js(()=>!!document.querySelector('[aria-label="编辑角色卡 清空验证角色"]')),'character not shown');await click('[aria-label="编辑角色卡 清空验证角色"]');
    await wait(()=>js(()=>[...document.querySelectorAll('label')].some(el=>el.querySelector('span')?.textContent.trim()==='代表台词')),'character editor missing');
    await js(()=>{for(const name of ['别名（用顿号或换行分隔）','性格','代表台词','完整档案/备注']){const label=[...document.querySelectorAll('label')].find(el=>el.querySelector('span')?.textContent.trim()===name);if(!label)throw new Error('label '+name);const input=label.querySelector('input,textarea')||label.parentElement.querySelector('input,textarea');Object.getOwnPropertyDescriptor(input.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set.call(input,'');input.dispatchEvent(new Event('input',{bubbles:true}));}});
    await js(()=>{const button=[...document.querySelectorAll('button')].find(el=>el.textContent.trim()==='保存角色卡');if(!button)throw new Error('save missing');button.click();});
    await wait(async()=>{const card=await data.readCharacter(c.dir,'qa');return card.quotes===''&&card.personality===''&&card.bio===''&&card.aliases.length===0;},'explicit clears did not persist');
    await shot('character-explicit-clears-saved');pass('character_form_clear_survives_official_readback');
    const leadingBody='\n\n正文从第三行开始，前面的空行属于正文。';
    await data.writeChapter(c.dir,'chapter-002.md',leadingBody);
    await data.writeChapterWithMeta(c.dir,'chapter-002.md',leadingBody,{title:'保留正文空行'},{baseContent:leadingBody});
    await new Promise(resolve=>{win.webContents.once('did-finish-load',resolve);win.webContents.reload();});
    await wait(()=>js(()=>!!document.querySelector('[data-chapter-file="chapter-002.md"]')),'blank-line chapter missing');await click('[data-chapter-file="chapter-002.md"]');
    await wait(()=>js(text=>window.__manaChapterEditorView?.state.doc.toString()===text,leadingBody),'metadata wrapping removed body blank lines in editor');
    const edited=leadingBody+'\n作者继续补写。';
    await js(text=>{const view=window.__manaChapterEditorView;view.focus();view.dispatch({changes:{from:0,to:view.state.doc.length,insert:text}});},edited);
    await win.webContents.sendInputEvent({type:'keyDown',keyCode:'S',modifiers:[process.platform==='darwin'?'meta':'control']});await win.webContents.sendInputEvent({type:'keyUp',keyCode:'S'});
    await wait(async()=>await data.readChapter(c.dir,'chapter-002.md')===edited,'editor save lost initial body blank lines');
    await shot('frontmatter-body-leading-lines-saved');pass('metadata_wrap_editor_display_and_save_preserve_body_leading_lines');
    await fs.writeFile(path.join(out,'receipt.json'),JSON.stringify({checks,passed:true,muted:win.webContents.isAudioMuted(),at:new Date().toISOString()},null,2));
    console.log(`TEST_SUMMARY ${checks}/${checks} passed, 0 failed`); console.log('TEST_DONE');
    return {failed:0};
  } catch(error) {await shot('failure');await fs.writeFile(path.join(out,'failure.txt'),error.stack);throw error;} finally {migration.importLegacy=originalImport;}
}
module.exports={runSourceAuthorityUi};
