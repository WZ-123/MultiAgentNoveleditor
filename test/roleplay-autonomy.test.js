'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const requirements=require('../src/main/codex-runtime/plotRequirements'),protocol=require('../src/main/codex-runtime/roleplayProtocol');
test('director prompts retain setup and adjudication duties without mixing protocol-specific instructions', () => {
 const { instructionSnapshot } = require('../src/main/codex-runtime/roleplayInstructions');
 for (const protocolVersion of [5, 6, 7]) {
  const { setup, director_resolve: resolve } = instructionSnapshot({ protocolVersion }).instructionSnapshot;
  for (const field of ['selfFacts', 'subjectiveBaseline', 'opening']) {
   assert.ok(setup.includes(field), 'setup needs ' + field);
  }
  for (const field of ['actualProposals', 'stepId', 'speechExcerpt', 'plotProgress.eventIndexes']) {
   assert.ok(resolve.includes(field), 'resolution needs ' + field);
  }
  assert.equal(setup.includes('plotRequirements'), protocolVersion >= 6);
  assert.equal(resolve.includes('nextActiveCharacterRefs'), protocolVersion >= 6);
  assert.equal(setup.includes('entryNarrativeState'), protocolVersion === 7);
  assert.equal(resolve.includes('chapterEnded'), protocolVersion === 7);
 }
});
test('new actor target schema exposes only handles already present in the personal packet and keeps natural speech free',()=>{
 const schema=protocol.actorSchemaFor({self:{handle:'人物2'},perceptions:[{description:'看见迎春到了门口。',subjectHandle:null}]});
 assert.deepEqual(schema.properties.steps.items.properties.target.enum,['','人物2']);assert.equal(schema.properties.steps.items.properties.text.enum,undefined);assert.equal(protocol.actorSchema.properties.steps.items.properties.target.enum,undefined);
 const heard=protocol.actorSchemaFor({self:{handle:'人物2'},perceptions:[{subjectHandle:'人物1'}]});assert.deepEqual(heard.properties.steps.items.properties.target.enum,['','人物2','人物1']);
});
test('quote repair returns the actual source without silently normalizing punctuation or accepting a near match',()=>{
 const source='她说那人”好赌酗酒，又借钱不还。',s={context:{actors:[{characterRef:'character:a',card:{resourceRef:'character:a',content:'{"name":"甲"}'}}],sharedSources:[{resourceRef:'chapter:chapter-080.md',content:source}]}};
 const p={characterRef:'character:a',selfFacts:[{text:'知道那人的旧行径',sourceRef:'chapter:chapter-080.md',quote:'她说“那人”好赌酗酒'}],subjectiveBaseline:[]};
 assert.throws(()=>protocol.bindParticipant(s,p),e=>e.code==='roleplay_self_view_invalid'&&e.details.sourceContent===source&&e.details.invalidQuote===p.selfFacts[0].quote);
 p.selfFacts[0].quote='那人”好赌酗酒';assert.equal(protocol.bindParticipant(s,p).selfFacts[0].quote,p.selfFacts[0].quote);
});
test('native declaration binds selected actors and an absent new chapter before enactment without writing or widening scope',async()=>{
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),'mana-declare-cast-'));process.env.MANA_USER_DATA_ROOT=path.join(temp,'data');
 try{
  const entry=await require('../src/main/store/novels').createNovel({title:'Declare cast',dir:path.join(temp,'novel')}),data=require('../src/main/store/novelData');
  for(const id of ['a','b','c'])await data.writeCharacter(entry.dir,{id,name:id});
  await data.writeChapterWithMeta(entry.dir,'chapter-001.md','Existing source.',{}, {baseContent:''});
  const workspace=await require('../src/main/codex-runtime/nativeNovelWorkspace').syncNativeNovelWorkspace(entry,path.join(temp,'workspaces'));
  const runs=require('../src/main/store/chatRuns'),normalize=require('../src/main/codex-runtime/taskLedger').normalizeTaskConstraints;
  const run={runId:'declare-cast',novelId:entry.id,conversationId:'cast',status:'running',version:1,workspaceRoot:workspace.root,items:[],taskConstraints:normalize({})};await runs.save(run);
  const req={operation:'roleplay',savePolicy:'project',writingMode:'roleplay',wordCountScope:'new_writing',targetResourceRefs:['chapter:chapter-081.md'],reviewTargetResourceRefs:['chapter:chapter-081.md'],reviewScope:'target_resources',reviewRequired:true,requiredReadResourceRefs:['chapter:chapter-001.md'],participantCharacterRefs:['character:a','character:b'],memoryUpdateRequired:false,memoryParticipantCount:0,narrativePerspective:{mode:'omniscient',focusCharacterRef:null}};
  const tool=require('../src/main/mcp/tools').getToolByName('declare_task_requirements'),ctx={novel:entry,novelDir:entry.dir,expectedRunId:run.runId};
  const declared=(await tool.handler({requirements:req},ctx)).structuredContent;assert.equal(declared.ok,true);assert.equal(declared.taskConstraints.participantScopeFixed,true);assert.deepEqual(declared.taskConstraints.participantCharacterRefs,req.participantCharacterRefs);
  const session=await require('../src/main/codex-runtime/roleplaySession').createSession({...run,entry,executionMode:'roleplay',requestText:'Write a new chapter.',taskConstraints:declared.taskConstraints});assert.equal(session.context.actors.length,2);assert(!session.context.actors.some(a=>a.characterRef==='character:c'));
  await assert.rejects(fs.stat(path.join(entry.dir,'chapters/chapter-081.md')),{code:'ENOENT'});
  await assert.rejects(tool.handler({requirements:{...req,participantCharacterRefs:['character:a','character:c']}},ctx),{code:'task_scope_changed'});
  const bind=require('../src/main/codex-runtime/taskRequirements').bindRequirements;
  assert.equal(declared.taskConstraints.memoryParticipantCount,0);
  assert.deepEqual(declared.taskConstraints.requiredWriteResourceRefs,[]);
  await assert.rejects(bind(entry,normalize({...req,memoryParticipantCount:1})),{code:'participant_count_mismatch'});
  await assert.rejects(bind(entry,normalize({...req,memoryUpdateRequired:true})),{code:'participant_count_mismatch'});

  await assert.rejects(bind(entry,normalize({...req,participantCharacterRefs:['character:missing']})),{code:'invalid_participant_scope'});
  await assert.rejects(bind(entry,normalize({...req,requiredReadResourceRefs:['chapter:chapter-081.md']})),{code:'task_intent_invalid'});
  await assert.rejects(bind(entry,normalize({...req,targetResourceRefs:['chapter:chapter-001.md'],reviewTargetResourceRefs:['chapter:chapter-001.md']})),{code:'task_constraints_invalid'});
  const rp=require('../src/main/codex-runtime/roleplaySession'),hostRun={...run,entry,executionMode:'roleplay',requestText:'Do not update memories. Write a new chapter.',taskConstraints:declared.taskConstraints};let checkpoints=0,inferences=0;
  const host={activeRuns:new Map([[run.runId,hostRun]]),runRecords:new Map(),_emitEvent(){},async _checkpointRun(){checkpoints++;},async runOneShot(){inferences++;throw Error('Invalid handoff must not start identities');}};
  const attached=rp.attachHost(host),raw={delivery:{memory:{policy:'preserve',sourceIndex:1,quote:'Do not update memories.',occurrence:0}},requirements:[]};
  try{
   await assert.rejects(rp.request(hostRun,'start',{plotRequirements:raw}),{code:'plot_requirements_invalid'});
   raw.delivery.memory.sourceIndex=0;raw.delivery.memory.occurrence=1;await assert.rejects(rp.request(hostRun,'start',{plotRequirements:raw}),{code:'plot_requirements_invalid'});
   assert.equal(hostRun.roleplay,undefined);assert.equal(checkpoints,0);assert.equal(inferences,0,'invalid arguments are recoverable tool errors before publishing a failed background scene');
   raw.delivery.memory.occurrence=0;assert.equal(rp.validateStartHandoff({...session,requestText:hostRun.requestText},raw).delivery.memory.policy,'preserve');
  }finally{attached.stop();await attached.settled();}
 }finally{await fs.rm(temp,{recursive:true,force:true});}
});
function item(key,quote,patch={}){return {key,sourceIndex:0,quote,occurrence:0,subjectRefs:['character:a'],objectRefs:['character:b'],kind:'behavior',meaning:quote,condition:'',timeScope:'本场',sceneScope:'门口',strength:'must',temporal:'future',authority:'author',dependencies:[],conflicts:[],...patch};}
for(const mode of ['repair','budget','widen'])test('unpublished director guidance correction: '+mode,async()=>{
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),'mana-guidance-'));process.env.MANA_USER_DATA_ROOT=path.join(temp,'data');
 const rp=require('../src/main/codex-runtime/roleplaySession'),data=require('../src/main/store/novelData');
 try{
  const novel=await require('../src/main/store/novels').createNovel({title:'指导修正',dir:path.join(temp,'novel')});for(const id of ['a','b'])await data.writeCharacter(novel.dir,{id,name:id});await data.writeChapterWithMeta(novel.dir,'chapter-001.md','原稿。',{}, {baseContent:''});
  const run={runId:mode,narrativeStateVersion:0,entry:novel,novelId:novel.id,conversationId:mode,executionMode:'roleplay',requestText:'甲问乙。',items:[],explicitTaskConstraints:{memoryUpdateRequired:false},taskConstraints:require('../src/main/codex-runtime/taskLedger').normalizeTaskConstraints({operation:'roleplay',savePolicy:'project',targetResourceRefs:['chapter:chapter-001.md'],memoryUpdateRequired:false})};
  let reviews=0,actors=0,corrections=0,worldBefore;
  const s=await rp.createSession(run),service={activeRuns:new Map([[run.runId,run]]),runRecords:new Map(),_emitEvent(){},async _checkpointRun(){},async runOneShot(o){
   const review=require('./fixtures/fake-responses-server').candidateReviewFixture({text:{format:{schema:o.outputSchema}},input:o.text});if(review)return review;
   const input=JSON.parse(o.text),props=o.outputSchema.properties;
   if(o.purpose==='roleplay_personal_input_review'){
    assert.equal(actors,0);worldBefore??=JSON.stringify(s.events);assert.equal(JSON.stringify(s.events),worldBefore,'correction cannot duplicate published external events');reviews++;
    return {text:JSON.stringify(reviews===1||mode==='budget'?{decision:'revise',feedback:'删除未授权的附加目的',issues:[{targetId:input.directions[0].id,owner:'director',sourceIds:[],revisionGoal:'只保留提问意图'}]}:{decision:'ready',feedback:'当前指导有明确依据',issues:[]})};
   }
   if(o.purpose==='roleplay_actor'){actors++;assert(reviews>=2);assert(!input.currentMentalState?.intention?.includes('难堪'));}
   const value=require('./fixtures/roleplay-v5').identityResponse(input,props);
   if(props.activeCharacterRefs&&props.causalAssessment){if(input.repair){corrections++;assert.equal(o.outputSchema.properties.events.maxItems,0);if(mode==='widen')value.activeCharacterRefs=['character:a'];}value.directions=[{characterRef:'character:a',kind:'intention',text:input.repair&&mode!=='budget'?'我想问乙':'我想问乙，并让他难堪',requirementIds:[input.plotRequirements.requirements[0].id],sourceIds:[input.actorViews[0].self.facts[0].id]}];value.decision='user_intervention';}
   return {text:JSON.stringify(value)};
  }};
  await rp.execute(service,run,s,new AbortController());
  if(mode==='repair'){assert.equal(s.status,'ready',s.error);assert.equal(corrections,1);assert.equal(reviews,2);assert(actors>0);assert(s.rounds[0].personalInputCorrections[0].originalDirections[0].text.includes('难堪'));}
  else{assert.equal(actors,0);if(mode==='budget'){assert.equal(s.status,'paused');assert.equal(corrections,2);assert.equal(reviews,3);assert.equal(s.needsReplay,true);}else assert.equal(s.errorCode,'roleplay_guidance_repair_scope');}
  assert.equal(await data.readChapter(novel.dir,'chapter-001.md'),'原稿。');
 }finally{await fs.rm(temp,{recursive:true,force:true});}
});
test('current director pacing can be targeted without invalidating valid historical evidence',()=>{
 const s={protocolVersion:6,plotPlan:[],events:[{id:'retained-event'}],perceptions:[],participants:[]},round={number:7,directions:[],proposals:{}};
 const schema=protocol.reviewSchemaFor(s,round);
 assert(schema.properties.issues.items.properties.targetId.enum.includes('director-resolution:7'));
 assert(schema.properties.issues.items.properties.sourceIds.items.enum.includes('retained-event'));
 assert(!protocol.reviewSchemaFor({...s,protocolVersion:5},round).properties.issues.items.properties.targetId.enum.includes('director-resolution:7'));
});
test('a continuation handoff cannot drop an existing author node before publishing a session',()=>{
 const rp=require('../src/main/codex-runtime/roleplaySession'),s={protocolVersion:6,requestText:'甲问乙。乙回答。',context:{actors:[{characterRef:'character:a'},{characterRef:'character:b'}]},plotPlan:[{id:'ask',goal:'甲问乙',mandatory:true,origin:'user',sourceQuote:'甲问乙',dependencies:[],completionCriteria:'实际提问'}]};
 assert.throws(()=>rp.validateStartHandoff(s,{requirements:[item('answer','乙回答',{subjectRefs:['character:b']})]}),e=>e.code==='roleplay_plot_invalid'&&e.details.invalidNode.id==='ask');
 assert(rp.validateStartHandoff(s,{requirements:[item('ask','甲问乙'),item('answer','乙回答',{subjectRefs:['character:b']})]}).id);
 assert.equal(s.plotPlan[0].requirementIds,undefined,'pre-publication validation cannot mutate the old checkpoint');
});
test('explicit present emotion is a current author state while a past feeling stays historical',()=>{
 const text='甲带着先前的委屈去见乙。甲昨天曾害怕。';
 const c=requirements.bind({requirements:[item('now','甲带着先前的委屈',{kind:'psychology',temporal:'current'}),item('past','甲昨天曾害怕',{kind:'psychology',temporal:'established'})]},[text],['character:a','character:b']);
 const s={protocolVersion:6,participants:[{characterRef:'character:a',selfFacts:[],subjectiveBaseline:[]}],perceptions:[],plotRequirements:c};
 const direction={characterRef:'character:a',kind:'emotion',text:'我此时仍觉委屈。',requirementIds:[c.requirements[0].id],sourceIds:[]};
 assert.doesNotThrow(()=>protocol.validateDirections(s,['character:a'],[direction]));
 assert.throws(()=>protocol.validateDirections(s,['character:a'],[{...direction,requirementIds:[c.requirements[1].id]}]),{code:'roleplay_direction_invalid'});
 assert.throws(()=>protocol.validateDirections(s,['character:a'],[{...direction,requirementIds:c.requirements.map(r=>r.id)}]),e=>e.code==='roleplay_direction_invalid'&&e.details.invalidRequirements[0].id===c.requirements[1].id&&e.details.validRequirementIds[0]===c.requirements[0].id);
});
test('one source-bound contract preserves wishes, outward actions and private future plans without merging them',()=>{
 const text='他希望她留下。她表面答应、心里准备离开。🙂她表面答应。';
 const raw={requirements:[item('wish','他希望她留下',{authority:'character_wish',kind:'plan'}),item('answer','她表面答应'),item('leave','心里准备离开',{kind:'plan',dependencies:['answer']})]};
 const c=requirements.bind(raw,[text],['character:a','character:b']);assert.equal(c.requirements[0].authority,'character_wish');assert.equal(c.requirements[2].dependencies[0],c.requirements[1].id);assert.deepEqual(c,requirements.bind(raw,[text],['character:a','character:b']));
 for(const r of c.requirements)assert.equal(text.slice(r.source.start,r.source.end),r.quote);
 assert.throws(()=>requirements.bind({requirements:[item('bad','不在原文')]},[text],['character:a','character:b']),e=>e.code==='plot_requirements_invalid'&&e.details.invalidRequirement.key==='bad'&&e.details.selectedSourceText===text);
 assert.throws(()=>requirements.bind({requirements:[item('wrong-source','第二段原文')]},[text,'第二段原文'],['character:a','character:b']),e=>e.code==='plot_requirements_invalid'&&e.details.matchingSourceIndexes[0]===1);
 assert.throws(()=>requirements.bind({requirements:[item('a','他希望她留下',{dependencies:['b']}),item('b','心里准备离开',{dependencies:['a']})]},[text],['character:a','character:b']),{code:'plot_requirements_invalid'});
});
test('autonomous activation needs no personal direction; explicit result/wish/foreign subject cannot become an intervention',()=>{
 const c=requirements.bind({requirements:[item('a','甲试探乙'),item('b','最终和解',{kind:'result'}),item('c','甲希望乙留下',{authority:'character_wish',kind:'plan'})]},['甲试探乙，最终和解，甲希望乙留下。'],['character:a','character:b']);
 const s={protocolVersion:6,participants:[{characterRef:'character:a',selfFacts:[{id:'a'}]},{characterRef:'character:b',selfFacts:[{id:'b'}]}],perceptions:[],plotRequirements:c};
 assert.doesNotThrow(()=>protocol.validateDirections(s,['character:a'],[]));assert.doesNotThrow(()=>protocol.validateDirections(s,[],[],[{description:'外部变化'}]));
 const d={characterRef:'character:a',kind:'intention',text:'我想试探眼前的人',requirementIds:[c.requirements[0].id],sourceIds:['a']};
 assert.doesNotThrow(()=>protocol.validateDirections(s,['character:a'],[d]));
 for(const patch of [{requirementIds:[c.requirements[1].id]},{requirementIds:[c.requirements[2].id]},{sourceIds:['b']},{characterRef:'character:b'}])assert.throws(()=>protocol.validateDirections(s,['character:a','character:b'],[{...d,...patch}]),{code:'roleplay_direction_invalid'});
 assert.throws(()=>protocol.validateDirections(s,[],[]),{code:'roleplay_active_invalid'});
});
test('native orchestration skips prepare for natural responses, keeps provenance backstage, respects no-memory and old frozen protocols',async()=>{
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),'mana-autonomy-'));process.env.MANA_USER_DATA_ROOT=path.join(temp,'data');
 const rp=require('../src/main/codex-runtime/roleplaySession'),data=require('../src/main/store/novelData');
 try{
  const novel=await require('../src/main/store/novels').createNovel({title:'自主协议隔离回归',dir:path.join(temp,'novel')});
  await data.writeChapterWithMeta(novel.dir,'chapter-001.md','原稿。',{}, {baseContent:''});for(const [id,name]of [['a','甲'],['b','乙']])await data.writeCharacter(novel.dir,{id,name,personality:'谨慎',background:''});
  const run={runId:'autonomy',narrativeStateVersion:0,entry:novel,novelId:novel.id,conversationId:'autonomy',executionMode:'roleplay',requestText:'甲乙交谈，乙告诉甲钥匙位置。',items:[],explicitTaskConstraints:{memoryUpdateRequired:false,atomicMemoryWithChapter:false},taskConstraints:require('../src/main/codex-runtime/taskLedger').normalizeTaskConstraints({operation:'roleplay',savePolicy:'project',targetResourceRefs:['chapter:chapter-001.md'],memoryUpdateRequired:false,atomicMemoryWithChapter:false})};
  const calls=[];let resolved=0,requestFreshGuidance=false;
  const service={activeRuns:new Map([[run.runId,run]]),runRecords:new Map(),_emitEvent(){},async _checkpointRun(){},async runOneShot(o){calls.push(o);await o.onStarted?.({runId:'c'+calls.length,threadId:'t'+calls.length});const props=o.outputSchema.properties;
   const review=require('./fixtures/fake-responses-server').candidateReviewFixture({text:{format:{schema:o.outputSchema}},input:o.text});if(review)return review;
   const input=JSON.parse(o.text);
   const value=require('./fixtures/roleplay-v5').identityResponse(input,props);
   if(props.steps)value.privateIntent='人物自主决定的意图';
   if(props.sceneEnded){resolved++;value.sceneEnded=resolved>=3;value.nextActiveCharacterRefs=resolved>=3||requestFreshGuidance&&resolved===2?[]:['character:a'];value.plotProgress=value.plotProgress.map(p=>({...p,status:value.sceneEnded?'completed':'active'}));}
   return {text:JSON.stringify(value)};
  }};
  const s=await rp.createSession(run);await rp.execute(service,run,s,new AbortController());assert.equal(s.status,'ready',s.error);assert.equal(s.protocolVersion,6);assert.equal(s.round,3);assert.equal(calls.filter(o=>o.purpose==='roleplay_director'&&JSON.parse(o.text).stage==='prepare').length,1);
  assert(s.rounds.every(r=>r.directions.length===0));assert(s.rounds.every(r=>Object.values(r.proposals).every(p=>p.privateIntent==='人物自主决定的意图')));assert(!calls.some(o=>o.purpose==='roleplay_memory'));assert.deepEqual(Object.keys(s.candidate.contents),['chapter:chapter-001.md']);
  for(const o of calls.filter(o=>o.purpose==='roleplay_actor')){const p=JSON.parse(o.text);assert.equal(p.performanceDirection,undefined);assert.equal(p.plotRequirements,undefined);assert.equal(p.currentMentalState,null);assert.equal(p.currentSituation.round,undefined);assert(!/演员|导演|表演任务|剧情节点|进度/.test(o.identityInstructions));}
  const writer=calls.find(o=>o.purpose==='roleplay_author');assert.equal(JSON.parse(writer.text).narrativeBrief.plotRequirements.id,s.plotRequirements.id);
  assert.equal(await data.readChapter(novel.dir,'chapter-001.md'),'原稿。');
  const start=calls.length;resolved=0;requestFreshGuidance=true;
  const guided=await rp.createSession(run);await rp.execute(service,run,guided,new AbortController());assert.equal(guided.status,'ready',guided.error);
  const nextCalls=calls.slice(start);assert.equal(nextCalls.filter(o=>o.purpose==='roleplay_director'&&JSON.parse(o.text).stage==='prepare').length,2);
  const thirdResolve=nextCalls.filter(o=>o.purpose==='roleplay_director'&&JSON.parse(o.text).stage==='resolve')[2];assert.equal(JSON.parse(thirdResolve.text).schedulingHistory.length,2);assert.match(thirdResolve.outputSchema.properties.nextActiveCharacterRefs.description,/fresh director prepare/);
  const priorCall=service.runOneShot,deniedCalls=[];service.runOneShot=async o=>{deniedCalls.push(o);if(o.purpose==='roleplay_personal_input_review'){const input=JSON.parse(o.text);return {text:JSON.stringify({decision:'revise',feedback:'本人视图包含未曾获知的身份',issues:[{targetId:input.actorViews[0].self.facts[0].id,owner:'director',sourceIds:[],revisionGoal:'移除未知身份'}]})};}return priorCall(o);};
  const denied=await rp.createSession(run);await rp.execute(service,run,denied,new AbortController());assert.equal(denied.status,'paused');assert.equal(denied.needsReplay,true);assert(!deniedCalls.some(o=>o.purpose==='roleplay_actor'));assert.equal(denied.candidate,null);service.runOneShot=priorCall;
  const old=await rp.createSession({...run,creationProtocolVersion:0});assert.equal(old.protocolVersion,5);assert('performanceDirection' in rp.actorInput({...old,participants:s.participants},'character:a'));
 }finally{await fs.rm(temp,{recursive:true,force:true});}
});
test('chapter parser recognizes Chinese 回 headings without losing any source bytes',()=>{
 const text='第一回　开篇\n甲。\n第六回中甄家子在荣府的话在此不再写。\n\n第八十回　旧事\n乙。\n\n第一百二十回　终章\n丙。';const chapters=require('../src/main/import/fileParser').splitIntoChapters(text);assert.equal(chapters.length,3);assert.equal(chapters.map(c=>c.content).join(''),text);
});
test('a first-round direction correction retains personas and still requires personal preflight',()=>{
 const rp=require('../src/main/codex-runtime/roleplaySession');
 const r={number:1,directions:[{id:'d'}]},s={round:0,personalBaselineReviewed:false,participants:[{characterRef:'character:a',selfFacts:[{id:'baseline'}]}],rounds:[r],outputs:{setup:{scene:'原开场'},'direct:1':{}},events:[],perceptions:[],calls:[],plotPlan:[]};
 const review={issues:[{targetId:'d'}]};assert.equal(rp.personalInputReplayRound(s,r,review),1);assert.equal(rp.personalInputReplayRound(s,r,{issues:[{targetId:'baseline'}]}),null);assert.equal(rp.personalInputReplayRound(s,r,{issues:[{targetId:'d'},{targetId:'baseline'}]}),null);
 s.personalBaselineReviewed=true;assert.equal(rp.personalInputReplayRound(s,r,{issues:[{targetId:'baseline'}]}),null,'a later-discovered baseline defect still requires baseline repair');s.personalBaselineReviewed=false;
 rp.rewindFromRound(s,1);assert.equal(s.participants[0].selfFacts[0].id,'baseline');assert.equal(s.rounds.length,0);assert.equal(s.personalBaselineReviewed,false);assert.equal(s.outputs['direct:1'],undefined);assert.equal(s.scene,'原开场');
});

test('automatic scene keeps original requirement IDs and excludes other-scene endpoints and director inventions',()=>{
 const text='甲试探乙。乙独自离开。';const c=requirements.bind({requirements:[item('talk','甲试探乙'),item('leave','乙独自离开',{subjectRefs:['character:b']})]},[text],['character:a','character:b']);
 const child=requirements.forScene(c,0,5);assert.equal(child.id,c.id);assert.deepEqual(child.sources,c.sources);assert.deepEqual(requirements.applicable(child).map(r=>r.id),[c.requirements[0].id]);
 const s={protocolVersion:6,plotRequirements:child};
 assert.throws(()=>protocol.validatePlan([{id:'invented',goal:'导演希望交出秘密',mandatory:true,origin:'user',sourceQuote:'导演要求交出秘密',dependencies:[],completionCriteria:'交出秘密'}],['导演要求交出秘密'],s),{code:'roleplay_plot_invalid'});
 assert.throws(()=>protocol.validatePlan([{id:'other',goal:'离开',mandatory:true,origin:'user',sourceQuote:'乙独自离开',dependencies:[],completionCriteria:'离开'}],[text],s),{code:'roleplay_plot_invalid'});
});

test('explicit no-memory delivery is bound separately from story events and never mutates the input contract',()=>{
 const raw={delivery:{memory:{policy:'preserve',sourceIndex:0,quote:'不整理人物记忆',occurrence:0}},requirements:[]};const original=structuredClone(raw),text='写这一场，不整理人物记忆。';
 const c=requirements.bind(raw,[text],[]);assert.deepEqual(raw,original);assert.equal(c.delivery.memory.policy,'preserve');assert.equal(text.slice(c.delivery.memory.source.start,c.delivery.memory.source.end),'不整理人物记忆');assert.equal(c.requirements.length,0);assert.deepEqual(c,requirements.bind(raw,[text],[]));
 assert.throws(()=>requirements.bind({...raw,delivery:{memory:{...raw.delivery.memory,quote:'保存所有记忆'}}},[text],[]),{code:'plot_requirements_invalid'});
});

test('closing an actually played scene needs no invented action or environmental event',()=>{
 const s={protocolVersion:6,participants:[],round:2,plotPlan:[{id:'result',mandatory:true}],plotProgress:[{nodeId:'result',status:'completed'}]};assert.doesNotThrow(()=>protocol.validateDirections(s,[],[],[],'conclude'));
 assert.throws(()=>protocol.validateDirections({...s,round:0},[],[],[],'conclude'),{code:'roleplay_active_invalid'});assert.throws(()=>protocol.validateDirections({...s,plotProgress:[]},[],[],[],'conclude'),{code:'roleplay_active_invalid'});
});

test('a past intention cannot silently become the current mental state',()=>{
 const c=requirements.bind({requirements:[item('past','甲曾计划离开',{kind:'plan',temporal:'established'})]},['甲曾计划离开。'],['character:a','character:b']);const s={protocolVersion:6,participants:[{characterRef:'character:a'}],perceptions:[],plotRequirements:c};
 assert.throws(()=>protocol.validateDirections(s,['character:a'],[{characterRef:'character:a',kind:'plan',text:'我现在就要离开',requirementIds:[c.requirements[0].id],sourceIds:[]}]),{code:'roleplay_direction_invalid'});
});

test('writing handoff includes resources actually read by the main chat even without a second scope declaration',async()=>{
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),'mana-source-handoff-'));process.env.MANA_USER_DATA_ROOT=path.join(temp,'data');
 try{const data=require('../src/main/store/novelData'),novel=await require('../src/main/store/novels').createNovel({title:'读取交接',dir:path.join(temp,'novel')});for(const [name,content]of [['chapter-001.md','早期已知状态。'],['chapter-080.md','较晚的正式原文。']])await data.writeChapterWithMeta(novel.dir,name,content,{}, {baseContent:''});
  for(const id of ['a','b','c'])await data.writeCharacter(novel.dir,{id,name:id});
  const reader=require('../src/main/mcp/novelResources').readResource,resource=await reader(novel,'chapter:chapter-001.md'),card=await reader(novel,'character:a');const build=require('../src/main/codex-runtime/writingContext').buildWritingContext;
  const context=await build(novel,{taskConstraints:{},items:[{status:'completed',tool:'read_novel_resource',result:{structuredContent:{...resource,mode:'content'}}},{status:'completed',tool:'read_novel_resource',result:{structuredContent:{...card,mode:'content'}}},{status:'failed',tool:'read_novel_resource',result:{structuredContent:{resourceRef:'chapter:missing.md',mode:'content'}}}]},{includeDefaults:true});
  assert(context.sharedSources.some(s=>s.resourceRef==='chapter:chapter-001.md'&&s.content.includes('早期已知状态。')));assert(!context.sharedSources.some(s=>s.resourceRef==='chapter:chapter-080.md'));assert(!context.sharedSources.some(s=>s.resourceRef==='chapter:missing.md'));assert.deepEqual(context.actors.map(a=>a.characterRef),['character:a']);
  const fallback=await build(novel,{taskConstraints:{},items:[]},{includeDefaults:true});assert.equal(fallback.actors.length,3);assert(fallback.sharedSources.some(s=>s.resourceRef==='chapter:chapter-080.md'),'unscoped writing retains discoverable default context');
 }finally{await fs.rm(temp,{recursive:true,force:true});}
});

test('pacing guards repeated speeches and waiting without taking ownership of actor choices',()=>{const {assess}=require('../src/main/codex-runtime/roleplayPacing');const stalled={resolved:true,pacingAssessment:{status:'stalled',change:'',reason:'同一承诺没有新变化'}};assert.equal(assess([stalled,stalled],false).forcePrepare,true);assert.equal(assess([stalled,stalled],false).pause,false);assert.equal(assess([stalled,stalled,stalled,stalled],false).pause,true);assert.equal(assess([stalled,stalled,{resolved:true,pacingAssessment:{status:'advanced',change:'实际得知来信内容'}}],false).stalledRounds,0);assert.equal(assess([{resolved:true,pacingAssessment:{status:'held',change:'未说出口的拒绝'}}],false).forcePrepare,false);assert.equal(assess([stalled,stalled,stalled,stalled],true).pause,false);const schema=protocol.resolutionSchema([],[],[],[],3,1);assert(schema.required.includes('pacingAssessment'));assert(!protocol.resolutionSchema([],[],[],[],3).required.includes('pacingAssessment'),'frozen scenes retain their schema');});

test('native pacing returns to the director after two stagnant rounds and pauses after four without a fake chapter',async()=>{
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),'mana-pacing-'));process.env.MANA_USER_DATA_ROOT=path.join(temp,'data');const rp=require('../src/main/codex-runtime/roleplaySession'),data=require('../src/main/store/novelData');
 try{const novel=await require('../src/main/store/novels').createNovel({title:'停滞测试',dir:path.join(temp,'novel')});for(const id of ['a','b'])await data.writeCharacter(novel.dir,{id,name:id});await data.writeChapterWithMeta(novel.dir,'chapter-001.md','原稿。',{}, {baseContent:''});
 const run={runId:'pacing',narrativeStateVersion:0,entry:novel,novelId:novel.id,conversationId:'pacing',executionMode:'roleplay',requestText:'两人在屋内交谈。',items:[],explicitTaskConstraints:{memoryUpdateRequired:false},taskConstraints:require('../src/main/codex-runtime/taskLedger').normalizeTaskConstraints({operation:'roleplay',savePolicy:'project',targetResourceRefs:['chapter:chapter-001.md'],memoryUpdateRequired:false})};let prepares=0,actors=0;
 const service={activeRuns:new Map([[run.runId,run]]),runRecords:new Map(),_emitEvent(){},async _checkpointRun(){},async runOneShot(o){const input=JSON.parse(o.text),props=o.outputSchema.properties,value=require('./fixtures/roleplay-v5').identityResponse(input,props);if(o.purpose==='roleplay_actor')actors++;if(props.activeCharacterRefs)prepares++;if(props.sceneEnded){value.sceneEnded=false;value.nextActiveCharacterRefs=['character:a'];value.pacingAssessment={status:'stalled',change:'',reason:'只是重复同一句消息，未改变处境与选择'};}return {text:JSON.stringify(value)};}};
 const s=await rp.createSession(run);await rp.execute(service,run,s,new AbortController());assert.equal(s.status,'paused',s.error);assert.equal(s.errorCode,'roleplay_stalled');assert.equal(s.round,4);assert.equal(prepares,3);assert(actors>=4);assert.equal(s.candidate,null);assert.equal(s.ended,false);assert(s.events.length>0);assert.equal(await data.readChapter(novel.dir,'chapter-001.md'),'原稿。');
 }finally{await fs.rm(temp,{recursive:true,force:true});}
});
