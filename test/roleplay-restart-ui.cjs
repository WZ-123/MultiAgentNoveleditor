'use strict';
const {app,BrowserWindow}=require('electron');
const fs=require('node:fs/promises');
const path=require('node:path');
const assert=require('node:assert/strict');
const ROOT=path.resolve(__dirname,'..'),shared=process.env.MANA_ROLEPLAY_RESTART_ROOT,phase=process.env.MANA_ROLEPLAY_RESTART_PHASE;
const out=path.resolve(process.env.MANA_ROLEPLAY_RESTART_OUT);let win,service,fake;const checks=[];
app.commandLine.appendSwitch('mute-audio');if(process.platform==='darwin')app.setActivationPolicy('accessory');
app.on('web-contents-created',(_,contents)=>contents.setAudioMuted(true));
const js=code=>win.webContents.executeJavaScript(code);
const pass=text=>{checks.push(text);console.log('TEST_PASS '+text);};
async function wait(expression){const deadline=Date.now()+120000;while(Date.now()<deadline){if(await js(`Boolean(${expression})`))return;const error=await js(`document.querySelector('[data-testid="codex-error"]')?.innerText`);if(error&&!error.startsWith('上次运行已停止'))throw new Error(error);await new Promise(r=>setTimeout(r,100));}throw new Error('timeout '+expression);}
async function shot(name){await js('new Promise(r=>{const timer=setTimeout(r,200);requestAnimationFrame(()=>requestAnimationFrame(()=>{clearTimeout(timer);r();}));})');await fs.writeFile(path.join(out,name+'.png'),(await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true})).toPNG());}
async function click(selector){await js(`document.querySelector(${JSON.stringify(selector)}).click()`);}
async function switchTo(id){await click('[data-testid="workspace-switcher-trigger"]');await wait(`document.querySelector('[data-novel-id="${id}"] [data-testid="switch-novel"]')`);await click(`[data-novel-id="${id}"] [data-testid="switch-novel"]`);await wait(`!document.querySelector('[data-novel-id="${id}"]')`);}
app.whenReady().then(async()=>{
 process.env.MANA_USER_DATA_ROOT=path.join(shared,'data');process.env.MANA_AUTOMATED_TEST='1';app.setPath('userData',process.env.MANA_USER_DATA_ROOT);await fs.mkdir(out,{recursive:true});
 const data=require('../src/main/store/novelData'),novels=require('../src/main/store/novels');let state;
 if(phase==='crash'){
  const novel=await novels.createNovel({title:'角色演绎重启原项目',dir:path.join(shared,'novel')});const other=await novels.createNovel({title:'隔离的另一个项目',dir:path.join(shared,'other')});
  await data.writeChapterWithMeta(novel.dir,'chapter-001.md','甲乙在屋里，丙正要离开。\n',{}, {baseContent:''});
  for(const [id,name,personality]of [['a','甲','谨慎'],['b','乙','沉稳'],['c','丙','直率']])await data.writeCharacter(novel.dir,{id,name,personality});
  await require('../src/main/store/appConfig').save({lastNovelId:novel.id,lastNovelDir:novel.dir});state={novel,other};
 }else state=JSON.parse(await fs.readFile(path.join(shared,'state.json'),'utf8'));
 const fixture=require('./fixtures/roleplay-provider').makeRoleplayProvider();if(phase==='crash')fixture.setActorGate(new Promise(()=>{}));
 const authorStarted=Promise.withResolvers();
 fake=await require('./fixtures/fake-responses-server').createFakeResponsesServer({port:state.fixturePort||0,respond:body=>{
  if(phase==='resume-interrupt'&&body.text?.format?.schema?.properties?.kind?.enum?.includes('draft')){
   authorStarted.resolve();return new Promise(()=>{});
  }
  return fixture.respond(body);
 }});
 const config=require('../src/main/modelConfig');await config.saveCredential({id:'rp',apiKey:'restart-fixture'});await config.saveConnection({id:'rp',name:'Restart fixture',credentialId:'rp',baseUrl:fake.origin,templateId:'deepseek',auth:{mode:'bearer'},discovery:{status:'manual'},models:[{id:'deepseek-flash',name:'Restart'}]});
 await require('../src/main/index').initBackend();service=require('../src/main/codex-runtime').getCodexSessionService();
 for(const mode of ['responses','tools'])await service.verifyModel({connectionId:'rp',modelId:'deepseek-flash',mode});await config.setActive({connectionId:'rp',modelId:'deepseek-flash',reasoningEffort:null});
 win=new BrowserWindow({show:false,skipTaskbar:true,width:1440,height:1000,webPreferences:{preload:path.join(ROOT,'preload.js'),nodeIntegration:false,contextIsolation:true,sandbox:true,backgroundThrottling:false}});
 await win.loadFile(path.join(process.env.MANA_TEST_RENDERER_ROOT||path.join(ROOT,'.cache/roleplay-dist'),'index.html'));await wait(`document.querySelector('[data-testid="chat-writing-mode"]')&&!document.querySelector('[data-testid="codex-input"]').disabled`);
 if(phase==='crash'){
  await wait(`document.querySelector('[data-chapter-file="chapter-001.md"]')`);
  pass('isolated project has loaded its chapter and chat controls');
  await js(`(()=>{const el=document.querySelector('[data-testid="chat-writing-mode"]');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(el,'roleplay');el.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await js(`(()=>{const el=document.querySelector('[data-testid="codex-input"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,'用角色扮演模式改写第1章，甲乙私聊，丙离场，作者整合后让我批准正文和三人记忆。');el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await wait(`!document.querySelector('button[aria-label="发送"]').disabled`);await click('button[aria-label="发送"]');await wait(`[...document.querySelectorAll('[data-testid="roleplay-progress"]')].at(-1)?.innerText.includes('角色响应')`);
  const run=[...service.activeRuns.values()].find(r=>r.executionMode==='roleplay');await service._checkpointRun(run.runId);const session=await require('../src/main/store/roleplaySessions').get(run.roleplay.id);
  state={...state,fixturePort:new URL(fake.origin).port,runId:run.runId,sessionId:session.id,setupCalls:session.calls.filter(c=>c.key==='setup'||c.key.startsWith('setup:')),pid:process.pid};await fs.writeFile(path.join(shared,'state.json'),JSON.stringify(state));await shot('before-host-exit');pass('actual UI reaches independent actor work and persists an unfinished checkpoint');
  await fs.writeFile(path.join(out,'crash.json'),JSON.stringify({passed:true,pid:process.pid,checks}));console.log('TEST_DONE');app.exit(0);return;
 }
 await wait(`document.querySelector('[data-testid="continue-task"]')`);const recovered=await service.getRunState({runId:state.runId});assert.equal(recovered.status,'interrupted');assert.equal(recovered.confirmation,null);assert.equal(recovered.roleplay.status,'interrupted');assert.notEqual(state.pid,process.pid);pass('new Electron host marks the interrupted run recoverable and invalidates old approvals');await wait(`document.querySelector('[data-testid="chat-writing-mode"]').value==='roleplay'&&document.body.innerText.includes('上次运行已停止')`);await shot('after-host-'+phase);
 await click('[data-testid="continue-task"]');await wait(`document.querySelector('[data-testid="codex-input"]').value.includes('继续未完成任务')`);await click('button[aria-label="发送"]');if(phase==='resume-interrupt'){
  await authorStarted.promise;
  const owner=[...service.activeRuns.values()].find(r=>r.executionMode==='roleplay');
  assert.equal(owner.continuedFromRunId,state.runId);
  await service._checkpointRun(owner.runId);
  const session=await require('../src/main/store/roleplaySessions').get(owner.roleplay.id);
  assert.equal(session.continuationOf.sessionId,state.sessionId);
  assert.ok(session.narrativeState.journal.some(row=>row.round>0));
  assert.deepEqual(session.calls.filter(c=>c.key==='setup'||c.key.startsWith('setup:')),state.setupCalls);
  Object.assign(state,{runId:owner.runId,sessionId:session.id,pid:process.pid,journal:session.narrativeState.journal,actorCalls:session.calls.filter(c=>c.key.startsWith('actor:'))});
  await fs.writeFile(path.join(shared,'state.json'),JSON.stringify(state));
  pass('first continuation settles the actors before a second host exit interrupts the author');
  await fs.writeFile(path.join(out,phase+'.json'),JSON.stringify({passed:true,pid:process.pid,checks}));console.log('TEST_DONE');app.exit(0);return;
 }
 await wait(`document.querySelector('[data-testid="codex-confirmation-card"]')`);
 const run=[...service.activeRuns.values()].find(r=>r.executionMode==='roleplay');assert.equal(run.continuedFromRunId,state.runId);const session=await require('../src/main/store/roleplaySessions').get(run.roleplay.id);assert.notEqual(session.id,state.sessionId);assert.equal(session.continuationOf.sessionId,state.sessionId);assert.ok(state.setupCalls.length);assert.deepEqual(session.calls.filter(c=>c.key==='setup'||c.key.startsWith('setup:')),state.setupCalls);pass('continue reuses completed director work and reconstructs missing actors in new native threads');
 assert.deepEqual(session.narrativeState.journal,state.journal);
 assert.deepEqual(session.calls.filter(c=>c.key.startsWith('actor:')),state.actorCalls);
 pass('second continuation preserves the accepted round and all actor call receipts');
 await switchTo(state.other.id);await wait(`document.querySelector('[data-testid="workspace-switcher-trigger"]')?.innerText.includes('隔离的另一个项目')`);await wait(`!document.querySelector('[data-testid="codex-confirmation-card"]')`);assert.equal(await data.readChapter(state.novel.dir,'chapter-001.md'),'甲乙在屋里，丙正要离开。\n');await shot('other-project-no-approval');pass('switching projects hides the original approval and never writes to the other novel');
 await switchTo(state.novel.id);await wait(`document.querySelector('[data-testid="codex-confirmation-card"]')`);await js(`[...document.querySelectorAll('[data-testid="codex-confirmation-card"] button')].find(b=>b.innerText.includes('确认写入')).click()`);await wait(`!document.querySelector('button[aria-label="停止"]')`);
 const finished=await service.getRunState({runId:run.runId});assert.equal(finished.status,'completed');assert.equal(finished.savedResources.length,4);assert.equal(new Set(finished.savedResources.map(r=>r.nativeItemId)).size,1);assert.notEqual(await data.readChapter(state.novel.dir,'chapter-001.md'),'甲乙在屋里，丙正要离开。\n');for(const id of ['a','b','c'])assert.ok((await data.readCharacterMemory(state.novel.dir,id)).factsKnown.length);const saved=await data.readChapter(state.novel.dir,'chapter-001.md');await js(`document.querySelector('[data-chapter-file="chapter-001.md"]')?.click()`);await wait(`document.querySelector('[data-testid="chapter-editor-compat-textarea"]')?.value===${JSON.stringify(saved)}`);pass('returning to the original project obtains fresh approval and atomically commits prose and all memories');await shot('restarted-saved');
 await fs.writeFile(path.join(out,'restore.json'),JSON.stringify({passed:true,pid:process.pid,checks}));console.log('TEST_DONE');await service.dispose();await fake.close();app.exit(0);
}).catch(async error=>{console.error(error);await fs.mkdir(out,{recursive:true});await fs.writeFile(path.join(out,phase+'.json'),JSON.stringify({passed:false,pid:process.pid,checks,error:error.stack}));if(service)await service.dispose().catch(()=>{});app.exit(1);});
