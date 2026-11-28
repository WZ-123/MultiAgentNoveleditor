'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const profiles=require('../src/main/import/styleProfile'),creation=require('../src/main/codex-runtime/roleplayCreation');
function session(){return {id:'s',novelId:'n',conversationId:'c',ownerRunId:'r',generation:1,instructionVersion:'v',taskConstraints:{narrativePerspective:{mode:'limited',focusCharacterRef:'character:a'}},context:{actors:[{card:{content:'RAW_SECRET'}}],sharedSources:[{resourceRef:'style:memory',content:'文风'},{resourceRef:'world:main',content:'WORLD_SECRET'}]},participants:[{characterRef:'character:a',selfFacts:[],subjectiveBaseline:[]},{characterRef:'character:b'}],requestText:'讲述选择',feedback:[],outputs:{},scene:'SCENE_SECRET',events:[{id:'e1',round:1,sequence:0,origin:'speech',description:'完整秘密台词',occurred:true},{id:'e2',round:1,origin:'action',description:'未看见秘密',occurred:true}],perceptions:[{id:'p',eventId:'e1',recipient:'character:a',description:'只听见片段',channel:'hearing'}],rounds:[{number:1,proposals:{'character:b':{privateIntent:'INTENT_SECRET',emotion:'秘密',steps:[{text:'未发表秘密',kind:'act'}]}}}]};}
test('style evidence is one immutable resource, stale edit loses support and unknown legacy stays usable',async()=>{
 const source='她退了一步。',body='写判断中的迟疑。',claims=require('./fixtures/style-profile.cjs').claims(source);
 const profile=profiles.createProfile(body,claims,source,{file:'chapter.md'}),raw=profiles.attachProfile(body,profile);
 assert.equal(profiles.readProfile(raw).status,'supported');const reordered=claims.map(c=>({...c,evidence:c.evidence.map(e=>({endLine:e.endLine,startLine:e.startLine,quote:e.quote}))}));assert.deepEqual(profiles.createProfile(body,reordered,source).claims.map(c=>c.id),profile.claims.map(c=>c.id));assert.deepEqual(profiles.readProfile(raw).profile.sourceSnapshot,source);
 const multiSource=source+'她又前进了一步。',multiClaims=require('./fixtures/style-profile.cjs').claims(multiSource).map(c=>({...c,evidence:[{quote:source,startLine:1,endLine:1},{quote:'她又前进了一步。',startLine:1,endLine:1}]}));assert.deepEqual(profiles.createProfile(body,multiClaims,multiSource).claims.map(c=>c.id),profiles.createProfile(body,multiClaims.map(c=>({...c,evidence:[...c.evidence].reverse()})),multiSource).claims.map(c=>c.id));
 assert.equal(profiles.readProfile(raw+'\n追加建议').status,'stale_evidence');assert.ok(!profiles.readProfile(raw+'\n追加建议').body.includes('mana-style-profile-v2:'));
 assert.equal(profiles.readProfile(raw.replace(body,'手动改写。')).status,'stale_evidence');assert.equal(profiles.readProfile('旧资料').status,'legacy_missing');
 const restricted='作者要求：不增加恋爱。';const explicit=profiles.createProfile(body,require('./fixtures/style-profile.cjs').claims(restricted),restricted,{},[restricted]);assert.deepEqual(profiles.contextProfile(profiles.attachProfile(body,explicit)).styleProfile.authorConstraints,[restricted]);assert.deepEqual(profiles.contextProfile(profiles.attachProfile(body,explicit).replace(body,'改文风不删作者限制')).styleProfile.authorConstraints,[restricted]);
 assert.throws(()=>profiles.createProfile(body,claims.map(c=>({...c,evidence:[{quote:'伪造',startLine:1,endLine:1}]})),source),/引文/);
 const {styleEdit,styleBody}=await import('../src/domain/styleEnvelope.mjs');assert.equal(styleBody(raw),body);assert.equal(styleEdit(body,raw),raw);assert.equal(profiles.readProfile(styleEdit('新文字',raw)).body,'新文字');assert.equal(profiles.readProfile(styleEdit('新文字',raw)).status,'stale_evidence');assert(styleEdit('新文字',raw).includes('mana-style-profile-v2:'));
});
test('limited creative roles cannot back-read hidden raw cards, full utterance, scene or proposals',()=>{
 const s=session(),snap=creation.snapshot(s,[]),text=JSON.stringify(snap.input);
 for(const secret of ['RAW_SECRET','WORLD_SECRET','SCENE_SECRET','INTENT_SECRET','完整秘密台词','未看见秘密','未发表秘密'])assert.ok(!text.includes(secret),secret);
 assert.match(text,/只听见片段/);assert.deepEqual(snap.input.recorder.chronology,['e1']);
 const req={binding:snap.binding,eventIds:[],round:0,kind:'all',characterRef:'',cursor:0};assert.equal(creation.readRecorder(s,snap,req).records.length,1);
 assert.throws(()=>creation.readRecorder(s,snap,{...req,eventIds:['e2']}),{code:'roleplay_read_denied'});
 assert.throws(()=>creation.readRecorder(s,snap,{...req,binding:'another-session'}),{code:'roleplay_read_denied'});
 s.generation++;assert.throws(()=>creation.readRecorder(s,snap,req),{code:'roleplay_read_denied'});
});
test('directory remains complete, pagination traverses all records and fact/style citations are checked',()=>{
 const s=session();s.taskConstraints.narrativePerspective={mode:'omniscient'};s.events=Array.from({length:45},(_,i)=>({id:'e'+i,round:1,origin:'action',description:'细节'.repeat(300),occurred:true}));s.perceptions=[];
 const snap=creation.snapshot(s,[]);assert.equal(creation.packet(snap).recorder.directory.length,45);
 const ids=[];let cursor=0;do{const page=creation.readRecorder(s,snap,{binding:snap.binding,eventIds:[],round:0,kind:'all',characterRef:'',cursor});ids.push(...page.records.map(e=>e.id));cursor=page.nextCursor;}while(cursor!=null);
 s.rounds=[{number:2,proposals:{'character:a':{steps:[{kind:'act',text:'未执行的选择'}]}}}];const choiceSnap=creation.snapshot(s,[]);assert.equal(creation.readRecorder(s,choiceSnap,{binding:choiceSnap.binding,eventIds:[],round:2,kind:'choices',characterRef:'',cursor:0}).choices[0].proposals['character:a'].steps[0].text,'未执行的选择');
 assert.equal(new Set(ids).size,45);assert.throws(()=>creation.validateComposition({intent:'意图',readerExperience:'感受',revelationStrategy:'揭示',factIds:['foreign'],styleClaimIds:[]},snap),{code:'roleplay_composition_invalid'});
});
test('new creation host performs composition and same-identity supplementary reads, caches draft, preserves legacy protocol',async()=>{
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),'mana-cooperative-'));process.env.MANA_USER_DATA_ROOT=path.join(temp,'data');
 const rp=require('../src/main/codex-runtime/roleplaySession'),data=require('../src/main/store/novelData');
 try{
  const novel=await require('../src/main/store/novels').createNovel({title:'协同',dir:path.join(temp,'novel')});await data.writeCharacter(novel.dir,{id:'a',name:'甲'});await data.writeChapterWithMeta(novel.dir,'chapter-001.md','原文',{}, {baseContent:''});
  const run={runId:'r',narrativeStateVersion:0,novelId:novel.id,entry:novel,conversationId:'c',status:'running',creationProtocolVersion:1,executionMode:'roleplay',items:[],requestText:'写交谈',taskConstraints:{participantCharacterRefs:['character:a'],targetResourceRefs:['chapter:chapter-001.md']}};
  await data.writeChapterWithMeta(novel.dir,'chapter-002.md','打开的另一章',{}, {baseContent:''});run.editorResourceRef='chapter:chapter-002.md';
  const defaultRun={...run};delete defaultRun.creationProtocolVersion;delete defaultRun.narrativeStateVersion;const defaultScene=await rp.createSession(defaultRun);assert.equal(defaultScene.creationProtocolVersion,1);assert.equal(defaultScene.protocolVersion,7);assert.equal(defaultScene.authorInputVersion,3);assert.equal(defaultScene.resolutionInputVersion,4);assert.equal(defaultScene.memoryInputVersion,2);
  const previousNarrativeSetting=process.env.MANA_NARRATIVE_STATE;
  try{
   delete process.env.MANA_NARRATIVE_STATE;
   const automaticDefault=await rp.createSession({...defaultRun,executionMode:'auto_roleplay'});assert.equal(automaticDefault.protocolVersion,7);assert.equal(automaticDefault.automaticProtocolVersion,5);
   process.env.MANA_NARRATIVE_STATE='0';const rollback=await rp.createSession({...defaultRun,executionMode:'auto_roleplay'});assert.equal(rollback.protocolVersion,6);assert.equal(rollback.automaticProtocolVersion,4);
   assert.equal(automaticDefault.protocolVersion,7);assert.equal(automaticDefault.automaticProtocolVersion,5,'rollback does not rewrite an existing new session');
  }finally{if(previousNarrativeSetting==null)delete process.env.MANA_NARRATIVE_STATE;else process.env.MANA_NARRATIVE_STATE=previousNarrativeSetting;}

  const s=await rp.createSession(run);assert.equal(s.context.editorResourceRef,'chapter:chapter-002.md');assert(s.context.sharedSources.some(x=>x.resourceRef===run.editorResourceRef));s.chapterResourceRef='chapter:chapter-001.md';s.ended=true;s.round=1;s.participants=[{characterRef:'character:a',name:'甲',selfFacts:[],subjectiveBaseline:[]}];s.events=[{id:'e',round:1,origin:'action',description:'甲拒绝邀请',occurred:true}];s.perceptions=[];s.rounds=[];
  let composition=0,authors=0;
  const service={activeRuns:new Map([[run.runId,run]]),_emitEvent(){},async _checkpointRun(){await require('../src/main/store/chatRuns').save({...run,entry:undefined,version:(run.version=(run.version||0)+1)});},async runOneShot(o){await o.onStarted?.({threadId:'thread-'+o.purpose});const review=require('./fixtures/fake-responses-server').candidateReviewFixture({text:{format:{schema:o.outputSchema}},input:o.text});if(review)return review;const i=JSON.parse(o.text);
   if(o.purpose==='roleplay_requirements')return {text:JSON.stringify(require('./fixtures/roleplay-v5').identityResponse(i,o.outputSchema.properties))};
   if(o.purpose==='roleplay_composition'){composition++;return {text:JSON.stringify({intent:'表现选择',readerExperience:'感到犹疑',revelationStrategy:'在拒绝时停留',factIds:['e'],styleClaimIds:[]})};}
   if(o.purpose==='roleplay_author'){authors++;assert.equal(o.isolatedIdentity,true);const empty={binding:i.binding,eventIds:[],round:0,kind:'all',characterRef:'',cursor:0};const read={kind:'read',content:'',feedback:'',fromRound:0,readRequest:empty};if(!i.readHistory?.length){const follow=await o.identityDialogue({text:JSON.stringify(read)});assert.equal(JSON.parse(follow).readResult.records[0].id,'e');}else assert.equal(i.readHistory[0].records[0].id,'e','same-bound writer revision retains actually delivered pages');const value={...read,kind:'draft',content:'甲没有接那张请帖。'+authors};assert.equal(await o.identityDialogue({text:JSON.stringify(value)}),null);return {text:JSON.stringify(value)};}
   if(o.purpose==='roleplay_memory_guidance')return {text:'{"character:a":[]}'};
   if(o.purpose==='roleplay_memory')return {text:'{"entries":[]}'};throw Error(o.purpose);
  }};
  await rp.execute(service,run,s,new AbortController());assert.equal(s.status,'ready',s.error);assert.equal(composition,1);assert.equal(authors,2);assert.equal(s.writerDialogue.pages.length,1);assert.equal(s.events.length,1);
  await rp.execute(service,run,s,new AbortController());assert.equal(composition,1);assert.equal(authors,2);assert.equal(await data.readChapter(novel.dir,'chapter-001.md'),'原文');
  let host=rp.attachHost(service);
  try{
   const originalRead=fs.readFile;let releaseVerification,verificationReached=false,returned=false;
   const verification=new Promise(resolve=>{releaseVerification=resolve;});
   fs.readFile=async function(file,...args){if(String(file).endsWith('.result-writing')&&await fs.stat(file).then(()=>true,()=>false)){verificationReached=true;await verification;}return originalRead.call(this,file,...args);};
   let stateRequest;
   try{
    stateRequest=rp.request(run,'state').then(value=>{returned=true;return value;});
    for(let i=0;i<200&&!verificationReached;i++)await new Promise(r=>setTimeout(r,5));
    assert.equal(verificationReached,true);assert.equal(returned,false,'consumer must not observe a response before writer readback');releaseVerification();assert.equal((await stateRequest).status,'ready');
   }finally{releaseVerification();fs.readFile=originalRead;await stateRequest?.catch(()=>{});}
   let current=s;
   for(let attempt=0;attempt<3;attempt++){
    run.candidateReview={decision:'revise',candidateRevision:current.candidate.revision,revisionRoute:{target:'writer',fromRound:0}};
    if(attempt===0)await assert.rejects(rp.request(run,'revise',{feedback:'改表达',target:'composition',reviewRevision:current.candidate.revision}),{code:'roleplay_review_stale'});
    const state=await rp.request(run,'revise',{feedback:'具体表达目标'+attempt,target:'writer',reviewRevision:current.candidate.revision});
    if(attempt===1){assert.equal(state.status,'paused');assert.match(state.error,/两轮/);break;}
    for(let i=0;i<100;i++){current=await require('../src/main/store/roleplaySessions').get(s.id);if(current.status==='ready')break;await new Promise(r=>setTimeout(r,20));}
    assert.equal(current.status,'ready',current.error);assert.equal(current.automaticRevisionCount,attempt+2);
   }
  }finally{host.stop();await host.settled();}
  const budget=structuredClone(s);budget.id=require('node:crypto').randomUUID();budget.creationBinding=null;budget.writerDialogue=null;budget.outputs={};budget.composition=null;budget.candidate=null;budget.automaticRevisionCount=0;
  const normalCall=service.runOneShot.bind(service);service.runOneShot=async o=>{
   if(o.purpose!=='roleplay_author')return normalCall(o);const review=require('./fixtures/fake-responses-server').candidateReviewFixture({text:{format:{schema:o.outputSchema}},input:o.text});if(review)return review;const i=JSON.parse(o.text);
   for(let cursor=0;cursor<4;cursor++)await o.identityDialogue({text:JSON.stringify({kind:'read',content:'',feedback:'',fromRound:0,readRequest:{binding:i.binding,eventIds:[],round:0,kind:'all',characterRef:'',cursor:cursor*20}})});
  };
  await rp.execute(service,run,budget,new AbortController());assert.equal(budget.status,'paused');assert.equal(budget.errorCode,'roleplay_read_budget');assert.equal(budget.writerDialogue.pages.length,3);assert.equal(budget.candidate,null);service.runOneShot=normalCall;
  const legacy=await rp.createSession({...run,creationProtocolVersion:0});assert.equal(legacy.creationProtocolVersion,0);
 }finally{await fs.rm(temp,{recursive:true,force:true});}
});

test('personal source evidence accepts exact decoded JSON values but never style examples as character facts',()=>{
 const protocol=require('../src/main/codex-runtime/roleplayProtocol');
 const card={resourceRef:'character:a',content:JSON.stringify({name:'甲',personality:'他说：“等等。”\n再退一步。'})};
 const s={context:{actors:[{characterRef:'character:a',card}],sharedSources:[{resourceRef:'style:memory',content:'原作人物知道秘密'}]}};
 const p={characterRef:'character:a',selfFacts:[{text:'我会迟疑',sourceRef:'character:a',quote:'他说：“等等。”\n再退一步。'}],subjectiveBaseline:[]};
 assert.equal(protocol.bindParticipant(s,p).selfFacts[0].quoteEncoding,'decoded_json_field');
 assert.throws(()=>protocol.bindParticipant(s,{...p,selfFacts:[{text:'我知道秘密',sourceRef:'style:memory',quote:'原作人物知道秘密'}]}),{code:'roleplay_self_view_invalid'});
});

test('one event preserves distinct channels for the same person and rejects only exact duplicate perceptions',()=>{
 const p=require('../src/main/codex-runtime/roleplayProtocol');const s={participants:[{characterRef:'character:a'}],events:[]};const a={recipient:'character:a',channel:'sight',description:'看见门开',speechExcerpt:''},b={recipient:'character:a',channel:'hearing',description:'听见门响',speechExcerpt:''};
 const event={description:'门打开',basis:'现场',sourceEventIds:[],perceptions:[a,b]};const batch=p.materialize(s,{number:0,proposals:{}},[],[event]);assert.equal(batch.perceptions.length,2);assert.deepEqual(batch.events[0].recipients,['character:a']);assert.throws(()=>p.materialize(s,{number:0,proposals:{}},[],[{...event,perceptions:[a,a]}]),{code:'roleplay_invalid_delivery'});
});

test('exact heard excerpt is the canonical perception even when the redundant description is empty',()=>{
 const p=require('../src/main/codex-runtime/roleplayProtocol'),s={participants:[{characterRef:'character:a'}],events:[]},round={number:1,proposals:{'character:a':{proposalId:'p',steps:[{id:'step',kind:'speak',text:'包裹在东门。'}]}}};
 const outcome={stepId:'step',occurred:true,basis:'实际发言',description:'',perceptions:[{recipient:'character:a',channel:'hearing',description:'',speechExcerpt:'包裹在东门。'}]};
 const batch=p.materialize(s,round,[outcome]);assert.equal(batch.perceptions[0].description,'人物1说：“包裹在东门。”');
 assert.throws(()=>p.materialize(s,round,[{...outcome,perceptions:[{...outcome.perceptions[0],speechExcerpt:'西门'}]}]),{code:'roleplay_action_ownership'});
 assert.throws(()=>p.materialize(s,round,[{...outcome,perceptions:[{...outcome.perceptions[0],channel:'sight',speechExcerpt:''}]}]),{code:'roleplay_invalid_delivery'});
});

test('other record type includes waits and remains queryable through the complete directory',()=>{
 const s=session();s.taskConstraints.narrativePerspective={mode:'omniscient'};s.events=[{id:'wait',round:1,origin:'wait',description:'等候'.repeat(13000),occurred:true}];s.perceptions=[];const snap=creation.snapshot(s,[]);
 assert.equal(creation.packet(snap).recorder.directory[0].kind,'other');assert.equal(creation.readRecorder(s,snap,{binding:snap.binding,eventIds:[],round:0,kind:'other',characterRef:'',cursor:0}).records[0].id,'wait');
});

test('enactment review is scoped to fact execution while manuscript review retains literary duties',()=>{
 const prompts=require('../src/main/codex-runtime/roleplayPrompts'),principles=require('../src/main/codex-runtime/executionPrinciples');assert(prompts.resolution_review.includes(principles.enactmentReviewDuties));assert(!prompts.resolution_review.includes('判断正文是否有叙事重心'));assert(principles.narrativeReviewInstructions.includes('判断正文是否有叙事重心'));assert(prompts.resolution_review.includes('不把导演scene或裁定description当拟写正文'));
});

test('recovered patch rejection remains in history while failed and incomplete executions retain active errors',async()=>{
 const {executionValidationDisplay}=await import('../src/components/chatRunState.mjs');const errors=[{message:'旧候选不匹配'}],execution={status:'completed',savedResources:[{resourceRef:'chapter:a.md'}],nativeValidationErrors:errors,taskResult:{goalVerified:true}};
 assert.deepEqual(executionValidationDisplay(execution),{activeErrors:[],historicalErrors:errors});
 for(const patch of [{status:'failed'},{status:'interrupted'},{savedResources:[]},{taskResult:{goalVerified:false}},{taskResult:null}])assert.deepEqual(executionValidationDisplay({...execution,...patch}).activeErrors,errors);assert.deepEqual(execution.nativeValidationErrors,errors);
});
