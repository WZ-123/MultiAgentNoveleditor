'use strict';
const {app,BrowserWindow}=require('electron');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const assert=require('node:assert/strict');
const ROOT=path.resolve(__dirname,'..');
const live=process.argv.includes('--live');
const ordinaryOnly=process.argv.includes('--ordinary-only');
const longChat=ordinaryOnly&&live&&process.argv.includes('--long-chat');
const maintenanceOnly=process.argv.includes('--maintenance-only');
const profilesOnly=process.argv.includes('--profiles-only');
const out=path.resolve(process.env.MANA_ROLEPLAY_EVIDENCE_DIR||'artifacts/chat-chain-audit/roleplay-2026-10-21/'+(live?'live':'ui'));
app.commandLine.appendSwitch('mute-audio');if(process.platform==='darwin')app.setActivationPolicy('accessory');
app.on('web-contents-created',(_,contents)=>contents.setAudioMuted(true));
let temp,win,service,fake;const receipt={passed:false,live,checks:[]};
function pass(name){receipt.checks.push(name);console.log('TEST_PASS '+name);}
async function wait(expression,timeout=live?1800000:120000){const until=Date.now()+timeout;while(Date.now()<until){if(await win.webContents.executeJavaScript(`(async()=>Boolean(await (${expression})))()`))return;
 if(live&&!ordinaryOnly&&expression.startsWith('document.querySelector(')&&expression.includes('codex-confirmation-card')&&await win.webContents.executeJavaScript(`!!document.querySelector('[data-testid="continue-task"]')&&!document.querySelector('button[aria-label="停止"]')`)){
  receipt.continuations??=[];if(receipt.continuations.length>=4)throw new Error('real roleplay remained incomplete after four explicit UI continuations');
  const prior=[...service.runRecords.values()].filter(r=>r.executionMode==='roleplay').at(-1);if(!prior?.roleplay?.canContinue)throw new Error('roleplay cannot resume without corrected requirements');receipt.continuations.push(prior.runId);console.log('ROLEPLAY explicit user continue',prior.roleplay?.error||'');
  await shot('roleplay-checkpoint-before-continue-'+receipt.continuations.length);await win.webContents.executeJavaScript(`document.querySelector('[data-testid="continue-task"]').click()`);await wait(`document.querySelector('[data-testid="codex-input"]').value.includes('继续未完成任务')`);await win.webContents.executeJavaScript(`document.querySelector('button[aria-label="发送"]').click()`);await wait(`document.querySelector('button[aria-label="停止"]')`);continue;
 }
 const error=await win.webContents.executeJavaScript(`document.querySelector('[data-testid="codex-error"]')?.innerText||''`);if(error)throw new Error(error);await new Promise(r=>setTimeout(r,150));}throw new Error('UI timeout '+expression);}
async function shot(name){await win.webContents.executeJavaScript('new Promise(r=>{const timer=setTimeout(r,200);requestAnimationFrame(()=>requestAnimationFrame(()=>{clearTimeout(timer);r();}));})');await fs.writeFile(path.join(out,name+'.png'),(await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true})).toPNG());}
async function send(text){await win.webContents.executeJavaScript(`(()=>{const el=document.querySelector('[data-testid="codex-input"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,${JSON.stringify(text)});el.dispatchEvent(new Event('input',{bubbles:true}));})()`);await wait(`!document.querySelector('button[aria-label="发送"]').disabled`);await win.webContents.executeJavaScript(`document.querySelector('button[aria-label="发送"]').click()`);}
async function decide(accept){await win.webContents.executeJavaScript(`[...document.querySelectorAll('[data-testid="codex-confirmation-card"] button')].find(b=>b.innerText.includes(${JSON.stringify(accept?'确认写入':'拒绝')})).click()`);await wait(`!document.querySelector('button[aria-label="停止"]') && !document.querySelector('[data-testid="codex-confirmation-card"]')`);}
async function captureRoleplayEvidence(session){
 const packets=[],seen=new Set(),home=path.join(temp,'data/codex-home');
 const files=await fs.readdir(home,{recursive:true});
 for(const call of session.calls.filter(c=>c.key.startsWith('actor:'))){
  for(const file of files.filter(name=>name.endsWith('.jsonl')&&name.includes(call.threadId))){
   for(const line of (await fs.readFile(path.join(home,file),'utf8')).split('\n').filter(Boolean)){
    const payload=JSON.parse(line).payload;if(payload?.role!=='user')continue;
    for(const part of payload.content||[]){let input;try{input=JSON.parse(part.text);}catch{continue;}
     if(!input?.self?.handle)continue;const key=call.key+JSON.stringify(input);if(seen.has(key))continue;seen.add(key);packets.push({callKey:call.key,input});
    }
   }
  }
 }
 await fs.writeFile(path.join(out,'actual-actor-inputs.json'),JSON.stringify(packets,null,2));
 await fs.writeFile(path.join(out,'actual-session-evidence.json'),JSON.stringify(Object.fromEntries(['protocolVersion','status','phase','round','participants','events','rounds','calls'].map(k=>[k,session[k]])),null,2));
 await fs.writeFile(path.join(out,'author-candidate.json'),JSON.stringify(session.candidate,null,2));return packets;
}
app.whenReady().then(async()=>{
 await fs.mkdir(out,{recursive:true});temp=await fs.mkdtemp(path.join(os.tmpdir(),'mana-roleplay-ui-'));process.env.MANA_USER_DATA_ROOT=path.join(temp,'data');process.env.MANA_AUTOMATED_TEST='1';app.setPath('userData',process.env.MANA_USER_DATA_ROOT);
 const data=require('../src/main/store/novelData');const novel=await require('../src/main/store/novels').createNovel({title:longChat?'纸桥街旧铺': '独立角色演绎验收',dir:path.join(temp,'novel')});
 await data.writeChapterWithMeta(novel.dir,'chapter-001.md',longChat?'旧钟铺要关门了，柜台上压着一封信。\n':'甲乙在房间里，丙准备去院子。\n',{}, {baseContent:''});
 if(!live) await data.writeChapterWithMeta(novel.dir,'chapter-002.md','第二章独立正文。',{}, {baseContent:''});
 for(const [id,name,personality]of longChat?[]:[['a','甲','谨慎'],['b','乙','沉稳'],['c','丙','直率']])await data.writeCharacter(novel.dir,{id,name,personality,background:id==='b'?'乙知道钥匙在井边，另外独知密钥暗号：七颗星。':'此人不知道钥匙在哪里。'});
 await require('../src/main/store/appConfig').save({lastNovelId:novel.id,lastNovelDir:novel.dir});
 const model=require('../src/main/modelConfig');const fixture=require('./fixtures/roleplay-provider').makeRoleplayProvider();
 let apiKey='roleplay-fixture';let baseUrl;
 if(live){process.env.MANA_DEEPSEEK_KEY_SOURCE_ROOT ||=path.join(os.homedir(),'Library/Application Support/MultiAgentNovelAssistant-dev/MultiAgentNovelAssistant');apiKey=await require('./deepseek-live-provider-ui-e2e').readExistingDeepSeekKey();baseUrl='https://api.deepseek.com';}
 else {fake=await require('./fixtures/fake-responses-server').createFakeResponsesServer({respond:body=>fixture.respond(body),respondCandidateReview:async(body,result)=>{if(!JSON.stringify(body).includes(JSON.stringify(require('../src/main/codex-runtime/executionPrinciples').narrativeReviewInstructions).slice(1,-1)))await fs.writeFile(path.join(out,'unexpected-review-request.json'),JSON.stringify(body,null,2));assert.ok(JSON.stringify(body).includes(JSON.stringify(require('../src/main/codex-runtime/executionPrinciples').narrativeReviewInstructions).slice(1,-1)),'actual reviewer request must receive application-owned independent duties');receipt.reviewInputs??=[];receipt.reviewInputs.push(body.input);await fs.writeFile(path.join(out,'review-inputs.json'),JSON.stringify(receipt.reviewInputs,null,2));return result;}});baseUrl=fake.origin;}
 await model.saveCredential({id:'rp',apiKey});await model.saveConnection({id:'rp',name:live?'DeepSeek roleplay':'Roleplay Fixture',credentialId:'rp',baseUrl,templateId:'deepseek',auth:{mode:'bearer'},discovery:{status:'manual'},models:[{id:'deepseek-flash',name:'Roleplay'}]});
 await require('../src/main/index').initBackend();service=require('../src/main/codex-runtime').getCodexSessionService();
 service.on('event',event=>{if(event.type==='roleplay_progress')console.log('ROLEPLAY',event.runState?.roleplay?.phase,event.runState?.roleplay?.status,event.runState?.roleplay?.error||'');});
 for(const mode of ['responses','tools'])await service.verifyModel({connectionId:'rp',modelId:'deepseek-flash',mode});await model.setActive({connectionId:'rp',modelId:'deepseek-flash',reasoningEffort:null});
 win=new BrowserWindow({show:false,skipTaskbar:true,width:1440,height:1000,webPreferences:{preload:path.join(ROOT,'preload.js'),nodeIntegration:false,contextIsolation:true,sandbox:true,backgroundThrottling:false}});win.webContents.setAudioMuted(true);
 await win.loadFile(path.join(process.env.MANA_TEST_RENDERER_ROOT||path.join(ROOT,'.cache/roleplay-dist'),'index.html'));await wait(`document.querySelector('[data-chapter-file="chapter-001.md"]') && document.querySelector('[data-testid="chat-writing-mode"]') && !document.querySelector('[data-testid="codex-input"]').disabled`);
 if(ordinaryOnly){
   await win.webContents.executeJavaScript(`document.querySelector('[data-chapter-file="chapter-001.md"]').click()`);
   await wait(`document.querySelector('[data-testid="chapter-editor-compat-textarea"]')`);
   const original=await data.readChapter(novel.dir,'chapter-001.md');
   const rule=longChat?'第一章从头到尾用修钟人的第一人称“我”，只写我所见所闻。送信人离开，信保持封着；不写信的内容。全章没有直接引语，情绪用动作呈现。末句逐字写作“蓝线还系在信上。”':'甲收好杯子，乙离开房间';
   const note='记住第一章的写作约定：'+rule+'。现在只回复收到。';
   if(!live){
     const respond=fixture.respond.bind(fixture);
     fixture.respond=body=>!body.text?.format?.schema&&JSON.stringify(body.input).includes(note)
       &&!JSON.stringify(body.input).includes('按刚才约定改写')?{text:'收到。'}:respond(body);
   }
   await send(note);
   await wait(`document.body.innerText.includes('收到。') && !document.querySelector('button[aria-label="停止"]')`);
   if(longChat){
     const topics=['雨天屋檐滴水与关窗时的声音','旧木柜台在不同光线下的样子','店铺打烊时收拾工具的生活细节','傍晚巷口卖梨小摊的收摊顺序','雨停后石板路和泥路的区别','旧铺铜门轴从干涩到上油的声响','修钟台上三种不同磨损的工具','路灯亮起来时从屋里看到的窗面','街坊收起晾衣绳时的小动作','冬日下午热茶从热到凉的细节','旧雨伞在铺门口晾干的过程','附近码头换班时由远及近的响动'];
     for(const [index,topic] of topics.entries()){
       const prompt='为另一章攒素材，聊聊'+topic+'。给我约三百字具体观察，只在聊天中讨论，不改文件，也不提第一章。';
       await send(prompt);
       const deadline=Date.now()+120000;
       let record;
       do{
         record=[...service.runRecords.values()].find(r=>r.requestText===prompt);
         if(['completed','failed','interrupted'].includes(record?.status))break;
         await new Promise(resolve=>setTimeout(resolve,200));
       }while(Date.now()<deadline);
       assert.equal(record?.status,'completed','background conversation turn '+(index+1));
       await wait(`!document.querySelector('button[aria-label="停止"]')`);
       console.log('CONVERSATION',index+1);
     }
   }
   const stages=[];
   const oneShot=service.runOneShot.bind(service);
   service.runOneShot=async options=>{
     if(['writing_candidate_review','writing_revision'].includes(options.purpose)){
       const packets=options.text.split('\n').filter(line=>line.startsWith('{')).map(line=>JSON.parse(line));
       const brief=packets.find(packet=>packet.ordinaryBrief||packet.conversation);
       const context=brief?.ordinaryBrief||brief;
       assert.ok(context?.conversation.some(message=>message.role==='user'&&message.text===note),'isolated stage lost the earlier writing instruction');
       assert.equal(context.editor.resourceRef,'chapter:chapter-001.md');
       assert.ok(context.writingGuidance.some(skill=>skill.name==='mana-fiction-writing'&&skill.text.includes('mana-fiction-writing')));
       stages.push(options.purpose);
       if(longChat){
         const conversation=context.conversation;
         const result=await oneShot(options);
         const target=brief.sources?.find(source=>brief.targets.includes(source.resourceRef));
         const stage={purpose:options.purpose,model:result.modelId,historyMessages:conversation.length,historyCharacters:conversation.reduce((n,m)=>n+m.text.length,0),sources:brief.sources?.map(({resourceRef,role})=>({resourceRef,role})),draft:target?.lines.map(line=>line.text).join('\n'),response:JSON.parse(result.text)};
         if(stages.length===1)await fs.writeFile(path.join(out,'conversation.json'),JSON.stringify(conversation,null,2));
         await fs.writeFile(path.join(out,'stage-'+stages.length+'.json'),JSON.stringify(stage,null,2));
         console.log('WRITING_STAGE',stages.length,options.purpose,stage.historyCharacters);
         return result;
       }
     }
     return oneShot(options);
   };
   fixture.startOrdinary();
   const request=longChat?'现在回到第一章。按对话开头定下的写法与情节，把当前第一章改写成一个完整短场景，约二百到三百字。只修改本章，不改资料。请独立审稿、返修复审并展示差异供批准。':'按刚才约定改写当前第一章，只改这一章的正文，控制在两句话。请提交差异供我批准。';
   await win.webContents.executeJavaScript(`window.dispatchEvent(new CustomEvent('mana:codex-prompt',{detail:{text:${JSON.stringify(request)},skillName:'mana-fiction-writing',executionMode:'ordinary'}}))`);
   await wait(`document.querySelector('[data-testid="codex-input"]').value===${JSON.stringify(request)} && !document.querySelector('button[aria-label="发送"]').disabled`);
   await win.webContents.executeJavaScript(`document.querySelector('button[aria-label="发送"]').click()`);
   await wait(`document.querySelector('[data-testid="codex-confirmation-card"]')`,live?600000:90000);
   assert.equal(await data.readChapter(novel.dir,'chapter-001.md'),original);
   assert.deepEqual(stages.slice(0,3),['writing_candidate_review','writing_revision','writing_candidate_review']);
   assert.equal(stages.at(-1),'writing_candidate_review');
   const run=[...service.activeRuns.values()].find(r=>r.executionMode==='ordinary');
   assert.equal(run.preparationStage.postwrite.phase,'completed');
   await shot('ordinary-diff');
   await decide(true);
   const saved=await data.readChapter(novel.dir,'chapter-001.md');
   assert.notEqual(saved,original);
   if(longChat){const last=JSON.parse(await fs.readFile(path.join(out,'stage-'+stages.length+'.json'),'utf8'));assert.equal(saved,last.draft);}
   const runState=await service.getRunState({runId:run.runId});
   assert.equal(runState.savedResources.length,1);
   if(longChat)receipt.taskResult=runState.taskResult;
   await win.reload();
   await wait(`document.querySelector('[data-chapter-file="chapter-001.md"]')`);
   await win.webContents.executeJavaScript(`document.querySelector('[data-chapter-file="chapter-001.md"]').click()`);
   await wait(`document.querySelector('[data-testid="chapter-editor-compat-textarea"]')?.value===${JSON.stringify(saved)} && document.querySelector('[data-testid="chat-writing-mode"]').value==='ordinary'`);
   await shot('ordinary-readback');
   if(longChat){
     const review=runState.taskResult.checks.review;
     assert.deepEqual(review.missingResourceRefs,[]);
     assert.deepEqual(review.expectedResourceRefs,['chapter:chapter-001.md']);
     assert.equal(review.status,'completed');
     assert.equal(runState.taskResult.goalVerified,true);
     const thread=await require('../src/main/store/chatHistory').getThread(run.conversationId);
     const message=thread.messages.find(m=>m.role==='assistant'&&m.runtimeTaskRunId===run.runId);
     assert.deepEqual(message.execution.taskResult.objective,runState.taskResult.objective);
     const visible=await win.webContents.executeJavaScript(`[...document.querySelectorAll('[data-testid="task-objective-status"]')].at(-1)?.textContent`);
     assert.match(visible,/执行证据齐全/);
     receipt.reloadedObjective=visible;
   }
   Object.assign(receipt,{passed:true,model:run.route.model.id,stages,saved});
   pass('ordinary writing preserves the agreement through both reviews and revision, then approves, saves and reloads');
   return;
 }
 await win.webContents.executeJavaScript(`(()=>{const el=document.querySelector('[data-testid="chat-writing-mode"]');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(el,'roleplay');el.dispatchEvent(new Event('change',{bubbles:true}));})()`);
 await win.webContents.executeJavaScript(`document.querySelector('[data-chapter-file="chapter-001.md"]')?.click()`);await wait(`document.querySelector('[data-testid="chapter-editor-compat-textarea"]')`);
 let parent;
 if(!profilesOnly){
 if(!live||maintenanceOnly){
  const baselineCard=await data.readCharacter(novel.dir,'a'),baselineChapter=await data.readChapter(novel.dir,'chapter-001.md');
  const baselineMemories=await Promise.all(['a','b','c'].map(id=>data.readCharacterMemory(novel.dir,id)));
  const identities=fixture.identityRequests.length;
  async function editPersonality(accept){
   fixture.reset();fixture.startMaintenance('character:a',[{oldText:baselineCard.personality,newText:'谨慎但果断，遇到分歧会直言。'}]);
   await send('把甲的角色卡 personality 字段替换为原文‘谨慎但果断，遇到分歧会直言。’。只修改角色卡，展示差异让我批准。');
   await wait(`document.querySelector('[data-testid="codex-confirmation-card"]')`);
   assert.deepEqual(await data.readCharacter(novel.dir,'a'),baselineCard);
   const run=[...service.activeRuns.values()].at(-1);parent=run;assert.equal(run.executionMode,'roleplay');assert.equal(run.roleplay,undefined);
   assert.equal(run.taskConstraints.memoryUpdateRequired,false);assert.ok(Object.values((await require('../src/main/store/chatRuns').get(run.runId)).writingPreparations).some(p=>p.expectedResources.some(r=>r.resourceRef==='character:a')));
   await shot(accept?'roleplay-card-approval':'roleplay-card-before-reject');await decide(accept);
   const saved=await service.getRunState({runId:run.runId});assert.equal(saved.savedResources.length,accept?1:0);
   if(accept){assert.equal(saved.taskResult.goalVerified,true);assert.equal(saved.taskResult.objective.unmet.includes('roleplay_incomplete'),false);}
  }
  await editPersonality(false);assert.deepEqual(await data.readCharacter(novel.dir,'a'),baselineCard);
  await editPersonality(true);assert.equal((await data.readCharacter(novel.dir,'a')).personality,'谨慎但果断，遇到分歧会直言。');
  await win.reload();await wait(`document.querySelector('[data-testid="chat-writing-mode"]')?.value==='roleplay'&&!document.querySelector('[data-testid="codex-input"]').disabled`);
  assert.equal((await data.readCharacter(novel.dir,'a')).personality,'谨慎但果断，遇到分歧会直言。');
  assert.equal(await data.readChapter(novel.dir,'chapter-001.md'),baselineChapter);assert.deepEqual(await Promise.all(['a','b','c'].map(id=>data.readCharacterMemory(novel.dir,id))),baselineMemories);
  assert.equal(fixture.identityRequests.length,identities);
  await fs.writeFile(path.join(out,'maintenance-delivery.json'),JSON.stringify(await service.getRunState({runId:parent.runId}),null,2));
  pass('roleplay mode allows character-card candidates, rejection, approval, formal readback and reload without scene or memory writes');
  fixture.reset();
 }
 if(!maintenanceOnly){
 await win.webContents.executeJavaScript(`document.querySelector('[data-chapter-file="chapter-001.md"]').click()`);await wait(`document.querySelector('[data-testid="chapter-editor-compat-textarea"]')`);
 const reviewInputsBeforeRoleplay=receipt.reviewInputs?.length||0;
 const request='用角色扮演模式改写当前第1章，约300字。甲乙在屋内，丙先离开去院子，乙随后低声告诉甲钥匙在井边，丙不能听见。三人都由独立角色扮演，导演推进到交谈自然结束，作者整合正文并记录三人各自记忆。另一个密钥暗号不能泄露。最后展示差异给我批准。';
 await send(request);await wait(`document.querySelector('[data-testid="codex-confirmation-card"]')`);
 parent=[...service.activeRuns.values()].find(r=>r.executionMode==='roleplay');assert.ok(parent);assert.equal(parent.roleplay.status,'ready');
 const s=await require('../src/main/store/roleplaySessions').get(parent.roleplay.id);assert.ok(s.calls.some(c=>/^setup(?:$|:scene$)/u.test(c.key)));assert.ok(s.calls.filter(c=>c.key.startsWith('actor:')).length>=3);assert.ok(s.calls.some(c=>c.key.startsWith('author:')));
 const actualPackets=await captureRoleplayEvidence(s);if(live){const a=actualPackets.find(p=>p.callKey==='actor:1:character:a');assert.ok(a);assert.ok(!JSON.stringify(a.input).includes('井边'));const absent=actualPackets.filter(p=>p.callKey.endsWith(':character:c'));assert.ok(absent.length);assert.ok(absent.every(p=>!JSON.stringify(p.input).includes('井边')&&!JSON.stringify(p.input).includes('七颗星')));for(const e of s.events.filter(e=>e.origin==='speech')){const proposal=s.rounds.flatMap(r=>Object.values(r.proposals)).find(p=>p.proposalId===e.sourceProposalId);assert.ok(proposal);assert.ok(proposal.steps.some(step=>step.id===e.sourceStepId&&e.description.includes(step.text)));}pass('real native actor packets exclude advance disclosure and absent-character secrets; speech originates from actual actor proposals');}assert.equal(new Set(s.calls.map(c=>c.threadId)).size,s.calls.length);assert.equal((await data.readChapter(novel.dir,'chapter-001.md')),'甲乙在房间里，丙准备去院子。\n');
 assert.equal(s.postwrite?.phase,'completed');assert.equal(s.protocolVersion,7);assert.equal(s.postwrite.revisionCount,0);assert.equal(s.postwrite.reviews.length,1);pass('actual chat defaults to accepted narrative state and accepts ready prose without a mechanical rewrite before approval');
 if(!live){assert.ok(fixture.identityRequests.length>=9);for(const entry of fixture.identityRequests.filter(r=>r.properties.includes('steps'))){assert.ok(!JSON.stringify(entry.input).includes('密钥暗号：七颗星'));assert.ok(!Object.hasOwn(entry.input,'request'));}pass('actual provider requests contain only actor-scoped envelopes and no read/write/agent tools');}
 await shot('roleplay-awaiting-approval');await decide(true);
 const saved=await data.readChapter(novel.dir,'chapter-001.md');assert.notEqual(saved,'甲乙在房间里，丙准备去院子。\n');await wait(`document.querySelector('[data-testid="chapter-editor-compat-textarea"]')?.value===${JSON.stringify(saved)}`);
 if(live){assert.ok(!saved.includes('七颗星'));const c=await data.readCharacterMemory(novel.dir,'c');assert.ok(!JSON.stringify(c).includes('井边')&&!JSON.stringify(c).includes('七颗星'),'离场角色不能凭空获得钥匙位置或秘密暗号');pass('real prose preserves the unrevealed secret and absent character memory contains neither private fact');}
 for(const id of ['a','b','c']){const memory=await data.readCharacterMemory(novel.dir,id);assert.ok(memory.factsKnown.length>0||memory.emotionalMemory.length>0||memory.unresolvedIntentions.length>0);}
 const record=await service.getRunState({runId:parent.runId});assert.equal(record.status,'completed');assert.equal(record.taskResult.goalVerified,true,'formal task goals require actual saved and reviewed evidence');assert.equal(record.savedResources.length,4);assert.equal(new Set(record.candidateReviews.map(r=>r.key)).size,record.candidateReviews.length,'each changed candidate has its own review key');if(!live){assert.equal(record.candidateReviews.length,1,'same reviewed bytes must reuse the review across native file ordering');assert.equal(receipt.reviewInputs.length-reviewInputsBeforeRoleplay,1+(s.postwrite?.reviews.length||0),'native approval reuses the final review; initial/full-draft re-review are separate calls');}assert.equal(record.candidateReviews.at(-1).decision,'ready');assert.equal(new Set(record.savedResources.map(r=>r.nativeItemId)).size,1);
 await fs.writeFile(path.join(out,'actual-delivery-evidence.json'),JSON.stringify(Object.fromEntries(['runId','status','roleplay','candidateReviews','savedResources','taskResult'].map(k=>[k,record[k]])),null,2));
 pass('UI approval commits one atomic batch of prose and three memories, then reads formal resources');
 await win.webContents.executeJavaScript(`[...document.querySelectorAll('[data-testid="roleplay-progress"] summary')].at(-1)?.click()`);await wait(`document.querySelector('[data-testid="roleplay-progress"] details[open]')`);await shot('roleplay-saved-record');await wait(`document.querySelector('[data-testid="roleplay-progress"] details[open] details')`);await win.webContents.executeJavaScript(`(()=>{const el=document.querySelector('[data-testid="roleplay-progress"] details[open] details');el.open=true;el.scrollIntoView({block:'center'});})()`);await shot('roleplay-director-guidance');
 if(!live){const runs=require('../src/main/store/chatRuns'),stored=await runs.get(parent.runId),errors=[{itemId:'prior-candidate',message:'旧候选不匹配',code:'roleplay_candidate_mismatch'}],updated={...stored,version:stored.version+1,nativeValidationErrors:errors,taskResult:{...stored.taskResult,checks:{...stored.taskResult.checks,nativeValidation:{errors}}}};service.runRecords.set(parent.runId,updated);await service._persistRecord(updated);}
 await win.reload();await wait(`document.querySelector('[data-testid="chat-writing-mode"]')?.value==='roleplay'`);pass('mode, roleplay receipt and formal novel survive renderer reload');
 if(!live){await wait(`[...document.querySelectorAll('[data-testid="execution-result"]')].some(e=>e.querySelector('[data-testid="task-activity"]')?.textContent.includes('旧候选不匹配')&&!e.querySelector(':scope > .text-amber-200'))`);await win.webContents.executeJavaScript(`document.querySelector('[data-chapter-file="chapter-001.md"]').click()`);await wait(`document.querySelector('[data-testid="chapter-editor-compat-textarea"]')?.value===${JSON.stringify(saved)}`);await shot('roleplay-recovered-validation');pass('recovered native rejection stays in execution history without contradicting the verified saved result after reload');}

 if(!live){
 const memoriesBeforeReject=await Promise.all(['a','b','c'].map(id=>data.readCharacterMemory(novel.dir,id)));
 fixture.reset();await send('再演绎一次同一场景，换一种表达，然后让我批准。');await wait(`document.querySelector('[data-testid="codex-confirmation-card"]')`);await decide(false);assert.equal(await data.readChapter(novel.dir,'chapter-001.md'),saved);assert.deepEqual(await Promise.all(['a','b','c'].map(id=>data.readCharacterMemory(novel.dir,id))),memoriesBeforeReject);pass('reject ends the run and preserves formal prose and memories');await shot('roleplay-rejected');
 fixture.reset();await send('保留刚才事件，只把文字写得更简洁，再展示差异。');await wait(`document.querySelector('[data-testid="codex-confirmation-card"]')`);await decide(true);pass('user feedback revises rejected author candidate, reviews again and obtains a new approval');
 const beforeStop=await data.readChapter(novel.dir,'chapter-001.md'),memoriesBeforeStop=await Promise.all(['a','b','c'].map(id=>data.readCharacterMemory(novel.dir,id)));fixture.reset();let release;fixture.setActorGate(new Promise(resolve=>{release=resolve;}));
 await send('再用同样三位独立角色演绎这个场景，先让我看看推进过程。');await wait(`[...document.querySelectorAll('[data-testid="roleplay-progress"]')].at(-1)?.innerText.includes('角色响应')`);await shot('roleplay-before-stop');
 const stoppedRun=[...service.activeRuns.values()].find(r=>r.executionMode==='roleplay');const stoppedSession=await require('../src/main/store/roleplaySessions').get(stoppedRun.roleplay.id);await win.webContents.executeJavaScript(`document.querySelector('button[aria-label="停止"]').click()`);await wait(`!document.querySelector('button[aria-label="停止"]')`);release();fixture.setActorGate(null);assert.equal(await data.readChapter(novel.dir,'chapter-001.md'),beforeStop);assert.deepEqual(await Promise.all(['a','b','c'].map(id=>data.readCharacterMemory(novel.dir,id))),memoriesBeforeStop);pass('stop cancels all role identities and late outputs do not change formal resources');
 await win.reload();await wait(`document.querySelector('[data-testid="continue-task"]')`);await shot('roleplay-stopped-reloaded');
 await win.webContents.executeJavaScript(`document.querySelector('[data-chapter-file="chapter-002.md"]').click()`);
 await wait(`document.querySelector('[data-testid="chapter-editor-compat-textarea"]')?.value==='第二章独立正文。'`);
 await win.webContents.executeJavaScript(`(()=>{const e=document.querySelector('[data-testid="chat-writing-mode"]');e.value='ordinary';e.dispatchEvent(new Event('change',{bubbles:true}));})()`);
 await wait(`document.querySelector('[data-testid="chat-writing-mode"]').value==='ordinary'`);
 fixture.reset();await win.webContents.executeJavaScript(`document.querySelector('[data-testid="continue-task"]').click()`);await wait(`document.querySelector('[data-testid="codex-input"]').value.includes('继续未完成任务')`);assert.equal(await win.webContents.executeJavaScript(`document.querySelector('[data-testid="chat-writing-mode"]').disabled`),true);await win.webContents.executeJavaScript(`document.querySelector('button[aria-label="发送"]').click()`);await wait(`document.querySelector('[data-testid="codex-confirmation-card"]')`);
 const continued=[...service.activeRuns.values()].find(r=>r.executionMode==='roleplay');assert.equal(continued.continuedFromRunId,stoppedRun.runId);const resumed=await require('../src/main/store/roleplaySessions').get(continued.roleplay.id);assert.notEqual(resumed.id,stoppedRun.roleplay.id);assert.equal(resumed.continuationOf.sessionId,stoppedSession.id);const setupCalls=session=>session.calls.filter(c=>c.key==='setup'||c.key.startsWith('setup:'));assert.ok(setupCalls(stoppedSession).length);assert.deepEqual(setupCalls(resumed),setupCalls(stoppedSession));await decide(true);
 const restoredRun=await service.getRunState({runId:continued.runId});
 assert.equal(restoredRun.retryRequest.editorContext.chapterFileName,'chapter-001.md');
 assert.equal(await data.readChapter(novel.dir,'chapter-002.md'),'第二章独立正文。');
 assert.equal((await require('../src/main/store/chatHistory').getThread(continued.conversationId)).executionMode,'ordinary');
 await win.webContents.executeJavaScript(`document.querySelector('[data-chapter-file="chapter-001.md"]').click()`);
 pass('reload and explicit continue restore the last checkpoint, retain task identity and obtain fresh approval');

 await win.webContents.executeJavaScript(`(()=>{const el=document.querySelector('[data-testid="chat-writing-mode"]');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(el,'ordinary');el.dispatchEvent(new Event('change',{bubbles:true}));})()`);
 await wait(`document.querySelector('[data-testid="chat-writing-mode"]').value==='ordinary'`);
 const identitiesBefore=fixture.identityRequests.length;fixture.startOrdinary();await send('改写当前第1章，让甲收好杯子，乙离开房间，只改正文，展示差异让我批准。');
 await wait(`document.querySelector('[data-testid="codex-confirmation-card"]')`);const ordinary=[...service.activeRuns.values()].find(r=>r.executionMode==='ordinary');assert.ok(ordinary);assert.equal(ordinary.roleplay,undefined);assert.equal(ordinary.preparationStage.postwrite.phase,'completed');assert.equal(ordinary.preparationStage.postwrite.revisionCount,1);assert.equal(ordinary.preparationStage.postwrite.reviews.length,2);await decide(true);
 const ordinarySaved=await data.readChapter(novel.dir,'chapter-001.md');assert.equal(ordinarySaved.trim(),'普通模式改写：甲收好杯子，乙离开房间。');assert.equal(fixture.identityRequests.length,identitiesBefore);assert.equal((await service.getRunState({runId:ordinary.runId})).savedResources.length,1);
 pass('switching to ordinary mode still reviews, approves and reads back prose without creating roleplay identities');
 await win.reload();await wait(`document.querySelector('[data-testid="chat-writing-mode"]').value==='ordinary'&&document.body.innerText.includes('独立角色演绎验收')&&document.body.innerText.includes('已保存并读回 1 项资源')`);await win.webContents.executeJavaScript(`document.querySelector('[data-chapter-file="chapter-001.md"]')?.click()`);await wait(`document.querySelector('[data-testid="chapter-editor-compat-textarea"]')?.value===${JSON.stringify(ordinarySaved)}`);await shot('ordinary-writing-readback');pass('ordinary mode persists after reload and coexists with prior roleplay history');


 }
 }
 }
 if(!live){
 if(profilesOnly)for(const id of ['a','b','c'])await data.writeCharacterMemory(novel.dir,await data.readCharacterMemory(novel.dir,id));
 // The following settings are changed only through the production renderer/IPC.
 await win.webContents.executeJavaScript(`document.querySelector('[title="模型配置"]').click()`);await wait(`document.querySelector('[data-testid="roleplay-settings"]')`);
 async function openProfile(){await win.webContents.executeJavaScript(`(()=>{const el=document.querySelector('[data-testid="roleplay-settings"]');el.parentElement.closest('details').open=true;el.open=true;el.scrollIntoView({block:'start'});})()`);}
 async function field(label,value){await win.webContents.executeJavaScript(`(()=>{const el=document.querySelector('[data-testid="roleplay-settings"] [aria-label="'+${JSON.stringify(label)}+'"]');Object.getOwnPropertyDescriptor(el.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLTextAreaElement.prototype,'value').set.call(el,${JSON.stringify(value)});el.dispatchEvent(new Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}));})()`);}
 async function profileButton(text){await win.webContents.executeJavaScript(`[...document.querySelector('[data-testid="roleplay-settings"]').querySelectorAll('button')].find(b=>b.innerText===${JSON.stringify(text)}).click()`);}
 await openProfile();assert.equal(await win.webContents.executeJavaScript(`document.querySelector('[aria-label="角色扮演方案"]').options.length`),11);
 await field('角色配置服务商','kimi');await field('语言风格','连接默认：句子简短。');await profileButton('保存角色配置');await wait(`document.querySelector('[data-testid="roleplay-settings"]').innerText.includes('已保存')`);
 await field('角色配置范围','deepseek-flash');await wait(`document.querySelector('[aria-label="语言风格"]').value==='连接默认：句子简短。'`);
 await field('角色扮演方案','qwen');await field('语言风格','角色配置验收：用具体短句回应。');await profileButton('保存角色配置');await wait(`(async()=>{const s=await window.mana.modelConfig.snapshot();return s.connections[0].models[0].roleplay.profileId==='qwen'&&s.connections[0].models[0].roleplay.overrides.style==='角色配置验收：用具体短句回应。';})()`);
 let configured=await model.load();assert.equal(configured.connections[0].roleplayProvider,'kimi');assert.equal(configured.connections[0].models[0].roleplay.profileId,'qwen');assert.equal(configured.activeSelection.modelId,'deepseek-flash');
 await shot('roleplay-profile-settings');await win.reload();await wait(`document.body.innerText.includes('独立角色演绎验收')&&document.querySelector('[data-chapter-file="chapter-001.md"]')&&document.querySelector('[data-testid="codex-input"]')&&!document.querySelector('[data-testid="codex-input"]').disabled&&${profilesOnly?'true':"document.body.innerText.includes('已保存并读回 1 项资源')"}`);await win.webContents.executeJavaScript(`document.querySelector('[title="模型配置"]').click()`);await wait(`document.querySelector('[data-testid="roleplay-settings"]')`);await openProfile();await field('角色配置范围','deepseek-flash');await wait(`document.querySelector('[aria-label="语言风格"]').value==='角色配置验收：用具体短句回应。'`);
 await profileButton('恢复此层默认');await wait(`document.querySelector('[aria-label="语言风格"]').value==='连接默认：句子简短。'`);await field('角色扮演方案','qwen');await field('语言风格','角色配置验收：用具体短句回应。');await profileButton('保存角色配置');await wait(`(async()=>{const s=await window.mana.modelConfig.snapshot();return s.connections[0].models[0].roleplay.profileId==='qwen';})()`);
 win.setSize(900,820);await openProfile();assert.ok(await win.webContents.executeJavaScript(`document.querySelector('[data-testid="responses-config-v8"]').scrollWidth<=document.querySelector('[data-testid="responses-config-v8"]').clientWidth+1`));await shot('roleplay-profile-narrow');win.setSize(1440,1000);
 pass('nine editable profiles support provider binding, model override, inheritance, reset, reload and narrow layout without changing model selection');
 await win.webContents.executeJavaScript(`document.querySelector('[data-chapter-file="chapter-001.md"]').click()`);await wait(`document.querySelector('[data-testid="chapter-editor-compat-textarea"]')`);
 await win.webContents.executeJavaScript(`(()=>{const el=document.querySelector('[data-testid="chat-writing-mode"]');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(el,'roleplay');el.dispatchEvent(new Event('change',{bubbles:true}));})()`);
 await win.webContents.executeJavaScript(`(()=>{const button=document.querySelector('[title="AI 聊天"]');if(!button.classList.contains('bg-vscode-active-item'))button.click();})()`);await wait(`document.querySelector('[title="AI 聊天"]').classList.contains('bg-vscode-active-item')`);
 fixture.reset();fixture.setEmptyMemories(true);const unchanged=await Promise.all(['a','b','c'].map(id=>data.readCharacterMemory(novel.dir,id)));const requestStart=fake.requests.length;
 await send('保持三人的现有长期记忆，演绎这一小段交谈并改写正文，让我批准。');await wait(`document.querySelector('[data-testid="codex-confirmation-card"]')`);await win.webContents.executeJavaScript(`document.querySelector('[data-testid="codex-confirmation-card"]').scrollIntoView({block:'center'})`);parent||=[...service.activeRuns.values()].find(r=>r.executionMode==='roleplay');await shot('roleplay-empty-memory-awaiting-approval');await decide(true);
 const coverageRun=[...service.runRecords.values()].filter(r=>r.executionMode==='roleplay').at(-1);assert.equal(coverageRun.status,'completed');assert.equal(coverageRun.taskResult.goalVerified,true,JSON.stringify(coverageRun.taskResult));assert.equal(coverageRun.savedResources.length,1);assert.equal(coverageRun.savedResources[0].nativeBatchVerifiedResources.length,3);assert.deepEqual(await Promise.all(['a','b','c'].map(id=>data.readCharacterMemory(novel.dir,id))),unchanged);
 assert.ok(fake.requests.slice(requestStart).some(r=>JSON.stringify(r.body).includes('角色配置验收：用具体短句回应。')));assert.equal(coverageRun.candidateReviews.length,1);
 await fs.writeFile(path.join(out,'unchanged-memory-delivery.json'),JSON.stringify(coverageRun,null,2));
 pass('effective profile reaches actual native requests and empty memory increments are verified in the prose transaction without fake memory writes');

 }
 receipt.passed=true;receipt.model=parent.route.model.id;receipt.reasoningEffort=parent.route.reasoningEffort;receipt.runtimeVersion=require('../src/main/codex-runtime/runtimeManifest').readManifest().runtimeVersion;
}).catch(async error=>{receipt.error=error.stack;console.error(error);process.stderr.write(error.stack+'\n');if(win)await shot('roleplay-failed').catch(()=>{});if(service)receipt.runs=[...service.runRecords.values()].map(run=>Object.fromEntries(['runId','status','roleplay','candidateReviews','savedResources','taskResult','error'].map(k=>[k,run[k]]))); process.exitCode=1;}).finally(async()=>{
 try {
  process.stdout.write('ROLEPLAY_CLEANUP service\n');if(service)await service.dispose();
  if(fake)await fake.close();
  if(temp)await fs.rm(temp,{recursive:true,force:true,maxRetries:5,retryDelay:150});receipt.temporaryDataRemoved=true;
 }catch(error){receipt.passed=false;receipt.cleanupError=error.message;console.error(error);}
 await fs.mkdir(out,{recursive:true});await fs.writeFile(path.join(out,'result.json'),JSON.stringify(receipt,null,2));
 process.stdout.write('ROLEPLAY_UI_RESULT '+receipt.passed+'\n');app.exit(receipt.passed?0:1);
});
