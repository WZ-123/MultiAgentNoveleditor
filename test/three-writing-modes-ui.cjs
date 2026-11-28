'use strict';
const {app,BrowserWindow}=require('electron'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const ROOT=path.resolve(__dirname,'..'),OUT=process.env.MANA_THREE_MODE_UI_EVIDENCE_DIR?path.resolve(process.env.MANA_THREE_MODE_UI_EVIDENCE_DIR):path.join(ROOT,'artifacts/chat-chain-audit/three-writing-modes-2026-10-24/ui');
app.commandLine.appendSwitch('mute-audio');if(process.platform==='darwin')app.setActivationPolicy('accessory');app.on('web-contents-created',(_,c)=>c.setAudioMuted(true));
let temp,win,fake,service;const receipt={passed:false,hidden:true,muted:true,narrativeOverride:process.env.MANA_NARRATIVE_STATE||null,checks:[],runs:[]};
const js=code=>win.webContents.executeJavaScript(code),pause=ms=>new Promise(r=>setTimeout(r,ms));
async function wait(code){const until=Date.now()+120000;while(Date.now()<until){if(await js(code))return;const r=[...service.runRecords.values()].at(-1);if(r?.status==='failed')throw Error(r.error);const scene=r?.roleplay;if(r?.status==='running'&&['paused','failed'].includes(scene?.status))throw Error(scene.phase+' '+scene.errorCode+' '+scene.error);await pause(100);}throw Error('UI timeout '+code);}
async function shot(name){await pause(200);await fs.writeFile(path.join(OUT,name+'.png'),(await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true})).toPNG());}
app.whenReady().then(async()=>{
 await fs.mkdir(OUT,{recursive:true});temp=await fs.mkdtemp(path.join(os.tmpdir(),'mana-three-modes-ui-'));process.env.MANA_USER_DATA_ROOT=path.join(temp,'data');process.env.MANA_AUTOMATED_TEST='1';app.setPath('userData',process.env.MANA_USER_DATA_ROOT);
 const data=require('../src/main/store/novelData'),novel=await require('../src/main/store/novels').createNovel({title:'三种写作模式验收',dir:path.join(temp,'novel')});await data.writeChapterWithMeta(novel.dir,'chapter-001.md','原始正文。',{}, {baseContent:''});for(const [id,name]of [['a','甲'],['b','乙'],['c','丙']])await data.writeCharacter(novel.dir,{id,name,personality:'谨慎'});await require('../src/main/store/appConfig').save({lastNovelId:novel.id,lastNovelDir:novel.dir});
 await data.writeChapterWithMeta(novel.dir,'chapter-002.md','另一章保持原文。',{}, {baseContent:''});
 const fixture=require('./fixtures/roleplay-provider').makeRoleplayProvider();
 fake=await require('./fixtures/fake-responses-server').createFakeResponsesServer({respond:body=>{const p=body.text?.format?.schema?.properties;if(p?.interactions)return {text:JSON.stringify({...(p.boundaryNarration?{boundaryNarration:{beforeFirst:true,afterLast:true}}:{}),interactions:[{id:'talk',participantRefs:['character:a','character:b'],requestQuote:'甲乙交谈',scopeStartQuote:'甲乙交谈',scopeEndQuote:'甲乙交谈',constraintQuotes:[],interactionReason:'相互回应',entryState:'在房中',exitCondition:'乙离开'}]})};if(p?.appendText){const scope=require('./fixtures/roleplay-provider').jsonObjects(body.input).find(value=>value.activeScope)?.activeScope;assert(scope,'standard writer must receive its boundary in the actual input');return {text:JSON.stringify({scope,appendText:'甲独自等候，听见门外脚步。',...(p.stateChanges?{readRequest:{resourceRefs:[],cursor:0},stateChanges:[],events:[{description:'门外响起脚步。',basis:'正文实际叙述',quote:'甲独自等候，听见门外脚步。',sourceEventIds:[],perceptions:[{recipient:'character:a',channel:'hearing',description:'听见门外脚步。',speechExcerpt:''}]}]}:{})})};}return fixture.respond(body);}});
 const model=require('../src/main/modelConfig');await model.saveCredential({id:'three',apiKey:'fixture'});await model.saveConnection({id:'three',name:'三模式结构夹具',credentialId:'three',baseUrl:fake.origin,templateId:'deepseek',auth:{mode:'bearer'},discovery:{status:'manual'},models:[{id:'deepseek-flash',name:'结构夹具'}]});await require('../src/main/index').initBackend();service=require('../src/main/codex-runtime').getCodexSessionService();for(const mode of ['responses','tools'])await service.verifyModel({connectionId:'three',modelId:'deepseek-flash',mode});await model.setActive({connectionId:'three',modelId:'deepseek-flash',reasoningEffort:null});
 win=new BrowserWindow({show:false,skipTaskbar:true,width:1440,height:1050,webPreferences:{preload:path.join(ROOT,'preload.js'),nodeIntegration:false,contextIsolation:true,sandbox:true,backgroundThrottling:false}});win.webContents.setAudioMuted(true);await win.loadFile(path.join(process.env.MANA_TEST_RENDERER_ROOT||path.join(ROOT,'dist'),'index.html'));await wait("!!document.querySelector('[data-testid=codex-input]')&&!document.querySelector('[data-testid=codex-input]').disabled");await wait("!!document.querySelector('[data-chapter-file=\"chapter-001.md\"]')");await js("document.querySelector('[data-chapter-file=\"chapter-001.md\"]').click()");
 assert.deepEqual(await js("[...document.querySelector('[data-testid=chat-writing-mode]').options].map(o=>[o.value,o.text])"),[['ordinary','标准写作'],['roleplay','全局角色驱动'],['auto_roleplay','自动角色驱动']]);receipt.checks.push('three visible modes');
 for(const mode of ['roleplay','auto_roleplay','ordinary','auto_roleplay','ordinary']){
  const inspectChild = mode==='auto_roleplay'&&receipt.runs.length===1;
  let releaseActors;
  if(inspectChild)fixture.setActorGate(new Promise(resolve=>{releaseActors=resolve;}));
  const baseline=await data.readChapter(novel.dir,'chapter-001.md');
  fixture.reset();fixture.setEmptyMemories(true);if(mode==='ordinary')fixture.startOrdinary();
  await js(`(()=>{const e=document.querySelector('[data-testid=chat-writing-mode]');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(e,${JSON.stringify(mode)});e.dispatchEvent(new Event('change',{bubbles:true}));})()`);await pause(200);
  const implicitMemory=mode==='auto_roleplay'&&receipt.runs.length===3;
  const memoryInstruction=implicitMemory?'':'不整理人物记忆，';
  const request='写当前章节：甲先独自等候，然后甲乙交谈，乙离开后甲独自回想。全篇完成后统一后处理，'+memoryInstruction+'展示差异让我批准。';
  await js(`(()=>{const e=document.querySelector('[data-testid=codex-input]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,${JSON.stringify(request)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`);await wait("!document.querySelector('button[aria-label=发送]').disabled");await js("document.querySelector('button[aria-label=发送]').click()");
  if(inspectChild){
   const card="[...document.querySelectorAll('[data-testid=roleplay-progress]')].at(-1)";
   try{
    await wait(card+"?.innerText.includes('交互小剧场 · 角色响应')");
    assert((await js(card+".innerText")).includes('第1轮'));
    await js(card+".querySelector('summary').click()");
    await wait(card+"?.querySelector('details[open]')?.innerText.includes('人物在门旁。')");
    await wait(card+"?.querySelector('details[open]')?.innerText.includes('第1轮导演指导与角色响应')");
    await js(card+".querySelector('details[open]').scrollIntoView({block:'center'})");
    await shot('active-theatre-record');
    receipt.checks.push('active theatre expands its own opening event while actors are still running');
   }finally{releaseActors();fixture.setActorGate(null);}
  }
  await wait("!!document.querySelector('[data-testid=codex-confirmation-card]')");
  const run=[...service.runRecords.values()].at(-1);assert.equal(run.executionMode,mode);const row={mode,runId:run.runId};receipt.runs.push(row);
  if(mode==='ordinary'){assert.equal(run.preparationStage.postwrite.phase,'completed');row.postwrite=run.preparationStage.postwrite;}
  else{const s=await require('../src/main/store/roleplaySessions').get(run.roleplay.id);row.session=s;assert.equal(s.postwrite.phase,'completed');assert.equal(s.protocolVersion,7);assert.equal(s.agencyVersion,2);assert.equal(s.postwrite.revisionCount,0);assert.equal(s.postwrite.reviews.length,1);assert.equal(s.taskConstraints.memoryUpdateRequired,implicitMemory);if(implicitMemory)assert.ok(s.taskConstraints.roleplayImplicitAbsentMemoryRefs?.length);assert.deepEqual(Object.keys(s.candidate.contents),['chapter:chapter-001.md']);if(mode==='auto_roleplay'){assert.equal(s.automaticProtocolVersion,5);assert.equal(s.deferredTheatreProse,true);assert.equal(s.theatres.length,1);assert.equal(s.theatres[0].session.sceneEntryInherited,true);assert.equal(s.theatres[0].session.agencyVersion,2);assert.equal(s.theatres[0].session.fragment.deferred,true);assert(!s.theatres[0].session.calls.some(c=>c.key.startsWith('author:')));assert.equal(s.theatres[0].session.status,'fragment_ready');assert(!s.theatres[0].session.postwrite);assert.equal(s.passageParts.length,3);}row.session=s;}
  await shot(mode+'-approval');assert.equal(await data.readChapter(novel.dir,'chapter-001.md'),baseline);
  const accept=receipt.runs.length>=4;await js(`[...document.querySelectorAll('[data-testid=codex-confirmation-card] button')].find(b=>b.innerText.includes('${accept?'确认写入':'拒绝'}')).click()`);await wait("!document.querySelector('button[aria-label=停止]')&&!document.querySelector('[data-testid=codex-confirmation-card]')");const saved=await data.readChapter(novel.dir,'chapter-001.md');if(accept){assert.notEqual(saved,baseline);row.formalReadback=saved;await js('location.reload()');await wait(`document.querySelector('[data-testid=chat-writing-mode]')?.value===${JSON.stringify(mode)}&&!document.querySelector('[data-testid=codex-input]').disabled`);assert.equal(await js("document.querySelector('[data-testid=chat-writing-mode]').value"),mode);await shot(mode+'-reloaded');}else assert.equal(saved,baseline);
  if(implicitMemory){
   const completed=await service.getRunState({runId:run.runId});
   assert.equal(completed.taskResult.goalVerified,true,JSON.stringify(completed.taskResult.checks));
   for(const id of ['a','b','c'])assert.equal(await data.characterMemoryExists(novel.dir,id),false);
   receipt.checks.push('default automatic theatre saves the chapter without creating empty character memory files');
  }
  const conversationId=run.conversationId;const thread=await require('../src/main/store/chatHistory').getThread(conversationId);assert.equal(thread.executionMode,mode);receipt.checks.push(mode+(accept?' accepted, formal readback and reload':' actual chat postwrite before approval, reject and persisted mode'));await fs.writeFile(path.join(OUT,'result.json'),JSON.stringify(receipt,null,2));
 }
 // Regenerate the first, rejected roleplay from a different chapter and mode.
 const original = receipt.runs[0];
 await js("document.querySelector('[data-chapter-file=\"chapter-002.md\"]').click()");
 const regenerate = `document.querySelector('[data-message-id="run-message-${original.runId}"] button[aria-label="重新生成回复"]')`;
 await wait(regenerate);
 fixture.reset();
 fixture.setEmptyMemories(true);
 await js(regenerate + '.click()');
 await wait("!!document.querySelector('[data-testid=codex-confirmation-card]')");
 const regenerated = [...service.runRecords.values()].at(-1);
 assert.notEqual(regenerated.runId,original.runId);
 assert.equal(regenerated.executionMode,'roleplay');
 assert.equal(regenerated.retryRequest.editorContext.chapterFileName,'chapter-001.md');
 const session = await require('../src/main/store/roleplaySessions').get(regenerated.roleplay.id);
 await js("[...document.querySelectorAll('[data-testid=codex-confirmation-card] button')].find(b=>b.innerText.includes('确认写入')).click()");
 await wait("!document.querySelector('button[aria-label=停止]')&&!document.querySelector('[data-testid=codex-confirmation-card]')");
 assert.equal(await data.readChapter(novel.dir,'chapter-001.md'),session.candidate.contents['chapter:chapter-001.md']);
 assert.equal(await data.readChapter(novel.dir,'chapter-002.md'),'另一章保持原文。');
 const thread = await require('../src/main/store/chatHistory').getThread(regenerated.conversationId);
 assert.equal(thread.executionMode,'ordinary');
 await shot('regenerated-original-chapter');
 receipt.checks.push('regeneration after switching chapter and mode saves original roleplay chapter only');
 receipt.passed=true;
}).catch(async error=>{receipt.error=error.stack;await shot('failure').catch(()=>{});process.exitCode=1;}).finally(async()=>{await fs.mkdir(OUT,{recursive:true});await fs.writeFile(path.join(OUT,'result.json'),JSON.stringify(receipt,null,2));await service?.dispose?.();if(win&&!win.isDestroyed())win.destroy();await fake?.close();if(temp)await fs.rm(temp,{recursive:true,force:true});app.exit(process.exitCode||0);});
