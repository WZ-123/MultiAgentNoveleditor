'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict');
const repo=path.resolve(__dirname,'..'),output=process.env.MANA_INTERLEAVING_ARTIFACT_ROOT || path.join(repo,'artifacts/data-import-safety-audit/structure-search-2026-10-20/interleaving-fix');
async function runStructureSearchUi(win){
 const data=require(path.join(repo,'src/main/store/novelData')),novels=require(path.join(repo,'src/main/store/novels')),bridge=require(path.join(repo,'src/main/lan/ipcBridge'));
 win.webContents.on('console-message',(_e,level,message)=>{if(level>=2)console.log('RENDERER',message);});
 const originalRead=data.readChapter; const originalSnapshot=data.readChapterWithMeta; const originalWrite=data.writeChapterWithMeta,originalSave=data.saveChapterWithRevision,originalWithRegisteredNovel=novels.withRegisteredNovel; const evidence=[],controls=[];
 const sleep=ms=>new Promise(r=>setTimeout(r,ms));
 const js=async(fn,...args)=>{const r=await win.webContents.executeJavaScript(`(async()=>{try{return {value:await (${fn.toString()})(...${JSON.stringify(args)})}}catch(e){return {error:e.stack}}})()`);if(r.error)throw Error(r.error);return r.value;};
 const wait=async(fn,label)=>{const end=Date.now()+18000;while(Date.now()<end){if(await fn())return;await sleep(60);}throw Error(label);};
 const click=async s=>{await wait(()=>js(s=>!!document.querySelector(s),s),'missing '+s);await js(s=>document.querySelector(s).click(),s);};
 const text=()=>js(()=>document.body.innerText);
 const shot=async name=>{for(let i=0;i<3;i++){try{await sleep(250);await fs.writeFile(path.join(output,name+'.png'),(await win.capturePage()).toPNG());return;}catch(e){if(i===2)throw e;}}};
 const structure={version:2,volumes:[{id:'v1',name:'删除目标卷',sections:[{id:'s1',name:'删除目标节',chapterFiles:['chapter-001.md']}]},{id:'v2',name:'保留卷',sections:[{id:'s2',name:'保留节',chapterFiles:['chapter-002.md']}]},{id:'empty',name:'空卷',sections:[]}]};
 const root=process.env.MANA_USER_DATA_ROOT;
 async function fixture(name,body='原始正文'){const n=await novels.createNovel({title:name,dir:path.join(root,name)});await originalWrite(n.dir,'chapter-001.md',body,{volume:1,section:1});await originalWrite(n.dir,'chapter-002.md','保留正文',{volume:2,section:1});await novels.saveNovelMeta(n.id,{structure});return n;}
 const reload=()=>new Promise(r=>{win.webContents.once('did-finish-load',r);win.webContents.reload();});
 const setInput=(selector,value)=>js((s,v)=>{const el=document.querySelector(s);Object.getOwnPropertyDescriptor(el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set.call(el,v);el.dispatchEvent(new Event('input',{bubbles:true}));},selector,value);
 async function switchTo(id){await click('[data-testid="workspace-switcher-trigger"]');await click(`[data-novel-id="${id}"] [data-testid="switch-novel"]`);await wait(async()=>(await require(path.join(repo,'src/main/store/appConfig')).load()).lastNovelId===id,'switch incomplete');const n=await novels.getNovelById(id);await wait(()=>js(title=>document.querySelector('[data-testid="workspace-switcher-trigger"]')?.innerText.includes(title),n.title),'project header');await sleep(350);}
 async function remoteDelete(n){const r=await bridge.invoke('mana:novel:deleteStructure',{id:n.id,request:{volumeId:'v1',baseStructure:structure,chapterFiles:['chapter-001.md'],confirmed:true,commandId:crypto.randomUUID()}});assert.equal(r.ok,true,JSON.stringify(r));return r.value;}
 const record=(id,value)=>{evidence.push({id,...value});console.log('TEST_PASS fixed_counterexample '+id);};

 const originalSend=win.webContents.send.bind(win.webContents);let releaseRead=()=>{},releaseCreation=()=>{},releaseDelete=()=>{};
 const writeResults=()=>fs.writeFile(path.join(output,'results.json'),JSON.stringify({muted:win.webContents.isAudioMuted(),controls,evidence},null,2));
 try{
  assert.equal(win.webContents.isAudioMuted(),true);
  const oldList=await fixture('audit-stale-tree-create'),aba=await fixture('audit-empty-incarnation',''),owner=await fixture('audit-deleted-draft-owner'),other=await fixture('audit-other-owner'),navigation=await fixture('audit-search-two-opens','导航命中一');await originalWrite(navigation.dir,'chapter-002.md','导航命中二',{volume:2,section:1});
  await reload();await wait(()=>js(()=>!!document.querySelector('[data-testid="workspace-switcher-trigger"]')),'workspace');await switchTo(oldList.id);
  await click('[data-chapter-file="chapter-001.md"]');await wait(()=>js(()=>!!window.__manaChapterEditorView),'editor');
  let enterRead;const entered=new Promise(r=>enterRead=r),gate=new Promise(r=>releaseRead=r);let held=false;
  data.readChapter=async(dir,name)=>{const value=await originalRead(dir,name);if(dir===oldList.dir&&name==='chapter-001.md'&&!held){held=true;enterRead();await gate;}return value;};
  await click('[title="从磁盘刷新章节列表"]');await entered;
  await js(()=>[...document.querySelectorAll('[data-section-id="s2"] button')].find(b=>b.textContent==='+章').click());
  await wait(async()=>(await originalSnapshot(oldList.dir,'chapter-003.md')).exists,'created file');
  await wait(()=>js(()=>!!document.querySelector('[data-chapter-file="chapter-003.md"]')),'created node');await sleep(500);
  const createdBefore={snapshot:await originalSnapshot(oldList.dir,'chapter-003.md'),meta:JSON.parse(await fs.readFile(path.join(oldList.dir,'novel.json'),'utf8')),ui:true};await shot('stale-tree-before-release');
  releaseRead();await sleep(600);
  const afterCreate={snapshot:await originalSnapshot(oldList.dir,'chapter-003.md'),meta:JSON.parse(await fs.readFile(path.join(oldList.dir,'novel.json'),'utf8')),ui:await js(()=>!!document.querySelector('[data-chapter-file="chapter-003.md"]')),text:await text()};await shot('stale-tree-after-release');
  assert.equal(afterCreate.ui,true);assert.equal(afterCreate.snapshot.exists,true);assert.equal(afterCreate.text.includes('该章节已被删除'),false);evidence.push({id:'RI-01',createdBefore,afterCreate,fixed:true});await writeResults();console.log('TEST_PASS RI-01 old tree cannot remove local creation');data.readChapter=originalRead;
  await click('[title="从磁盘刷新章节列表"]');await wait(()=>js(()=>!!document.querySelector('[data-chapter-file="chapter-003.md"]')),'manual refresh recovery');
  evidence[0].manualRefreshRecovered=true;await writeResults();
  // Reuse a deleted filename through the real +chapter path. A refresh during
  // its pending creation must preserve both the node and typing, then use the
  // creation receipt's generation for its subsequent autosave.
  const deletedNew=await bridge.invoke('mana:fs:deleteFile',{filePath:path.join(oldList.dir,'chapters/chapter-003.md')});assert.equal(deletedNew.ok,true);const deletedSnapshot=await originalSnapshot(oldList.dir,'chapter-003.md');assert.equal(deletedSnapshot.exists,false);assert.notEqual(deletedSnapshot.generation,'initial');await click('[title="从磁盘刷新章节列表"]');
  await wait(()=>js(()=>!document.querySelector('[data-chapter-file="chapter-003.md"]')),'deleted third node');
  if(await js(()=>!!document.querySelector('[data-testid="editor-save-conflict"]')))await js(()=>[...document.querySelectorAll('[data-testid="editor-save-conflict"] button')].find(b=>b.textContent==='放弃本地草稿').click());
  let creationEntered;const creationReady=new Promise(r=>creationEntered=r),creationGate=new Promise(r=>releaseCreation=r);let creationHeld=false;
  data.saveChapterWithRevision=async(dir,name,...args)=>{if(dir===oldList.dir&&name==='chapter-003.md'&&!creationHeld){creationHeld=true;creationEntered();await creationGate;}return originalSave(dir,name,...args);};
  await js(()=>[...document.querySelectorAll('[data-section-id="s2"] button')].find(b=>b.textContent==='+章').click());await creationReady;
  const creatingDraft='重新创建期间继续输入的草稿';await wait(()=>js(()=>!!window.__manaChapterEditorView),'new editor');await js(v=>{const e=window.__manaChapterEditorView;e.dispatch({changes:{from:0,to:e.state.doc.length,insert:v}});},creatingDraft);
  await click('[title="从磁盘刷新章节列表"]');await sleep(200);assert.equal(await js(()=>!!document.querySelector('[data-chapter-file="chapter-003.md"]')),true);
  releaseCreation();await wait(async()=>(await originalSnapshot(oldList.dir,'chapter-003.md')).content===creatingDraft,'reused creation autosave readback');await sleep(250);
  assert.equal(await js(()=>window.__manaChapterEditorView?.state.doc.toString()),creatingDraft);assert.equal(await js(()=>!!document.querySelector('[data-testid="editor-save-conflict"]')),false);await shot('pending-recreation-refresh-keeps-typing');
  controls.push({id:'pending-local-recreation-refresh',deletedViaFileBridge:deletedSnapshot,formal:await originalSnapshot(oldList.dir,'chapter-003.md'),editor:creatingDraft});await writeResults();console.log('TEST_PASS pending local recreation and refresh preserve typing');data.saveChapterWithRevision=originalSave;
  let deleteEntered;const deletionReady=new Promise(r=>deleteEntered=r),deletionGate=new Promise(r=>releaseDelete=r);let deleteHeld=false;
  novels.withRegisteredNovel=async(id,operation,...args)=>{const receipt=await originalWithRegisteredNovel(id,operation,...args);if(id===oldList.id&&receipt?.deleted===true&&receipt.name==='chapter-001.md'&&!deleteHeld){deleteHeld=true;deleteEntered();await deletionGate;}return receipt;};
  await js(()=>{window.confirm=()=>true;});await js(()=>document.querySelector('[data-chapter-file="chapter-001.md"]').parentElement.querySelector('button[title="删除章节"]').click());await deletionReady;
  await js(()=>[...document.querySelectorAll('[data-section-id="s2"] button')].find(b=>b.textContent==='+章').click());
  await wait(()=>js(()=>!!document.querySelector('[data-chapter-file="chapter-004.md"]')),'concurrent new chapter');const concurrentDraft='删除回执期间新建的正文';await js(v=>{const e=window.__manaChapterEditorView;e.dispatch({changes:{from:0,to:e.state.doc.length,insert:v}});},concurrentDraft);
  await wait(async()=>(await originalSnapshot(oldList.dir,'chapter-004.md')).content===concurrentDraft,'new chapter formal before delete receipt');releaseDelete();await wait(()=>js(()=>!document.querySelector('[data-chapter-file="chapter-001.md"]')),'single delete reflected');await sleep(250);
  assert.equal(await js(()=>!!document.querySelector('[data-chapter-file="chapter-004.md"]')),true);assert.equal((await originalSnapshot(oldList.dir,'chapter-001.md')).exists,false);assert.equal((await originalSnapshot(oldList.dir,'chapter-004.md')).content,concurrentDraft);
  const singleDeleteMeta=JSON.parse(await fs.readFile(path.join(oldList.dir,'novel.json'),'utf8'));assert.equal(singleDeleteMeta.structure.volumes.flatMap(v=>v.sections.flatMap(s=>s.chapterFiles)).includes('chapter-004.md'),true);await shot('single-delete-receipt-preserves-new-chapter');
  controls.push({id:'single-delete-late-receipt-keeps-concurrent-creation',formal:await originalSnapshot(oldList.dir,'chapter-004.md'),metadata:singleDeleteMeta});await writeResults();console.log('TEST_PASS late single-delete receipt preserves concurrent creation');novels.withRegisteredNovel=originalWithRegisteredNovel;



  await switchTo(aba.id);await click('[data-chapter-file="chapter-001.md"]');await wait(()=>js(()=>window.__manaChapterEditorView?.state.doc.toString()===''),'empty editor');
  const queued=[];win.webContents.send=(channel,...args)=>{if(channel==='mana:chapter:changed'&&args[0]?.novelId===aba.id){queued.push([channel,args]);return;}return originalSend(channel,...args);};
  const draft='旧身份的未保存文本不能写入新建空章节';await js(v=>{const e=window.__manaChapterEditorView;e.dispatch({changes:{from:0,to:e.state.doc.length,insert:v}});},draft);
  const deletion=await remoteDelete(aba);
  const recreate=await bridge.invoke('mana:novel:saveChapter',{id:aba.id,name:'chapter-001.md',content:'',metadata:{title:'新建资源',volume:1,section:1},options:{expectedExists:false,baseContent:'',createRevision:false}});assert.equal(recreate.ok,true,JSON.stringify(recreate));
  const newStructure={version:2,volumes:[{id:'v2',name:'保留卷',sections:[{id:'s2',name:'保留节',chapterFiles:['chapter-002.md','chapter-001.md']}]},{id:'empty',name:'空卷',sections:[]}]};await novels.saveNovelMeta(aba.id,{structure:newStructure});
  const beforeAuto=await originalSnapshot(aba.dir,'chapter-001.md');await sleep(2700);
  const afterAuto=await originalSnapshot(aba.dir,'chapter-001.md');const abaUi=await text();await shot('old-draft-blocked-at-recreated-resource');
  assert.equal(afterAuto.content,'');assert.equal(abaUi.includes(draft),true);assert.equal(abaUi.includes('保存冲突'),true);evidence.push({id:'RI-02',draft,deletion,recreate:recreate.value,beforeAuto,afterAuto,queuedEvents:queued.map(e=>e[1][0]),conflictShown:true,formalMeta:JSON.parse(await fs.readFile(path.join(aba.dir,'novel.json'),'utf8')),fixed:true});await writeResults();console.log('TEST_PASS RI-02 old generation cannot save into recreation');
  win.webContents.send=originalSend;for(const [channel,args]of queued)originalSend(channel,...args);await sleep(500);
  assert.equal((await originalSnapshot(aba.dir,'chapter-001.md')).content,'');assert.equal((await text()).includes(draft),true);
  await js(()=>[...document.querySelectorAll('[data-testid="editor-save-conflict"] button')].find(b=>b.textContent==='保留我的版本并保存').click());
  await wait(async()=>(await originalSnapshot(aba.dir,'chapter-001.md')).content===draft,'explicit decision formal write');await wait(()=>js(()=>!document.querySelector('[data-testid="editor-save-conflict"]')),'conflict resolved');await shot('recreated-resource-after-explicit-decision');
  evidence[1].explicitDecision=await originalSnapshot(aba.dir,'chapter-001.md');await writeResults();

  await reload();await wait(()=>js(()=>!!document.querySelector('[data-testid="workspace-switcher-trigger"]')),'workspace reload');await switchTo(owner.id);await click('[data-chapter-file="chapter-001.md"]');await wait(()=>js(()=>window.__manaChapterEditorView?.state.doc.toString()==='原始正文'),'owner editor');
  const retained='切项目后仍须能返回恢复的草稿';await js(v=>{const e=window.__manaChapterEditorView;e.dispatch({changes:{from:0,to:e.state.doc.length,insert:v}});},retained);await remoteDelete(owner);await wait(async()=>(await text()).includes('恢复已删除章节'),'deleted draft conflict');await shot('deleted-draft-before-project-switch');
  const opened=await bridge.invoke('mana:novel:open',{id:other.id});assert.equal(opened.ok,true,JSON.stringify(opened));
  await wait(async()=>(await require(path.join(repo,'src/main/store/appConfig')).load()).lastNovelId===other.id,'new project');await sleep(400);
  assert.equal(await js(()=>!!document.querySelector('[data-testid="editor-save-conflict"]')),false);
  await switchTo(owner.id);await sleep(700);
  const ownerRestored={id:'RI-03',modalReappears:await js(()=>!!document.querySelector('[data-testid="editor-save-conflict"]')),draftWasShownBeforeSwitch:retained,text:await text(),formal:await originalSnapshot(owner.dir,'chapter-001.md')};assert.equal(ownerRestored.modalReappears,true);assert.equal(ownerRestored.text.includes(retained),true);assert.equal(ownerRestored.formal.exists,false);ownerRestored.fixed=true;console.log('TEST_PASS RI-03 retained draft returns with its project');await shot('retained-draft-after-project-roundtrip');evidence.push(ownerRestored);await writeResults();
  await js(()=>[...document.querySelectorAll('[data-testid="editor-save-conflict"] button')].find(b=>b.textContent==='恢复已删除章节').click());
  await wait(()=>js(()=>!document.querySelector('[data-testid="editor-save-conflict"]')),'recovery completed');await wait(()=>js(()=>!!document.querySelector('[data-chapter-file="chapter-001.md"]')),'recovery node');
  assert.equal((await originalSnapshot(owner.dir,'chapter-001.md')).content,retained);await click('[data-chapter-file="chapter-001.md"]');await wait(()=>js(v=>window.__manaChapterEditorView?.state.doc.toString()===v,retained),'recovery editor exact');await shot('project-return-recovery-formal-readback');
  evidence[2].recovered=await originalSnapshot(owner.dir,'chapter-001.md');await writeResults();
  await reload();await wait(()=>js(()=>!!document.querySelector('[data-testid="workspace-switcher-trigger"]')),'workspace navigation');await switchTo(navigation.id);
  await click('[title="搜索"]');await wait(()=>js(()=>!!document.querySelector('#search-input')),'search input');await setInput('#search-input','导航命中');
  await wait(()=>js(()=>document.querySelectorAll('[data-testid="search-result"]').length>=2),'two hits');
  let releaseNavigation,enterNavigation;const navEntered=new Promise(r=>enterNavigation=r),navGate=new Promise(r=>releaseNavigation=r);let navHeld=false;
  data.readChapterWithMeta=async(dir,name)=>{const value=await originalSnapshot(dir,name);if(dir===navigation.dir&&name==='chapter-001.md'&&!navHeld){navHeld=true;enterNavigation();await navGate;}return value;};
  await js(()=>[...document.querySelectorAll('[data-testid="search-result"]')].find(b=>b.innerText.includes('导航命中一')).click());await navEntered;
  await js(()=>[...document.querySelectorAll('[data-testid="search-result"]')].find(b=>b.innerText.includes('导航命中二')).click());await wait(()=>js(()=>window.__manaChapterEditorView?.state.doc.toString()==='导航命中二'),'second target visible');await shot('search-second-target-before-old-return');
  releaseNavigation();await sleep(450);const finalEditor=await js(()=>window.__manaChapterEditorView?.state.doc.toString());await shot('search-latest-target-retained');
  assert.equal(finalEditor,'导航命中二');evidence.push({id:'RI-04',clickedOrder:['chapter-001.md','chapter-002.md'],beforeRelease:'导航命中二',afterRelease:finalEditor,formal:[await originalSnapshot(navigation.dir,'chapter-001.md'),await originalSnapshot(navigation.dir,'chapter-002.md')],fixed:finalEditor==='导航命中二'});await writeResults();console.log('TEST_PASS RI-04 latest search navigation wins');data.readChapterWithMeta=originalSnapshot;
  console.log('TEST_SUMMARY 4/4 fixed interleaving counterexamples passed, 0 failed');console.log('TEST_DONE');return {failed:0};
 }catch(e){await writeResults();await fs.writeFile(path.join(output,'failure.txt'),e.stack);await shot('probe-failure').catch(()=>{});throw e;}
 finally{releaseRead();releaseCreation();releaseDelete();novels.withRegisteredNovel=originalWithRegisteredNovel;data.saveChapterWithRevision=originalSave;data.readChapter=originalRead;data.readChapterWithMeta=originalSnapshot;win.webContents.send=originalSend;}
}
module.exports={runStructureSearchUi};
