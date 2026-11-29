'use strict';
const { currentSources } = require('../src/main/codex-runtime/roleplaySources');
const { summary } = require('../src/main/codex-runtime/roleplayProgress');
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {identityResponse}=require('./fixtures/roleplay-v5');
const {jsonDigest}=require('../src/main/jsonDigest');
async function main(){
 assert.equal(jsonDigest('abc'),'6cc43f858fbb763301637b5af970e2a46b46f461f27e5a0f41e009c59b827b25');
 assert.equal(jsonDigest({b:1,a:2}),'a1d46c3cdb4e5795c8d637f80daeb578ebb1a9a65dc1ed5f11f51794c3c89f3a');
 assert.equal(jsonDigest(null),'74234e98afe7498fb5daf1f36ac2d78acc339464f950703b8c019892f982b90b');
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),'mana-roleplay-v5-'));process.env.MANA_USER_DATA_ROOT=path.join(temp,'data');
 const rp=require('../src/main/codex-runtime/roleplaySession'),protocol=require('../src/main/codex-runtime/roleplayProtocol'),data=require('../src/main/store/novelData'),runs=require('../src/main/store/chatRuns'),store=require('../src/main/store/roleplaySessions');
 const novel=await require('../src/main/store/novels').createNovel({title:'角色协议5',dir:path.join(temp,'novel')});
 await data.writeChapterWithMeta(novel.dir,'chapter-001.md','正式原文。\n',{}, {baseContent:''});
 for(const [id,name,personality,background]of [['a','甲','谨慎','本人未知的身世：王子。'],['b','乙','沉稳','知道钥匙在井边，独知暗号七颗星。'],['c','丙','直率','不知道任何秘密。']])await data.writeCharacter(novel.dir,{id,name,personality,background});
 const run={runId:'rp',narrativeStateVersion:0,novelId:novel.id,entry:novel,conversationId:'conversation',userMessageId:'user',creationProtocolVersion:0,executionMode:'roleplay',requestText:'让乙告诉甲钥匙位置，丙离场。',taskConstraints:require('../src/main/codex-runtime/taskLedger').normalizeTaskConstraints({operation:'roleplay',writingMode:'roleplay',memoryUpdateRequired:true,atomicMemoryWithChapter:true,savePolicy:'project'}),items:[],status:'running'};
 await runs.save({...run,entry:undefined,version:1});
 let requests=[],controls={},gate=null,failActor=false,transform=null,n=0;
 const service={activeRuns:new Map([[run.runId,run]]),runRecords:new Map(),_emitEvent(){},async _checkpointRun(){await runs.save({...run,entry:undefined,version:++run.version||1});},async runOneShot(options){
  requests.push(options);assert.equal(options.readOnly,true);assert.equal(options.isolatedIdentity,true);assert.equal(options.route,run.route);await options.onStarted({runId:'child-'+requests.length,threadId:'thread-'+requests.length,turnId:'turn'});
  const review=require('./fixtures/fake-responses-server').candidateReviewFixture({text:{format:{schema:options.outputSchema}},input:options.text});if(review)return review;
  const input=JSON.parse(options.text),props=options.outputSchema.properties;
  if(props.steps){if(gate)await gate;if(failActor&&input.self.handle==='人物2'){failActor=false;throw new Error('actor_failure');}}
  let value=identityResponse(input,props,controls);if(transform)value=await transform(value,input,props,options);
  return {text:JSON.stringify(value)};
 }};
 async function test(name,fn){try{await fn();n++;console.log('PASS roleplay-runtime '+name);}finally{controls={};transform=null;gate=null;failActor=false;}}
 async function execute(s){await rp.execute(service,run,s,new AbortController());return s;}
 let ready;
 try{
 await test('scene requirements activate at start and preserve declared memory policy',async()=>{
  const normalize=require('../src/main/codex-runtime/taskLedger').normalizeTaskConstraints;
  const normal={...run,roleplay:null,taskConstraints:normalize({})};await rp.createSession(normal);
  assert.equal(normal.taskConstraints.operation,'roleplay');assert.equal(normal.taskConstraints.memoryUpdateRequired,true);assert.equal(normal.taskConstraints.atomicMemoryWithChapter,true);
  const declared={...run,roleplay:null,taskConstraints:normalize({intentBinding:{version:4,status:'declared',declaredRequirements:{memoryUpdateRequired:false,atomicMemoryWithChapter:false}}})};
  await rp.createSession(declared);assert.equal(declared.taskConstraints.memoryUpdateRequired,false);assert.equal(declared.taskConstraints.atomicMemoryWithChapter,false);
 });
 await test('director guidance, independent packets, individual perceptions and author references',async()=>{
  ready=await execute(await rp.createSession(run));assert.equal(ready.status,'ready',ready.error);assert.equal(ready.protocolVersion,5);assert.equal(ready.plotProgress[0].status,'completed');assert.equal(Object.keys(ready.candidate.contents).length,4);
  const packets=requests.filter(o=>o.purpose==='roleplay_actor').map(o=>JSON.parse(o.text));assert.equal(packets.length,3);
  for(const input of packets){assert.deepEqual(Object.keys(input).sort(),['self','subjectiveBaseline','currentSituation','performanceDirection','perceptions','ownResponsesAndResults'].sort());assert.equal(input.ownResponsesAndResults.length,0);assert.ok(input.performanceDirection.objective);assert.ok(!JSON.stringify(input).includes('七颗星'));assert.ok(!JSON.stringify(input).includes('王子'));assert.equal(input.request,undefined);}
  assert.ok(!JSON.stringify(packets[0]).includes('井边'));assert.ok(!JSON.stringify(packets[2]).includes('井边'));
  const absent=rp.actorInput(ready,'character:c');assert.ok(!JSON.stringify(absent).includes('井边'));assert.equal(rp.actorInput(ready,'character:a').perceptions.at(-1).kind,'statement');
  const author=JSON.parse(requests.find(o=>o.purpose==='roleplay_author').text);assert.ok(JSON.stringify(author.referenceContext).includes('七颗星'));assert.ok(author.recorder.chronology.length);assert.equal(author.recorder.choices[0].proposals['character:b'].privateIntent,'');
  assert.equal(new Set(ready.calls.map(c=>c.threadId)).size,ready.calls.length);assert.equal(await data.readChapter(novel.dir,'chapter-001.md'),'正式原文。\n');
 });
 await test('candidate version and authorship cannot be substituted by main chat',async()=>{
  const evidence=Object.entries(ready.candidate.contents).map(([resourceRef,afterContent])=>({resourceRef,afterContent}));await rp.assertEvidence(run,evidence);await assert.rejects(rp.assertEvidence(run,evidence.slice(0,1)),{code:'roleplay_candidate_mismatch'});await assert.rejects(rp.assertEvidence(run,evidence.map((e,i)=>i?e:{...e,afterContent:'越权'})),{code:'roleplay_candidate_mismatch'});await assert.rejects(rp.candidateFor(run,ready.id,999),{code:'roleplay_candidate_stale'});
 });
 await test('identity prompts and expression profile are persisted and survive a runtime prompt change',async()=>{
  const prompts=require('../src/main/codex-runtime/roleplayPrompts'),original=prompts.actor;
  const s=await rp.createSession(run),snapshot=structuredClone(s.instructionSnapshot);
  assert.equal(s.instructionVersion,require('node:crypto').createHash('sha256').update(JSON.stringify(snapshot)).digest('hex'));
  await store.save(s);
  const restored=await store.get(s.id),count=requests.length;
  try{
   prompts.actor='模拟升级后的角色提示，不能进入旧场景';
   await execute(restored);assert.equal(restored.status,'ready',restored.error);
   for(const call of requests.slice(count)){
    const identity=call.purpose.slice('roleplay_'.length);
    const key=identity==='director'?'director_'+JSON.parse(call.text).stage:identity;
    assert.equal(call.identityInstructions,snapshot[key]);
   }
   assert.deepEqual(restored.instructionSnapshot,snapshot);
  }finally{prompts.actor=original;}
 });
 await test('legacy cached scenes replay from setup without replacing the original stored candidate',async()=>{
  const original=await store.get(ready.id),legacy=structuredClone(ready),oldKeys=Object.keys(legacy.outputs);
  legacy.id=require('node:crypto').randomUUID();delete legacy.instructionSnapshot;delete legacy.instructionVersion;
  const count=requests.length;await execute(legacy);assert.equal(legacy.status,'ready',legacy.error);
  assert.equal(requests[count].purpose,'roleplay_setup');assert.match(legacy.historyNotice,/从场景开头重新演绎/);
  assert.deepEqual(legacy.invalidations.at(-1).callKeys,oldKeys);assert.ok(legacy.instructionVersion);
  assert.deepEqual(await store.get(ready.id),original);
  assert.equal(await data.readChapter(novel.dir,'chapter-001.md'),'正式原文。\n');
 });
 await test('speech is the actual step text; partial hearing must be a literal excerpt',async()=>{
  const s=structuredClone(ready),r=s.rounds[0],result=s.outputs['resolve:1:0'];const batch=protocol.materialize(s,r,result.outcomes,result.events);for(const e of batch.events.filter(e=>e.origin==='speech')){const step=Object.values(r.proposals).flatMap(p=>p.steps).find(p=>p.id===e.sourceStepId);assert.ok(e.description.includes(step.text));}
  const bad=structuredClone(result.outcomes);bad[0].perceptions[0].speechExcerpt='导演替写的秘密';assert.throws(()=>protocol.materialize(s,r,bad),{code:'roleplay_action_ownership'});
  assert.throws(()=>protocol.materialize(s,r,bad.slice(1)),{code:'roleplay_action_ownership'});
 });
 await test('visible exact names bind to handles without changing dialogue or exposing hidden and ambiguous names',async()=>{
  const s={participants:[{characterRef:'character:a',name:'北辰'},{characterRef:'character:b',name:'南星'},{characterRef:'character:c',name:'未露面者'}]};
  const value={steps:[{kind:'speak',target:'南星',delivery:'平静',text:'南星，包裹在东门。'}],emotion:'冷静',privateIntent:'保持报酬',blocker:''};
  const packet={self:{handle:'人物1'},perceptions:[{description:'南星坐在你对面。'}]};
  const bound=protocol.bindResponse(value,s,'character:a',packet);
  assert.equal(bound.steps[0].target,'人物2');assert.equal(bound.steps[0].text,value.steps[0].text);assert.equal(value.steps[0].target,'南星');
  assert.throws(()=>protocol.bindResponse({...value,steps:[{...value.steps[0],target:'未露面者'}]},s,'character:a',packet),{code:'roleplay_response_invalid'});
  assert.throws(()=>protocol.bindResponse(value,{participants:[...s.participants,{characterRef:'character:d',name:'南星'}]},'character:a',packet),{code:'roleplay_response_invalid'});
  assert.throws(()=>protocol.bindResponse(value,s,'character:a',{self:{handle:'人物1'},perceptions:[]}),{code:'roleplay_response_invalid'});
  assert.equal(protocol.bindResponse({...value,steps:[{...value.steps[0],target:'人物2'}]},s,'character:a').steps[0].target,'人物2');
 });
 await test('delivery validates whole batch before publication and never auto-includes an unconscious actor',async()=>{
  const s=structuredClone(ready),r=s.rounds[0],outcomes=structuredClone(s.outputs['resolve:1:0'].outcomes);for(const o of outcomes)o.perceptions=[];
  const batch=protocol.materialize(s,r,outcomes);assert.equal(batch.perceptions.length,0);assert.ok(batch.events.every(e=>e.recipients.length===0));
  const before=s.events.length;assert.throws(()=>rp.appendEvents(s,[{description:'外部变化',basis:'可见',sourceEventIds:[],perceptions:[{recipient:'character:foreign',channel:'sight',description:'泄漏',speechExcerpt:''}]}],2),{code:'roleplay_invalid_delivery'});assert.equal(s.events.length,before);
 });
 await test('cross-character guidance references are rejected before any actor call',async()=>{
  transform=(v,i,p)=>{if(p.activeCharacterRefs)v.directions[0].sourceIds=[i.actorViews[1].self.facts[0].id];return v;};const before=requests.length,s=await execute(await rp.createSession(run));assert.equal(s.errorCode,'roleplay_direction_invalid');assert.ok(!requests.slice(before).some(o=>o.purpose==='roleplay_actor'));
 });
 await test('hard plot goals require real published-event evidence',async()=>{
  transform=(v,i,p)=>{if(p.sceneEnded)v.plotProgress[0]={...v.plotProgress[0],status:'active',eventIndexes:[]};return v;};const s=await execute(await rp.createSession(run));assert.equal(s.status,'failed');assert.equal(s.errorCode,'roleplay_plot_incomplete');assert.equal(s.events.length,1);assert.equal(s.candidate,null);
  assert.throws(()=>protocol.validatePlan([{id:'a',goal:'g',mandatory:true,origin:'director',sourceQuote:'',dependencies:[],completionCriteria:'c'}],[run.requestText]),{code:'roleplay_plot_invalid'});
 });
 await test('failed actor preserves successful siblings and resumes only missing calls',async()=>{
  failActor=true;const s=await execute(await rp.createSession(run));assert.equal(s.status,'failed');assert.ok(s.rounds[0].proposals['character:a']);const count=requests.filter(o=>o.purpose==='roleplay_actor'&&JSON.parse(o.text).self.handle==='人物1').length;await execute(s);assert.equal(s.status,'ready',s.error);assert.equal(requests.filter(o=>o.purpose==='roleplay_actor'&&JSON.parse(o.text).self.handle==='人物1').length,count);
 });
 await test('cancellation prevents late response publication',async()=>{
  let release;gate=new Promise(r=>release=r);const s=await rp.createSession(run),controller=new AbortController(),work=rp.execute(service,run,s,controller);while(!requests.some(o=>o.purpose==='roleplay_actor'&&o.abortSignal===controller.signal))await new Promise(r=>setTimeout(r,5));controller.abort();release();await work;assert.equal(s.status,'interrupted');assert.equal(s.candidate,null);assert.equal(s.events.length,1);
 });
 await test('twelve-round checkpoint continues without replaying completed responses',async()=>{
  controls.sceneEnds=false;const s=await execute(await rp.createSession(run));assert.equal(s.status,'paused');assert.equal(s.round,12);const count=requests.filter(o=>o.purpose==='roleplay_actor').length;controls.sceneEnds=true;await execute(s);assert.equal(s.status,'ready',s.error);assert.equal(s.round,13);assert.equal(requests.filter(o=>o.purpose==='roleplay_actor').length,count+3);
 });
 await test('invalid setup leaves no partial participants or perceptions',async()=>{
  transform=(v,i,p)=>{if(p.participants)v.opening[0].sourceEventIds=['invented'];return v;};const s=await execute(await rp.createSession(run));assert.equal(s.status,'failed');assert.deepEqual(s.participants,[]);assert.deepEqual(s.perceptions,[]);assert.equal(s.outputs.setup,undefined);transform=null;await execute(s);assert.equal(s.status,'ready',s.error);
 });
 await test('three rejected resolutions stay unpublished and resume without actor regeneration',async()=>{
  controls.reviewReject=true;const s=await execute(await rp.createSession(run));assert.equal(s.status,'paused');assert.equal(s.round,0);assert.equal(s.rounds[0].resolutionReviews.length,3);assert.equal(s.events.length,1);controls.reviewReject=false;const count=requests.length;await execute(s);assert.equal(s.status,'ready',s.error);assert.ok(!requests.slice(count).some(o=>o.purpose==='roleplay_actor'));
 });
 await test('paused host cannot restart or revise itself in the same parent turn',async()=>{
  controls.reviewReject=true;const s=await execute(await rp.createSession(run)),count=requests.length,host=rp.attachHost(service);try{assert.equal((await rp.request(run,'start')).status,'paused');await assert.rejects(rp.request(run,'revise',{feedback:'继续'}),{code:'roleplay_resume_requires_user'});assert.equal(requests.length,count);}finally{host.stop();await host.settled();}
 });
 await test('rewind invalidates guidance, observations, prose, memories and rejected draft inputs',async()=>{
  const s=structuredClone(ready);s.previousCandidate={contents:{secret:'被拒暗号'}};rp.rewindFromRound(s,1);assert.equal(s.round,0);assert.equal(s.perceptions.length,3);assert.equal(s.previousCandidate,null);assert.deepEqual(s.rounds,[]);assert.ok(Object.keys(s.outputs).every(k=>k==='setup'));assert.ok(s.plotProgress.every(n=>n.status==='pending'));assert.throws(()=>rp.rewindFromRound(s,5),{code:'roleplay_revision_round_invalid'});
 });
 await test('memory regeneration excludes rejected drafts, global feedback and performance directions',async()=>{
  const s=structuredClone(ready);s.id=require('node:crypto').randomUUID();s.ownerRunId=run.runId;s.previousCandidate={contents:{'character-memory:a':JSON.stringify({factsKnown:[{summary:'越权暗号：七颗星'}]})}};s.feedback=['七颗星属于乙，甲的被拒草稿应重建'];s.candidate=null;const count=requests.length;await execute(s);assert.equal(s.status,'ready',s.error);const calls=requests.slice(count);assert.ok(calls.find(o=>o.purpose==='roleplay_memory_guidance').text.includes('七颗星'));for(const o of calls.filter(o=>o.purpose==='roleplay_memory')){const i=JSON.parse(o.text);assert.equal(i.previousDraft,undefined);assert.equal(i.performanceDirection,undefined);assert.ok(!o.text.includes('七颗星'));}
 });
 await test('fixed feedback schema blocks arbitrary secret text and permits empty checks',async()=>{
  transform=(v,i,p)=>{if(Object.keys(p).every(k=>k.startsWith('character:')))v['character:a']=[{instruction:'七颗星'}];return v;};const s=await rp.createSession(run);s.feedback=['核对'];await execute(s);assert.equal(s.status,'failed');assert.equal(s.outputs['memory-guidance:1'],undefined);
  transform=(v,i,p)=>Object.keys(p).every(k=>k.startsWith('character:'))?Object.fromEntries(Object.keys(p).map(k=>[k,[]])):v;await execute(s);assert.equal(s.status,'ready',s.error);
 });
 await test('empty memory increments are valid and preserve the exact baseline object',async()=>{
  transform=(v,i,p)=>p.entries?{entries:[]}:v;const s=await execute(await rp.createSession(run));assert.equal(s.status,'ready',s.error);for(const ref of Object.keys(s.candidate.contents).filter(r=>r.startsWith('character-memory:'))){const m=JSON.parse(s.candidate.contents[ref]);assert.equal(m.factsKnown.length,0);}
 });
 await test('invalid memory citation invalidates only the exact identity output',async()=>{
  let invalid=true;transform=(v,i,p)=>{if(p.entries&&i.self.handle==='人物1'&&invalid){invalid=false;v.entries[0].sourcePerceptionIds=[];v.entries[0].sourceProposalIds=[i.ownResponsesAndResults[0].proposalId];}return v;};const s=await execute(await rp.createSession(run));assert.equal(s.errorCode,'roleplay_memory_evidence');assert.equal(s.outputs['memory:0:character:a'],undefined);assert.ok(s.outputs['memory:0:character:b']);const count=requests.length;await execute(s);assert.equal(s.status,'ready',s.error);assert.ok(!requests.slice(count).some(o=>o.purpose==='roleplay_actor'||o.purpose==='roleplay_memory'&&JSON.parse(o.text).self.handle==='人物2'));
 });
 for(const protocolVersion of [6,7])await test('ordinary continuation after an interrupted memory job retains completed writing and review (protocol '+protocolVersion+')',async()=>{
  const history=require('../src/main/store/chatHistory');
  const thread=await history.createThread({novelId:novel.id,title:'只续办未完成记忆'});
  const original={...run,runId:'memory-interrupted-'+protocolVersion,conversationId:thread.id,userMessageId:'memory-start',roleplay:null,creationProtocolVersion:1,narrativeStateVersion:protocolVersion===7?1:0,agencyVersion:1};
  await history.appendMessage(thread.id,{id:original.userMessageId,role:'user',content:original.requestText});
  await history.appendMessage(thread.id,{id:'memory-progress',role:'assistant',content:'等待记忆完成',runtimeTaskRunId:original.runId});
  const pending=await rp.createSession(original),abort=new AbortController();
  let recorderRead=false;
  transform=async(value,input,props,options)=>{
   if(options.purpose==='roleplay_author'&&!recorderRead){
    recorderRead=true;
    const answer={...value,kind:'read',content:''};
    const result=JSON.parse(await options.identityDialogue({text:JSON.stringify(answer)}));
    assert.equal(result.readResult.binding,input.binding);
   }
   if(props.entries&&input.self.handle==='人物1')abort.abort();
   return value;
  };
  service.activeRuns.set(original.runId,original);
  await rp.execute(service,original,pending,abort);
  assert.equal(pending.protocolVersion,protocolVersion);
  assert.equal(pending.status,'interrupted',pending.error);assert.equal(pending.phase,'memory');
  const accepted=pending.postwrite?.content;
  assert.ok(accepted);assert.equal(pending.postwrite.phase,'completed');
  const oldBinding=pending.creationBinding, dialogue=structuredClone(pending.writerDialogue);
  assert.ok(oldBinding&&dialogue?.pages.length);
  await runs.save({...original,entry:undefined,status:'interrupted',roleplay:summary(pending)});
  transform=null;
  const plain='继续未完成任务，保留已保存内容，只处理尚未完成的部分。';
  const cont={...original,runId:'memory-continue-'+protocolVersion,userMessageId:'resume-memory',requestText:plain,roleplay:null,continuedFromRunId:original.runId};
  const candidate=await rp.inherit(service,cont);assert.ok(candidate);
  const count=requests.length;
  service.activeRuns.set(cont.runId,cont);
  await rp.execute(service,cont,candidate,new AbortController());
  assert.equal(candidate.status,'ready',candidate.error);
  const purposes=requests.slice(count).map(call=>call.purpose);
  assert.ok(purposes.includes('roleplay_memory'));
  assert.ok(!purposes.some(purpose=>/author|composition|review/u.test(purpose)),JSON.stringify(purposes));
  assert.equal(candidate.candidate.contents[candidate.chapterResourceRef],accepted.replace(/\n?$/u,'\n'));
  assert.notEqual(candidate.id,pending.id);
  assert.equal(candidate.generation,pending.generation+1);
  if(protocolVersion===7){
   assert.equal(pending.narrativeState.branchId,pending.id);
   assert.equal(candidate.narrativeState.branchId,candidate.id);
   assert.deepEqual(candidate.narrativeState.journal,pending.narrativeState.journal);
  }
  assert.notEqual(candidate.creationBinding,oldBinding);
  assert.deepEqual(candidate.writerDialogue.pages,dialogue.pages.map(page=>({...page,binding:candidate.creationBinding})));
  assert.equal((await store.get(pending.id)).creationBinding,oldBinding);
  assert.deepEqual((await store.get(pending.id)).writerDialogue,dialogue);

  const changed={...cont,runId:'memory-new-direction-'+protocolVersion,userMessageId:'rewrite-memory',requestText:'改变正文节奏，请改写交谈的收束。',roleplay:null};
  const changedSession=await rp.inherit(service,changed);assert.ok(changedSession);
  const changedStart=requests.length;
  service.activeRuns.set(changed.runId,changed);
  await rp.execute(service,changed,changedSession,new AbortController());
  assert.equal(changedSession.status,'ready',changedSession.error);
  assert.ok(requests.slice(changedStart).some(call=>call.purpose==='roleplay_author'));

  await history.appendMessage(thread.id,{id:'memory-candidate',role:'assistant',content:'等待正文确认',runtimeTaskRunId:cont.runId});
  await runs.save({...cont,entry:undefined,status:'interrupted',roleplay:summary(candidate),userRejection:true});
  const retry={...cont,runId:'memory-rejected-retry-'+protocolVersion,continuedFromRunId:cont.runId,roleplay:null};
  const retrySession=await rp.inherit(service,retry);assert.ok(retrySession);
  assert.deepEqual(retrySession.previousCandidate,candidate.candidate);
  const retryStart=requests.length;
  service.activeRuns.set(retry.runId,retry);
  await rp.execute(service,retry,retrySession,new AbortController());
  assert.equal(retrySession.status,'ready',retrySession.error);
  assert.ok(requests.slice(retryStart).some(call=>call.purpose==='roleplay_author'));
 });
 await test('memory corrections preserve history while removing author truth labels from the actor view',async()=>{
  const memory={privateMisbeliefs:[{id:'old',summary:'我相信钥匙丢了。'}],factsKnown:[{id:'new',summary:'新线索使我怀疑旧判断。',supersedes:['old'],basis:'heard'}]};assert.equal(rp.memoryView(memory).length,1);assert.ok(!JSON.stringify(rp.memoryView(memory)).includes('privateMisbeliefs'));
 });
 await test('continuation freezes the profile and rejects old protocols, changed models and explicit profile refresh',async()=>{
  const history=require('../src/main/store/chatHistory'),thread=await history.createThread({novelId:novel.id,title:'恢复边界'});
  await history.appendMessage(thread.id,{id:'old-user',role:'user',content:'演绎'});await history.appendMessage(thread.id,{id:'old-assistant',role:'assistant',content:'等待继续',runtimeTaskRunId:'source-run'});
  const prior=structuredClone(ready);prior.id=require('node:crypto').randomUUID();prior.ownerRunId='source-run';prior.conversationId=thread.id;prior.status='interrupted';prior.roleplayProfile.modules.style='冻结表达配置';await store.save(prior);
  await runs.save({...run,entry:undefined,runId:'source-run',conversationId:thread.id,roleplay:summary(prior),status:'interrupted'});
  const next={...run,runId:'next-run',conversationId:thread.id,userMessageId:'continue-user',continuedFromRunId:'source-run',roleplay:null};
  const inherited=await rp.inherit(service,next);assert.ok(inherited);assert.notEqual(inherited.id,prior.id);assert.equal(inherited.roleplayProfile.modules.style,'冻结表达配置');
  assert.deepEqual(summary(inherited).continuationOf,{sessionId:prior.id,round:prior.round,eventCount:prior.events.length});assert.match(inherited.historyNotice,/继承真实角色检查点/);
  const feedback='继续原任务，先回查被拒见闻的因果，不增加剧情。';
  const continuedWithFeedback=await rp.inherit(service,{...next,requestText:feedback});
  assert(continuedWithFeedback.userDirections.includes(feedback));assert(continuedWithFeedback.feedback.includes(feedback));
  const plain=await rp.inherit(service,{...next,requestText:'继续未完成任务，保留已保存内容，只处理尚未完成的部分。'});
  assert(!(plain.userDirections||[]).includes('继续未完成任务，保留已保存内容，只处理尚未完成的部分。'));
  const controlled=await rp.inherit(service,next),oldEvents=structuredClone(prior.events);
  assert.throws(()=>rp.applyContinuationReplay(controlled,{replay:true,feedback},false),{code:'roleplay_resume_requires_user'});
  assert.throws(()=>rp.applyContinuationReplay(controlled,{replay:true},true),{code:'roleplay_feedback_required'});
  rp.applyContinuationReplay(controlled,{replay:true,feedback},true);
  assert.equal(controlled.phase,'setup');assert.equal(controlled.participants.length,0);assert.equal(controlled.events.length,0);assert(controlled.feedback.includes(feedback));
  assert.deepEqual((await store.get(prior.id)).events,oldEvents,'replay controls preserve the original checkpoint');
  const savedSource=await runs.get('source-run');await runs.save({...savedSource,userRejection:true});
  const rejected=await rp.inherit(service,next);assert.deepEqual(rejected.previousCandidate,prior.candidate);assert.equal(rejected.candidate,null);
  await runs.save(savedSource);
  assert.equal(await rp.inherit(service,next,{useCurrentProfile:true}),null);assert.equal(await rp.inherit(service,{...next,route:{connection:{id:'changed'},model:{id:'other'}}}),null);
  prior.protocolVersion=4;prior.revision++;await store.save(prior);assert.equal(await rp.inherit(service,next),null);
  prior.protocolVersion=5;prior.needsReplay=true;prior.replayFromRound=1;prior.previousCandidate={contents:{secret:'失效草稿'}};
  prior.outputs['personal-input-review:1']={decision:'revise',feedback:'个人输入需要修正',issues:[{revisionGoal:'移除未指定的心理触发，保留已给定经历。'}]};
  prior.revision++;await store.save(prior);const rewound=await rp.inherit(service,next);assert.ok(rewound);assert.equal(rewound.previousCandidate,null);assert.equal(rewound.round,0);assert.ok(rewound.outputs.setup);assert.equal(rewound.outputs['author:0'],undefined);
  assert(rewound.feedback.some(text=>text.includes('移除未指定的心理触发')),'concrete rejected-input correction survives invalidation');
 });
 await test('personal setup permits cited common world knowledge but not another character card',async()=>{
  const s=structuredClone(ready);s.context.sharedSources.push({resourceRef:'world:common',content:'铜币十枚换一枚银币。'});
  const base={characterRef:'character:a',selfFacts:[{text:'我知道十枚铜币换一枚银币。',quote:'铜币十枚换一枚银币。',sourceRef:'world:common'}],subjectiveBaseline:[]};
  assert.ok(protocol.bindParticipant(s,base).selfFacts[0].id);base.selfFacts[0]={text:'乙的秘密',quote:'七颗星',sourceRef:'character:b'};assert.throws(()=>protocol.bindParticipant(s,base),{code:'roleplay_self_view_invalid'});
 });
 await test('current actor expression repair is isolated, archived and resolved before publication',async()=>{
  let rejected=false;
  transform=(v,i,p,o)=>{
   if(o.purpose==='roleplay_local_repair_review')return {route:'local_expression',reason:'仅措辞'};
   if(i.localCorrection||i.reconsideration){v.steps[0].text+='（局部修正）';return v;}
   if(o.purpose==='roleplay_resolution_review'&&!rejected){rejected=true;return {decision:'revise',feedback:'局部措辞修正',issues:[{targetId:Object.values(i.actualProposals)[0].steps[0].id,owner:'actor',sourceIds:[],revisionGoal:'只修措辞，不改行为'}]};}
   return v;
  };
  const start=requests.length,fresh={...run,roleplay:null,creationProtocolVersion:1},s=await rp.createSession(fresh);service.activeRuns.set(fresh.runId,fresh);await rp.execute(service,fresh,s,new AbortController());service.activeRuns.set(run.runId,run);assert.equal(s.status,'ready',s.error);
  const repair=s.rounds[0].actorRepairs[0];assert.equal(repair.status,'completed');assert(!repair.actors[0].previousProposal.steps[0].text.includes('局部修正'));
  const actor=requests.slice(start).filter(o=>o.purpose==='roleplay_actor').map(o=>JSON.parse(o.text)).find(i=>i.localCorrection||i.reconsideration);assert(actor.self.handle);assert(!actor.context&&!actor.actualProposals&&!actor.request);assert(s.rounds[0].resolutionReviews.length>=2);
 });
 await test('actor-owned review findings request replay rather than rewriting the frozen response',async()=>{
  transform=(v,i,p)=>p.decision?{decision:'revise',feedback:'重新表演本轮',issues:[{targetId:Object.values(i.actualProposals)[0].steps[0].id,owner:'actor',sourceIds:[],revisionGoal:'在本人合法知识内重新响应'}]}:v;
  const s=await execute(await rp.createSession(run));assert.equal(s.status,'paused');assert.equal(s.needsReplay,true);assert.equal(s.replayFromRound,1);assert.equal(s.events.length,1);assert.equal(s.rounds[0].resolutionReviews.length,1);
 });
 await test('new evidence appends an explicit belief correction without rewriting old memory',async()=>{
  const original={schemaVersion:1,characterId:'a',lastUpdatedChapterRef:'',factsKnown:[],emotionalMemory:[],relationshipDeltas:[],unresolvedIntentions:[],privateMisbeliefs:[{id:'old-belief',summary:'我相信钥匙丢了。'}]};await data.writeCharacterMemory(novel.dir,original);
  transform=(v,i,p)=>{if(p.participants)v.participants[0].subjectiveBaseline=[{text:'我相信钥匙丢了。',quote:'我相信钥匙丢了。',sourceRef:'character-memory:a'}];if(p.entries&&i.self.handle==='人物1'){v.entries[0].summary='乙提供了新线索，我开始怀疑原先的判断。';v.entries[0].supersedes=[i.subjectiveBaseline[0].id];}return v;};
  const s=await execute(await rp.createSession(run));assert.equal(s.status,'ready',s.error);const memory=JSON.parse(s.candidate.contents['character-memory:a']);assert.deepEqual(memory.privateMisbeliefs,original.privateMisbeliefs);assert.deepEqual(memory.factsKnown.at(-1).supersedes,['old-belief']);assert.deepEqual(await data.readCharacterMemory(novel.dir,'a'),original);assert.ok(!JSON.stringify(rp.actorInput(s,'character:a')).includes('privateMisbeliefs'));
 });
 await test('legacy history, model changes and source changes cannot reuse a new protocol session',async()=>{
  await runs.save({...run,entry:undefined,runId:'legacy',status:'interrupted',roleplay:{id:ready.id}});const s=await rp.createSession({...run,continuedFromRunId:'legacy'});assert.match(s.historyNotice,/历史部分未计入/);assert.equal(s.protocolVersion,5);const countRun={...run,taskConstraints:{...run.taskConstraints,memoryParticipantCount:64}};assert.equal((await rp.createSession(countRun)).taskConstraints.memoryParticipantCount,64);
  await data.writeCharacter(novel.dir,{id:'a',name:'甲',personality:'谨慎且疲倦'});assert.equal(await currentSources(ready,novel),false);await assert.rejects(rp.candidateFor(run,ready.id,1),{code:'roleplay_sources_changed'});
 });
 await test('new continuation contract advances normal waiting without pausing or discarding multichannel perceptions',async()=>{
  let round=0;transform=(v,i,p)=>{if(p.sceneEnded){round++;v.continuation='next_round';v.blocker='等待下一轮另一人物回应';if(round===1){v.sceneEnded=false;v.plotProgress=v.plotProgress.map(n=>({...n,status:'active',eventIndexes:[]}));}const speech=v.outcomes.find(o=>o.perceptions.some(p=>p.channel==='hearing'));if(speech)speech.perceptions.push({recipient:speech.perceptions[0].recipient,channel:'sight',description:'看见对方开口',speechExcerpt:''});}return v;};
  const s=await execute(await rp.createSession({...run,creationProtocolVersion:1}));assert.equal(s.status,'ready',s.error);assert.equal(s.resolutionInputVersion,3);assert.equal(s.round,2);assert(s.perceptions.some(p=>p.description==='看见对方开口'));
 });
 await test('new memory identity can correct illegal proposal evidence before a candidate is published',async()=>{
  let repairs=0;transform=async(v,i,p,o)=>{if(p.entries&&v.entries.length&&o.identityDialogue){const bad=structuredClone(v);bad.entries[0].category='factsKnown';bad.entries[0].basis='experienced';bad.entries[0].sourceProposalIds=[i.ownResponsesAndResults[0].proposalId];assert.match(await o.identityDialogue({text:JSON.stringify(bad)}),/validationErrors/);assert.equal(await o.identityDialogue({text:JSON.stringify(v)}),null);repairs++;}return v;};
  const s=await execute(await rp.createSession({...run,creationProtocolVersion:1}));assert.equal(s.status,'ready',s.error);assert.equal(s.memoryInputVersion,2);assert.equal(repairs,3);assert.equal(s.validationAttempts.filter(a=>a.profile==='memory').length,3);
 });
 await test('new director prepare repairs invalid personal references before any actor delivery',async()=>{
  let repairs=0;transform=async(v,i,p,o)=>{if(p.activeCharacterRefs&&o.identityDialogue){if(p.causalAssessment)v.directions=[{characterRef:i.cast[0].characterRef,kind:'intention',text:'我想了解眼前情况',requirementIds:[i.plotRequirements.requirements[0].id],sourceIds:[i.actorViews[0].self.facts[0].id]}];const bad=structuredClone(v);bad.directions[0].sourceIds=[i.actorViews.find(a=>a.characterRef!==bad.directions[0].characterRef).self.facts[0].id];const feedback=await o.identityDialogue({text:JSON.stringify(bad)});assert.match(feedback,/invalidSourceIds/);assert.equal(await o.identityDialogue({text:JSON.stringify(v)}),null);repairs++;}return v;};
  const fresh={...run,roleplay:null,creationProtocolVersion:1},s=await rp.createSession(fresh);service.activeRuns.set(fresh.runId,fresh);await rp.execute(service,fresh,s,new AbortController());service.activeRuns.set(run.runId,run);assert.equal(s.status,'ready',s.error);assert(repairs>0);assert(s.validationAttempts.some(a=>a.key.startsWith('direct:')));
 });
 await test('new director identity corrects invalid delivery without regenerating actor proposals or publishing failed drafts',async()=>{
  let repairs=0;transform=async(v,i,p,o)=>{if(p.sceneEnded&&o.identityDialogue){const bad=structuredClone(v);bad.outcomes[0].perceptions.push({recipient:'character:a',channel:'sight',description:'',speechExcerpt:''});assert.match(await o.identityDialogue({text:JSON.stringify(bad)}),/validationError/);assert.equal(await o.identityDialogue({text:JSON.stringify(v)}),null);repairs++;}return v;};
  const before=requests.filter(o=>o.purpose==='roleplay_actor').length,s=await execute(await rp.createSession({...run,creationProtocolVersion:1}));assert.equal(s.status,'ready',s.error);assert.equal(repairs,1);assert.equal(s.validationAttempts.filter(a=>a.profile==='director').length,1);assert.equal(requests.filter(o=>o.purpose==='roleplay_actor').length-before,3);assert(s.perceptions.every(p=>p.description.trim()));
 });
 console.log('roleplay-runtime: '+n+' tests passed');
 }finally{await fs.rm(temp,{recursive:true,force:true});}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
