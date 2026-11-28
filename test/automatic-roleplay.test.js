'use strict';
const { prepareAutomatic, resumeTheatre } = require('../src/main/codex-runtime/roleplaySession');
const { summary } = require('../src/main/codex-runtime/roleplayProgress');
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const auto=require('../src/main/codex-runtime/automaticRoleplay');
test('new parent continuation repairs only a rejected child direction and preserves old evidence',()=>{
 const prior={id:'old-child',ownerRunId:'old-parent:theatre:s',routeIdentity:{modelId:'same'},generation:1,round:1,events:[{id:'e',round:1}],perceptions:[],participants:[{characterRef:'character:a',selfFacts:[{id:'known'}]}],personalBaselineReviewed:true,rounds:[{number:1,resolved:true,sceneAfter:'原状态',plotProgressAfter:[]},{number:2,directions:[{id:'bad'}],personalInputReview:{decision:'revise',feedback:'只删额外指导',issues:[{targetId:'bad',revisionGoal:'删额外指导'}]}}],outputs:{'direct:2':{}},calls:[],plotPlan:[],feedback:[],needsReplay:true,replayFromRound:2,status:'paused',error:'只删额外指导'};
 const before=structuredClone(prior),parent={routeIdentity:{modelId:'same'},userDirections:['只重做本场指导，保留前轮']},run={runId:'new-parent:theatre:s'};
 const next=resumeTheatre(prior,run,parent);assert.notEqual(next.id,prior.id);assert.equal(next.ownerRunId,run.runId);assert.equal(next.round,1);assert.deepEqual(next.events,prior.events);assert.equal(next.rounds.length,1);assert.equal(next.participants[0].selfFacts[0].id,'known');assert.equal(next.needsReplay,false);assert(next.feedback.includes(parent.userDirections[0]));assert.deepEqual(prior,before);
 assert.equal(resumeTheatre(next,run,parent),next);assert.throws(()=>resumeTheatre(prior,run,{...parent,routeIdentity:{modelId:'changed'}}),{code:'automatic_checkpoint_invalid'});
 const req=require('../src/main/codex-runtime/plotRequirements'),incoming=req.forScene(req.bind({requirements:[]},['原场'],['character:a']),0,2);
 const pending={...structuredClone(prior),protocolVersion:6,needsReplay:false,rounds:[{number:1,resolved:true,sceneAfter:'原状态',plotProgressAfter:[]},{number:2,prepared:true,directions:[{id:'old-contract-direction'}],proposals:{}}]};
 const rebound=resumeTheatre(pending,{...run,inheritedPlotRequirements:incoming},parent);assert.equal(rebound.plotRequirements.id,incoming.id);assert.equal(rebound.forcePrepareOnNextRound,true);assert.equal(rebound.rounds.length,1);assert.deepEqual(rebound.events,prior.events);assert.equal(pending.rounds.length,2);
 const revoked={id:'old-goal',origin:'user',mandatory:true,sourceQuote:'筹备密谈',goal:'筹备密谈',completionCriteria:'开始准备',dependencies:[]};
 const retained={id:'other-goal',origin:'director',mandatory:false,sourceQuote:'',goal:'到门外看看',completionCriteria:'踏出门口',dependencies:[revoked.id]};
 const oldProgress=[{nodeId:revoked.id,status:'completed',eventIds:['e']}];
 const scopedParent={...parent,automaticReplayDirectionScenes:{1:'different-scene'},feedback:parent.userDirections};
 const contracted=resumeTheatre({...pending,plotPlan:[revoked,retained],plotProgress:oldProgress},{...run,automaticSceneId:'s',inheritedPlotRequirements:incoming},scopedParent);
 assert.deepEqual(contracted.plotPlan,[{...retained,dependencies:[]}]);
 assert.deepEqual(contracted.events,prior.events);
 assert(!contracted.feedback.includes(parent.userDirections[0]));
});
test('automatic mode survives task derivation; theatre needs real multi-person scope and quoted request',async()=>{
 const r=await require('../src/main/codex-runtime/taskRequirements').deriveRequirements({executionMode:'auto_roleplay',text:'写一章',taskConstraints:{}});assert.equal(r.executionMode,'auto_roleplay');
 const scene={id:'s',participantRefs:['character:a','character:b'],requestQuote:'交谈',scopeStartQuote:'两人交谈',scopeEndQuote:'两人交谈',constraintQuotes:[],interactionReason:'需要互相回应',entryState:'在门口',exitCondition:'交谈结束'};
 auto.validatePlan({interactions:[scene]},'两人交谈',['character:a','character:b']);
 const bounded={...scene,requestQuote:'保留交谈',scopeStartQuote:'开场甲乙互问',scopeEndQuote:'两人告别'};
 auto.validatePlan({interactions:[bounded]},'本章保留交谈。独白。开场甲乙互问，然后两人告别。独白。',['character:a','character:b']);
 assert.throws(()=>auto.validatePlan({interactions:[{...bounded,scopeStartQuote:'两人告别',scopeEndQuote:'开场甲乙互问'}]},'保留交谈。开场甲乙互问，然后两人告别。',['character:a','character:b']),{code:'automatic_plan_invalid'});
 assert.throws(()=>auto.validatePlan({interactions:[bounded,{...bounded,id:'overlap'}]},'保留交谈。开场甲乙互问，然后两人告别。',['character:a','character:b']),{code:'automatic_plan_invalid'});

 assert.throws(()=>auto.validatePlan({interactions:[{...scene,participantRefs:['character:a']}]},'交谈',['character:a']),{code:'automatic_plan_invalid'});
 assert.throws(()=>auto.validatePlan({interactions:[{...scene,requestQuote:'不存在'}]},'交谈',['character:a','character:b']),{code:'automatic_plan_invalid'});
});
for(const interaction of [false,true])test(interaction?'theatre writer owns its passage; surrounding standard passages get one whole-chapter postwrite':'solo narration starts no actors and uses standard whole-chapter writing plus one postwrite',async()=>{
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),'mana-automatic-'));process.env.MANA_USER_DATA_ROOT=path.join(temp,'data');
 const rp=require('../src/main/codex-runtime/roleplaySession'),data=require('../src/main/store/novelData'),runs=require('../src/main/store/chatRuns');
 try{
  const novel=await require('../src/main/store/novels').createNovel({title:'自动写作',dir:path.join(temp,'novel')});
  for(const [id,name]of [['a','甲'],['b','乙']])await data.writeCharacter(novel.dir,{id,name,personality:id==='a'?'谨慎':'沉稳'});
  await data.writeChapterWithMeta(novel.dir,'chapter-001.md','原稿。',{}, {baseContent:''});
  const run={narrativeStateVersion:0,runId:interaction?'multi':'solo',conversationId:'c',entry:novel,novelId:novel.id,status:'running',executionMode:'auto_roleplay',requestText:interaction?'甲独自回想往事。甲乙在门口交谈。乙走后，甲独自回家。':'甲独自在门口想事情。',items:[],explicitTaskConstraints:{memoryUpdateRequired:false,atomicMemoryWithChapter:false},taskConstraints:require('../src/main/codex-runtime/taskLedger').normalizeTaskConstraints({operation:'roleplay',savePolicy:'project',targetResourceRefs:['chapter:chapter-001.md'],narrativePerspective:{mode:'limited',focusCharacterRef:'character:a'},memoryUpdateRequired:false,atomicMemoryWithChapter:false})};
  run.taskConstraints=require('../src/main/codex-runtime/taskLedger').normalizeTaskConstraints({...run.taskConstraints,participantCharacterRefs:['character:a','character:b'],participantScopeFixed:true});
  run.workspaceRoot=(await require('../src/main/codex-runtime/nativeNovelWorkspace').syncNativeNovelWorkspace(novel,path.join(temp,'workspaces'))).root;
  const calls=[],progress=[];let controller=new AbortController(),stopActor=interaction;
  const service={activeRuns:new Map([[run.runId,run]]),runRecords:new Map(),_emitEvent(){},async _checkpointRun(){await runs.save({...run,entry:undefined,version:(run.version=(run.version||0)+1)});},async runOneShot(o){
   if(run.roleplay?.activeTheatre)progress.push(structuredClone(run.roleplay.activeTheatre));
   calls.push(o);if(stopActor&&o.purpose==='roleplay_actor'){stopActor=false;controller.abort();}await o.onStarted?.({threadId:'call-'+calls.length,runId:'call-'+calls.length});
   if(o.purpose==='automatic_interaction_plan')return {text:JSON.stringify({interactions:interaction?[{id:'talk',participantRefs:['character:a','character:b'],requestQuote:'在门口交谈',scopeStartQuote:'甲乙在门口交谈。',scopeEndQuote:'甲乙在门口交谈。',constraintQuotes:[],interactionReason:'两人需要相互回应',entryState:'站在门口',exitCondition:'交谈结束'}]:[]})};
   if(o.purpose==='automatic_standard_part')return {text:JSON.stringify({scope:JSON.parse(o.text).activeScope,appendText:'标准叙述部分。'})};
   if(['automatic_chapter_writer','writing_revision'].includes(o.purpose))return {text:JSON.stringify({participantCharacterRefs:interaction?['character:a','character:b']:[],narrativePerspective:null,changes:[{resourceRef:'chapter:chapter-001.md',content:'完整一章。甲想了一会，随后把门推开。'}]})};
   const review=require('./fixtures/fake-responses-server').candidateReviewFixture({text:{format:{schema:o.outputSchema}},input:o.text});if(review)return review;
   const input=JSON.parse(o.text);return {text:JSON.stringify(require('./fixtures/roleplay-v5').identityResponse(input,o.outputSchema.properties))};
  }};
  const s=await rp.createSession(run);await rp.execute(service,run,s,controller);if(interaction){assert.equal(s.status,'interrupted');assert.equal(s.theatres.length,1);assert.equal(s.passageParts.length,1);const oldChild=s.theatres[0].session;const oldChildId=oldChild.id;s.id=require('node:crypto').randomUUID();run.runId='continued-multi';s.ownerRunId=run.runId;s.generation++;service.activeRuns=new Map([[run.runId,run]]);controller=new AbortController();await rp.execute(service,run,s,controller);assert.notEqual(s.theatres[0].session.id,oldChildId);assert.equal(s.theatres[0].session.continuationOf.sessionId,oldChildId);assert.equal(oldChild.status,'interrupted');}assert.equal(s.status,'ready',s.error);
  const prepared=await require('../src/main/mcp/writingTools').prepareNovelPatch({roleplaySessionId:s.id,roleplayRevision:s.candidate.revision},{novel,novelDir:novel.dir,expectedRunId:run.runId});
  assert.equal(prepared.preparedOnly,true);assert.equal(prepared.resources.length,1);assert.equal(await data.readChapter(novel.dir,'chapter-001.md'),'原稿。');
  if(!interaction){assert.equal(s.participants.length,0);assert.deepEqual((await runs.get(run.runId)).taskConstraints.participantCharacterRefs,['character:a','character:b']);}
  assert.equal(calls.filter(o=>o.purpose==='automatic_chapter_writer').length,0);assert.equal(calls.filter(o=>o.purpose==='writing_revision').length,1);assert.equal(calls.filter(o=>o.purpose==='writing_candidate_review').length,2);assert.equal(s.postwrite.phase,'completed');assert.equal(s.postwrite.revisionCount,1);
  if(interaction)assert(progress.some(p=>p.participants.length===2&&p.phase==='acting'),'parent exposes the active child instead of only zero parent actors/rounds');
  assert.equal(calls.filter(o=>o.purpose==='automatic_standard_part').length,interaction?2:1);
  assert.equal(s.passageParts.filter(p=>p.kind==='theatre').length,interaction?1:0);
  const revision=calls.find(o=>o.purpose==='writing_revision');assert(revision.text.includes(JSON.stringify(s.automaticDraft).slice(1,-1)));
  assert.equal(calls.some(o=>o.purpose==='roleplay_composition'),false);assert.equal(calls.some(o=>o.purpose==='roleplay_actor'),interaction);
  for(const theatre of s.theatres){assert.equal(theatre.session.plotRequirements.id,s.plotRequirements.id);assert(theatre.session.plotRequirements.scope);assert(!theatre.session.calls.some(c=>c.key.startsWith('requirements:')));assert.equal(theatre.session.status,'fragment_ready');assert.equal(theatre.session.candidate,null);assert.equal(theatre.session.postwrite,undefined);assert(!theatre.session.calls.some(c=>/memory|composition|postwrite/u.test(c.key)));assert(theatre.session.calls.some(c=>c.key.startsWith('author:')));}
  if(interaction){const request=JSON.parse(calls.find(o=>o.purpose==='roleplay_setup').text).request;assert(!request.includes('回想往事'));assert(!request.includes('独自回家'));assert(request.includes('甲乙在门口交谈'));assert(s.events.length);assert(s.perceptions.length);assert(s.theatres[0].idMapping);}
  assert.equal(await data.readChapter(novel.dir,'chapter-001.md'),'原稿。');
 }finally{await fs.rm(temp,{recursive:true,force:true});}
});

test('automatic solo chapter needs no character cards; stopped passage resumes without duplicate plan or prose',async()=>{
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),'mana-auto-solo-'));process.env.MANA_USER_DATA_ROOT=path.join(temp,'data');
 const rp=require('../src/main/codex-runtime/roleplaySession'),data=require('../src/main/store/novelData');
 try{
  const novel=await require('../src/main/store/novels').createNovel({title:'无角色卡独白',dir:path.join(temp,'novel')});await data.writeChapterWithMeta(novel.dir,'chapter-001.md','',{}, {baseContent:''});
  const run={narrativeStateVersion:0,runId:'solo-stop',conversationId:'solo',entry:novel,novelId:novel.id,status:'running',executionMode:'auto_roleplay',requestText:'写一个人的独白。',items:[],explicitTaskConstraints:{memoryUpdateRequired:false,atomicMemoryWithChapter:false},taskConstraints:require('../src/main/codex-runtime/taskLedger').normalizeTaskConstraints({operation:'roleplay',savePolicy:'project',targetResourceRefs:['chapter:chapter-001.md'],memoryUpdateRequired:false,atomicMemoryWithChapter:false})};
  let controller=new AbortController(),stop=true;const calls=[];
  const service={activeRuns:new Map([[run.runId,run]]),runRecords:new Map(),_emitEvent(){},async _checkpointRun(){},async runOneShot(o){calls.push(o);if(o.purpose==='roleplay_requirements')return {text:JSON.stringify(require('./fixtures/roleplay-v5').identityResponse(JSON.parse(o.text),o.outputSchema.properties))};if(o.purpose==='automatic_standard_part'){if(stop){stop=false;controller.abort();}return {text:JSON.stringify({scope:JSON.parse(o.text).activeScope,appendText:'独白完整正文。'})};}const result=require('./fixtures/fake-responses-server').candidateReviewFixture({text:{format:{schema:o.outputSchema}},input:o.text});assert(result,o.purpose);return result;}};
  const s=await rp.createSession(run);await rp.execute(service,run,s,controller);assert.equal(s.status,'interrupted');assert.equal(s.passageParts.length,0);assert.equal(s.candidate,null);
  controller=new AbortController();await rp.execute(service,run,s,controller);assert.equal(s.status,'ready',s.error);assert.equal(s.passageParts.length,1);assert.equal(s.theatres.length,0);assert.equal(s.postwrite.revisionCount,1);assert(!calls.some(o=>/actor|interaction_plan/u.test(o.purpose)));
  const original=service.runOneShot;service.runOneShot=async o=>{if(o.purpose==='automatic_standard_part')return {text:JSON.stringify({scope:{...JSON.parse(o.text).activeScope,previousTextHash:'stale'},appendText:'迟到片段。'})};return original(o);};
  const stale=await rp.createSession(run);await rp.execute(service,run,stale,new AbortController());assert.equal(stale.errorCode,'automatic_passage_invalid');assert.equal(stale.passageParts.length,0);assert.equal(stale.candidate,null);
  const unknown=await rp.createSession(run);unknown.automaticProtocolVersion=999;await rp.execute(service,run,unknown,new AbortController());assert.equal(unknown.errorCode,'automatic_protocol_unavailable');assert.equal(unknown.candidate,null);assert.equal(summary(unknown).canContinue,false);
 }finally{await fs.rm(temp,{recursive:true,force:true});}
});

test('automatic plan repairs in the same isolated identity, preserving invalid quotations',async()=>{
 const scene={id:'s',participantRefs:['character:a','character:b'],requestQuote:'交谈',scopeStartQuote:'甲乙交谈。',scopeEndQuote:'甲乙交谈。',constraintQuotes:[],interactionReason:'互相回应',entryState:'门口',exitCondition:'离开'};
 const s={context:{actors:[{characterRef:'character:a',card:{content:'{"name":"甲"}'}},{characterRef:'character:b',card:{content:'{"name":"乙"}'}}],sharedSources:[]},taskConstraints:{narrativePerspective:{mode:'limited',focusCharacterRef:'character:a'}},participants:[],requestText:'甲乙交谈。',events:[],perceptions:[],rounds:[],outputs:{},feedback:[],id:'parent'};
 let options;
 const stopped=Error('after plan');
 await assert.rejects(()=>prepareAutomatic({service:{async runOneShot(o){if(o.purpose!=='automatic_interaction_plan')throw stopped;options=o;const invalid={interactions:[{...scene,requestQuote:'“交谈”（依据）'}]};const reply=await o.identityDialogue({text:JSON.stringify(invalid)});assert(reply.includes('requestQuote'));assert.equal(await o.identityDialogue({text:JSON.stringify({interactions:[scene]})}),null);return {text:JSON.stringify({interactions:[scene]})};}},run:{runId:'r'},s,controller:new AbortController(),live(){},async checkpoint(){}}),e=>e===stopped);
 assert.equal(s.planningAttempts.length,1);assert.equal(options.maxTurns,3);assert.equal(options.isolatedIdentity,true);assert.equal(options.readOnly,true);assert(!options.text.includes('card'));assert.equal(s.automaticPlan.interactions[0].id,'s');
});

test('unified writer sequence excludes inherited and invisible event IDs',()=>{
 const s={passageParts:[{kind:'theatre',index:0,sceneId:'one',content:''},{kind:'standard',index:1,content:'桥段。'},{kind:'theatre',index:1,sceneId:'two',content:''}],theatres:[{id:'one',session:{narrativeSeed:{journal:[]},events:[{id:'heard'},{id:'secret'}]}},{id:'two',session:{narrativeSeed:{journal:[{batch:{events:[{id:'heard'}]}}]},events:[{id:'heard'},{id:'reply'},{id:'private'}]}}]};
 const sequence=require('../src/main/codex-runtime/automaticRoleplay').writerSequence(s,{chronology:['heard','reply']});
 assert.deepEqual(sequence[0].eventIds,['heard']);assert.deepEqual(sequence[2].eventIds,['reply']);assert.equal(sequence[1].content,'桥段。');assert(!JSON.stringify(sequence).includes('secret'));assert(!JSON.stringify(sequence).includes('private'));
});

test('empty boundary planning cannot erase an uncovered author requirement or a solo chapter',()=>{
 const auto=require('../src/main/codex-runtime/automaticRoleplay');
 const s={requestText:'先写独白。甲乙交谈。最后离开。',automaticPlan:{boundaryNarration:{beforeFirst:false,afterLast:false},interactions:[{scopeStartQuote:'甲乙交谈。',scopeEndQuote:'甲乙交谈。'}]},plotRequirements:{requirements:[]}};
 assert.equal(auto.emptyBoundary(s,0,{}),true);assert.equal(auto.emptyBoundary(s,1,null),true);
 s.plotRequirements.requirements=[{authority:'author',strength:'must',temporal:'future',kind:'behavior',source:{sourceIndex:0,start:0,end:5}},{authority:'author',strength:'must',temporal:'future',kind:'behavior',source:{sourceIndex:0,start:10,end:15}}];
 assert.equal(auto.emptyBoundary(s,0,{}),false);assert.equal(auto.emptyBoundary(s,1,null),false);
 s.automaticPlan.interactions=[];assert.equal(auto.emptyBoundary(s,0,null),false);
 assert.throws(()=>auto.validatePlan({boundaryNarration:{beforeFirst:'false',afterLast:false},interactions:[]},'',[]),{code:'automatic_plan_invalid'});
});

test('explicit source intervals disambiguate repeated automatic theatre boundary quotes',()=>{
 const {locateScene,validatePlan}=require('../src/main/codex-runtime/automaticRoleplay');
 const request='开场两人议事。收束。其后独白。开场两人议事。收束。';
 const ref=['character:a','character:b'];
 const scene={id:'second',participantRefs:ref,requestQuote:'两人议事。',scopeStartQuote:'开场',scopeEndQuote:'收束。',constraintQuotes:[],interactionReason:'实际交互',entryState:'开场',exitCondition:'收束'};
 assert.throws(()=>validatePlan({interactions:[scene]},request,ref),{code:'automatic_plan_invalid'});
 const second={...scene,scopeStart:request.lastIndexOf('开场'),scopeEnd:request.length};
 validatePlan({interactions:[second]},request,ref);
 assert.equal(request.slice(locateScene(second,request).start,locateScene(second,request).end),'开场两人议事。收束。');
 assert.throws(()=>validatePlan({interactions:[second,{...second,id:'overlap'}]},request,ref),{code:'automatic_plan_invalid'});
 assert.throws(()=>locateScene({...second,scopeStart:second.scopeStart+1},request),{code:'automatic_plan_invalid'});
});

test('a single ordered quote pair needs no offsets even when the opening repeats later',()=>{
 const refs=['character:a','character:b'];
 const scene={id:'door',participantRefs:refs,requestQuote:'敲门',scopeStartQuote:'敲门',scopeEndQuote:'说完',constraintQuotes:[],interactionReason:'回应',entryState:'门外',exitCondition:'说完'};
 const plan={interactions:[scene],boundaryNarration:{beforeFirst:false,afterLast:true}};
 assert.deepEqual(require('../src/main/codex-runtime/structuredOutputSchema').shapeErrors(plan,auto.planSchema(refs,true,true)),[]);
 auto.validatePlan(plan,'敲门，二人说完，又去敲门',refs);
 assert.deepEqual(auto.locateScene(scene,'敲门，二人说完，又去敲门'),{start:0,end:7});
});

require('./fixtures/automatic-roleplay-handoff.cjs');
require('./fixtures/automatic-roleplay-round-addressing.cjs');
