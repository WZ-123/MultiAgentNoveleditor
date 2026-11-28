'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const rp=require('../src/main/codex-runtime/roleplaySession'),state=require('../src/main/codex-runtime/narrativeState');
const protocol=require('../src/main/codex-runtime/roleplayProtocol'),agency=require('../src/main/codex-runtime/roleplayAgency');

async function withNovel(fn){
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),'mana-agency-integration-')),oldRoot=process.env.MANA_USER_DATA_ROOT;
 process.env.MANA_USER_DATA_ROOT=path.join(temp,'data');
 try{
  const data=require('../src/main/store/novelData'),entry=await require('../src/main/store/novels').createNovel({title:'自主选择集成',dir:path.join(temp,'novel')});
  for(const [id,name]of [['a','甲'],['b','乙']])await data.writeCharacter(entry.dir,{id,name,personality:id==='a'?'谨慎但愿意自己试一试。':'沉稳，不喜欢催促。'});
  await data.writeChapterWithMeta(entry.dir,'chapter-001.md','甲乙在门旁。',{}, {baseContent:''});
  const run={runId:'agency-integration',conversationId:'agency',entry,novelId:entry.id,status:'running',executionMode:'roleplay',agencyVersion:1,requestText:'甲乙交谈，不整理人物记忆。',items:[],explicitTaskConstraints:{memoryUpdateRequired:false},taskConstraints:require('../src/main/codex-runtime/taskLedger').normalizeTaskConstraints({operation:'roleplay',savePolicy:'project',targetResourceRefs:['chapter:chapter-001.md'],memoryUpdateRequired:false})};
  await fn({run,entry,data});
 }finally{if(oldRoot===undefined)delete process.env.MANA_USER_DATA_ROOT;else process.env.MANA_USER_DATA_ROOT=oldRoot;await fs.rm(temp,{recursive:true,force:true});}
}

test('new session and explicit repair freeze exactly the same actor instructions, including profile order',()=>withNovel(async({run})=>{
 const s=await rp.createSession({...run,agencyVersion:undefined}),repair=require('../src/main/codex-runtime/roleplayInstructions').instructionSnapshot(s,7);
 assert.equal(s.agencyVersion,2);assert.deepEqual(repair.instructionSnapshot,s.instructionSnapshot);assert.equal(repair.instructionVersion,s.instructionVersion);
 const actor=s.instructionSnapshot.actor;
 assert.ok(actor.includes('可以隐瞒、误判、说谎'));assert.equal(actor.includes('【当前选择记录】'),false);
 assert.equal(actor.includes('等待实际反馈再选择'),false);assert.equal(actor.includes('需要对方或外界反馈时停下来等待，再决定下一步'),false);
 const legacy=await rp.createSession({...run,runId:'legacy',narrativeStateVersion:0});
 const frozen=await rp.createSession({...run,runId:'old-parent-new-scene',agencyVersion:0});assert.equal(frozen.agencyVersion,0);assert.equal(frozen.instructionSnapshot.actor.includes('【当前选择记录】'),false);await assert.rejects(rp.createSession({...run,agencyVersion:999}),{code:'narrative_version_unavailable'});assert.equal(legacy.agencyVersion,undefined);assert.equal(legacy.instructionSnapshot.actor.includes('【当前选择记录】'),false);
}));

test('accepted decisions survive projection, rebuild and next-scene seed without leaking private stakes',()=>withNovel(async({run})=>{
 const s=await rp.createSession(run);
 s.participants=['a','b'].map((id,i)=>({characterRef:'character:'+id,name:id,handle:'人物'+(i+1),selfFacts:[{id:'self-'+id,text:'我是'+id+'。'}],subjectiveBaseline:[{id:'history-'+id,text:id==='a'?'我想保住自己的面子。':'我不喜欢催促。'}]}));
 s.initialNarrativeParticipants=structuredClone(s.participants);state.register(s.narrativeState,s.participants);
 const actorPacket=rp.actorInput(s,'character:a');
 const raw={kind:'act',readRequest:{binding:actorPacket.viewBinding,kind:'perceptions',cursor:0},steps:[{kind:'speak',target:'',delivery:'平声',text:'我去试着找他，你不必替我应承。',awaitFeedback:false}],mentalChanges:[],emotion:'',privateIntent:'我要自行接办，不让旁人看轻。',blocker:'',decision:{kind:'accept',stake:'PRIVATE_STAKE_保住面子',basisIds:['history-a'],stepIndexes:[0],dependency:{kind:'none',stepIndex:-1,target:'',condition:''}}};
 const proposal=protocol.bindResponse(raw,s,'character:a',actorPacket),round={number:1,proposals:{'character:a':proposal}};
 const batch=protocol.materialize(s,round,[{stepId:proposal.steps[0].id,occurred:true,description:'',basis:'当面说话',perceptions:[{recipient:'character:b',channel:'hearing',description:'听到他接办',speechExcerpt:proposal.steps[0].text}]}]);
 const delta=state.prepare(s,{key:'resolve:1',round:1,batch,proposals:round.proposals,changes:state.mentalChanges('character:a',proposal,s.narrativeState)});
 assert.equal(state.actorView(s,'character:a').ownResponsesAndResults.length,0,'unaccepted choice cannot appear in current input');
 s.narrativeState=state.project(s,delta);s.events.push(...batch.events);s.perceptions.push(...batch.perceptions);
 assert.deepEqual(state.rebuild(s),s.narrativeState);
 assert.equal(rp.actorInput(s,'character:a').decisionContext.recentChoices[0].decision.stake,'PRIVATE_STAKE_保住面子');
 const other=rp.actorInput(s,'character:b');assert.ok(other.perceptions.some(p=>p.description.includes('我去试着找他')));assert.equal(JSON.stringify(other).includes('PRIVATE_STAKE'),false);assert.equal(JSON.stringify(other).includes('不让旁人看轻'),false);
 const seed=structuredClone(s.narrativeState),child=await rp.createSession({...run,runId:'scene-two',narrativeSeed:seed});
 child.participants=structuredClone(s.participants);
 assert.equal(rp.actorInput(child,'character:a').ownResponsesAndResults[0].decision.kind,'accept');
 assert.equal(JSON.stringify(rp.actorInput(child,'character:b')).includes('PRIVATE_STAKE'),false);
 assert.deepEqual(seed,s.narrativeState,'creating a new scene never rewrites the accepted source journal');
}));

test('real orchestration repairs malformed read decisions in the same identity before a personal read and autonomous response',()=>withNovel(async({run})=>{
 const s=await rp.createSession(run),calls=[];let reads=0,readRepairs=0;
 const service={activeRuns:new Map([[run.runId,run]]),runRecords:new Map(),_emitEvent(){},async _checkpointRun(){},async runOneShot(o){
  calls.push(o);await o.onStarted?.({threadId:'t'+calls.length,runId:'call'+calls.length,modelId:'fixture'});
  const candidateReview=require('./fixtures/fake-responses-server').candidateReviewFixture({text:{format:{schema:o.outputSchema}},input:o.text});if(candidateReview)return candidateReview;
  const input=JSON.parse(o.text),props=o.outputSchema.properties;
  if(input.candidate)return {text:JSON.stringify({decision:'ready',feedback:'',issues:[]})};
  const value=require('./fixtures/roleplay-v5').identityResponse(input,props);
  if(o.purpose==='roleplay_actor'){
   assert.ok(input.decisionContext);assert.ok(props.decision);assert.ok(o.identityInstructions.includes('可以承担失败或得罪人的可能'));
   const read={...structuredClone(value),kind:'read',steps:[],mentalChanges:[],readRequest:{binding:input.viewBinding,kind:'baseline',cursor:0},decision:{kind:'read',stake:'',basisIds:[],stepIndexes:[],dependency:{kind:'none',stepIndex:-1,target:'',condition:''}}};
   const malformed=structuredClone(read);malformed.decision.stake='补读时误带了上次的行动意图';
   const acceptedBefore=JSON.stringify(s.narrativeState),rejected=JSON.parse(await o.identityDialogue({text:JSON.stringify(malformed)}));
   assert.ok(rejected.validationError);assert.ok(rejected.instruction.includes('decision.kind=read'));assert.equal(rejected.readResult,undefined);
   assert.equal(JSON.stringify(s.narrativeState),acceptedBefore,'invalid read metadata cannot publish a choice or alter accepted state');readRepairs++;
   const result=JSON.parse(await o.identityDialogue({text:JSON.stringify(read)}));reads++;
   assert.ok(result.readResult);const ownIds=new Set([...input.self.facts,...input.subjectiveBaseline].map(f=>f.id));
   assert.ok(result.readResult.records.every(record=>ownIds.has(record.id)));assert.equal(JSON.stringify(result).includes(input.self.handle==='人物1'?'沉稳，不喜欢催促':'谨慎但愿意自己试一试'),false);
   assert.equal(await o.identityDialogue({text:JSON.stringify(value)}),null);
  }
  return {text:JSON.stringify(value)};
 }};
 await rp.execute(service,run,s,new AbortController());
 assert.equal(s.status,'ready',s.error);assert.equal(reads,2);assert.equal(readRepairs,2);
 assert.equal(calls.filter(o=>o.purpose==='roleplay_actor').length,2,'read correction reuses the original two actor identities');
 assert.ok(s.rounds.flatMap(r=>Object.values(r.proposals)).every(p=>p.decision?.stake));
 assert.equal(JSON.stringify(s.narrativeState).includes('补读时误带了上次的行动意图'),false);
 assert.ok(Object.keys(s.outputBindings).some(key=>key.startsWith('actor:')));assert.deepEqual(state.rebuild(s),s.narrativeState);
}));

test('candidate retention invalidates a same-key candidate when frozen agency instructions change',()=>withNovel(async({run})=>{
 const s=await rp.createSession(run),runtime=require('../src/main/codex-runtime/narrativeRuntime');
 const first=runtime.retain(s,'prepare:1',{inputBinding:'same-input',round:1});
 assert.equal(runtime.retain(s,'prepare:1',{inputBinding:'same-input',round:1}).id,first.id);
 s.instructionVersion+='-explicit-new-freeze';
 const second=runtime.retain(s,'prepare:1',{inputBinding:'same-input',round:1});
 assert.notEqual(second.id,first.id);assert.notEqual(second.metadata.inputBinding,first.metadata.inputBinding);assert.equal(s.narrativeState.revision,0);
}));

test('lean views discard transient work explanations while retaining acts, durable goals and knowledge boundaries',()=>withNovel(async({run})=>{
 const s=await rp.createSession({...run,agencyVersion:2}),ref='character:a';
 s.participants=[{characterRef:ref,name:'甲',handle:'人物1',selfFacts:[{id:'a',text:'我是甲。'}],subjectiveBaseline:[]}];s.initialNarrativeParticipants=structuredClone(s.participants);state.register(s.narrativeState,s.participants);
 const a=s.narrativeState.actors[ref];a.choices.push({proposalId:'old',steps:[{id:'old-step',kind:'speak',target:'',text:'话还没送到。',awaitFeedback:false}],privateIntent:'PRIVATE_WORK_EXCUSE',emotion:'PRIVATE_TRANSIENT',decision:{stake:'PRIVATE_WORK_STAKE'}});
 a.mind.intention.old={key:'current',value:'PRIVATE_WORK_EXCUSE'};a.mind.intention.goal={key:'protect_family',value:'不愿娘家受牵连'};
 s.feedback=['PRIVATE_HOST_FEEDBACK'];s.userDirections=['保留冷淡的语气。'];s.proseFeedback=['少解释这一次犹豫。'];
 const before=structuredClone(s.narrativeState),packet=rp.actorInput(s,ref);
 assert(!JSON.stringify(packet).includes('PRIVATE_'));assert(JSON.stringify(packet).includes('不愿娘家受牵连'));assert(JSON.stringify(packet).includes('话还没送到。'));
 const read=state.readActor(s,ref,{binding:packet.viewBinding,kind:'choices',cursor:0});assert(!JSON.stringify(read).includes('PRIVATE_'));
 const view=require('../src/main/codex-runtime/roleplayCreation').visibleInput(s,[{characterRef:ref,handle:'人物1'}]);assert(!JSON.stringify(view).includes('PRIVATE_'));assert(view.feedback.includes('少解释这一次犹豫。'));assert.deepEqual(s.narrativeState,before);
 const changes=state.mentalChanges(ref,{proposalId:'new',emotion:'TRANSIENT',privateIntent:'EXCUSE',mentalChanges:[{domain:'intention',key:'current',value:'EXCUSE',previousValue:'',sourceIds:['self_choice']},{domain:'intention',key:'protect_family',value:'保护家人',previousValue:'不愿娘家受牵连',sourceIds:['self_choice']}]},s.narrativeState,2);
 assert.deepEqual(changes.map(c=>c.key),['protect_family']);
}));

test('lean orchestration uses one independent adjudication per round; speech claims do not become world facts',()=>withNovel(async({run})=>{
 const counts=[];
 for(const version of [1,2]){
  const owner={...run,runId:'agency-compare-'+version,agencyVersion:version},s=await rp.createSession(owner),calls=[];
  const service={activeRuns:new Map([[owner.runId,owner]]),runRecords:new Map(),_emitEvent(){},async _checkpointRun(){},async runOneShot(o){
   calls.push(o);await o.onStarted?.({threadId:'t'+version+'-'+calls.length,runId:'call'+calls.length,modelId:'fixture'});
   const review=require('./fixtures/fake-responses-server').candidateReviewFixture({text:{format:{schema:o.outputSchema}},input:o.text});if(review)return review;
   const input=JSON.parse(o.text),props=o.outputSchema.properties;if(input.candidate)return {text:JSON.stringify({decision:'ready',feedback:'',issues:[]})};
   const value=require('./fixtures/roleplay-v5').identityResponse(input,props);
   if(o.purpose==='roleplay_actor'&&version===2){assert.equal(props.decision,undefined);assert.equal(input.decisionContext,undefined);if(input.self.handle==='人物1')value.steps[0].text='信早送到了。';value.privateIntent='只想把眼前的人打发走';}
   if(o.purpose==='roleplay_director'&&input.stage==='resolve'&&version===2){assert(input.actorViews.length);assert(input.sourceEvidence);assert(props.actorIssues);const malformed=structuredClone(value);malformed.pacingAssessment.eventIndexes=[];const before=s.events.length;const repair=JSON.parse(await o.identityDialogue({text:JSON.stringify(malformed)}));assert(repair.validationError.includes('从0起算序号'));assert(repair.eventOrder.length);assert.equal(s.events.length,before);assert.equal(await o.identityDialogue({text:JSON.stringify(value)}),null);}
   return {text:JSON.stringify(value)};
  }};
  await rp.execute(service,owner,s,new AbortController());assert.equal(s.status,'ready',s.error);assert.deepEqual(state.rebuild(s),s.narrativeState);
  const reviewCalls=calls.filter(c=>c.purpose==='roleplay_resolution_review');assert.equal(reviewCalls.length,version===2?1:2,'opening review remains; normal lean round has no second semantic call');
  if(version===2){assert.equal(s.rounds[0].adjudication.mode,'single_pass');assert(!s.rounds[0].resolutionReviews?.length);assert(s.events.some(e=>e.kind==='statement'&&e.description.includes('信早送到了')));assert.deepEqual(s.narrativeState.world.fact,{});assert(!JSON.stringify(rp.actorInput(s,'character:a')).includes('只想把眼前的人打发走'));}
  counts.push(calls.length);
 }
 assert.equal(counts[0]-counts[1],2,'one duplicate round review and one separate composition call removed');
}));


test('a short chapter goes to the same author with its full prose before review and without new theatre rounds',()=>withNovel(async({run})=>{
 const owner={...run,agencyVersion:2,taskConstraints:{...run.taskConstraints,minBodyCjk:12,wordCountToleranceRatio:0}};
 const s=await rp.createSession(owner),calls=[],short='甲乙对坐。',complete='甲把椅子转向门边，又听乙把半句话说完。';
 let acceptedEvents;
 const service={activeRuns:new Map([[owner.runId,owner]]),runRecords:new Map(),_emitEvent(){},async _checkpointRun(){},async runOneShot(o){
  calls.push(o.purpose);
  await o.onStarted?.({threadId:'t'+calls.length,runId:'call'+calls.length,modelId:'fixture'});
  const review=require('./fixtures/fake-responses-server').candidateReviewFixture({text:{format:{schema:o.outputSchema}},input:o.text});if(review){assert(o.text.includes(complete));return review;}
  const input=JSON.parse(o.text),props=o.outputSchema.properties;
  if(input.candidate)return {text:JSON.stringify({decision:'ready',feedback:'',issues:[]})};
  const value=require('./fixtures/roleplay-v5').identityResponse(input,props);
  if(input.stage==='resolve'){
   const premature={...value,plotProgress:value.plotProgress.map(node=>({...node,status:'active'}))};
   const repair=JSON.parse(await o.identityDialogue({text:JSON.stringify(premature)}));
   assert.match(repair.validationError,/硬性剧情节点/);
   value.chapterEnded=false;value.sceneEnded=false;
  }
  if(input.stage==='prepare'&&s.round===1){
   value.decision='conclude';value.activeCharacterRefs=[];
   assert.equal(await o.identityDialogue({text:JSON.stringify(value)}),null);
  }
  if(o.purpose==='roleplay_author'){
   if(!input.previousProse){acceptedEvents=structuredClone(s.events);value.content=short;}
   else{assert.equal(input.previousProse,short);assert.equal(input.postwrite.lengthTarget.acceptedMinimum,12);assert.equal(input.postwrite.lengthTarget.actual,4);value.content=complete;}
  }
  return {text:JSON.stringify(value)};
 }};
 await rp.execute(service,owner,s,new AbortController());
 assert.equal(s.status,'ready',s.error);assert.equal(s.candidate.contents[s.chapterResourceRef].trim(),complete);assert.deepEqual(s.events,acceptedEvents);
 assert.equal(s.round,1);assert.equal(s.rounds.length,1);assert.equal(s.automaticRevisionCount,1);
 assert.equal(calls.filter(p=>p==='roleplay_director').length,3,'opening schedule, first-round resolution and pure closure only');
 assert.equal(calls.filter(p=>p==='roleplay_author').length,2);
 assert(calls.lastIndexOf('roleplay_author')<calls.indexOf('writing_candidate_review'));
}));


test('formal ordinary settlement includes the accepted actor step in independent review',()=>withNovel(async({run})=>{
 const owner={...run,agencyVersion:2},s=await rp.createSession(owner),ref='character:a';
 let checked=false;
 const service={activeRuns:new Map([[owner.runId,owner]]),runRecords:new Map(),_emitEvent(){},async _checkpointRun(){},async runOneShot(o){
  const fixture=require('./fixtures/fake-responses-server').candidateReviewFixture({text:{format:{schema:o.outputSchema}},input:o.text});if(fixture)return fixture;
  const input=JSON.parse(o.text),props=o.outputSchema.properties;
  if(input.candidate)return {text:JSON.stringify({decision:'ready',feedback:'',issues:[]})};
  if(input.stateCandidate){
   const source=input.settlementSources[0];
   assert.equal(source.event.actorRef,ref);assert.equal(source.step.text,'我去把纸笔取来。');assert.equal(source.step.id,source.event.sourceStepId);
   checked=true;return {text:JSON.stringify({decision:'ready',feedback:'',issues:[]})};
  }
  const value=require('./fixtures/roleplay-v5').identityResponse(input,props);
  if(o.purpose==='roleplay_actor'&&s.round===0&&input.self.handle==='人物1')value.steps[0].text='我去把纸笔取来。';
  if(input.stage==='resolve'){
   if(s.round===0){value.sceneEnded=false;value.chapterEnded=false;value.nextActiveCharacterRefs=['character:b'];}
   else {
    const source=s.events.find(event=>event.actorRef===ref&&event.origin==='speech');
    value.events.push({performerRef:ref,description:'甲取来纸笔。',basis:'本人先前明确接办，无已知阻碍。',sourceEventIds:[source.id],perceptions:[{recipient:ref,channel:'body',description:'我已取来纸笔。',speechExcerpt:''}]});
   }
  }
  return {text:JSON.stringify(value)};
 }};
 await rp.execute(service,owner,s,new AbortController());assert.equal(s.status,'ready',s.error);assert(checked);
 assert.equal(s.events.filter(event=>event.routinePerformerRef===ref).length,1);assert.equal(s.round,2);
}));


test('required memories without new evidence are verified unchanged and absent memories stay absent',()=>withNovel(async({run,entry,data})=>{
 const noEvidenceRef='character-memory:b',target='chapter:chapter-001.md';
 for(const [existing,explicit] of [[false,true],[false,false],[true,true]]){
  if(existing)await data.writeCharacterMemory(entry.dir,{characterId:'b',factsKnown:[{id:'old',summary:'乙独自知道的旧事实。'}]});
  const {readResource}=require('../src/main/mcp/novelResources');
  const previous=existing?await readResource(entry,noEvidenceRef):null;
  const owner={...run,runId:'memory-no-evidence-'+existing+'-'+explicit,requestText:explicit?'甲在门边发言。保存两人的角色记忆。':'甲在门边发言。',agencyVersion:2,
   explicitTaskConstraints:explicit?{memoryUpdateRequired:true,atomicMemoryWithChapter:true}:{},
   taskConstraints:{...run.taskConstraints,memoryUpdateRequired:true,atomicMemoryWithChapter:true,participantCharacterRefs:['character:a','character:b'],participantScopeFixed:true}};
  const s=await rp.createSession(owner);const memories=[];
  const service={activeRuns:new Map([[owner.runId,owner]]),runRecords:new Map(),_emitEvent(){},async _checkpointRun(){},async runOneShot(o){
   const review=require('./fixtures/fake-responses-server').candidateReviewFixture({text:{format:{schema:o.outputSchema}},input:o.text});if(review)return review;
   const input=JSON.parse(o.text),props=o.outputSchema.properties;
   if(input.candidate)return {text:JSON.stringify({decision:'ready',feedback:'',issues:[]})};
   const value=require('./fixtures/roleplay-v5').identityResponse(input,props);
   if(props.participants||input.stage==='resolve'){
    for(const item of [...(value.opening||[]),...(value.outcomes||[])])item.perceptions=item.perceptions.filter(p=>p.recipient==='character:a');
   }
   if(input.stage==='prepare')value.activeCharacterRefs=['character:a'];
   if(o.purpose==='roleplay_memory'){memories.push(input.self.handle);if(!explicit)return {text:JSON.stringify({entries:[]})};}
   return {text:JSON.stringify(value)};
  }};
  await rp.execute(service,owner,s,new AbortController());
  if(!explicit){
   assert.equal(s.status,'ready',s.error);assert.deepEqual(memories,['人物1']);assert.deepEqual(Object.keys(s.candidate.contents),[target]);
   const rebound=await require('../src/main/codex-runtime/writingScope').bindCandidateScope(entry,owner.taskConstraints,{participantCharacterRefs:['character:a','character:b'],resourceRefs:[target]});
   assert.deepEqual(rebound.requiredWriteResourceRefs,[]);
   assert.deepEqual(rebound.participantCharacterRefs,['character:a','character:b']);
   const body=s.candidate.contents[target],baseline=await readResource(entry,target),mutations=require('../src/main/mcp/mutationService');
   const evidence=await rp.completeCandidateEvidence(owner,[{resourceRef:target,mode:'replace',beforeContent:baseline.content,afterContent:body}]);
   assert.deepEqual(evidence.map(item=>item.resourceRef),[target]);
   const prepared=await mutations.prepareChanges(entry,{reason:'测试批准正文',changes:[{resourceRef:target,mode:'replace',baseHash:baseline.sourceHash,content:body}]});
   await mutations.applyPrepared(entry,prepared);
   assert.equal((await readResource(entry,target)).content,body);
   assert.equal(await data.characterMemoryExists(entry.dir,'a'),false);assert.equal(await data.characterMemoryExists(entry.dir,'b'),false);
   await data.writeChapterWithMeta(entry.dir,'chapter-001.md','甲乙在门旁。',{},{baseContent:body});
   continue;
  }
  assert(owner.taskConstraints.requiredWriteResourceRefs.includes(noEvidenceRef));
  if(!existing){
   assert.equal(s.status,'paused',s.error);assert.equal(s.errorCode,'roleplay_memory_no_delta');assert.equal(s.candidate,null);
   assert.equal(await data.characterMemoryExists(entry.dir,'b'),false);
   assert.deepEqual(memories,[]);
  }else{
   assert.equal(s.status,'ready',s.error);assert.deepEqual(memories,['人物1']);
   assert.equal(s.candidate.contents[noEvidenceRef],previous.content);
   const supplied=Object.entries(s.candidate.contents).filter(([ref])=>ref!==noEvidenceRef).map(([resourceRef,afterContent])=>({resourceRef,afterContent}));
   const evidence=await rp.completeCandidateEvidence(owner,supplied),unchanged=evidence.find(item=>item.resourceRef===noEvidenceRef);
   assert.equal(unchanged.mode,'verify');assert.equal(unchanged.beforeHash,previous.sourceHash);assert.equal(unchanged.afterHash,previous.sourceHash);
   assert.equal((await readResource(entry,noEvidenceRef)).content,previous.content);
   assert.equal((await readResource(entry,target)).content,'甲乙在门旁。');
  }
 }
}));

test('writer receives the current sequence when a later instruction repeats an earlier one',()=>{
 const {authorInput}=require('../src/main/codex-runtime/roleplayAuthorInput');
 const userDirections=['保留账页','烧掉账页','保留账页'];
 const session={protocolVersion:7,agencyVersion:2,userDirections,proseFeedback:['稍后再揭晓'],
  feedback:[userDirections[0],'私人后台评估',userDirections[1],'稍后再揭晓',userDirections[2]],
  taskConstraints:{narrativePerspective:{mode:'omniscient'}},context:{sharedSources:[]},events:[],rounds:[]};
 assert.deepEqual(authorInput(session,[]).feedback,['保留账页','烧掉账页','稍后再揭晓','保留账页']);
 assert.deepEqual(authorInput({...session,taskConstraints:{narrativePerspective:{mode:'limited'}}},[]).feedback,userDirections);
 const retarget={...session,automaticReplayFeedback:['保留账页'],feedback:['稍后再揭晓','保留账页']};
 assert.deepEqual(authorInput(retarget,[]).feedback,['稍后再揭晓','保留账页']);
 assert.deepEqual(authorInput({...retarget,taskConstraints:{narrativePerspective:{mode:'limited'}}},[]).feedback,['保留账页']);
});
