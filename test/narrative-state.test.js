'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const n=require('../src/main/codex-runtime/narrativeState'),p=require('../src/main/codex-runtime/roleplayProtocol');
function fixture(){
 const participants=['a','b'].map((id,i)=>({characterRef:'character:'+id,name:id,handle:'人物'+(i+1),selfFacts:[{id:'self-'+id,text:'我是'+id,quote:'我是'+id+'。但叙述者知道未公开秘密。',sourceRef:'character:'+id}],subjectiveBaseline:[]}));
 const s={id:'branch',protocolVersion:7,sources:[{resourceRef:'chapter:source',hash:'original'}],participants,initialNarrativeParticipants:structuredClone(participants),taskConstraints:{narrativePerspective:{mode:'limited',focusCharacterRef:'character:a'}},events:[],perceptions:[],rounds:[]};s.narrativeState=n.create(s);n.register(s.narrativeState,participants);return s;
}
function accept(s,args){const c=n.prepare(s,{key:'step-'+s.narrativeState.revision,...args});s.narrativeState=n.project(s,c);s.events.push(...c.batch.events);s.perceptions.push(...c.batch.perceptions);return c;}
const change=(patch={})=>({domain:'fact',subject:'ledger',key:'位置',value:'抽屉',previousValue:'',sourceIds:['chapter:source'],eventIndexes:[],quote:'',...patch});
test('rebuild uses accepted source versions while an absent future write target is not evidence',()=>{
 const s=fixture();accept(s,{round:1,changes:[change()]});const accepted=structuredClone(s.narrativeState);
 s.sources.push({resourceRef:'chapter:chapter-081.md',hash:null});assert.deepEqual(n.rebuild(s),accepted);
 assert.throws(()=>n.prepare(s,{key:'missing-target',changes:[change({subject:'new-fact',sourceIds:['chapter:chapter-081.md']})]}),{code:'narrative_delta_invalid'});assert.deepEqual(s.narrativeState,accepted);
 accept(s,{round:2,changes:[change({value:'书房',previousValue:'抽屉'})]});assert.deepEqual(n.rebuild(s),s.narrativeState);
});
test('rewind does not register a later admission before its accepted entry',()=>{
 const s=fixture(),person={characterRef:'character:c',name:'丙',handle:'人物3',selfFacts:[],subjectiveBaseline:[]};accept(s,{round:1,changes:[change()]});accept(s,{round:2,admissions:[person]});s.participants.push(person);
 assert.deepEqual(n.rebuild(s),s.narrativeState);n.rewind(s,2);assert(!s.narrativeState.actors['character:c']);assert(!s.participants.some(p=>p.characterRef==='character:c'));assert.equal(s.narrativeState.revision,1);
});
test('rewind keeps historical actor state from a seed without keeping a later current-scene admission',()=>{
 const prior=fixture(),person={characterRef:'character:c',name:'丙',handle:'人物3',selfFacts:[],subjectiveBaseline:[]};accept(prior,{round:1,admissions:[person]});const s=fixture();s.id='second-scene';s.narrativeSeed=structuredClone(prior.narrativeState);s.narrativeState=n.create(s,s.narrativeSeed);n.register(s.narrativeState,s.participants);
 accept(s,{round:1,admissions:[person]});s.participants.push(person);n.rewind(s,1);assert.deepEqual(s.narrativeState.actors['character:c'],prior.narrativeState.actors['character:c']);assert(!s.participants.some(p=>p.characterRef==='character:c'));assert.equal(s.narrativeState.journal.length,prior.narrativeState.journal.length);
});
test('a lie is a statement; only delivered hearing is visible, and belief is not inferred automatically',()=>{
 const s=fixture(),proposal={proposalId:'proposal-b',steps:[{id:'speak-b',kind:'speak',text:'账本在井里，钥匙在柜里。'}]};
 const batch=p.materialize(s,{number:1,proposals:{'character:b':proposal}},[{stepId:'speak-b',occurred:true,description:'',basis:'乙故意谎称；甲只听到前句',perceptions:[{recipient:'character:a',channel:'hearing',description:'',speechExcerpt:'账本在井里'}]}]);
 accept(s,{round:1,batch,proposals:{'character:b':proposal},changes:[change()]});
 const view=n.actorView(s,'character:a');assert(view.perceptions[0].description.includes('井里'));assert(!JSON.stringify(view).includes('钥匙在柜里'));assert(!JSON.stringify(view).includes('未公开秘密'));assert.deepEqual(view.currentMentalState.belief,{});assert.equal(s.narrativeState.world.fact['["ledger","位置"]'].value,'抽屉');
 assert(!JSON.stringify(n.readActor(s,'character:a',{binding:view.viewBinding,kind:'baseline',cursor:0})).includes('未公开秘密'));
});
test('world changes preserve old belief; correction and second-order knowledge require own evidence',()=>{
 const s=fixture();accept(s,{changes:[change({domain:'belief',subject:'character:a',key:'账本位置',value:'井里',sourceIds:['self-a']}),change()]});
 accept(s,{changes:[change({value:'书房',previousValue:'抽屉'})]});
 assert.equal(Object.values(n.actorView(s,'character:a').currentMentalState.belief)[0].value,'井里');
 assert.throws(()=>n.prepare(s,{key:'leak',changes:[change({domain:'second_order',subject:'character:a',sourceIds:['self-b']})]}),{code:'narrative_identity_denied'});
 accept(s,{changes:[change({domain:'second_order',subject:'character:a',key:'乙是否知情',value:'我猜乙尚不知情',sourceIds:['self-a']})]});
 assert(!JSON.stringify(n.actorView(s,'character:b')).includes('我猜乙'));
 assert.deepEqual(n.rebuild(s),s.narrativeState);
});
test('a candidate is immutable, version-bound, batch-atomic and replayable',()=>{
 const s=fixture(),candidate=n.prepare(s,{key:'pending',changes:[change()]});
 const modified=structuredClone(candidate);modified.changes[0].value='坏';assert.throws(()=>n.project(s,modified),{code:'narrative_delta_changed'});
 const before=structuredClone(s.narrativeState);assert.throws(()=>n.prepare(s,{key:'conflict',changes:[change(),change({value:'楼下'})]}));assert.deepEqual(s.narrativeState,before);
 accept(s,{round:1,changes:[change()]});assert.throws(()=>n.project(s,candidate),{code:'narrative_state_stale'});
 accept(s,{round:2,changes:[change({previousValue:'抽屉',value:'书房'})]});n.rewind(s,2);assert.equal(s.narrativeState.revision,1);assert.equal(Object.values(s.narrativeState.world.fact)[0].value,'抽屉');
});
test('private paging cannot back-read another actor, expand a quote, or survive a different state binding',()=>{
 const s=fixture();for(let i=0;i<25;i++)accept(s,{batch:{events:[{id:'e'+i,origin:'environment',description:'公开内容和秘密'}],perceptions:[{id:'p'+i,eventId:'e'+i,recipient:'character:a',description:'公开内容',channel:'sight',kind:'observation'}]}});
 const v=n.actorView(s,'character:a');assert.equal(v.perceptions.length,20);const page=n.readActor(s,'character:a',{binding:v.viewBinding,kind:'perceptions',cursor:0});assert.equal(page.nextCursor,20);assert(!JSON.stringify(page).includes('秘密'));
 assert.throws(()=>n.readActor(s,'character:b',{binding:v.viewBinding,kind:'perceptions',cursor:0}),{code:'narrative_identity_denied'});
 accept(s,{});assert.throws(()=>n.readActor(s,'character:a',{binding:v.viewBinding,kind:'perceptions',cursor:0}),{code:'narrative_identity_denied'});
});
test('physical state, object ownership and source-grounded prose use the same conflict checks',()=>{
 const s=fixture();accept(s,{changes:['location','item','body','clock'].map(domain=>change({domain,subject:domain==='clock'?'scene':'character:a',value:'已建立'}))});
 assert.throws(()=>n.prepare(s,{key:'stale-body',changes:[change({domain:'body',subject:'character:a',value:'正常'})]}),{code:'narrative_state_stale'});
 assert.throws(()=>n.prepare(s,{key:'prose-lie',changes:[change()],passage:{id:'part',content:'只有环境。'}}),/正文原句/);
 assert.doesNotThrow(()=>n.prepare(s,{key:'prose',changes:[change({quote:'账本在抽屉'})],passage:{id:'part',content:'账本在抽屉。'}}));
});
test('a feedback boundary cannot silently execute subsequent steps; self choice cannot establish a belief',()=>{
 const s=fixture(),packet=n.actorView(s,'character:a'),base={kind:'act',steps:[{kind:'speak',target:'',delivery:'',text:'请回答。',awaitFeedback:true}],mentalChanges:[],emotion:'',privateIntent:'',blocker:'',readRequest:{binding:packet.viewBinding,kind:'perceptions',cursor:0}};
 assert.doesNotThrow(()=>p.bindResponse(base,s,'character:a',packet));assert.throws(()=>p.bindResponse({...base,steps:[...base.steps,...base.steps]},s,'character:a',packet),{code:'roleplay_response_invalid'});
 assert.throws(()=>p.bindResponse({...base,mentalChanges:[{domain:'belief',key:'真相',value:'已知',previousValue:'',sourceIds:['self_choice']}]},s,'character:a',packet),{code:'roleplay_response_invalid'});
});
test('sliding repetition triggers rescheduling and then stops, while meaningful emotional holds survive',()=>{
 const pacing=require('../src/main/codex-runtime/roleplayPacing');const rounds=Array.from({length:6},(_,i)=>({number:i+1,resolved:true,pacingAssessment:{status:i%2?'advanced':'held',material:false}}));assert.equal(pacing.assess(rounds,false,2).forcePrepare,true);rounds[5].repetitionRescheduled=true;rounds.push(...[7,8].map(number=>({number,resolved:true,pacingAssessment:{status:'held',material:false}})));assert.equal(pacing.assess(rounds,false,2).pause,false);rounds.at(-1).pacingAssessment.status='stalled';rounds.at(-2).pacingAssessment.status='stalled';assert.equal(pacing.assess(rounds,false,2).pause,true);
 assert.equal(pacing.assess(rounds.map(r=>({...r,pacingAssessment:{status:'held',material:true}})),false,2).pause,false);
 assert.equal(pacing.assess(rounds,true,2).pause,false);
});
test('quota handoff forks only the exact authorized route and drops unpublished proposals and approvals',()=>{
 const h=require('../src/main/codex-runtime/narrativeHandoff'),s=fixture();accept(s,{round:1,changes:[change()]});
 Object.assign(s,{ownerRunId:'old',generation:2,revision:8,round:1,errorCode:'insufficient_quota',error:'quota exhausted',routeIdentity:{modelId:'k3.1-pro',effort:'max'},calls:[],outputs:{actor:'not accepted'},candidate:{contents:{secret:'not approved'}},rounds:[{number:1,resolved:true},{number:2,proposals:{bad:'not accepted'}}]});
 const target={modelId:'gpt-6.1-sol',effort:'medium'};assert(!h.allowed(s,target));assert(!h.allowed({...s,errorCode:'turn_timeout',error:'timeout'},target,{authorized:true}));assert(!h.allowed(s,{...target,effort:'max'},{authorized:true}));
 const next=h.fork(s,{ownerRunId:'new',userMessageId:'new-user',target,authorized:true});assert.notEqual(next.id,s.id);assert.deepEqual(next.narrativeState.world,s.narrativeState.world);assert.equal(next.rounds.length,1);assert.deepEqual(next.outputs,{});assert.equal(next.candidate,null);assert.equal(s.rounds.length,2);assert(s.candidate);assert(!h.allowed(next,target,{authorized:true}));
});
test('explicit current author background is usable evidence while a future plot cannot become a world fact',()=>{
 const s=fixture();s.plotRequirements={id:'plot:contract',requirements:[{id:'requirement:room',authority:'author',kind:'background',temporal:'current',quote:'甲乙在屋内'},{id:'requirement:find',authority:'author',kind:'behavior',temporal:'future',quote:'甲将找到账本'}]};
 assert.doesNotThrow(()=>n.prepare(s,{key:'current-author-location',changes:[change({domain:'location',subject:'character:a',key:'currentLocation',value:'屋内',sourceIds:['plot:contract'],quote:'甲乙在屋内'})]}));
 for(const id of ['plot:contract','requirement:find'])assert.throws(()=>n.prepare(s,{key:'future',changes:[change({sourceIds:[id],quote:'甲将找到账本'})]}),{code:'narrative_delta_invalid'});
});
test('private emotions and intentions survive later response truncation without becoming world facts',()=>{
 const s=fixture();for(let i=0;i<7;i++){
  const proposal={proposalId:'own-'+i,steps:[],emotion:'仍然担心'+i,privateIntent:'先核实再决定'};
  accept(s,{proposals:{'character:a':proposal},changes:n.mentalChanges('character:a',proposal,s.narrativeState)});
 }
 const view=n.actorView(s,'character:a');assert.equal(view.ownResponsesAndResults.length,4);assert(Object.values(view.currentMentalState.emotion).some(c=>c.value==='仍然担心6'));assert.deepEqual(s.narrativeState.world.fact,{});assert.deepEqual(n.rebuild(s),s.narrativeState);
});
test('unknown validator or visibility-policy versions cannot silently execute a checkpoint',()=>{
 const s=fixture();for(const patch of [{version:9},{policyVersion:9},{implementationHash:'different'}])assert.throws(()=>n.create(s,{...s.narrativeState,...patch}),{code:'narrative_version_unavailable'});
});
test('pending candidate retains reviewed IDs only for the same producer input and authority',()=>{
 const s=fixture(),runtime=require('../src/main/codex-runtime/narrativeRuntime'),make=description=>({round:1,batch:{events:[{id:Math.random().toString(),description,origin:'environment',occurred:true}],perceptions:[]}});
 const first=runtime.retain(s,'prepare:1',make('门打开'));assert.equal(runtime.retain(s,'prepare:1',make('门打开')).id,first.id);
 const changed=runtime.retain(s,'prepare:1',make('门关闭'));assert.notEqual(changed.id,first.id);s.feedback=['新的作者要求'];assert.notEqual(runtime.retain(s,'prepare:1',make('门关闭')).id,changed.id);
});
test('a changed author contract invalidates pending responses without undoing accepted external facts',()=>{
 const s=fixture();s.round=0;accept(s,{key:'prepare:1',round:1,batch:{events:[{id:'door-opens',origin:'environment',description:'门已打开',occurred:true}],perceptions:[]}});s.rounds=[{number:1,prepared:true,proposals:{'character:a':{proposalId:'old-choice'}}}];s.outputs={'actor:1:character:a':{privateIntent:'旧要求'},setup:{scene:'开场'}};
 const before=structuredClone(s.narrativeState);n.invalidateUnpublished(s,'new_contract');assert.deepEqual(s.narrativeState,before);assert.equal(s.events[0].id,'door-opens');assert.equal(s.rounds.length,0);assert(!s.outputs['actor:1:character:a']);assert(s.outputs.setup);assert(s.invalidations[0].unpublishedRounds[0].proposals['character:a']);
});
test('first structured belief may revise an exact personal baseline excerpt; established structured values stay strict',()=>{
 const s=fixture();s.participants[0].subjectiveBaseline=[{id:'old-unknown',text:'我在门口，尚不知道钥匙在哪里。'}];n.register(s.narrativeState,s.participants);
 const cognition=change({domain:'belief',subject:'character:a',key:'key-location',value:'听说在他的袖里，但尚未亲眼看见。',previousValue:'尚不知道钥匙在哪里。',sourceIds:['old-unknown']});
 accept(s,{changes:[cognition]});assert.equal(Object.values(s.narrativeState.actors['character:a'].mind.belief)[0].value,cognition.value);
 assert.throws(()=>n.prepare(s,{key:'stale',changes:[{...cognition,value:'在柜里'}]}),{code:'narrative_state_stale'});
 assert.throws(()=>n.prepare(s,{key:'foreign-baseline',changes:[{...cognition,key:'another',sourceIds:['self-b']}]}),{code:'narrative_identity_denied'});
});
test('a full-book source snapshot is indexed rather than replayed into setup and author packets, with permission-bound source paging',()=>{
 const s=fixture(),runtime=require('../src/main/codex-runtime/narrativeRuntime'),creation=require('../src/main/codex-runtime/roleplayCreation');
 const sharedSources=Array.from({length:80},(_,i)=>({resourceRef:'chapter:'+String(i+1).padStart(3,'0')+'.md',hash:'h'+i,exists:true,content:'第'+(i+1)+'回原文。'+'旧资料'.repeat(3000)}));
 s.context={sharedSources,actors:s.participants.map(p=>({characterRef:p.characterRef,card:{resourceRef:p.characterRef,content:JSON.stringify({name:p.name})}})),recentChapterRefs:sharedSources.slice(-2).map(x=>x.resourceRef)};s.outputs={};s.feedback=[];s.plotPlan=[];s.plotProgress=[];s.authorInputVersion=3;s.scene='当下';s.taskConstraints.narrativePerspective={mode:'omniscient'};
 assert.equal(runtime.compactContext(s.context).sharedSources.length,2);assert.equal(runtime.sourceDirectory(s.context).length,82);
 const snap=creation.snapshot(s,s.participants),packet=creation.packet(snap);assert.equal(packet.referenceContext.sharedSources.length,2);assert(JSON.stringify(packet).length<JSON.stringify(s.context).length/4);
 const request={binding:snap.binding,eventIds:[],round:0,kind:'sources',characterRef:'',cursor:0,sourceRefs:[sharedSources[0].resourceRef]};assert.equal(creation.readRecorder(s,snap,request).sources[0].content,sharedSources[0].content.slice(0,8000));
 s.taskConstraints.narrativePerspective={mode:'limited',focusCharacterRef:'character:a'};const limited=creation.snapshot(s,s.participants);assert.equal(creation.packet(limited).sourceDirectory.length,0);assert.throws(()=>creation.readRecorder(s,limited,{...request,binding:limited.binding}),{code:'roleplay_read_denied'});
});
test('a legally known handle survives scene activation changes without exposing unknown people',()=>{
 const s=fixture();accept(s,{batch:{events:[{id:'met',origin:'environment',occurred:true,description:'见到故人'}],perceptions:[{id:'known-person',eventId:'met',recipient:'character:a',subjectHandle:'人物12',channel:'sight',kind:'observation',description:'看见故人'}]}});
 const packet=n.actorView(s,'character:a'),schema=p.actorSchemaFor(packet);assert(schema.properties.steps.items.properties.target.enum.includes('人物12'));assert(!schema.properties.steps.items.properties.target.enum.includes('人物99'));
 const proposal={kind:'act',readRequest:{binding:packet.viewBinding,kind:'perceptions',cursor:0},mentalChanges:[],steps:[{kind:'act',target:'人物12',delivery:'',text:'想去找先前见过的那个人',awaitFeedback:true}],emotion:'',privateIntent:'',blocker:''};assert.doesNotThrow(()=>p.bindResponse(proposal,s,'character:a',packet));
});

test('direct actor scheduling cannot skip applicable author instructions, and completed or unconstrained choices retain the fast path',()=>{
 const {requiresPreparation}=require('../src/main/codex-runtime/narrativeRuntime');
 const s={protocolVersion:7,plotRequirements:{requirements:[{id:'lie',authority:'author',kind:'behavior',strength:'must',temporal:'future',subjectRefs:['character:b']}]},plotPlan:[{id:'answer',requirementIds:['lie']}],plotProgress:[{nodeId:'answer',status:'pending'}]};
 assert.equal(requiresPreparation(s,['character:b']),true);assert.equal(requiresPreparation(s,['character:a']),false);
 s.plotProgress[0].status='completed';assert.equal(requiresPreparation(s,['character:b']),false);
 s.plotProgress[0].status='pending';s.plotRequirements.requirements[0].authority='character_wish';assert.equal(requiresPreparation(s,['character:b']),false);
});
test('frozen source snapshots are not read receipts; only delivered bytes and real execution identity establish coverage',()=>{
 const receipts=require('../src/main/codex-runtime/narrativeDeliveries'),reads=require('../src/main/codex-runtime/readEvidence');
 const s={protocolVersion:7,id:'branch',calls:[],sources:[{resourceRef:'chapter:unread.md',hash:'unread-version'}]},run={items:[]};
 const source={resourceRef:'chapter:read.md',hash:'read-version',kind:'chapter',mode:'content',offset:0,content:'甲乙'};
 receipts.record(s,run,[source],{});assert.equal(run.items.length,0);
 const execution={runId:'actual-call',threadId:'t',turnId:'u',modelId:'k3.1-pro',reasoningEffort:'low'};
 receipts.record(s,run,[source],execution);assert.deepEqual([...require('../src/main/codex-runtime/reviewLedger').observedReadRefs(run.items)],['chapter:read.md']);
 const resource={resourceRef:'chapter:read.md',sourceHash:'read-version',content:'甲乙丙丁'};assert(!reads.completeReadRefs(run.items,[resource]).has(resource.resourceRef));
 receipts.record(s,run,[{...source,offset:Buffer.byteLength('甲乙','utf8'),content:'丙丁'}],execution);assert(reads.completeReadRefs(run.items,[resource]).has(resource.resourceRef));
 receipts.publish(s,run);assert.equal(run.items.length,2);assert(!run.items.some(i=>i.result.structuredContent.resourceRef==='chapter:unread.md'));
});
test('personal mental view exposes logical keys and values rather than JSON storage addresses or provenance IDs',()=>{
 const s=fixture();const proposal={proposalId:'own-choice',steps:[],emotion:'担心',privateIntent:'核实'};accept(s,{proposals:{'character:a':proposal},changes:n.mentalChanges('character:a',proposal,s.narrativeState)});
 const view=n.actorView(s,'character:a');assert.deepEqual(view.currentMentalState.intention,{current:{key:'current',value:'核实'}});assert.deepEqual(view.currentMentalState.emotion,{current:{key:'current',value:'担心'}});assert(!JSON.stringify(view.currentMentalState).includes('character:a'));
});
test('a first structured belief binds its exact personal baseline as prior evidence when the actor cites the new hearing',()=>{
 const s=fixture();s.participants[0].subjectiveBaseline=[{id:'old-unknown',text:'我不知道钥匙在哪里。',sourceRef:'character:a',quote:'我不知道钥匙在哪里。'}];n.register(s.narrativeState,s.participants);
 accept(s,{batch:{events:[{id:'say-key',description:'乙说钥匙在袖里。',occurred:true}],perceptions:[{id:'hear-key',eventId:'say-key',recipient:'character:a',channel:'hearing',description:'乙说钥匙在袖里。'}]}});
 const proposal={proposalId:'new-belief',steps:[],mentalChanges:[{domain:'belief',key:'key_report',value:'乙说钥匙在袖里，尚未核实。',previousValue:'我不知道钥匙在哪里。',sourceIds:['hear-key']}]};
 const changes=n.mentalChanges('character:a',proposal,s.narrativeState);assert.deepEqual(changes[0].sourceIds,['hear-key','old-unknown']);accept(s,{proposals:{'character:a':proposal},changes});assert.equal(n.actorView(s,'character:a').currentMentalState.belief.key_report.value,'乙说钥匙在袖里，尚未核实。');
 assert.throws(()=>n.prepare(s,{key:'stale',changes:[{...changes[0],previousValue:'我不知道钥匙在哪里。'}]}),{code:'narrative_state_stale'});
});

test('cross-scene known actors keep canonical personal baselines without revalidating invented draft citations',()=>{
 const s=fixture(),p={characterRef:'character:a',name:'甲',handle:'人物1',selfFacts:[{id:'old-self',text:'我是甲。',sourceRef:'character:a',quote:'甲'}],subjectiveBaseline:[{id:'old-belief',text:'旧信念',sourceRef:'chapter:source',quote:'旧'}]};
 delete s.narrativeState.actors['character:a'];n.register(s.narrativeState,[p]);s.narrativeSeed=structuredClone(s.narrativeState);s.context={actors:[],sharedSources:[]};
 const value=require('../src/main/codex-runtime/roleplayProtocol').bindParticipant(s,{characterRef:'character:a',selfFacts:[],subjectiveBaseline:[{text:'错误重建',sourceRef:'chapter:unsaved.md',quote:'尚未保存的对话'}]});
 assert.deepEqual(value.selfFacts,p.selfFacts);assert.deepEqual(value.subjectiveBaseline,p.subjectiveBaseline);assert.equal(value.handle,'人物1');assert(!JSON.stringify(value).includes('错误重建'));
 const next=n.register(n.create(s,s.narrativeSeed),[value]);assert.deepEqual(next.actors['character:a'].baseline,s.narrativeSeed.actors['character:a'].baseline);
});


test('director navigation never advertises missing future prose or missing memories as readable sources',()=>{
 const s=fixture();s.sources.push({resourceRef:'chapter:chapter-081.md',hash:null},{resourceRef:'character-memory:a',hash:null});
 const directory=n.directorView(s).sources;assert.deepEqual(directory,[{resourceRef:'chapter:source'}]);
 assert(s.sources.some(x=>x.resourceRef==='chapter:chapter-081.md'),'save watchers remain intact');
});

test('a persisted semantic-version checkpoint resumes with accepted evidence intact',()=>{
 const s=fixture();
 accept(s,{batch:{events:[{id:'accepted',description:'甲在门前停下。',occurred:true}],perceptions:[]}});
 const restored=JSON.parse(JSON.stringify(s.narrativeState));
 const next=n.create({...s,id:'continuation'},restored);
 assert.equal(next.branchId,'continuation');
 assert.equal(next.revision,restored.revision);
 assert.deepEqual(next.journal,restored.journal);
 assert.equal(restored.branchId,s.id);
});

test('an unknown historical execution fingerprint remains readable but cannot seed current inference',()=>{
 const checkpoint=structuredClone(fixture().narrativeState);
 checkpoint.implementationHash='c373bb8214615ab29acba9db4b4c09c28b2838a7d1d03425d998a58b3261a641';
 const bytes=JSON.stringify(checkpoint);
 assert.equal(n.compatible(checkpoint),false);
 assert.throws(()=>n.create({id:'new'},checkpoint),{code:'narrative_version_unavailable'});
 assert.equal(JSON.stringify(checkpoint),bytes);
});
