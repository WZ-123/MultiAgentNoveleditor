'use strict';
// Real provider, production renderer/IPC/runtime, temporary novel and credentials.
const {app,BrowserWindow}=require('electron');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const assert=require('node:assert/strict');
const ROOT=path.resolve(__dirname,'..');
const out=path.resolve(process.env.MANA_REFERENCE_EVIDENCE_DIR||'artifacts/chat-chain-audit/delivery-flow-2026-10-21/live-ui');
const request='第24章的莉音对话完全缺少女性应有的性吸引力，像个机器人';
const neighbour='傍晚我和莉音从书店回来。她替我拿着那本诗集，进门时说夜里有事要谈。我们已经交往半年。\n';
const initial='莉音在窗边放下两杯茶。\n\n“你来了。”她说。\n\n“在等我？”\n\n“是。请坐。”她把另一杯推到我面前。\n';
let temp,win,service;
const receipt={checks:[],executions:[],provider:'DeepSeek',realProvider:true};
app.commandLine.appendSwitch('mute-audio');
if(process.platform==='darwin')app.setActivationPolicy('accessory');
app.on('web-contents-created',(_,contents)=>contents.setAudioMuted(true));
function pass(name){receipt.checks.push(name);console.log('TEST_PASS '+name);}
async function wait(expression,timeout=600000){
 const started=Date.now();while(Date.now()-started<timeout){
  if(await win.webContents.executeJavaScript(`Boolean(${expression})`))return;
  const error=await win.webContents.executeJavaScript(`document.querySelector('[data-testid="codex-error"]')?.innerText||''`);
  if(error)throw new Error('UI: '+error);
  await new Promise(r=>setTimeout(r,150));
 }throw new Error('UI timeout: '+expression);
}
async function shot(name){
 // Background QA must never show, activate, or focus a test window.
 await win.webContents.executeJavaScript('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
 await fs.writeFile(path.join(out,name+'.png'),(await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true})).toPNG());
}
async function send(text){
 await wait(`document.querySelector('[data-testid="codex-input"]') && !document.querySelector('[data-testid="codex-input"]').disabled`);
 await win.webContents.executeJavaScript(`(()=>{const el=document.querySelector('[data-testid="codex-input"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,${JSON.stringify(text)});el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
 await wait(`!document.querySelector('button[aria-label="发送"]').disabled`);
 await win.webContents.executeJavaScript(`document.querySelector('button[aria-label="发送"]').click()`);
}
async function approveAndFinish(novel, data, label) {
 const first=[...service.pendingConfirmations.values()].find(p=>p.run.entry?.id===novel.id);
 assert.ok(first,'approval must be pending');
 const runId=first.run.runId;let lastId=[...service.pendingConfirmations].find(([,p])=>p===first)[0];
 await win.webContents.executeJavaScript(`[...document.querySelectorAll('[data-testid="codex-confirmation-card"] button')].find(b=>b.innerText.includes('确认写入')).click()`);
 const deadline=Date.now()+600000;let additional=0;
 while(Date.now()<deadline) {
  const record=service.runRecords.get(runId);
  if(record?.status==='completed') {
   await wait(`!document.querySelector('[data-testid="codex-confirmation-card"]') && !document.querySelector('button[aria-label="停止"]')`);
   return;
  }
  if(['failed','interrupted'].includes(record?.status))throw new Error('Approved run ended '+record.status+': '+record.error);
  const next=[...service.pendingConfirmations].find(([key,p])=>p.run.runId===runId&&key!==lastId);
  if(next) {
   assert.ok(++additional<=4,'writing did not settle within four additional reviewed proposals');
   assert.equal(record.confirmation?.arguments?.candidateReview?.decision,'ready');
   assert.ok(next[1].nativeChanges.every(change=>change.resourceRef==='chapter:chapter-024.md'),'additional approval must stay within the requested chapter');
   await wait(`document.querySelector('[data-testid="codex-confirmation-card"]') && ![...document.querySelectorAll('[data-testid="codex-confirmation-card"] button')].some(b=>b.disabled)`);
   const before=await data.readChapter(novel.dir,'chapter-024.md');
   assert.ok(next[1].evidence.every(change=>change.beforeContent===before),'additional diff must be based on the actual saved version');
   await win.webContents.executeJavaScript(`document.querySelector('[data-testid="codex-confirmation-card"] [data-testid="native-patch-diff"]')?.closest('details')?.setAttribute('open','')`);
   await shot(label+'-additional-diff-'+additional);
   receipt.checks.push('additional reviewed '+label+' diff '+additional+' explicitly approved from UI');
   lastId=next[0];
   await win.webContents.executeJavaScript(`[...document.querySelectorAll('[data-testid="codex-confirmation-card"] button')].find(b=>b.innerText.includes('确认写入')).click()`);
  }
  await new Promise(r=>setTimeout(r,150));
 }
 throw new Error('Approved turn did not settle');
}
app.whenReady().then(async()=>{
 await fs.mkdir(out,{recursive:true});
 temp=await fs.mkdtemp(path.join(os.tmpdir(),'mana-reference-live-'));
 process.env.MANA_USER_DATA_ROOT=path.join(temp,'data');process.env.MANA_AUTOMATED_TEST='1';app.setPath('userData',process.env.MANA_USER_DATA_ROOT);
 process.env.MANA_DEEPSEEK_KEY_SOURCE_ROOT ||= path.join(os.homedir(),'Library/Application Support/MultiAgentNovelAssistant-dev/MultiAgentNovelAssistant');
 const apiKey=await require('./deepseek-live-provider-ui-e2e').readExistingDeepSeekKey();
 const data=require('../src/main/store/novelData');
 const novel=await require('../src/main/store/novels').createNovel({title:'资料引用修复验收',dir:path.join(temp,'novel')});
 await data.writeChapterWithMeta(novel.dir,'chapter-024.md',initial,{}, {baseContent:''});
 for(let n=1;n<24;n++)await data.writeChapterWithMeta(novel.dir,`chapter-${String(n).padStart(3,'0')}.md`,n===23?neighbour:`第${n}章原文保持。\n`,{}, {baseContent:''});
 await data.writeCharacter(novel.dir,{id:'rion',name:'莉音',age:28,personality:'成年女性，机敏、从容，表达含蓄。'});
 await data.writeHierarchicalOutline(novel.dir,{volumes:[]});
 const resources=require('../src/main/mcp/novelResources');
 const untouchedSnapshot=async()=>Object.fromEntries(await Promise.all((await resources.listResourceDescriptors(novel)).filter(item=>!['chapter:chapter-024.md','novel:meta'].includes(item.resourceRef)).map(async item=>[item.resourceRef,await resources.readResource(novel,item.resourceRef).then(value=>value.sourceHash,error=>{if(error.code==='ENOENT'||error.details?.reason==='resource_not_found')return null;throw error;})])));
 const untouched=await untouchedSnapshot();
 await require('../src/main/store/appConfig').save({lastNovelId:novel.id,lastNovelDir:novel.dir});
 const model=require('../src/main/modelConfig');
 await model.saveCredential({id:'live',apiKey});
 await model.saveConnection({id:'live',name:'DeepSeek live',credentialId:'live',baseUrl:'https://api.deepseek.com',templateId:'deepseek',auth:{mode:'bearer'},discovery:{status:'manual'},models:[{id:'deepseek-flash',name:'DeepSeek Flash'}]});
 await require('../src/main/index').initBackend();
 service=require('../src/main/codex-runtime').getCodexSessionService();
 // Match the user's existing default selection; dialogue must upgrade itself.
 const selected={connectionId:'live',modelId:'deepseek-flash',reasoningEffort:null};
 for(const mode of ['responses','tools'])await service.verifyModel({...selected,mode});
 await model.setActive(selected);receipt.model=(await model.activeRoute()).model.id;
 receipt.configuredEffort=selected.reasoningEffort;
 pass('real text and MCP verification before activation');
 const original=service.runOneShot.bind(service);
 service.runOneShot=async args=>{
  const row={purpose:args.purpose,startedAt:new Date().toISOString()};receipt.executions.push(row);
  assert.notEqual(args.purpose,'task_intent','normal dialogue must not call a separate intent parser');
  if(args.purpose==='task_intent'){
   const context=JSON.parse(args.text.slice(args.text.indexOf('\n')+1));
   row.request=context.request;row.unavailableResources=context.unavailableResources;
   row.missingSchema=args.outputSchema.properties.missingRequestedSources;
  }
  try{const result=await original(args);row.response=result.text;return result;}
  catch(error){row.error=error.message;throw error;}
  finally{await fs.writeFile(path.join(out,'executions.json'),JSON.stringify(receipt.executions,null,2));}
 };
 win=new BrowserWindow({show:false,skipTaskbar:true,width:1440,height:1000,webPreferences:{preload:path.join(ROOT,'preload.js'),nodeIntegration:false,contextIsolation:true,sandbox:true,backgroundThrottling:false}});
 let shotQueue=Promise.resolve();const capturedPhases=new Set();
 service.on('event',event=>{
  const phase=event.runState?.workflow?.phase;
  if(!win||!['reviewing','revising'].includes(phase)||capturedPhases.has(phase))return;
  capturedPhases.add(phase);shotQueue=shotQueue.then(()=>shot('candidate-'+phase)).catch(()=>{});
 });
 win.webContents.on('console-message',event=>{if(event.level==='error')console.log('RENDERER_ERROR '+event.message);});
 await win.loadFile(path.join(process.env.MANA_TEST_RENDERER_ROOT||path.join(ROOT,'dist'),'index.html'));
 await wait(`document.querySelector('[data-chapter-file="chapter-024.md"]')`);
 await win.webContents.executeJavaScript(`document.querySelector('[data-chapter-file="chapter-024.md"]').click()`);
 await wait(`document.querySelector('[data-testid="chapter-editor-compat-textarea"]')?.value.includes('莉音')`);
 await send(request);
 await wait(`document.querySelector('[data-testid="chat-workflow-progress"]')`);
 await shot('initial-progress');pass('chat shows host progress immediately from actual run state');
 await wait(`document.querySelector('[data-testid="codex-confirmation-card"]')`);
 await wait(`document.querySelector('[data-testid="codex-confirmation-card"] [data-testid="candidate-review"][data-review-decision="ready"]')`);
 const firstRun=[...service.activeRuns.values()].find(r=>r.requestText===request);
 assert.ok(firstRun.candidateReview?.report?.reviews.some(r=>r.aspects.includes('style')));
 assert.ok(firstRun.items.some(item=>item.type==='agentMessage'&&item.text),'main dialogue must provide readable feedback before approval');
 assert.ok(firstRun.workflow.events.some(e=>e.phase==='reading'));
 assert.ok(firstRun.workflow.events.some(e=>e.phase==='reviewing'));
 pass('real candidate review covers style before approval, with visible model feedback and source reads');
 assert.equal(await data.readChapter(novel.dir,'chapter-024.md'),initial,'no save before approval');
 await win.webContents.executeJavaScript(`document.querySelector('[data-testid="codex-confirmation-card"] [data-testid="native-patch-diff"]')?.closest('details')?.setAttribute('open','')`);
 await wait(`document.querySelector('[data-testid="native-patch-line-added"]') && document.querySelector('[data-testid="native-patch-line-removed"]')`);
 await shot('chapter-24-pending');pass('ordinary chat produces visible diff, original unchanged before approval');
 await approveAndFinish(novel,data,'original');
 const saved=await data.readChapter(novel.dir,'chapter-024.md');assert.notEqual(saved,initial);
 assert.equal(await data.readChapter(novel.dir,'chapter-023.md'),neighbour);
 await wait(`document.querySelector('[data-testid="chapter-editor-compat-textarea"]')?.value===${JSON.stringify(saved)}`);
 const record=[...service.runRecords.values()].filter(r=>r.novelId===novel.id&&r.requestText===request).at(-1);
 assert.equal(record.reasoningEffort,'max');
 receipt.dialogueRun={runId:record.runId,modelId:record.modelId,reasoningEffort:record.reasoningEffort};
 assert.ok(record.items.some(item=>item.type==='mcpToolCall'&&item.tool==='read_novel_resource'),'main model must actually read project resources');
 assert.ok(receipt.executions.some(e=>e.purpose==='writing_candidate_review'));
 assert.ok(!receipt.executions.some(e=>e.purpose==='task_intent'));
 pass('original message reaches Flash max; independent candidate review is distinct from dialogue and no parser runs');
 assert.deepEqual(await untouchedSnapshot(),untouched,'unrelated formal resources must stay unchanged');
 receipt.savedText=saved;
 await shot('chapter-24-saved');pass('approval persists chapter and refreshes editor with exact disk text, neighbour unchanged');
 // A fresh isolated baseline/conversation exercises the exact original again.
 await data.writeChapterWithMeta(novel.dir,'chapter-024.md',initial,{}, {baseContent:saved});
 await win.webContents.reload();
 await wait(`document.querySelector('[data-chapter-file="chapter-024.md"]')`);
 await win.webContents.executeJavaScript(`document.querySelector('[data-chapter-file="chapter-024.md"]').click()`);
 await wait(`document.querySelector('[data-testid="chapter-editor-compat-textarea"]')?.value===${JSON.stringify(initial)}`);
 await win.webContents.executeJavaScript(`document.querySelector('button[aria-label="对话列表"]').click()`);
 await wait(`document.querySelector('aside')`);
 await win.webContents.executeJavaScript(`[...document.querySelectorAll('aside button')].find(b=>b.innerText.includes('新对话')).click()`);
 await wait(`!document.querySelector('aside')`);
 await send(request);
 await wait(`document.querySelector('[data-testid="codex-confirmation-card"]')`);
 assert.equal(await data.readChapter(novel.dir,'chapter-024.md'),initial);
 const rejectedRun=[...service.activeRuns.values()].find(r=>r.requestText===request);
 await win.webContents.executeJavaScript(`[...document.querySelectorAll('[data-testid="codex-confirmation-card"] button')].find(b=>b.innerText.includes('拒绝')).click()`);
 await wait(`!document.querySelector('[data-testid="codex-confirmation-card"]') && !document.querySelector('button[aria-label="停止"]') && document.querySelector('[data-testid="chat-rejection-receipt"]')`);
 assert.equal(await data.readChapter(novel.dir,'chapter-024.md'),initial);
 assert.equal(service.activeRuns.has(rejectedRun.runId),false);
 const rejectedRecord=service.runRecords.get(rejectedRun.runId);
 assert.ok(rejectedRecord.items.some(item=>item.type==='fileChange'&&item.status==='user_rejected'),'rejected native item must not remain inProgress');
 assert.equal(rejectedRecord.workflow.phase,'rejected');
 assert.equal(service.threadRuns.has(rejectedRun.conversationId),false);
 assert.equal((await require('../src/main/store/chatHistory').getThread(rejectedRun.conversationId)).codexBinding,null);
 await new Promise(r=>setTimeout(r,1500));
 assert.equal(await win.webContents.executeJavaScript(`!!document.querySelector('[data-testid="codex-confirmation-card"]')`),false,'no automatic resubmission after rejection');
 await shot('chapter-24-rejected');pass('exact original rejection ends host run, restores input, and does not resubmit or write');
 await send('刚才那版先不采用。请依据被拒的候选继续修改：让莉音主动一点，少解释自己的心理，不要改变场景和其他人物。改好后重新给我看差异。');
 await wait(`document.querySelector('[data-testid="codex-confirmation-card"] [data-testid="candidate-review"][data-review-decision="ready"]')`);
 assert.equal(await data.readChapter(novel.dir,'chapter-024.md'),initial);
 await win.webContents.executeJavaScript(`document.querySelector('[data-testid="codex-confirmation-card"] [data-testid="native-patch-diff"]')?.closest('details')?.setAttribute('open','')`);
 await shot('chapter-24-resubmitted');pass('normal follow-up revises rejected proposal, independently reviews and presents a new unsaved diff');
 await approveAndFinish(novel,data,'revision');
 const revised=await data.readChapter(novel.dir,'chapter-024.md');assert.notEqual(revised,initial);
 assert.equal(await data.readChapter(novel.dir,'chapter-023.md'),neighbour);
 await wait(`document.querySelector('[data-testid="chapter-editor-compat-textarea"]')?.value===${JSON.stringify(revised)}`);
 assert.deepEqual(await untouchedSnapshot(),untouched,'revision must preserve all unrelated formal resources');
 receipt.revisedText=revised;
 await shot('chapter-24-revision-saved');pass('approval of revised proposal saves and reads back exact editor text, neighbour unchanged');
 await win.webContents.reload();
 await wait(`document.querySelector('[data-chapter-file="chapter-024.md"]')`);
 await win.webContents.executeJavaScript(`document.querySelector('[data-chapter-file="chapter-024.md"]').click()`);
 await wait(`document.querySelector('[data-testid="chapter-editor-compat-textarea"]')?.value===${JSON.stringify(revised)}`);
 await shot('chapter-24-reloaded');pass('reload displays exact revised approved chapter');receipt.runs=[...service.runRecords.values()].filter(r=>r.novelId===novel.id).map(r=>({runId:r.runId,requestText:r.requestText,status:r.status,modelId:r.modelId,reasoningEffort:r.reasoningEffort,candidateReviews:r.candidateReviews,workflow:r.workflow,userRejected:!!r.userRejection,savedResources:r.savedResources,activityText:r.activityText}));receipt.passed=true;console.log('TEST_DONE');
}).catch(async error=>{receipt.error=error.stack;console.error(error);if(win)await shot('failure').catch(()=>{});process.exitCode=1;}).finally(async()=>{
 if(service)await service.dispose();
 if(temp)await fs.rm(temp,{recursive:true,force:true});receipt.temporaryDataRemoved=!!temp;
 await fs.mkdir(out,{recursive:true});await fs.writeFile(path.join(out,'result.json'),JSON.stringify(receipt,null,2));
 app.exit(receipt.passed?0:1);
});
