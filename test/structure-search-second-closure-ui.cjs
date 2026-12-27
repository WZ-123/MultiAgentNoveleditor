'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict');
const repo=path.resolve(__dirname,'..'),output=process.env.MANA_SECOND_CLOSURE_ARTIFACT_ROOT || path.join(repo,'artifacts/data-import-safety-audit/structure-search-2026-10-20/second-closure-fix');
// The fixture bootstrap loads this file before main registers its handlers.
// Delay only the selected desktop request or reply, outside all store locks.
const { ipcMain } = require('electron');
const novelIpc = require('../src/main/ipc/novel');
const register = novelIpc.registerNovelIpc;
let pending;
novelIpc.registerNovelIpc = () => {
  novelIpc.registerNovelIpc = register;
  const handle = ipcMain.handle;
  ipcMain.handle = function(channel, listener) {
    if (!['mana:novel:saveChapter', 'mana:novel:commitManualDraft', 'mana:novel:readChapterSnapshot'].includes(channel)) {
      return handle.call(this, channel, listener);
    }
    return handle.call(this, channel, async (event, payload) => {
      const step = pending;
      if (!step || step.channel !== channel || !step.matches(payload)) return listener(event, payload);
      pending = null; // A second read or save must go through immediately.
      if (step.before) {
        await step.hold();
        return listener(event, payload);
      }
      const result = await listener(event, payload);
      await step.hold(result);
      return result;
    });
  };
  try { register(); } finally { ipcMain.handle = handle; }
};

async function bounded(label, action) {
  let timer;
  try {
    return await Promise.race([
      action(),
      new Promise((_, reject) => { timer = setTimeout(() => reject(Error('timeout: ' + label)), 18000); }),
    ]);
  } finally { clearTimeout(timer); }
}

async function pauseIpc(channel, matches, trigger, during) {
  let enter, release;
  const entered = new Promise(resolve => { enter = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const before = channel === 'commitManualDraft';
  pending = { channel: 'mana:novel:' + channel, matches, before, hold(result) { enter(result); return gate; } };
  try {
    await trigger();
    const result = await bounded(channel + (before ? ' request' : ' receipt'), () => entered);
    if (!before) assert.equal(result.ok, true, channel + ': ' + result.error);
    await bounded(channel + ' concurrent operation', () => during(result?.value));
  } finally {
    pending = null;
    release();
  }
}

async function runStructureSearchUi(win){
 const data=require(path.join(repo,'src/main/store/novelData')),novels=require(path.join(repo,'src/main/store/novels')),bridge=require(path.join(repo,'src/main/lan/ipcBridge'));
 win.webContents.on('console-message',(_e,level,message)=>{if(level>=2)console.log('RENDERER',message);});
 const originalRead=data.readChapter; const originalSnapshot=data.readChapterWithMeta; const evidence=[];
 const sleep=ms=>new Promise(r=>setTimeout(r,ms));
 const js=async(fn,...args)=>{const r=await win.webContents.executeJavaScript(`(async()=>{try{return {value:await (${fn.toString()})(...${JSON.stringify(args)})}}catch(e){return {error:e.stack}}})()`);if(r.error)throw Error(r.error);return r.value;};
 const wait=async(fn,label)=>{const end=Date.now()+18000;while(Date.now()<end){if(await fn())return;await sleep(60);}throw Error(label);};
 const click=async s=>{await wait(()=>js(s=>!!document.querySelector(s),s),'missing '+s);await js(s=>document.querySelector(s).click(),s);};
 const text=()=>js(()=>document.body.innerText);
 const shot=async name=>{for(let i=0;i<3;i++){try{await sleep(250);await fs.writeFile(path.join(output,name+'.png'),(await win.capturePage()).toPNG());return;}catch(e){if(i===2)throw e;}}};
 const structure={version:2,volumes:[{id:'v1',name:'删除目标卷',sections:[{id:'s1',name:'删除目标节',chapterFiles:['chapter-001.md']}]},{id:'v2',name:'保留卷',sections:[{id:'s2',name:'保留节',chapterFiles:['chapter-002.md']}]},{id:'empty',name:'空卷',sections:[]}]};
 const root=process.env.MANA_USER_DATA_ROOT;
 async function fixture(name,body='原始正文'){const n=await novels.createNovel({title:name,dir:path.join(root,name)});await data.writeChapterWithMeta(n.dir,'chapter-001.md',body,{volume:1,section:1});await data.writeChapterWithMeta(n.dir,'chapter-002.md','保留正文',{volume:2,section:1});await novels.saveNovelMeta(n.id,{structure});return n;}
 const reload=()=>bounded('renderer reload',()=>new Promise(r=>{win.webContents.once('did-finish-load',r);win.webContents.reload();}));
 const setInput=(selector,value)=>js((s,v)=>{const el=document.querySelector(s);Object.getOwnPropertyDescriptor(el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set.call(el,v);el.dispatchEvent(new Event('input',{bubbles:true}));},selector,value);
 async function switchTo(id){await click('[data-testid="workspace-switcher-trigger"]');await click(`[data-novel-id="${id}"] [data-testid="switch-novel"]`);await wait(async()=>(await require(path.join(repo,'src/main/store/appConfig')).load()).lastNovelId===id,'switch incomplete');await wait(()=>js(()=>!!document.querySelector('[data-volume-id="v1"]')),'tree missing');await sleep(250);}
 async function remoteDelete(n){const r=await bridge.invoke('mana:novel:deleteStructure',{id:n.id,request:{volumeId:'v1',baseStructure:structure,chapterFiles:['chapter-001.md'],confirmed:true,commandId:crypto.randomUUID()}});assert.equal(r.ok,true,JSON.stringify(r));return r.value;}
 const record=(id,value)=>{evidence.push({id,...value});console.log('TEST_PASS fixed_counterexample '+id);};

 const controls=[];

 try{
  assert.equal(win.webContents.isAudioMuted(),true);
  const restore=await fixture('audit-restore-ack',''),navigation=await fixture('audit-pending-navigation'),lazy=await fixture('audit-lazy-load-race'),timeline=await fixture('audit-semantic-timeline');
  await data.writeCharacter(navigation.dir,{id:'early',name:'原始前排人物',background:'原始资料'});
  await data.writeCharacter(navigation.dir,{id:'target',name:'搜索目标人物',background:'目标资料'});
  await reload();await wait(()=>js(()=>!!document.querySelector('[data-testid="workspace-switcher-trigger"]')),'workspace');await switchTo(restore.id);
  await click('[data-chapter-file="chapter-001.md"]');await wait(()=>js(()=>!!window.__manaChapterEditorView),'editor');
  const draft='恢复回执之前再次删除的本地草稿';
  await js(value=>{const v=window.__manaChapterEditorView;v.dispatch({changes:{from:0,to:v.state.doc.length,insert:value}});},draft);
  await remoteDelete(restore);await wait(async()=>(await text()).includes('恢复已删除章节'),'recovery dialog');
  await sleep(2300);assert.equal((await originalSnapshot(restore.dir,'chapter-001.md')).exists,false);controls.push({id:'RA-02-original-trigger',waitMs:2300,ordinaryAutosaveRecreated:false,deletedDraftDialogVisible:true});
  let during, secondDelete;
  await pauseIpc('saveChapter',
    p => p.id === restore.id && p.name === 'chapter-001.md' && p.options?.revisionLabel === '明确恢复已删除章节草稿',
    () => js(()=>[...document.querySelectorAll('button')].find(e=>e.textContent.trim()==='恢复已删除章节').click()),
    async () => {
      during = await originalSnapshot(restore.dir, 'chapter-001.md');
      assert.equal(during.content, draft);
      secondDelete = await bridge.invoke('mana:novel:deleteChapter', {id:restore.id,name:'chapter-001.md',options:{confirmed:true,commandId:crypto.randomUUID()}});
      assert.equal(secondDelete.ok,true,JSON.stringify(secondDelete));
      await sleep(180);
    });
  await wait(async()=>(await text()).includes('恢复后的章节再次变化'),'restore conflict feedback');
  await sleep(300);const after=await originalSnapshot(restore.dir,'chapter-001.md');
  const dialogVisible=(await text()).includes('恢复已删除章节'),uiFile=await js(()=>!!document.querySelector('[data-chapter-file="chapter-001.md"]'));
  assert.equal(after.exists,false);assert.equal(dialogVisible,true);assert.equal(uiFile,false);assert.equal((await text()).includes(draft),true);assert.equal((await text()).includes('草稿已明确恢复为未分组章节'),false);
  const revisions=await data.listChapterRevisions(restore.dir,'chapter-001.md');await shot('restore-ack-after-redelete');
  record('RC-01',{during,after,dialogVisible,uiFile,secondDelete:secondDelete.value,revisions,outcome:'redelete rejects recovery success and retains original draft with a retry action'});
  await sleep(3100);
  await js(()=>[...document.querySelectorAll('button')].find(e=>e.textContent.trim()==='恢复已删除章节').click());
  await wait(async()=>{const value=await text();if(value.includes('冲突处理失败'))throw Error('retry feedback: '+value);return value.includes('草稿已明确恢复为未分组章节');},'explicit retry did not finish');
  await wait(()=>js(()=>!!document.querySelector('[data-chapter-file="chapter-001.md"]')),'recovered node missing');
  assert.equal((await originalSnapshot(restore.dir,'chapter-001.md')).content,draft);await click('[data-chapter-file="chapter-001.md"]');await wait(()=>js(value=>window.__manaChapterEditorView?.state.doc.toString()===value,draft),'restored editor readback');await shot('recovery-retry-formal-readback');
  controls.push({id:'recovery-retry',formal:await originalSnapshot(restore.dir,'chapter-001.md'),editor:await js(()=>window.__manaChapterEditorView.state.doc.toString())});
  await reload();await wait(()=>js(()=>!!document.querySelector('[data-testid="workspace-switcher-trigger"]')),'workspace after reload');await switchTo(navigation.id);
  await click('button[title="在编辑器中打开角色卡"]');await click('[data-testid="data-tab-edit"]');await wait(()=>js(()=>!!document.querySelector('[data-testid="data-tab-editor-textarea"]')),'advanced draft');
  const originalText=await js(()=>document.querySelector('[data-testid="data-tab-editor-textarea"]').value),localText=originalText.replace('原始前排人物','前排人物本地草稿');await setInput('[data-testid="data-tab-editor-textarea"]',localText);
  const pauseCharacterCommit = during => pauseIpc('commitManualDraft',
    p => p.id === navigation.id && p.draft?.dataType === 'characters',
    () => click('[data-testid="data-tab-save"]'), during);
  await pauseCharacterCommit(async () => {
    await click('[title="搜索"]');await wait(()=>js(()=>!!document.querySelector('#search-input')),'search input');await setInput('#search-input','搜索目标人物');
    await wait(()=>js(()=>!!document.querySelector('[data-testid="search-result"]')),'search hit');await click('[data-testid="search-result"]');
    await wait(()=>js(()=>!!document.querySelector('[data-resource-id="target"]')),'target first shown');await shot('target-visible-before-pending-save-rejection');
    await data.writeCharacter(navigation.dir,{...(await data.readCharacter(navigation.dir,'early')),name:'前排人物并发正式修改'});
  });
  await wait(async()=>(await text()).includes('保存失败'),'real stale draft failure');
  const targetVisible=await js(()=>!!document.querySelector('[data-resource-id="target"]'));
  assert.equal(targetVisible,true);assert.equal(await js(()=>!!document.querySelector('[data-testid="data-tab-editor-textarea"]')),false);
  const diskEarly=await data.readCharacter(navigation.dir,'early');assert.equal(diskEarly.name,'前排人物并发正式修改');await shot('target-retained-after-pending-save-rejection');
  await click('[data-testid="resume-data-draft"]');await wait(()=>js(()=>!!document.querySelector('[data-testid="data-tab-editor-textarea"]')),'return original draft');
  const draftAfter=await js(()=>document.querySelector('[data-testid="data-tab-editor-textarea"]').value);assert.equal(draftAfter,localText);await shot('conflicted-original-draft-resumed');
  record('RC-02',{targetVisible,draftPreserved:draftAfter===localText,diskEarly,outcome:'late real version failure reports feedback while keeping target visible; return preserves exact draft and original baseline'});

  // Resume must retain its original baseline: the same conflicting draft still
  // rejects, rather than silently adopting the concurrent formal version.
  await click('[data-testid="data-tab-save"]');await sleep(150);await wait(async()=>(await text()).includes('保存失败'),'resumed draft baseline lost');
  assert.equal((await data.readCharacter(navigation.dir,'early')).name,'前排人物并发正式修改');
  await js(()=>[...document.querySelectorAll('[data-testid="data-tab-editor"] button')].find(button=>button.textContent.includes('取消')).click());
  await click('[data-testid="data-tab-edit"]');await wait(()=>js(()=>!!document.querySelector('[data-testid="data-tab-editor-textarea"]')),'fresh baseline draft');
  const freshText=await js(()=>document.querySelector('[data-testid="data-tab-editor-textarea"]').value);await setInput('[data-testid="data-tab-editor-textarea"]',freshText.replace('原始资料','本轮明确保存资料'));
  await pauseCharacterCommit(async () => {
    await click('[data-testid="search-result"]');
    await wait(()=>js(()=>!!document.querySelector('[data-resource-id="target"]')),'target during successful pending save');
  });
  await wait(async()=>(await data.readCharacter(navigation.dir,'early')).background==='本轮明确保存资料','formal successful card save');await sleep(200);
  assert.equal(await js(()=>!!document.querySelector('[data-resource-id="target"]')),true);assert.equal(await js(()=>!!document.querySelector('[data-testid="data-tab-editor-textarea"]')),false);await shot('target-retained-after-successful-save');
  controls.push({id:'successful-save-navigation',formal:await data.readCharacter(navigation.dir,'early'),targetVisible:true});

  await reload();await wait(()=>js(()=>!!document.querySelector('[data-testid="workspace-switcher-trigger"]')),'workspace lazy');await switchTo(lazy.id);
  const typed='真实新输入不得被旧懒加载覆盖';
  await pauseIpc('readChapterSnapshot',
    p => p.id === lazy.id && p.name === 'chapter-001.md',
    () => click('[data-chapter-file="chapter-001.md"]'),
    async snapshot => {
      assert.equal(snapshot.content, '原始正文');
      const remoteSave=await bridge.invoke('mana:novel:saveChapter',{id:lazy.id,name:'chapter-001.md',content:'远端新正文',metadata:{title:'远端新标题'},options:{expectedExists:true,baseContent:'原始正文',createRevision:false}});assert.equal(remoteSave.ok,true);
      await wait(async()=>{await click('[data-chapter-file="chapter-001.md"]');return js(()=>window.__manaChapterEditorView?.state.doc.toString()==='远端新正文');},'second open after snapshot');
      await js(value=>{const v=window.__manaChapterEditorView;v.dispatch({changes:{from:0,to:v.state.doc.length,insert:value}});},typed);
      assert.equal(await js(()=>window.__manaChapterEditorView.state.doc.toString()),typed);await shot('lazy-race-before-release');
  });
  await sleep(200);assert.equal(await js(()=>window.__manaChapterEditorView.state.doc.toString()),typed);
  await sleep(2400);const afterText=await text(),editorText=await js(()=>window.__manaChapterEditorView?.state.doc.toString()),formal=await originalRead(lazy.dir,'chapter-001.md');
  assert.equal(editorText,typed);assert.equal(formal,typed);assert.equal(afterText.includes('保存冲突'),false);await shot('lazy-race-keeps-new-typing');
  record('RC-04',{typed,editorText,formal,typedStillVisible:afterText.includes(typed),feedback:afterText,outcome:'late lazy read cannot replace new input; ordinary autosave and formal readback contain that input'});

  await fs.writeFile(path.join(timeline.dir,'timeline/events.jsonl'),JSON.stringify({id:'good',description:'应保留命中'})+'\n'+JSON.stringify({id:'bad',description:123,participants:['命中']})+'\n');
  await reload();await wait(()=>js(()=>!!document.querySelector('[data-testid="workspace-switcher-trigger"]')),'workspace timeline');await switchTo(timeline.id);
  await click('[title="搜索"]');await wait(()=>js(()=>!!document.querySelector('#search-input')),'timeline search input');await setInput('#search-input','命中');await js(()=>[...document.querySelectorAll('button')].find(e=>e.textContent.trim()==='时间线').click());
  await wait(()=>js(()=>!!document.querySelector('[data-testid="search-failures"]')),'semantic timeline failure');
  const response=await js(async id=>window.mana.novel.search(id,'命中',{categories:['timeline']}),timeline.id);assert.equal(response.status,'partial');assert.equal(response.results.length,1);assert.equal(response.failures.some(f=>f.line===2&&f.code==='invalid_record'),true);assert.equal(await js(()=>!!document.querySelector('[data-testid="search-result"]')),true);await shot('semantic-timeline-preserves-valid-neighbor');
  record('RC-03',{response,validNeighborLost:false,outcome:'semantic invalid record is diagnosed by physical line; valid neighbor remains searchable'});
  await click('[data-testid="search-result"]');await wait(async()=>(await text()).includes('时间线 (2)'),'timeline navigation');assert.equal((await text()).includes('应保留命中'),true);await shot('timeline-navigation-formal-readback');
  await fs.writeFile(path.join(output,'ui-results.json'),JSON.stringify({muted:win.webContents.isAudioMuted(),controls,evidence},null,2));console.log(`TEST_SUMMARY ${evidence.length}/${evidence.length} fixed counterexamples passed, 0 failed; isolated real UI and formal readback`);console.log('TEST_DONE');return {failed:0};
 }catch(e){await fs.writeFile(path.join(output,'ui-failure.txt'),e.stack);await shot('probe-failure').catch(()=>{});throw e;}
}
module.exports={runStructureSearchUi};
