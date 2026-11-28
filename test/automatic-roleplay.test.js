'use strict';
const { prepareAutomatic } = require('../src/main/codex-runtime/roleplaySession');
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const auto=require('../src/main/codex-runtime/automaticRoleplay');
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
  const run={runId:interaction?'multi':'solo',conversationId:'c',entry:novel,novelId:novel.id,status:'running',executionMode:'auto_roleplay',requestText:interaction?'甲独自回想往事。甲乙在门口交谈。乙走后，甲独自回家。':'甲独自在门口想事情。',items:[],explicitTaskConstraints:{memoryUpdateRequired:false,atomicMemoryWithChapter:false},taskConstraints:require('../src/main/codex-runtime/taskLedger').normalizeTaskConstraints({operation:'roleplay',savePolicy:'project',targetResourceRefs:['chapter:chapter-001.md'],narrativePerspective:{mode:'limited',focusCharacterRef:'character:a'},memoryUpdateRequired:false,atomicMemoryWithChapter:false})};
  const calls=[];let controller=new AbortController(),stopActor=interaction;
  const service={activeRuns:new Map([[run.runId,run]]),runRecords:new Map(),_emitEvent(){},async _checkpointRun(){await runs.save({...run,entry:undefined,version:(run.version=(run.version||0)+1)});},async runOneShot(o){
   calls.push(o);if(stopActor&&o.purpose==='roleplay_actor'){stopActor=false;controller.abort();}await o.onStarted?.({threadId:'call-'+calls.length,runId:'call-'+calls.length});
   if(o.purpose==='automatic_interaction_plan')return {text:JSON.stringify({interactions:interaction?[{id:'talk',participantRefs:['character:a','character:b'],requestQuote:'在门口交谈',scopeStartQuote:'甲乙在门口交谈。',scopeEndQuote:'甲乙在门口交谈。',constraintQuotes:[],interactionReason:'两人需要相互回应',entryState:'站在门口',exitCondition:'交谈结束'}]:[]})};
   if(o.purpose==='automatic_standard_part')return {text:JSON.stringify({scope:JSON.parse(o.text).activeScope,appendText:'标准叙述部分。'})};
   if(['automatic_chapter_writer','writing_revision'].includes(o.purpose))return {text:JSON.stringify({participantCharacterRefs:interaction?['character:a','character:b']:[],narrativePerspective:null,changes:[{resourceRef:'chapter:chapter-001.md',content:'完整一章。甲想了一会，随后把门推开。'}]})};
   const review=require('./fixtures/fake-responses-server').candidateReviewFixture({text:{format:{schema:o.outputSchema}},input:o.text});if(review)return review;
   const input=JSON.parse(o.text);return {text:JSON.stringify(require('./fixtures/roleplay-v5').identityResponse(input,o.outputSchema.properties))};
  }};
  const s=await rp.createSession(run);await rp.execute(service,run,s,controller);if(interaction){assert.equal(s.status,'interrupted');assert.equal(s.theatres.length,1);assert.equal(s.passageParts.length,1);controller=new AbortController();await rp.execute(service,run,s,controller);}assert.equal(s.status,'ready',s.error);
  assert.equal(calls.filter(o=>o.purpose==='automatic_chapter_writer').length,0);assert.equal(calls.filter(o=>o.purpose==='writing_revision').length,1);assert.equal(calls.filter(o=>o.purpose==='writing_candidate_review').length,2);assert.equal(s.postwrite.phase,'completed');assert.equal(s.postwrite.revisionCount,1);
  assert.equal(calls.filter(o=>o.purpose==='automatic_standard_part').length,interaction?2:1);
  assert.equal(s.passageParts.filter(p=>p.kind==='theatre').length,interaction?1:0);
  const revision=calls.find(o=>o.purpose==='writing_revision');assert(revision.text.includes(JSON.stringify(s.automaticDraft).slice(1,-1)));
  assert.equal(calls.some(o=>o.purpose==='roleplay_composition'),false);assert.equal(calls.some(o=>o.purpose==='roleplay_actor'),interaction);
  for(const theatre of s.theatres){assert.equal(theatre.session.status,'fragment_ready');assert.equal(theatre.session.candidate,null);assert.equal(theatre.session.postwrite,undefined);assert(!theatre.session.calls.some(c=>/memory|composition|postwrite/u.test(c.key)));assert(theatre.session.calls.some(c=>c.key.startsWith('author:')));}
  if(interaction){const request=JSON.parse(calls.find(o=>o.purpose==='roleplay_setup').text).request;assert(!request.includes('回想往事'));assert(!request.includes('独自回家'));assert(request.includes('甲乙在门口交谈'));assert(s.events.length);assert(s.perceptions.length);assert(s.theatres[0].idMapping);}
  assert.equal(await data.readChapter(novel.dir,'chapter-001.md'),'原稿。');
 }finally{await fs.rm(temp,{recursive:true,force:true});}
});

test('automatic solo chapter needs no character cards; stopped passage resumes without duplicate plan or prose',async()=>{
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),'mana-auto-solo-'));process.env.MANA_USER_DATA_ROOT=path.join(temp,'data');
 const rp=require('../src/main/codex-runtime/roleplaySession'),data=require('../src/main/store/novelData');
 try{
  const novel=await require('../src/main/store/novels').createNovel({title:'无角色卡独白',dir:path.join(temp,'novel')});await data.writeChapterWithMeta(novel.dir,'chapter-001.md','',{}, {baseContent:''});
  const run={runId:'solo-stop',conversationId:'solo',entry:novel,novelId:novel.id,status:'running',executionMode:'auto_roleplay',requestText:'写一个人的独白。',items:[],explicitTaskConstraints:{memoryUpdateRequired:false,atomicMemoryWithChapter:false},taskConstraints:require('../src/main/codex-runtime/taskLedger').normalizeTaskConstraints({operation:'roleplay',savePolicy:'project',targetResourceRefs:['chapter:chapter-001.md'],memoryUpdateRequired:false,atomicMemoryWithChapter:false})};
  let controller=new AbortController(),stop=true;const calls=[];
  const service={activeRuns:new Map([[run.runId,run]]),runRecords:new Map(),_emitEvent(){},async _checkpointRun(){},async runOneShot(o){calls.push(o);if(o.purpose==='automatic_standard_part'){if(stop){stop=false;controller.abort();}return {text:JSON.stringify({scope:JSON.parse(o.text).activeScope,appendText:'独白完整正文。'})};}const result=require('./fixtures/fake-responses-server').candidateReviewFixture({text:{format:{schema:o.outputSchema}},input:o.text});assert(result,o.purpose);return result;}};
  const s=await rp.createSession(run);await rp.execute(service,run,s,controller);assert.equal(s.status,'interrupted');assert.equal(s.passageParts.length,0);assert.equal(s.candidate,null);
  controller=new AbortController();await rp.execute(service,run,s,controller);assert.equal(s.status,'ready',s.error);assert.equal(s.passageParts.length,1);assert.equal(s.theatres.length,0);assert.equal(s.postwrite.revisionCount,1);assert(!calls.some(o=>/actor|interaction_plan/u.test(o.purpose)));
  const original=service.runOneShot;service.runOneShot=async o=>{if(o.purpose==='automatic_standard_part')return {text:JSON.stringify({scope:{...JSON.parse(o.text).activeScope,previousTextHash:'stale'},appendText:'迟到片段。'})};return original(o);};
  const stale=await rp.createSession(run);await rp.execute(service,run,stale,new AbortController());assert.equal(stale.errorCode,'automatic_passage_invalid');assert.equal(stale.passageParts.length,0);assert.equal(stale.candidate,null);
  const unknown=await rp.createSession(run);unknown.automaticProtocolVersion=999;await rp.execute(service,run,unknown,new AbortController());assert.equal(unknown.errorCode,'automatic_protocol_unavailable');assert.equal(unknown.candidate,null);assert.equal(rp.summary(unknown).canContinue,false);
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
