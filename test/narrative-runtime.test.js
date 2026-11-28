'use strict';
const { prepareAutomatic } = require('../src/main/codex-runtime/roleplaySession');
const { currentSources, sourceDependencies } = require('../src/main/codex-runtime/roleplaySources');
const { summary } = require('../src/main/codex-runtime/roleplayProgress');
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const rp=require('../src/main/codex-runtime/roleplaySession'),n=require('../src/main/codex-runtime/narrativeState');
const interruptedRound=8;
const replayDirection='本场甲此刻想先收好账册。第２场甲很谨慎。乙没有作声。第一场甲希望先去院子。';
const replayIntentionQuote='本场甲此刻想先收好账册。';
const withdrawnQuote='甲最后烧掉旧账页。';
const retargetFirst='第8轮重演，甲此刻想烧掉旧账页。';
const retargetSecond='继续这一轮，改为甲此刻想封存账页。';
const otherSceneQuote='第一场甲希望先去院子。';
const replacementDirection='撤销上一条重演要求。甲现在只想确认是否有人在门外。';
async function scenario({rejectOpening=false,admit=false,failSave=false,limited=false,automatic=false,twoScenes=false,large=false,failPersonal=false,badAdmissionQuote=false,badMentalEvidence=false,rejectStandard=0,badStandardEvidence=false,boundaryNarration={beforeFirst:false,afterLast:false},referencePipeline=false,inferTarget=false,savePolicy='project',badMissingRead=false,directoryCast=false,repairOpeningCount=false,conflictingOpeningCount=false,rejectUncorrectedOpening=false,roundBudget=false,zeroMemoryParticipants=false,automaticSubset=false,captureOpening=false,continuityPauses=false,lateReplaySource=false,scopedReplay=false,deliveryEvidence=false,globalRetarget=false,automaticMemory=false}={}){
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),'mana-narrative-runtime-'));process.env.MANA_USER_DATA_ROOT=path.join(temp,'data');
 const data=require('../src/main/store/novelData'),entry=await require('../src/main/store/novels').createNovel({title:'认知闭环',dir:path.join(temp,'novel')});
 for(const id of ['a','b'])await data.writeCharacter(entry.dir,{id,name:id==='a'?'甲':'乙',personality:id==='a'?'甲只知道旧账本位置。':'乙知道账本已经转移。'});
 const memoryRequired=Boolean(globalRetarget||automaticMemory);
 if(memoryRequired)for(const id of ['a','b'])await data.writeCharacterMemory(entry.dir,{schemaVersion:1,characterId:id,lastUpdatedChapterRef:'',factsKnown:[],emotionalMemory:[],relationshipDeltas:[],unresolvedIntentions:[],privateMisbeliefs:[]});
 await data.writeChapterWithMeta(entry.dir,'chapter-001.md','甲乙在门旁。奶娘丙住在院里，知道来客口信。',{}, {baseContent:''});
 if(captureOpening||lateReplaySource||globalRetarget==='accepted-fact'){
  await data.writeChapterWithMeta(entry.dir,'chapter-000.md','较早开场依据。',{}, {baseContent:''});
  await data.writeChapterWithMeta(entry.dir,'chapter-000a.md','门旁先前没有人。',{}, {baseContent:''});
 }
 const run={runId:'run',conversationId:'conversation',entry,novelId:entry.id,status:'running',agencyVersion:roundBudget||continuityPauses&&!automatic?2:1,executionMode:automatic?'auto_roleplay':'roleplay',requestText:automatic?'甲乙交谈。甲独自回家。甲乙再谈。':directoryCast?'让门旁的两人交谈。':'甲乙交谈。'+(globalRetarget==='withdrawn-node'?withdrawnQuote:''),items:[],explicitTaskConstraints:{memoryUpdateRequired:memoryRequired},taskConstraints:require('../src/main/codex-runtime/taskLedger').normalizeTaskConstraints({operation:'roleplay',savePolicy,targetResourceRefs:inferTarget?[]:['chapter:chapter-001.md'],memoryUpdateRequired:memoryRequired,narrativePerspective:limited?{mode:'limited',focusCharacterRef:'character:a'}:{mode:'omniscient',focusCharacterRef:null}})};
 if(repairOpeningCount||rejectUncorrectedOpening)run.taskConstraints.memoryParticipantCount=2;
 if(zeroMemoryParticipants)Object.assign(run.taskConstraints,{memoryParticipantCount:0,participantCharacterRefs:['character:a','character:b'],participantScopeFixed:true});
 if(automaticSubset){
  await data.writeCharacter(entry.dir,{id:'c',name:'丙',personality:'安静'});
  Object.assign(run.taskConstraints,{memoryParticipantCount:3,participantCharacterRefs:['character:a','character:b','character:c'],participantScopeFixed:true});
 }

 if(conflictingOpeningCount)Object.assign(run.taskConstraints,{memoryParticipantCount:3,participantCharacterRefs:['character:a','character:b'],participantScopeFixed:true});
 if(large){run.taskConstraints.participantCharacterRefs=['character:a','character:b'];run.taskConstraints.participantScopeFixed=true;await data.writeCharacter(entry.dir,{id:'b',name:'乙',personality:'OTHER_PRIVATE_CARD'+('只对乙可见。'.repeat(9000))});}
 const s=await rp.createSession(run),calls=[];let actors=0,standardReviews=0,resolutions=0;const preflightIds=[];let openingCheckpoint;
 const service={activeRuns:new Map([[run.runId,run]]),runRecords:new Map(),_emitEvent(){},async _checkpointRun(){
  const opening=s.pendingNarrative?.opening;
  const captureExhausted=captureOpening==='exhausted-review';
  if(captureOpening&&!openingCheckpoint&&s.phase==='setup'&&opening&&(!captureExhausted||
   s.openingRepairAttempt===2&&s.narrativeReviews?.['state-review:'+opening.hash]?.decision==='revise')){
   openingCheckpoint=await require('../src/main/store/roleplaySessions').get(s.id);
  }
 },async runOneShot(o){
  calls.push(o);await o.onStarted?.({threadId:'t'+calls.length,runId:'call'+calls.length,modelId:'fixture'});
  const props=o.outputSchema.properties;const modelReview=require('./fixtures/fake-responses-server').candidateReviewFixture({text:{format:{schema:o.outputSchema}},input:o.text});if(modelReview)return modelReview;
  if(automaticMemory&&o.purpose==='roleplay_memory_guidance')return {text:JSON.stringify(Object.fromEntries(Object.keys(props).map(ref=>[ref,[]])))};
  if(automaticMemory&&o.purpose==='roleplay_memory')return {text:JSON.stringify({entries:[]})};
  if(o.purpose==='automatic_chapter_writer'){const marker=o.text.lastIndexOf('\n{');const packet=JSON.parse(o.text.slice(marker+1));assert.equal(packet.passageSequence.filter(p=>p.kind==='theatre').length,2);assert(packet.passageSequence.filter(p=>p.kind==='theatre').every(p=>p.eventIds.every(id=>packet.theatreRecords.chronology.includes(id))));}
  if(['automatic_chapter_writer','writing_revision'].includes(o.purpose))return {text:JSON.stringify({participantCharacterRefs:[],narrativePerspective:null,changes:[{resourceRef:'chapter:chapter-001.md',content:'甲在门旁听完乙的话，随后走进院里。他记得前面的交谈，又问起了来客的口信。'}]})};
  const input=o.purpose==='automatic_interaction_plan'?null:JSON.parse(o.text);
  if(scopedReplay&&o.purpose==='roleplay_requirements'&&input.sources.at(-1)===replacementDirection){
   assert(input.instruction.includes('移除被撤销或替换的条目'));
   const base=require('./fixtures/roleplay-v5').identityResponse(input,props);
   base.requirements.push({key:'replacement-intention',kind:'psychology',quote:'甲现在只想确认是否有人在门外。',sourceIndex:input.sources.length-1,occurrence:0,subjectRefs:['character:a'],objectRefs:[],meaning:'甲现在只想确认门外是否有人',condition:'',timeScope:'',sceneScope:'本场',temporal:'current',authority:'author',strength:'must',dependencies:[],conflicts:[]});
   return {text:JSON.stringify(base)};
  }
  if(globalRetarget&&o.purpose==='roleplay_requirements'){
   const base=require('./fixtures/roleplay-v5').identityResponse(input,props);
   const directions=[[retargetFirst,'烧掉旧账页'],[retargetSecond,'封存账页']];
   if(globalRetarget==='withdrawn-node'){
    base.requirements[0].quote='甲乙交谈。';
    if(input.sources.includes(retargetSecond))directions.shift();
    else base.requirements.push({...base.requirements[0],key:'burn-at-end',quote:withdrawnQuote,meaning:'甲最终烧掉旧账页'});
   }
   for(const [quote,text] of directions){
    const sourceIndex=input.sources.indexOf(quote);
    if(sourceIndex>=0)base.requirements.push({key:text,kind:'psychology',quote,sourceIndex,occurrence:0,subjectRefs:['character:a'],objectRefs:[],meaning:text,condition:'',timeScope:'',sceneScope:'',temporal:'current',authority:'author',strength:'must',dependencies:[],conflicts:[]});
   }
   return {text:JSON.stringify(base)};
  }
  if(globalRetarget&&o.purpose==='roleplay_author'){
   const draft=require('./fixtures/roleplay-v5').identityResponse(input,props);
   assert(!JSON.stringify(input.recorder).includes('我先烧掉旧账页。'),'superseded action must not be present in the recorder');
   assert(o.text.includes('封存账页'));
   draft.content='甲决定封存账页。';
   return {text:JSON.stringify(draft)};
  }
  if(globalRetarget&&o.purpose==='roleplay_memory'){
   assert(!o.text.includes('烧掉旧账页'),'superseded action must not be present in the memory packet');
   const p=input.perceptions.find(item=>item.description.includes('封存账页'));
   return {text:JSON.stringify({entries:p?[{category:'factsKnown',summary:'我说过要封存账页。',basis:'experienced',sourcePerceptionIds:[p.id],sourceProposalIds:[],supersedes:[]}]:[]})};
  }
  if(scopedReplay&&o.purpose==='roleplay_requirements'&&input.sources.includes(replayDirection)){
   const sourceIndex=input.sources.indexOf(replayDirection);
   const base=require('./fixtures/roleplay-v5').identityResponse(input,props);
   const intention={key:'replayed-intention',kind:'psychology',quote:replayIntentionQuote,sourceIndex,occurrence:0,subjectRefs:['character:a'],objectRefs:[],meaning:'甲当前想先收好账册',condition:'',timeScope:'',sceneScope:'本场',temporal:'current',authority:'author',strength:'must',dependencies:[],conflicts:[]};
   base.requirements.push(intention,
    {...intention,key:'explicit-target',quote:'第２场甲很谨慎。',meaning:'甲很谨慎',sceneScope:'第２场'},
    {...intention,key:'unspecified-target',quote:'乙没有作声。',kind:'behavior',subjectRefs:['character:b'],meaning:'乙没有作声',sceneScope:''},
    {...intention,key:'other-scene-intention',quote:otherSceneQuote,meaning:'甲希望先去院子',sceneScope:'第一场'});
   return {text:JSON.stringify(base)};
  }
  if(o.purpose==='automatic_interaction_plan')return {text:JSON.stringify({boundaryNarration:referencePipeline?{beforeFirst:true,afterLast:true}:boundaryNarration,interactions:['甲乙交谈。','甲乙再谈。'].map((quote,index)=>({id:'scene'+index,participantRefs:['character:a','character:b'],requestQuote:quote,scopeStartQuote:quote,scopeEndQuote:quote,constraintQuotes:[],interactionReason:'两人交换消息',entryState:index?'在院里':'在门旁',exitCondition:'本场交谈结束'}))})};
  if(o.purpose==='automatic_standard_part'){
   const middle=input.activeScope.beforeSceneId==='scene1',text=middle?'甲走到院里。':'';if(input.revisionRequest){assert.equal(input.revisionRequest.previousValue.appendText,text);if(limited)assert(!JSON.stringify(input).includes('PRIVATE_REVIEW_SECRET'));}
   const value={scope:input.activeScope,appendText:text,readRequest:{resourceRefs:[],cursor:0},stateChanges:middle?[{domain:'location',subject:'character:a',key:'所在',value:'院里',previousValue:'',sourceIds:[],eventIndexes:[0],quote:text}]:[],events:middle?[{description:text,basis:'标准片段实际叙述',sourceEventIds:[],quote:text,perceptions:rejectStandard&&!input.revisionRequest?[]:[{recipient:'character:a',channel:'sight',description:'我走到院里。',speechExcerpt:''}]}]:[]};
   if(middle&&badStandardEvidence){const bad=structuredClone(value);bad.stateChanges[0].sourceIds=['invented-passage-id'];const feedback=await o.identityDialogue({text:JSON.stringify(bad)});assert(feedback.includes('eventIndexes'));assert(!s.events.some(event=>event.description===text));assert.equal(await o.identityDialogue({text:JSON.stringify(value)}),null);preflightIds.push(s.pendingNarrative['standard:1'].id);}
   return {text:JSON.stringify(value)};
  }
  if(input.candidate){for(const perception of input.candidate.batch.perceptions){assert(input.proposedActorViews.find(p=>p.characterRef===perception.recipient).perceptions.some(p=>p.id===perception.id));assert(!input.currentActorViews.find(p=>p.characterRef===perception.recipient)?.perceptions.some(p=>p.id===perception.id));}if(large&&input.stage==='opening')assert(!input.sourceDocuments.some(source=>source.resourceRef==='character:b'));assert.equal(s.events.some(e=>input.candidate.batch.events.some(x=>x.id===e.id)),false,'reviewed candidate is not yet visible');if(input.stage==='standard:1'&&standardReviews++<rejectStandard)return {text:JSON.stringify({decision:'revise',feedback:'PRIVATE_REVIEW_SECRET 不可把隐藏事实给有限视角writer',issues:[{targetId:input.candidate.batch.events[0].id,owner:'director',sourceIds:['private:hidden'],revisionGoal:'PRIVATE_REVIEW_SECRET 补齐正文实际行走者的本人经历。'}]})};if(rejectOpening&&input.stage==='opening')return {text:JSON.stringify({decision:'revise',feedback:'开场不能投递秘密',issues:[{targetId:input.candidate.id,owner:'director',sourceIds:[],revisionGoal:'移除秘密'}]})};return {text:JSON.stringify({decision:'ready',feedback:'',issues:[]}),...(deliveryEvidence?{runId:'call'+calls.length}:{})};}
  if(o.purpose==='roleplay_actor'){
   if(scopedReplay&&input.currentDirection?.intention==='确认门外是否有人'){
    const value={kind:'act',readRequest:{binding:input.viewBinding,kind:'perceptions',cursor:0},steps:[{kind:'speak',target:'',delivery:'低声',text:'门外有人吗？',awaitFeedback:true}],mentalChanges:[],emotion:'谨慎',privateIntent:'确认门外是否有人',blocker:''};
    require('./fixtures/roleplay-v5').addDecision(value,input);
    return {text:JSON.stringify(value)};
   }
   actors++;assert(s.narrativeState.revision>=1);assert(!o.text.includes('sourceRef'));assert(!o.text.includes('stateCandidate'));
   const value={kind:'act',readRequest:{binding:input.viewBinding,kind:'perceptions',cursor:0},steps:[{kind:'speak',target:'',delivery:'低声',text:globalRetarget&&['烧掉旧账页','封存账页'].includes(input.currentDirection?.intention)?'我先'+input.currentDirection.intention+'。':input.currentDirection?.intention==='先收好账册'?'我先收好账册。':roundBudget||continuityPauses?'我核对了第'+(resolutions+1)+'份账页。':input.self.handle==='人物3'?'我听到来客的口信。':'先核实账本。',awaitFeedback:true}],mentalChanges:[],emotion:'谨慎',privateIntent:'先弄清事情',blocker:''};require('./fixtures/roleplay-v5').addDecision(value,input);if(badMentalEvidence&&actors===1){value.mentalChanges=[{domain:'intention',key:'current',value:'先弄清事情',previousValue:'',sourceIds:[]}];const repair=await o.identityDialogue({text:JSON.stringify(value)});assert(repair.includes('self_choice'));value.mentalChanges[0].sourceIds=['self_choice'];}return {text:JSON.stringify(value)};
  }
  if(o.purpose==='roleplay_director'&&input.stage==='prepare'){
   assert(!Object.hasOwn(input,'context'));assert(!Object.hasOwn(input,'rounds'));
   const closure=roundBudget&&automatic&&resolutions===14;
   const refs=input.cast.map(p=>p.characterRef);const value={activeCharacterRefs:admit?[...refs,'ephemeral:nurse']:refs,directions:[],events:[],stateChanges:[],readRequest:{resourceRefs:[],cursor:0},admissions:admit?[{characterRef:'ephemeral:nurse',name:'奶娘丙',sourceRef:'chapter:chapter-001.md',sourceQuote:'奶娘丙住在院里，知道来客口信。',selfFacts:[{text:'我是奶娘丙，住在院里，听到了来客口信。',sourceRef:'chapter:chapter-001.md',quote:'奶娘丙住在院里，知道来客口信。'}],subjectiveBaseline:[]}]:[],decision:'autonomous',causalAssessment:{whyNotYet:'尚未交谈',motivation:'核实',conditions:'同处',opportunity:'可听见',pacing:'回应',nextChange:'交换见闻'}};if(roundBudget||continuityPauses){value.activeCharacterRefs=closure?[]:['character:a'];if(closure)value.decision='conclude';}if(badMissingRead){const before=s.narrativeState.revision;const rejected=await o.identityDialogue({text:JSON.stringify({...value,readRequest:{resourceRefs:['chapter:chapter-999.md'],cursor:0}})});assert.equal(JSON.parse(rejected).readError.code,'roleplay_read_denied');assert.equal(s.narrativeState.revision,before);assert.equal(actors,0);assert.equal(await o.identityDialogue({text:JSON.stringify(value)}),null);}if(badAdmissionQuote&&admit){const wrong=structuredClone(value);wrong.admissions[0].sourceQuote=wrong.admissions[0].sourceQuote.replace('，',',');const repair=await o.identityDialogue({text:JSON.stringify(wrong)});assert(repair.includes('sourceContent'));assert(repair.includes('奶娘丙住在院里，知道来客口信。'));}if(scopedReplay&&resolutions===15){
    const contract=input.plotRequirements;
    const addition=contract.requirements.find(row=>row.quote===replayIntentionQuote);
    if(addition){
     assert(contract.scope.applicableRequirementIds.includes(addition.id),'targeted replay requirement is missing from the reopened scene scope');
     const applied=contract.requirements.filter(row=>contract.scope.applicableRequirementIds.includes(row.id));
     assert(applied.some(row=>row.key==='explicit-target'));
     assert(applied.some(row=>row.key==='unspecified-target'));
     assert(!applied.some(row=>row.quote===otherSceneQuote));
     value.directions.push({characterRef:'character:a',kind:'intention',text:'先收好账册',requirementIds:[addition.id],sourceIds:[]});
    }
   }
   if(globalRetarget){
    const text=input.feedback.includes(retargetSecond)?'封存账页':input.feedback.includes(retargetFirst)?'烧掉旧账页':null;
    const requirement=input.plotRequirements.requirements.find(row=>row.key===text);
    if(requirement)value.directions.push({characterRef:'character:a',kind:'intention',text,requirementIds:[requirement.id],sourceIds:[]});
    if(globalRetarget==='accepted-fact'&&text==='烧掉旧账页'){
     value.events.push({description:'门外下起了雨。',basis:'环境变化',sourceEventIds:[],perceptions:[],...(props.events.items.properties.performerRef?{performerRef:''}:{})});
     const page=await o.identityDialogue({text:JSON.stringify({...value,readRequest:{resourceRefs:['chapter:chapter-000a.md'],cursor:0}})});
     assert.equal(JSON.parse(page).readResult[0].resourceRef,'chapter:chapter-000a.md');
     return {text:JSON.stringify(value),runId:'call'+calls.length};
    }
   }
   if(scopedReplay&&input.plotRequirements?.sources.at(-1)?.text===replacementDirection){
    assert(!input.feedback.includes(replayDirection));
    const applicable=require('../src/main/codex-runtime/plotRequirements').applicable(input.plotRequirements);
    assert(!applicable.some(row=>row.quote===replayIntentionQuote));
    const replacement=applicable.find(row=>row.key==='replacement-intention');
    if(replacement)value.directions.push({characterRef:'character:a',kind:'intention',text:'确认门外是否有人',requirementIds:[replacement.id],sourceIds:[]});
   }
   if(lateReplaySource){
    const ref=s.round===0?'chapter:chapter-000a.md':'chapter:chapter-000.md';
    const page=await o.identityDialogue({text:JSON.stringify({...value,readRequest:{resourceRefs:[ref],cursor:0}})});
    assert.equal(JSON.parse(page).readResult[0].resourceRef,ref);
    return {text:JSON.stringify(value),runId:'call'+calls.length};
   }
   return {text:JSON.stringify(value)};
  }
  if(o.purpose==='roleplay_director'&&input.stage==='resolve'){
   const outcomes=Object.entries(input.actualProposals).flatMap(([ref,p])=>p.steps.map(step=>({stepId:step.id,occurred:true,description:'',basis:'本人真实发言',perceptions:[{recipient:ref,channel:'hearing',description:globalRetarget?step.text:roundBudget||continuityPauses?'我说完了，并未听见新回答。':'',speechExcerpt:step.text}]})));
   resolutions++;
   if(roundBudget)assert(outcomes.length,'pure closure must not trigger an empty actor resolution');
   let sceneEnded=continuityPauses?(automatic?(scopedReplay?resolutions===8||resolutions===16:resolutions===1||resolutions>=interruptedRound+2):resolutions>=interruptedRound+1):!roundBudget||resolutions===13;
   if(scopedReplay){
    const parent=[...service.activeRuns.values()].find(run=>o.parentRunId.startsWith(run.roleplay?.id+':theatre:'));
    const checkpoint=await require('../src/main/store/roleplaySessions').get(parent.roleplay.id);
    sceneEnded=checkpoint.theatres.find(item=>item.session.ownerRunId===o.parentRunId).session.round+1===interruptedRound;
   }
   const value={outcomes,events:[],stateChanges:[],readRequest:{resourceRefs:[],cursor:0},...(props.actorIssues?{actorIssues:[]}:{}),scene:'交谈结束',sceneEnded,chapterEnded:sceneEnded&&input.enactmentScope!=='scene'&&(!twoScenes||s.round>0),nextScene:twoScenes&&s.round===0?'第二场':'',blocker:'',plotProgress:input.plotPlan.map(p=>({nodeId:p.id,status:p.id==='withdrawn'?'pending':'completed',eventIds:[],eventIndexes:p.id==='withdrawn'?[]:[0]})),nextActiveCharacterRefs:!sceneEnded&&(roundBudget&&resolutions<13||continuityPauses)?['character:a']:[],continuation:'next_round',pacingAssessment:{status:'advanced',change:'实际交换见闻',reason:'新选择',material:true,eventIndexes:[0]}};
   if(globalRetarget==='accepted-fact'&&Object.values(input.actualProposals).some(proposal=>proposal.steps.some(step=>step.text==='我先烧掉旧账页。'))){
    const page=await o.identityDialogue({text:JSON.stringify({...value,readRequest:{resourceRefs:['chapter:chapter-000.md'],cursor:0}})});
    assert.equal(JSON.parse(page).readResult[0].resourceRef,'chapter:chapter-000.md');
    return {text:JSON.stringify(value),runId:'call'+calls.length};
   }
   return {text:JSON.stringify(value)};
  }
  if(o.purpose==='roleplay_setup_personal'){
   assert.equal(s.events.length,0);assert.equal(s.narrativeState.revision,0);assert.equal(input.context.actors.length,1);assert(!o.text.includes('OTHER_PRIVATE_CARD'));assert(!input.sourceDirectory.some(x=>x.resourceRef!==(input.personalCharacterRef)&&x.resourceRef.startsWith('character:')));
   if(failPersonal)throw Error('injected personal preparation timeout');
   const ref=input.personalCharacterRef,card=input.context.actors[0].card;
   if(directoryCast)return {text:JSON.stringify({characterRef:ref,selfFacts:[],subjectiveBaseline:[],readRequest:{resourceRefs:[],cursor:0}})};
   return {text:JSON.stringify({characterRef:ref,selfFacts:[{text:'我只知道旧账本位置。',quote:'甲只知道旧账本位置。',sourceRef:card.resourceRef}],subjectiveBaseline:[],readRequest:{resourceRefs:[],cursor:0}})};
  }
  if(o.purpose==='roleplay_setup'&&input.setupStage==='scene'){
   assert.deepEqual(input.context.actors,[]);assert(!o.text.includes('OTHER_PRIVATE_CARD'));const value={chapterResourceRef:'chapter:chapter-001.md',scene:'甲在门旁。',plotPlan:directoryCast?[{id:'talk',goal:'完成本场交谈',mandatory:true,origin:'user',sourceQuote:input.request,dependencies:[],completionCriteria:'两人实际交谈'}]:[],participants:(directoryCast?['character:a','character:b']:['character:a']).map(characterRef=>({characterRef,selfFacts:[],subjectiveBaseline:[]})),opening:[],stateChanges:[],readRequest:{resourceRefs:[],cursor:0}};
   if(captureOpening){
    const reply=await o.identityDialogue({text:JSON.stringify({...value,readRequest:{resourceRefs:['chapter:chapter-000.md'],cursor:0}})});
    assert.equal(JSON.parse(reply).readResult[0].content,'较早开场依据。');
   }
   if(rejectUncorrectedOpening)return {text:JSON.stringify({...value,participants:value.participants.slice(0,1)})};
   if(repairOpeningCount){
    const count=s.calls.length;
    const invalid={...value,participants:value.participants.slice(0,1)};
    const correction=await o.identityDialogue({text:JSON.stringify(invalid)});
    assert(correction?.includes('2'),JSON.stringify(correction));
    assert.equal(s.narrativeState.revision,0);
    assert.equal(s.calls.length,count,'the same director must correct the count before separate personal calls');
    assert.equal(await o.identityDialogue({text:JSON.stringify(value)}),null);
   }
   return {text:JSON.stringify(value)};
  }
  if(o.purpose==='roleplay_setup'&&globalRetarget==='withdrawn-node'){
   const value=require('./fixtures/roleplay-v5').identityResponse(input,props);
   value.plotPlan[0].sourceQuote='甲乙交谈。';
   value.plotPlan.push({...value.plotPlan[0],id:'withdrawn',sourceQuote:withdrawnQuote,goal:'烧掉旧账页',completionCriteria:'旧账页已烧掉',dependencies:[value.plotPlan[0].id]});
   return {text:JSON.stringify(value)};
  }
  if(o.purpose==='roleplay_setup'){if(automatic&&input.sceneScope?.sourceText==='甲乙再谈。')assert(JSON.stringify(input.entryNarrativeState.world.location).includes('院里'));const value=require('./fixtures/roleplay-v5').identityResponse(input,props);value.stateChanges=[];return {text:JSON.stringify(value)};}

  const review=require('./fixtures/fake-responses-server').candidateReviewFixture({text:{format:{schema:o.outputSchema}},input:o.text});if(review)return review;
  return {text:JSON.stringify(require('./fixtures/roleplay-v5').identityResponse(input,props))};
 }};
 const store=require('../src/main/store/roleplaySessions'),save=store.save;if(failSave)store.save=async(value,options)=>{if(options?.expectedRevision!=null)throw Error('injected disk failure');return save(value,options);};
 const bootstrap=require('../src/main/codex-runtime/narrativeBootstrap'),postwrite=require('../src/main/codex-runtime/postwrite'),inherit=bootstrap.inheritScene,finishRecord=bootstrap.finishAsRecord,postwriteRun=postwrite.run;
 if(referencePipeline){bootstrap.inheritScene=()=>false;bootstrap.finishAsRecord=()=>false;postwrite.run=options=>postwriteRun({...options,requireRevision:true});}
 const controller=new AbortController();
 if(continuityPauses)interruptAtRoundCheckpoint(service,run,controller,'proposal');
 try{await rp.execute(service,run,s,controller);return {s,run,calls,actors,temp,entry,data,service,preflightIds,openingCheckpoint};}finally{store.save=save;bootstrap.inheritScene=inherit;bootstrap.finishAsRecord=finishRecord;postwrite.run=postwriteRun;}
}
for(const options of [{},{admit:true},{limited:true}])test('protocol7 full actor→review→candidate chain '+JSON.stringify(options),async()=>{
 const result=await scenario(options);try{const {s,actors,calls,data,entry}=result;assert.equal(s.status,'ready',s.error);assert.equal(s.protocolVersion,7);assert.equal(s.agencyVersion,1);for(const actor of Object.values(s.narrativeState.actors))assert(actor.choices.every(p=>p.decision?.stake));assert.equal(actors,options.admit?3:2);assert.deepEqual(n.rebuild(s),s.narrativeState);assert(s.narrativeState.journal.length>=2);assert.equal(s.candidate.contents['character-memory:a'],undefined);assert.equal(await data.readChapter(entry.dir,'chapter-001.md'),'甲乙在门旁。奶娘丙住在院里，知道来客口信。');if(options.admit){assert.equal(s.participants[2].handle,'人物3');assert.equal(s.participants[2].ephemeral,true);assert(s.calls.some(c=>c.key.includes('ephemeral:nurse')));}assert(calls.some(c=>JSON.parse(c.text).stateCandidate));}finally{await fs.rm(result.temp,{recursive:true,force:true});}
});
for(const options of [{rejectOpening:true},{failSave:true}])test('unreviewed or unpersisted opening never reaches actors '+JSON.stringify(options),async()=>{const result=await scenario(options);try{assert.notEqual(result.s.status,'ready');assert.equal(result.actors,0);assert.equal(result.s.events.length,0);assert.equal(result.s.narrativeState.revision,0);}finally{await fs.rm(result.temp,{recursive:true,force:true});}});

test('mixed writing passes reviewed state through two theatres and the standard passage without resetting personal history',async()=>{
 const result=await scenario({automatic:true});try{
  const {s,calls}=result;assert.equal(s.status,'ready',s.error);assert.equal(s.automaticProtocolVersion,5);assert.equal(s.theatres.length,2);assert.equal(s.passageParts[0].content,'');assert(!s.narrativeState.journal.some(j=>j.passage&&!j.passage.content.trim()));
  const own=s.narrativeState.actors['character:a'].perceptions;assert(own.some(p=>p.description==='我走到院里。'));assert.equal(Object.values(s.narrativeState.world.location)[0].value,'院里');
  const second=s.theatres[1].session;assert(second.narrativeSeed.revision>0);assert(second.narrativeSeed.actors['character:a'].perceptions.every(p=>second.narrativeState.actors['character:a'].perceptions.some(kept=>kept.id===p.id)));
  assert(calls.some(c=>c.purpose==='automatic_standard_part'));assert.deepEqual(n.rebuild(s),s.narrativeState);
 }finally{await fs.rm(result.temp,{recursive:true,force:true});}
});
test('replaying the second automatic theatre preserves the accepted first scene and transition',async()=>{
 const result=await scenario({automatic:true,automaticMemory:true});
 try{
  const {s,calls,run,service,data,entry}=result;
  assert.equal(s.status,'ready',s.error);
  const beforeMemory=await data.readCharacterMemory(entry.dir,'a');
  assert(s.candidate.contents['character-memory:a']);
  const retired=s.calls.filter(call=>/^(author|memory):/.test(call.key));
  assert(retired.some(call=>call.key.startsWith('author:')));
  assert(retired.some(call=>call.key.startsWith('memory:')));
  const first=structuredClone(s.theatres[0]),seed=structuredClone(s.theatres[1].session.narrativeSeed);
  const oldSecond=s.theatres[1].session.narrativeState.journal.at(-1).id;
  const prefix=s.passageParts.filter(part=>part.index===0||part.kind==='standard'&&part.index===1);
  const start=calls.length;
  rp.applyContinuationReplay(s,{fromRound:first.session.round+1,feedback:'只重演院里的第二次交谈'},true);
  assert.equal(s.candidate,null);
  assert.equal(s.postwrite,null);
  assert(retired.every(call=>call.invalidated));
  assert(retired.every(call=>!Object.hasOwn(s.outputBindings,call.key)));
  assert.deepEqual(s.passageParts,prefix);
  assert.deepEqual(s.narrativeState.journal,seed.journal);
  await rp.execute(service,run,s,new AbortController());
  assert.equal(s.status,'ready',s.error);
  assert.deepEqual(s.theatres[0],first);
  assert(s.narrativeState.journal.every(entry=>entry.id!==oldSecond));
  assert.deepEqual(s.narrativeState.journal.slice(0,seed.journal.length),seed.journal);
  assert.equal(calls.slice(start).filter(call=>call.purpose==='roleplay_actor').length,2);
  assert(!calls.slice(start).some(call=>['automatic_interaction_plan','automatic_standard_part'].includes(call.purpose)));
  assert(calls.slice(start).some(call=>call.purpose==='roleplay_memory'));
  assert(s.candidate.contents['character-memory:a']);
  assert.deepEqual(await data.readCharacterMemory(entry.dir,'a'),beforeMemory);
 }finally{await fs.rm(result.temp,{recursive:true,force:true});}
});
test('appended scene-local author direction applies only to the targeted automatic replay',async()=>{
 const result=await scenario({automatic:true,continuityPauses:true,scopedReplay:true});
 try{
  const {s,calls}=result;
  assert.equal(s.status,'interrupted',s.error);
  const [first,second]=JSON.parse(JSON.stringify(s.theatres));
  assert.equal(first.session.round,8);
  assert.equal(second.session.round,7);
  assert(second.session.rounds[7].proposals['character:a']);
  const bridge=structuredClone(s.passageParts.find(part=>part.kind==='standard'&&part.index===1));
  const count=calls.length;
  const resumed=await stagePausedContinuation(result,'targeted-second-local-eight',{requestText:replayDirection,replayArgs:{fromRound:16}});
  assert.deepEqual(resumed.s.passageParts.find(part=>part.kind==='standard'&&part.index===1),bridge);
  await rp.execute(resumed.service,resumed.run,resumed.s,new AbortController());
  assert.equal(resumed.s.status,'ready',resumed.s.error);
  assert.deepEqual(JSON.parse(JSON.stringify(resumed.s.theatres[0].session)),first.session);
  assert.deepEqual(resumed.s.passageParts.find(part=>part.kind==='standard'&&part.index===1),bridge);
  const reopened=resumed.s.theatres[1].session;
  assert.deepEqual(JSON.parse(JSON.stringify(reopened.rounds.slice(0,7))),second.session.rounds.slice(0,7));
  assert.equal(reopened.rounds[7].proposals['character:a'].steps[0].text,'我先收好账册。');
  assert.notEqual(reopened.rounds[7].proposals['character:a'].proposalId,second.session.rounds[7].proposals['character:a'].proposalId);
  assert(resumed.s.events.some(event=>event.round===16&&event.description.includes('我先收好账册。')));
  const freshCalls=calls.slice(count);
  assert.equal(freshCalls.filter(call=>call.purpose==='roleplay_actor').length,1);
  assert(!freshCalls.some(call=>['automatic_interaction_plan','automatic_standard_part'].includes(call.purpose)));
 }finally{await fs.rm(result.temp,{recursive:true,force:true});}
});
for(const target of [7,16])test('second automatic replay retargets an actual checkpoint to round '+target,async()=>{
 const result=await scenario({automatic:true,continuityPauses:true,scopedReplay:true});
 try{
  const {s,calls,data,entry}=result;
  const oldSecond=s.theatres[1].session;
  const firstAttempt=await stagePausedContinuation(result,'first-replay-'+target,{requestText:replayDirection,replayArgs:{fromRound:15}});
  const controller=new AbortController();
  interruptAtRoundCheckpoint(firstAttempt.service,firstAttempt.run,controller,'proposal');
  await rp.execute(firstAttempt.service,firstAttempt.run,firstAttempt.s,controller);
  assert.equal(firstAttempt.s.status,'interrupted',firstAttempt.s.error);
  const abandoned=firstAttempt.s.theatres[1].session.rounds[7].proposals['character:a'];
  assert(abandoned);
  if(target===16)delete firstAttempt.s.automaticReplayFeedback;
  const next=await stagePausedContinuation(firstAttempt,'second-replay-'+target,{requestText:replacementDirection,replayArgs:{fromRound:target}});
  if(target===16){
   const store=require('../src/main/store/roleplaySessions');
   const diskBefore=await store.get(firstAttempt.s.id);
   await assert.rejects(rp.inherit(next.service,{...next.run,runId:'unavailable-later-round'},{replayArgs:{fromRound:17}}),{code:'roleplay_revision_round_invalid'});
   assert.deepEqual(await store.get(firstAttempt.s.id),diskBefore);
  }
  const active=next.s.theatres.at(-1).session;
  assert(!active.feedback.includes(replayDirection),'old replay prose must not be active feedback after an explicit replacement');
  assert(active.feedback.includes(replacementDirection));
  assert(!active.rounds.some(r=>Object.values(r.proposals).some(p=>p.proposalId===abandoned.proposalId)));
  assert(!next.s.candidate);
  assert(!next.s.postwrite);
  assert(!next.s.automaticDraft);
  assert.equal(await data.readChapter(entry.dir,'chapter-001.md'),'甲乙在门旁。奶娘丙住在院里，知道来客口信。');
  assert.equal(calls.filter(call=>call.purpose==='automatic_interaction_plan').length,1);
  if(target===16){
   assert.deepEqual(next.s.theatres[0],firstAttempt.s.theatres[0]);
   assert.deepEqual(active.rounds.slice(0,6),oldSecond.rounds.slice(0,6));
   assert.deepEqual(active.rounds[6],firstAttempt.s.theatres[1].session.rounds[6]);
  }else{
   assert.equal(next.s.theatres.length,1);
   assert.deepEqual(active.rounds,s.theatres[0].session.rounds.slice(0,6));
  }
  next.service._checkpointRun=async()=>{};
  await rp.execute(next.service,next.run,next.s,new AbortController());
  assert.equal(next.s.status,'ready',next.s.error);
  assert(next.s.events.some(event=>event.round===target&&event.description.includes('门外有人吗？')));
  assert(!next.s.events.some(event=>event.sourceProposalId===abandoned.proposalId));
  assert(next.s.candidate.contents['chapter:chapter-001.md']);
  assert.equal(await data.readChapter(entry.dir,'chapter-001.md'),'甲乙在门旁。奶娘丙住在院里，知道来客口信。');
 }finally{await fs.rm(result.temp,{recursive:true,force:true});}
});
test('precise automatic replay restores source membership and prevents retired receipts from resurfacing',async()=>{
 const result=await scenario({automatic:true});
 try{
  const {s,run,entry,data,service}=result;
  assert.equal(s.status,'ready',s.error);
  const first=s.theatres[0],later=s.theatres[1],sourceRef='chapter:chapter-000.md';
  await data.writeChapterWithMeta(entry.dir,'chapter-000.md','后场独用设定。',{}, {baseContent:''});
  const document=await require('../src/main/mcp/novelResources').readResource(entry,sourceRef);
  const source={resourceRef:sourceRef,hash:document.sourceHash};
  const retired={id:'test-retired-source',executionRunId:'removed-scene-call',result:{structuredContent:source}};
  const kept={id:'test-retained-source',executionRunId:'accepted-prefix-call'};
  first.sourceBoundary.deliveryIds.push(kept.id);
  s.sourceDeliveries=[...(s.sourceDeliveries||[]),kept,retired];
  run.items.push(kept,retired);
  later.session.sourceDeliveries=[...(later.session.sourceDeliveries||[]),retired];
  for(const session of [s,later.session]){
   session.sources.push(source);
   session.context.deferredChapterRefs=[...(session.context.deferredChapterRefs||[]),sourceRef];
   session.consumedSources=[...(session.consumedSources||[]),sourceRef];
  }
  const deferredRef='chapter:chapter-00.md';
  await data.writeChapterWithMeta(entry.dir,'chapter-00.md','旧延迟资料。',{}, {baseContent:''});
  const deferred=await require('../src/main/mcp/novelResources').readResource(entry,deferredRef);
  const deferredDoc={...deferred,hash:deferred.sourceHash,mode:'content'};
  first.sourceBoundary.sources.push({resourceRef:deferredRef,hash:deferred.sourceHash});
  first.sourceBoundary.sharedSourceRefs.push(deferredRef);
  for(const session of [s,first.session,later.session]){
   session.sources.push({resourceRef:deferredRef,hash:deferred.sourceHash});
   session.context.sharedSources.push(deferredDoc);
   session.context.deferredChapterRefs=[...(session.context.deferredChapterRefs||[]),deferredRef];
  }
  for(const session of [s,later.session])session.consumedSources=[...(session.consumedSources||[]),deferredRef];
  assert(await currentSources(s,entry));
  const history=require('../src/main/store/chatHistory'),runs=require('../src/main/store/chatRuns'),store=require('../src/main/store/roleplaySessions');
  const thread=await history.createThread({novelId:entry.id,title:'重演来源边界'});
  await history.appendMessage(thread.id,{id:'replay-user',role:'user',content:s.requestText});
  await history.appendMessage(thread.id,{id:'replay-assistant',role:'assistant',content:'原演绎记录',runtimeTaskRunId:'original-replay-run'});
  const prior={...structuredClone(s),id:'original-replay-session',ownerRunId:'original-replay-run',conversationId:thread.id};
  await store.save(prior);
  await runs.save({runId:'original-replay-run',novelId:entry.id,conversationId:thread.id,status:'interrupted',roleplay:{id:prior.id}});
  const legacy=structuredClone(s);
  delete legacy.theatres[0].sourceBoundary;
  rp.applyContinuationReplay(legacy,{fromRound:1,feedback:'旧档重演'},true);
  assert(sourceDependencies(legacy).some(item=>item.resourceRef===sourceRef));
  assert(!legacy.sourceDeliveries.some(receipt=>receipt.id===retired.id));

  rp.applyContinuationReplay(s,{fromRound:1,feedback:'修正第一场'},true);
  assert(!sourceDependencies(s).some(item=>item.resourceRef===sourceRef));
  assert.deepEqual(s.sourceDeliveries.filter(receipt=>receipt.id===kept.id),[kept]);
  assert(!s.sourceDeliveries.some(receipt=>receipt.id===retired.id));
  await data.writeChapterWithMeta(entry.dir,'chapter-000.md','后场独用设定已变。',{}, {baseContent:'后场独用设定。'});
  await data.writeChapterWithMeta(entry.dir,'chapter-00.md','新延迟资料。',{}, {baseContent:'旧延迟资料。'});
  assert(await currentSources(s,entry));
  await rp.execute(service,run,s,new AbortController());
  assert.equal(s.status,'ready',s.error);
  assert(!s.sourceDeliveries.some(receipt=>receipt.id===retired.id));
  assert(!run.items.some(receipt=>receipt.id===retired.id));
  assert.equal(s.context.sharedSources.find(document=>document.resourceRef===deferredRef).content,'新延迟资料。');
  assert.equal(s.theatres[0].session.context.sharedSources.find(document=>document.resourceRef===deferredRef).content,'新延迟资料。');
  assert(run.items.some(receipt=>receipt.id===kept.id&&receipt.executionRunId===kept.executionRunId));

  const nextRun={...run,runId:'new-replay-run',conversationId:thread.id,continuedFromRunId:'original-replay-run',roleplay:null,items:[],requestText:'继续未完成任务，保留已保存内容，只处理尚未完成的部分。'};
  const replayArgs={fromRound:1,feedback:'新任务从第一场重演'};
  const previousChild=prior.theatres[0].session;
  const resumed=await rp.inherit(service,nextRun,{replayArgs});
  assert(resumed);
  assert(!sourceDependencies(resumed).some(item=>item.resourceRef===sourceRef));
  assert.equal(resumed.theatres.length,1);
  service.activeRuns.set(nextRun.runId,nextRun);
  await rp.execute(service,nextRun,resumed,new AbortController());
  assert.equal(resumed.status,'ready',resumed.error);
  assert.equal(resumed.theatres[0].session.continuationOf.sessionId,previousChild.id);
  assert.equal(resumed.theatres[0].session.narrativeState.branchId,resumed.theatres[0].session.id);
  assert(!nextRun.items.some(receipt=>receipt.id===retired.id));

  await data.writeChapterWithMeta(entry.dir,'chapter-001.md','正式来源已变。',{}, {baseContent:'甲乙在门旁。奶娘丙住在院里，知道来客口信。'});
  await assert.rejects(rp.inherit(service,{...nextRun,runId:'blocked-replay-run',roleplay:null},{replayArgs}),{code:'roleplay_sources_changed'});
 }finally{await fs.rm(result.temp,{recursive:true,force:true});}
});
function interruptAtRoundCheckpoint(service,run,controller,stage){
 service._checkpointRun=async activeRunId=>{
  if(activeRunId!==run.runId||controller.signal.aborted||!run.roleplay?.id)return;
  const stored=await require('../src/main/store/roleplaySessions').get(run.roleplay.id);
  const scene=stored?.chapterMode==='auto_roleplay'?stored.theatres?.[1]?.session:stored;
  if(scene?.round!==interruptedRound-1)return;
  const pending=scene.rounds.find(round=>round.number===interruptedRound&&!round.resolved);
  if(!pending||!Object.keys(pending.proposals).length)return;
  const approved=pending.adjudication||pending.resolutionReviews?.at(-1)?.decision==='ready';
  if(stage==='proposal'&&!approved||stage==='approval'&&approved)controller.abort();
 };
}

async function stagePausedContinuation({s,run,entry,service},nextId,{requestText='继续未完成任务，保留已保存内容，只处理尚未完成的部分。',replayArgs}={}){
 const history=require('../src/main/store/chatHistory'),runs=require('../src/main/store/chatRuns'),store=require('../src/main/store/roleplaySessions');
 let thread=await history.getThread(run.conversationId);
 if(!thread){
  thread=await history.createThread({novelId:entry.id,title:'继续演绎测试'});
  await history.appendMessage(thread.id,{id:'budget-user',role:'user',content:s.requestText});
 }
 await history.appendMessage(thread.id,{id:'assistant-'+run.runId,role:'assistant',content:'演绎暂停，等待续办',runtimeTaskRunId:run.runId});
 const prior={...structuredClone(s),conversationId:thread.id};
 await store.save(prior);
 await runs.save({runId:run.runId,novelId:entry.id,conversationId:thread.id,status:'interrupted',roleplay:{id:s.id}});
 const owner={...run,runId:nextId,conversationId:thread.id,continuedFromRunId:run.runId,roleplay:null,items:[],requestText};
 const resumed=await rp.inherit(service,owner,{replayArgs});
 assert(resumed,'a user-authorized continuation should inherit the paused checkpoint');
 service.activeRuns.set(owner.runId,owner);
 return {s:resumed,run:owner,entry,service};
}
async function continuePausedScenario(result,nextId){
 const next=await stagePausedContinuation(result,nextId);
 await rp.execute(next.service,next.run,next.s,new AbortController());
 return next.s;
}

for(const automatic of [false,true])test('a new user task continues past round twelve '+(automatic?'inside the same automatic scene':'in the same global theatre'),async()=>{
 const result=await scenario({automatic,roundBudget:true});
 try{
  const {s,calls}=result,previous=automatic?s.theatres[0].session:s;
  assert.equal(s.status,'paused',s.error);assert.equal(previous.pauseReason,'round_budget');assert.equal(previous.round,12);
  const prefix=structuredClone(previous.narrativeState.journal),count=calls.length;
  const resumed=await continuePausedScenario(result,'after-round-twelve');
  assert.equal(resumed.status,'ready',resumed.error);
  const advanced=automatic?resumed.theatres[0].session:resumed;
  assert.equal(advanced.round,13);assert.deepEqual(advanced.narrativeState.journal.slice(0,prefix.length),prefix);
  assert.equal(calls.slice(count).filter(call=>call.purpose==='roleplay_actor').length,automatic?2:1);
  if(automatic){
   assert.equal(resumed.theatres[1].session.round,1);
   assert(!calls.slice(count).some(call=>call.purpose==='automatic_interaction_plan'));
  }
 }finally{await fs.rm(result.temp,{recursive:true,force:true});}
});

for(const rejectStandard of [2,4])test('automatic standard passage gets a fresh bounded repair budget on user continuation ('+rejectStandard+' rejections)',async()=>{
 const result=await scenario({automatic:true,rejectStandard});
 try{
  const {s,calls,run,service}=result;
  assert.equal(s.status,'paused',s.error);
  const previousHistory=structuredClone(s.standardPassageRepairs['standard:1']);
  const first=structuredClone(s.theatres[0]),count=calls.length;
  assert.equal(previousHistory.length,2);
  await rp.execute(service,run,s,new AbortController());
  assert.equal(s.status,'paused');
  assert.equal(calls.length,count,'same parent execution cannot replenish the repair budget');
  const resumed=await continuePausedScenario(result,'after-standard-rejections');
  assert.equal(resumed.status,rejectStandard===2?'ready':'paused',resumed.error);
  assert.equal(resumed.theatres[0].session.id,first.session.id);
  assert.deepEqual(resumed.theatres[0].session.narrativeState.journal,first.session.narrativeState.journal);
  assert.deepEqual(resumed.theatres[0].session.calls,first.session.calls);
  const history=resumed.standardPassageRepairs['standard:1'];
  assert.deepEqual(history.slice(0,2),previousHistory);
  assert.equal(history.length,rejectStandard);
  assert.equal(calls.slice(count).filter(call=>call.purpose==='automatic_standard_part').length,rejectStandard===2?1:2);
  if(rejectStandard===4)assert(!resumed.passageParts.some(part=>part.kind==='standard'&&part.index===1));
  assert(!calls.slice(count).some(call=>call.purpose==='automatic_interaction_plan'));
 }finally{await fs.rm(result.temp,{recursive:true,force:true});}
});
for(const [automatic,changedBasis] of [[false,false],[true,false],[false,true]])test('two interruptions '+(changedBasis?'recheck an approved result when its basis changes':'reuse the same approved round in '+(automatic?'an automatic child':'a global theatre')),async()=>{
 const result=await scenario({automatic,continuityPauses:true});
 const scene=s=>automatic?s.theatres[1].session:s;
 const resolveCount=calls=>calls.filter(call=>call.purpose==='roleplay_director'&&JSON.parse(call.text).stage==='resolve').length;
 try{
  const first=scene(result.s);
  assert.equal(result.s.status,'interrupted',result.s.error);
  assert.equal(first.round,interruptedRound-1);
  const prefix=structuredClone(first.narrativeState.journal);
  const proposal=structuredClone(first.rounds[interruptedRound-1].proposals);
  const firstCalls=result.calls.length;
  const acceptedBridge=result.s.passageParts?.find(part=>part.kind==='standard'&&part.index===1);
  const previousScene=result.s.theatres?.[0]?.session;
  if(automatic){assert(acceptedBridge?.content);assert.equal(previousScene.status,'fragment_ready');}

  const second=await stagePausedContinuation(result,'interrupted-after-approval');
  const controller=new AbortController();
  interruptAtRoundCheckpoint(second.service,second.run,controller,'approval');
  await rp.execute(second.service,second.run,second.s,controller);
  assert.equal(second.s.status,'interrupted',second.s.error);
  const approved=scene(second.s).rounds[interruptedRound-1];
  assert(approved.adjudication||approved.resolutionReviews.at(-1).decision==='ready');
  assert.deepEqual(approved.proposals,proposal);
  assert.equal(result.calls.slice(firstCalls).filter(call=>call.purpose==='roleplay_actor').length,0);
  assert.equal(resolveCount(result.calls.slice(firstCalls)),1);
  const acceptedCandidate=structuredClone(approved.stateCandidate);
  const beforeFinal=result.calls.length;

  const last=await stagePausedContinuation(second,'complete-after-two-stops');
  last.service._checkpointRun=async()=>{};
  if(changedBasis)last.s.feedback.push('当事人认为本轮的说法需要重新核对。');
  await rp.execute(last.service,last.run,last.s,new AbortController());
  assert.equal(last.s.status,'ready',last.s.error);
  const completed=scene(last.s);
  assert.equal(completed.round,changedBasis?interruptedRound:interruptedRound+1);
  assert.deepEqual(completed.narrativeState.journal.slice(0,prefix.length),prefix);
  if(changedBasis)assert.notEqual(completed.narrativeState.journal[prefix.length].id,acceptedCandidate.id);
  else assert.deepEqual(completed.narrativeState.journal[prefix.length],acceptedCandidate);
  assert.deepEqual(completed.rounds[interruptedRound-1].proposals,proposal);
  assert.equal(resolveCount(result.calls.slice(beforeFinal)),1);
  assert.equal(result.calls.slice(beforeFinal).filter(call=>call.purpose==='roleplay_actor').length,changedBasis?0:1);
  assert.equal(result.calls.filter(call=>call.purpose==='automatic_interaction_plan').length,automatic?1:0);
  if(automatic){
   assert.equal(last.s.passageParts.filter(part=>part.kind==='theatre').length,2);
   assert.deepEqual(last.s.passageParts.find(part=>part.id===acceptedBridge.id),acceptedBridge);
   assert.equal(last.s.theatres[0].session.id,previousScene.id);
   assert.deepEqual(last.s.theatres[0].session.narrativeState.journal,previousScene.narrativeState.journal);
   assert(!result.calls.slice(firstCalls).some(call=>call.purpose==='automatic_standard_part'));
  }
 }finally{await fs.rm(result.temp,{recursive:true,force:true});}
});

test('active cast may grow independently of frozen memory scope, while an explicit closed cast is enforced',async()=>{
 const result=await scenario();try{
  const {s,run}=result,cast=require('../src/main/codex-runtime/narrativeCast');s.taskConstraints.participantScopeFixed=true;s.taskConstraints.participantCharacterRefs=['character:a','character:b'];
  const item={characterRef:'ephemeral:nurse',name:'奶娘丙',sourceRef:'chapter:chapter-001.md',sourceQuote:'奶娘丙住在院里，知道来客口信。',selfFacts:[],subjectiveBaseline:[]};
  const original=structuredClone(s.taskConstraints),added=await cast.admissions(s,run,[item]);assert.equal(added.participants.length,1);assert.deepEqual(s.taskConstraints,original);
  const repeated={...item,characterRef:'character:a',name:'甲'};
  assert.equal((await cast.admissions(s,run,[repeated])).participants.length,0);
  await assert.rejects(cast.admissions(s,run,[{...repeated,selfFacts:[{text:'凭空知道秘密',sourceRef:item.sourceRef,quote:item.sourceQuote}]}]),{code:'narrative_admission_invalid'});
  await assert.rejects(cast.admissions(s,run,[{...repeated,name:'冒名'}]),{code:'narrative_admission_invalid'});
  assert.equal((await cast.admissions(s,run,[item,item])).participants.length,1);
  s.plotRequirements.delivery.cast={policy:'closed',quote:'不新增人物'};await assert.rejects(cast.admissions(s,run,[item]),{code:'narrative_admission_invalid'});
 }finally{await fs.rm(result.temp,{recursive:true,force:true});}
});
for(const limited of [false,true])test('a rejected standard handoff returns to its writer before the next scene without leaking private review notes '+limited,async()=>{
 const result=await scenario({automatic:true,rejectStandard:1,limited});try{
  const {s,calls}=result;assert.equal(s.status,'ready',s.error);const history=s.standardPassageRepairs['standard:1'];assert.equal(history.length,1);const rejected=history[0];
  assert(!s.narrativeState.journal.some(j=>j.id===rejected.rejectedCandidateId));assert(!s.events.some(e=>rejected.targets.some(t=>t.id===e.id)));
  const attempts=calls.filter(c=>c.purpose==='automatic_standard_part'&&JSON.parse(c.text).activeScope.beforeSceneId==='scene1').map(c=>JSON.parse(c.text));assert.equal(attempts.length,2);assert.equal(attempts[0].writerJobId,attempts[1].writerJobId);assert.equal(attempts[1].revisionRequest.previousValue.appendText,'甲走到院里。');
  assert.equal(s.passageParts.filter(p=>p.kind==='standard'&&p.index===1).length,1);assert(s.theatres[1].session.narrativeSeed.actors['character:a'].perceptions.some(p=>p.description==='我走到院里。'));assert.deepEqual(n.rebuild(s),s.narrativeState);
  if(limited){assert(!JSON.stringify(attempts[1]).includes('PRIVATE_REVIEW_SECRET'));for(const call of calls.filter(call=>['roleplay_author','automatic_chapter_writer','writing_revision'].includes(call.purpose)))assert(!call.text.includes('PRIVATE_REVIEW_SECRET'),'private state review must not reach the final author');}
 }finally{await fs.rm(result.temp,{recursive:true,force:true});}
});
test('two rejected standard handoffs pause with the first scene intact and no partial passage publication',async()=>{
 const result=await scenario({automatic:true,rejectStandard:2});try{const {s}=result;assert.equal(s.status,'paused');assert.equal(s.standardPassageRepairs['standard:1'].length,2);assert.equal(s.theatres.length,1);assert.equal(s.theatres[0].status,'fragment_ready');assert(!s.passageParts.some(p=>p.kind==='standard'&&p.index===1));assert(!Object.values(s.narrativeState.world.location).some(v=>v.value==='院里'));assert.equal(s.candidate,null);}finally{await fs.rm(result.temp,{recursive:true,force:true});}
});
test('standard writer repairs an invented evidence ID inside its own call and reviews the exact retained candidate',async()=>{
 const result=await scenario({automatic:true,badStandardEvidence:true});try{const {s,preflightIds}=result;assert.equal(s.status,'ready',s.error);assert.equal(s.standardValidationAttempts.length,1);assert.equal(preflightIds.length,1);assert(s.narrativeState.journal.some(item=>item.id===preflightIds[0]));assert.deepEqual(n.rebuild(s),s.narrativeState);}finally{await fs.rm(result.temp,{recursive:true,force:true});}
});
test('limited author receives user and expression feedback while backstage state findings remain private',()=>{
 const {authorFeedback}=require('../src/main/codex-runtime/roleplayAuthorInput'),feedback=['PRIVATE_STATE_ERROR','用户要求保留停顿','减少重复动作',JSON.stringify({stage:'standard:1',feedback:'PRIVATE_STATE_REPORT',issues:[]})],s={protocolVersion:7,taskConstraints:{narrativePerspective:{mode:'limited'}},feedback,stateReviewFeedback:['PRIVATE_STATE_ERROR'],userDirections:['用户要求保留停顿']};
 const visible=authorFeedback(s);assert(!JSON.stringify(visible).includes('PRIVATE_STATE'));assert.equal(visible[1],feedback[1]);assert.equal(visible[2],feedback[2]);assert.equal(authorFeedback({...s,protocolVersion:6}),feedback);assert.equal(authorFeedback({...s,taskConstraints:{narrativePerspective:{mode:'omniscient'}}}),feedback);
});
test('closing one scene schedules the next scene and cannot start the chapter writer early',async()=>{
 const result=await scenario({twoScenes:true});try{const {s,calls}=result;assert.equal(s.status,'ready',s.error);assert.equal(s.round,2);assert.equal(s.sceneTransitions.length,1);assert.equal(s.sceneTransitions[0].to,'第二场');assert.equal(s.narrativeState.narration.chapterStatus,'enacted');assert.equal(calls.filter(c=>c.purpose==='roleplay_actor').length,4);assert(calls.findIndex(c=>c.purpose==='roleplay_author')>calls.findLastIndex(c=>c.purpose==='roleplay_actor'));}finally{await fs.rm(result.temp,{recursive:true,force:true});}
});

test('large cast preparation separates scene selection from private baselines and preserves the frozen write scope',async()=>{
 const result=await scenario({large:true});try{const {s,calls,actors}=result;assert.equal(s.status,'ready',s.error);assert.equal(actors,1);assert.deepEqual(s.boundParticipantRefs,['character:a','character:b']);assert.deepEqual(s.participants.map(p=>p.characterRef),['character:a']);assert.equal(calls.filter(c=>c.purpose==='roleplay_setup_personal').length,1);assert.deepEqual(n.rebuild(s),s.narrativeState);}finally{await fs.rm(result.temp,{recursive:true,force:true});}
});
test('failed personal preparation cannot publish the separately prepared scene',async()=>{
 const result=await scenario({large:true,failPersonal:true});try{assert.equal(result.s.status,'failed');assert.equal(result.actors,0);assert.equal(result.s.events.length,0);assert.equal(result.s.narrativeState.revision,0);}finally{await fs.rm(result.temp,{recursive:true,force:true});}
});

test('dynamic admission with changed Chinese punctuation is repaired against the original before publication',async()=>{
 const result=await scenario({admit:true,badAdmissionQuote:true});try{assert.equal(result.s.status,'ready',result.s.error);assert.equal(result.s.participants[2].admission.quote,'奶娘丙住在院里，知道来客口信。');assert.equal(result.actors,3);}finally{await fs.rm(result.temp,{recursive:true,force:true});}
});

test('missing evidence for a private intention is repaired inside the same isolated actor before any publication',async()=>{
 const result=await scenario({badMentalEvidence:true});try{assert.equal(result.s.status,'ready',result.s.error);const mind=result.s.narrativeState.actors['character:a'].mind.intention;assert(Object.values(mind).some(v=>v.value==='先弄清事情'));}finally{await fs.rm(result.temp,{recursive:true,force:true});}
});
test('local repair routing receives its actual own revision goal and does not feed that reviewer text to an actor',async()=>{
 const round={number:2,proposals:{'character:b':{proposalId:'p',steps:[{id:'s',text:'我搬到书房了。'}]}},resolutionReviews:[{}]};let actorCalls=0;
 const result=await require('../src/main/codex-runtime/roleplayLocalRepair').repair({personalProtocolVersion:7,round,review:{issues:[{targetId:'s',owner:'actor',revisionGoal:'应依明确作者要求只说账本在柜里，不能透露真实位置。',sourceIds:['author']} ]},packetFor:()=>({self:{handle:'人物2'}}),checkpoint:async()=>{},call:async(key,profile,input)=>{if(profile==='actor')actorCalls++;assert.equal(profile,'local_repair_review');assert.match(input.ownReview.issues[0].revisionGoal,/不能透露/);return {route:'replay',reason:'需要改变透露的信息和选择'};}});
 assert.equal(result,false);assert.equal(actorCalls,0);assert.equal(round.actorRepairs[0].status,'replay');
});
test('historical originals remain frozen and readable without sending the whole history or future chapters into the initial packet',async()=>{
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),'mana-narrative-history-'));process.env.MANA_USER_DATA_ROOT=path.join(temp,'data');
 try{
  const data=require('../src/main/store/novelData'),entry=await require('../src/main/store/novels').createNovel({title:'历史补读',dir:path.join(temp,'novel')});
  for(let i=1;i<=3;i++)await data.writeChapterWithMeta(entry.dir,'chapter-00'+i+'.md','第'+i+'回原文。',{}, {baseContent:''});
  const build=require('../src/main/codex-runtime/writingContext').buildWritingContext,runtime=require('../src/main/codex-runtime/narrativeRuntime');
  const run={requestText:'新建下一章',items:[],taskConstraints:{targetResourceRefs:['chapter:chapter-004.md']}};
  const context=await build(entry,run,{includeDefaults:true,selectedCharactersOnly:true,freezeHistoricalChapters:true}),s={context,sources:context.sharedSources.map(x=>({resourceRef:x.resourceRef,hash:x.hash||null}))};
  assert.equal(context.sharedSources.filter(x=>x.kind==='chapter'&&x.exists!==false).length,3);assert.deepEqual(runtime.compactContext(context).sharedSources.filter(x=>x.kind==='chapter'&&x.exists!==false).map(x=>x.resourceRef).sort(),['chapter:chapter-002.md','chapter:chapter-003.md']);
  assert.equal((await runtime.readForDirector(s,{entry},{resourceRefs:['chapter:chapter-001.md'],cursor:0}))[0].content,'第1回原文。');
  assert.equal(await currentSources(s,entry),true);await data.writeChapterWithMeta(entry.dir,'chapter-001.md','历史已改变。',{}, {baseContent:'第1回原文。'});assert.equal(await currentSources(s,entry),false);
  const earlier=await build(entry,{...run,taskConstraints:{targetResourceRefs:['chapter:chapter-002.md']}},{includeDefaults:true,selectedCharactersOnly:true,freezeHistoricalChapters:true});assert(!earlier.sharedSources.some(x=>x.resourceRef==='chapter:chapter-003.md'));assert.deepEqual(earlier.recentChapterRefs,['chapter:chapter-001.md','chapter:chapter-002.md']);
  const buildHistorical=options=>build(entry,{...run,...options},{includeDefaults:true,selectedCharactersOnly:true,freezeHistoricalChapters:true});
  const implicit=await buildHistorical({editorResourceRef:'chapter:chapter-002.md',taskConstraints:{}});
  assert.deepEqual(implicit.recentChapterRefs,['chapter:chapter-001.md','chapter:chapter-002.md']);
  assert(!implicit.sharedSources.some(x=>x.resourceRef==='chapter:chapter-003.md'));
  const explicit=await buildHistorical({editorResourceRef:'chapter:chapter-003.md',selectionState:{resourceRef:'chapter:chapter-003.md'},taskConstraints:{targetResourceRefs:['chapter:chapter-002.md']}});
  assert.deepEqual(explicit.recentChapterRefs,implicit.recentChapterRefs);
  assert(!explicit.sharedSources.some(x=>x.resourceRef==='chapter:chapter-003.md'));
  const newChapter=await buildHistorical({editorResourceRef:'chapter:chapter-001.md',taskConstraints:{targetResourceRefs:['chapter:chapter-004.md']}});
  assert.deepEqual(newChapter.recentChapterRefs,['chapter:chapter-002.md','chapter:chapter-003.md']);
  await fs.rm(path.join(entry.dir,'chapters/chapter-002.md'));
  const gap=await buildHistorical({editorResourceRef:'chapter:chapter-003.md',taskConstraints:{targetResourceRefs:['chapter:chapter-002.md']}});
  assert.deepEqual(gap.recentChapterRefs,['chapter:chapter-001.md']);
  assert.equal(gap.sharedSources.find(source=>source.resourceRef==='chapter:chapter-002.md').exists,false);
  assert(!gap.sharedSources.some(source=>source.resourceRef==='chapter:chapter-003.md'));

 }finally{await fs.rm(temp,{recursive:true,force:true});}
});

test('director discovers stable existing identities without loading their cards into actors and reads only the frozen version before admission',async()=>{
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),'mana-existing-cast-'));process.env.MANA_USER_DATA_ROOT=path.join(temp,'data');
 try{
  const data=require('../src/main/store/novelData'),entry=await require('../src/main/store/novels').createNovel({title:'已有角色入场',dir:path.join(temp,'novel')});
  await data.writeChapterWithMeta(entry.dir,'chapter-001.md','甲在门旁。奶娘丙住在院里。',{}, {baseContent:''});await data.writeCharacter(entry.dir,{id:'a',name:'甲',background:'我在门旁。'});await data.writeCharacter(entry.dir,{id:'nurse',name:'奶娘丙',background:'我亲耳听见来客说老爷酉时回来。'});
  const run={runId:'r',conversationId:'c',entry,narrativeStateVersion:1,executionMode:'roleplay',agencyVersion:1,requestText:'甲等消息',items:[],taskConstraints:require('../src/main/codex-runtime/taskLedger').normalizeTaskConstraints({targetResourceRefs:['chapter:chapter-002.md'],participantCharacterRefs:['character:a'],memoryUpdateRequired:false,narrativePerspective:{mode:'limited',focusCharacterRef:'character:a'}})};
  const s=await rp.createSession(run),runtime=require('../src/main/codex-runtime/narrativeRuntime');assert.deepEqual(s.context.actors.map(p=>p.characterRef),['character:a']);assert(s.context.characterDirectory.some(p=>p.characterRef==='character:nurse'));
  s.participants=[{characterRef:'character:a',name:'甲',handle:'人物1',selfFacts:[],subjectiveBaseline:[]}];n.register(s.narrativeState,s.participants);
  assert(!JSON.stringify(rp.actorInput(s,'character:a')).includes('character:nurse'));const view=require('../src/main/codex-runtime/roleplayCreation').visibleInput(s,s.participants);assert.equal(view.referenceContext.characterDirectory,undefined);
  const pages=await runtime.readForDirector(s,run,{resourceRefs:['character:nurse','character-memory:nurse'],cursor:0});assert(pages[0].content.includes('酉时'));assert.equal(pages[1].exists,false);assert.equal(s.participants.length,1);assert.equal(s.narrativeState.revision,0);
  const request={characterRef:'character:nurse',name:'奶娘丙',sourceRef:'chapter:chapter-001.md',sourceQuote:'奶娘丙住在院里。',selfFacts:[{text:'我听见来客说老爷酉时回来。',quote:'我亲耳听见来客说老爷酉时回来。',sourceRef:'character:nurse'}],subjectiveBaseline:[]};
  const admitted=await require('../src/main/codex-runtime/narrativeCast').admissions(s,run,[request]);assert.equal(admitted.participants[0].handle,'人物2');assert.equal(admitted.participants[0].ephemeral,false);assert.deepEqual(run.taskConstraints.participantCharacterRefs,['character:a']);
  await data.writeCharacter(entry.dir,{id:'nurse',name:'奶娘丙',background:'这次说戌时回来。'});await assert.rejects(require('../src/main/codex-runtime/narrativeCast').readExisting(s,run,'character:nurse'),{code:'roleplay_sources_changed'});
 }finally{await fs.rm(temp,{recursive:true,force:true});}
});

test('automatic narrative reuses accepted scene entries and skips only explicitly empty boundaries',async t=>{
 const result=await scenario({automatic:true});try{
  const {s,calls}=result;assert.equal(s.status,'ready',s.error);
  assert(s.theatres.every(item=>item.session.sceneEntryInherited));
  assert.equal(calls.filter(c=>c.purpose==='roleplay_setup').length,1,'only parent initialization uses a model');
  assert.equal(calls.filter(c=>c.purpose==='automatic_standard_part').length,1,'middle handoff still generated');
  assert.equal(calls.filter(c=>c.purpose==='writing_revision').length,0,'ready draft is not mechanically revised');
  assert.equal(calls.filter(c=>c.purpose==='writing_candidate_review').length,1);
  assert.equal(s.passageParts.filter(p=>p.skipped==='planned_empty_boundary').length,2);
  assert.deepEqual(n.rebuild(s),s.narrativeState);assert.equal(s.postwrite.revisionCount,0);assert.equal((await rp.candidateFor(result.run,s.id,s.candidate.revision)).postwrite.revisionCount,0);assert.equal(calls.filter(c=>c.purpose==='roleplay_author').length,0);assert.equal(calls.filter(c=>c.purpose==='automatic_chapter_writer').length,1);
  t.diagnostic(JSON.stringify({logicalCalls:calls.length,byPurpose:Object.fromEntries([...new Set(calls.map(c=>c.purpose))].map(p=>[p,calls.filter(c=>c.purpose===p).length]))}));
 }finally{await fs.rm(result.temp,{recursive:true,force:true});}
});
test('unconfirmed boundary narration is still written instead of silently omitted',async()=>{
 const result=await scenario({automatic:true,boundaryNarration:{beforeFirst:true,afterLast:true}});try{
  assert.equal(result.s.status,'ready',result.s.error);assert.equal(result.calls.filter(c=>c.purpose==='automatic_standard_part').length,3);assert(!result.s.passageParts.some(p=>p.skipped));
 }finally{await fs.rm(result.temp,{recursive:true,force:true});}
});


test('same-input controlled pipeline comparison removes nine orchestration calls without removing actors or accepted events',async t=>{
 const before=await scenario({automatic:true,referencePipeline:true}),after=await scenario({automatic:true});
 try{
  for(const x of [before,after]){assert.equal(x.s.status,'ready',x.s.error);assert.equal(x.actors,4);assert.deepEqual(n.rebuild(x.s),x.s.narrativeState);}
  assert.equal(before.calls.length-after.calls.length,9);
  assert.deepEqual(before.s.events.filter(e=>e.origin==='speech').map(e=>e.description),after.s.events.filter(e=>e.origin==='speech').map(e=>e.description));
  assert.equal(before.s.candidate.contents['character-memory:a'],undefined);assert.equal(after.s.candidate.contents['character-memory:a'],undefined);
  const actorViews=x=>x.calls.filter(c=>c.purpose==='roleplay_actor').map(c=>JSON.parse(c.text));
  assert(actorViews(after).slice(2).every(v=>v.perceptions.some(p=>p.description==='我走到院里。')||v.self.handle==='人物2'));
  t.diagnostic(JSON.stringify({referenceCalls:before.calls.length,optimizedCalls:after.calls.length,savedCalls:before.calls.length-after.calls.length,actorsUnchanged:after.actors}));
 }finally{await fs.rm(before.temp,{recursive:true,force:true});await fs.rm(after.temp,{recursive:true,force:true});}
});

test('scene-entry reuse falls back without changing a missing participant or a foreign parent',()=>{
 const bootstrap=require('../src/main/codex-runtime/narrativeBootstrap');
 const s={protocolVersion:7,parentChapterId:'parent',plotRequirements:{scope:{}},narrativeSeed:{revision:1,actors:{}},taskConstraints:{participantCharacterRefs:['character:a'],targetResourceRefs:['chapter:x']},context:{actors:[]}};
 const run={fragmentOnly:true,parentChapterId:'parent',inheritedScene:{plotPlan:[],chapterResourceRef:'chapter:x'}};
 const old=structuredClone(s);assert.equal(bootstrap.inheritScene(s,run),false);assert.deepEqual(s,old);
 assert.equal(bootstrap.inheritScene(s,{...run,parentChapterId:'foreign'}),false);assert.deepEqual(s,old);
 assert.equal(bootstrap.finishAsRecord({...s,ended:false},{...run,deferTheatreProse:true}),false);
});


test('chat-selected chapter is handed to theatres without requiring an explicit target declaration',async()=>{
 const result=await scenario({automatic:true,inferTarget:true});try{
  assert.equal(result.s.status,'ready',result.s.error);assert.deepEqual(result.s.taskConstraints.targetResourceRefs,[]);
  assert(result.s.theatres.every(t=>t.session.sceneEntryInherited));
  assert(result.s.theatres.every(t=>JSON.stringify(t.session.taskConstraints.targetResourceRefs)===JSON.stringify(['chapter:chapter-001.md'])));
  assert.equal(result.calls.filter(c=>c.purpose==='roleplay_setup').length,1);
 }finally{await fs.rm(result.temp,{recursive:true,force:true});}
});


test('default automatic narrative still supports chat-only drafts without saving resources',async()=>{
 const result=await scenario({automatic:true,inferTarget:true,savePolicy:'chat_only'});try{
  assert.equal(result.s.status,'ready',result.s.error);assert.equal(result.s.taskConstraints.savePolicy,'chat_only');assert(result.s.candidate);
  assert.equal(await result.data.readChapter(result.entry.dir,'chapter-001.md'),'甲乙在门旁。奶娘丙住在院里，知道来客口信。');
 }finally{await fs.rm(result.temp,{recursive:true,force:true});}
});


test('a missing director read repairs inside its original bounded identity instead of failing the whole chapter',async()=>{
 const result=await scenario({badMissingRead:true});try{
  assert.equal(result.s.status,'ready',result.s.error);assert.equal(result.actors,2);
  assert.equal(result.calls.filter(c=>c.purpose==='roleplay_director'&&JSON.parse(c.text).stage==='prepare').length,1);
  assert(result.s.validationAttempts.some(a=>a.value.readRequest?.resourceRefs.includes('chapter:chapter-999.md')));
 }finally{await fs.rm(result.temp,{recursive:true,force:true});}
});

test('an unnamed cast remains discoverable across 16 and 17 cards without loading unselected actors',async()=>{
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),'mana-directory-cast-'));process.env.MANA_USER_DATA_ROOT=path.join(temp,'data');
 try{
  const data=require('../src/main/store/novelData'),entry=await require('../src/main/store/novels').createNovel({title:'目录选角',dir:path.join(temp,'novel')});
  const run={runId:'directory',conversationId:'c',entry,executionMode:'roleplay',requestText:'两位来客在门口交谈。',items:[],taskConstraints:require('../src/main/codex-runtime/taskLedger').normalizeTaskConstraints({targetResourceRefs:['chapter:chapter-001.md'],memoryUpdateRequired:false})};
  for(let i=1;i<=17;i++){
   await data.writeCharacter(entry.dir,{id:'guest-'+i,name:i===17?'陆守门':'来客甲'+String(i).padStart(2,'0'),aliases:['访客乙'+i],role:i===17?'当值门房':''});
   if(i<16)continue;
   const s=await rp.createSession(run);
   assert.equal(s.context.actors.length,0);
   const cast=require('../src/main/codex-runtime/writingContext').castCandidates(s.context);
   assert.equal(cast.length,i);
   assert.deepEqual(cast.find(p=>p.characterRef==='character:guest-'+i).aliases,['访客乙'+i]);
   if(i===16)continue;
   const bootstrap=require('../src/main/codex-runtime/narrativeBootstrap');
   assert(bootstrap.staged(s));
   const chosen='character:guest-17';
   const value=await bootstrap.prepare({s,run,input:{request:run.requestText},key:'setup',
    async concurrent(items,_limit,fn){await Promise.all(items.map(fn));},
    async call(_key,profile,input){
     if(profile==='setup'){
      assert.equal(input.cast.length,17);
      assert.deepEqual(input.context.actors,[]);
      const byRole=input.cast.find(person=>person.role==='当值门房');
      return {participants:[{characterRef:byRole.characterRef,selfFacts:[],subjectiveBaseline:[]}]};
     }
     assert.deepEqual(input.context.actors.map(p=>p.characterRef),[chosen]);
     return {characterRef:chosen,selfFacts:[],subjectiveBaseline:[]};
    }});
   assert.deepEqual(value.participants.map(p=>p.characterRef),[chosen]);
   assert.deepEqual(s.context.actors.map(p=>p.characterRef),[chosen]);
  }
  await data.writeCharacter(entry.dir,{id:'night',name:'夜',role:'巡夜更夫'});
  await data.writeCharacter(entry.dir,{id:'night-two',name:'夜',role:'回乡旅人'});
  const atNight=await rp.createSession({...run,requestText:'门卫深夜敲门。'});
  assert.equal(atNight.context.useDirectoryCast,true);
  assert.deepEqual(atNight.context.actors,[]);
  const atNightCast=require('../src/main/codex-runtime/writingContext').castCandidates(atNight.context);
  assert(atNightCast.some(actor=>actor.role==='当值门房'));
  assert.equal(atNightCast.filter(actor=>actor.name==='夜').length,2);
  const boundNight=await rp.createSession({...run,requestText:'夜独自巡更。',taskConstraints:{...run.taskConstraints,participantCharacterRefs:['character:night']}});
  assert.deepEqual(boundNight.context.actors.map(actor=>actor.characterRef),['character:night']);
  const mixed=await rp.createSession({...run,requestText:'来客甲01和当值门房交谈。'});
  const mixedCast=require('../src/main/codex-runtime/writingContext').castCandidates(mixed.context);
  assert.deepEqual(new Set(mixedCast.map(actor=>actor.characterRef)),new Set(['character:guest-1','character:guest-17']));
  assert.equal(mixedCast.find(actor=>actor.characterRef==='character:guest-17').role,'当值门房');
  const autoRun={...run,executionMode:'auto_roleplay',requestText:'来客甲01和当值的那位门房交谈。'},auto=await rp.createSession(autoRun),stop=new Error('planner reached');
  await assert.rejects(prepareAutomatic({s:auto,run:autoRun,controller:new AbortController(),live(){},async checkpoint(){},service:{async runOneShot(options){
   assert.equal(options.purpose,'automatic_interaction_plan');
   assert(options.text.includes('character:guest-17'));assert(options.text.includes('当值门房'));
   throw stop;
  }}}),error=>error===stop);
 }finally{await fs.rm(temp,{recursive:true,force:true});}
});

test('resume checks older chapters after actual reads and excludes new directory entries from dependencies',async()=>{
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),'mana-source-dependencies-'));process.env.MANA_USER_DATA_ROOT=path.join(temp,'data');
 try{
  const data=require('../src/main/store/novelData'),entry=await require('../src/main/store/novels').createNovel({title:'读取依赖',dir:path.join(temp,'novel')});
  for(let i=1;i<=4;i++)await data.writeChapterWithMeta(entry.dir,'chapter-00'+i+'.md','第'+i+'回原文。',{}, {baseContent:''});
  const run={runId:'deps',conversationId:'c',entry,executionMode:'auto_roleplay',requestText:'写下一回。',items:[],taskConstraints:require('../src/main/codex-runtime/taskLedger').normalizeTaskConstraints({targetResourceRefs:['chapter:chapter-005.md']})};
  const s=await rp.createSession(run),runtime=require('../src/main/codex-runtime/narrativeRuntime');
  const consumed='chapter:chapter-001.md',unread='chapter:chapter-002.md';
  assert.equal(runtime.sourceDirectory(s.context).find(source=>source.resourceRef===unread).preview,'');
  await runtime.readForDirector(s,run,{resourceRefs:[consumed],cursor:0});
  await data.writeCharacter(entry.dir,{id:'new',name:'新角色'});
  await data.writeChapterWithMeta(entry.dir,'chapter-002.md','未使用的旧章改动。',{}, {baseContent:'第2回原文。'});
  assert.equal(await currentSources(s,entry),true);
  await assert.rejects(runtime.readForDirector(s,run,{resourceRefs:[unread],cursor:0}),{code:'roleplay_sources_changed'});
  await data.writeChapterWithMeta(entry.dir,'chapter-001.md','已使用的旧章改动。',{}, {baseContent:'第1回原文。'});
  assert.equal(await currentSources(s,entry),false);
 }finally{await fs.rm(temp,{recursive:true,force:true});}
});

test('the roleplay candidate limit counts actual writes and preserves verification for unchanged memories',async()=>{
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),'mana-roleplay-write-limit-'));process.env.MANA_USER_DATA_ROOT=path.join(temp,'data');
 try{
  const data=require('../src/main/store/novelData'),entry=await require('../src/main/store/novels').createNovel({title:'批量上限',dir:path.join(temp,'novel')});
  const ref='chapter:chapter-001.md',ids=Array.from({length:65},(_,i)=>'actor-'+i),participants=ids.map(id=>'character:'+id);
  await data.writeChapterWithMeta(entry.dir,'chapter-001.md','原文。',{}, {baseContent:''});
  for(const id of ids){
   await data.writeCharacter(entry.dir,{id,name:id});
   await data.writeCharacterMemory(entry.dir,{schemaVersion:1,characterId:id,lastUpdatedChapterRef:'',factsKnown:[],emotionalMemory:[],relationshipDeltas:[],unresolvedIntentions:[],privateMisbeliefs:[]});
  }
  const normalize=require('../src/main/codex-runtime/taskLedger').normalizeTaskConstraints;
  const run={runId:'limit',conversationId:'c',entry,novelId:entry.id,executionMode:'roleplay',requestText:'群像场景。',items:[],taskConstraints:normalize({targetResourceRefs:[ref],participantCharacterRefs:participants,participantScopeFixed:true,memoryUpdateRequired:false}),explicitTaskConstraints:{memoryUpdateRequired:false}};
  const noMemory=await rp.createSession(run);
  assert.equal(noMemory.context.actors.length,65);
  assert.equal(noMemory.taskConstraints.memoryUpdateRequired,false);
  noMemory.participants=participants.map(characterRef=>({characterRef}));
  noMemory.boundParticipantRefs=participants;
  assert.deepEqual(require('../src/main/codex-runtime/automaticRoleplay').candidateParticipants(noMemory,run.taskConstraints),participants);
  const memoryRefs=ids.map(id=>'character-memory:'+id);
  const scope=normalize({targetResourceRefs:[ref],participantCharacterRefs:participants,participantScopeFixed:true,memoryParticipantCount:65,memoryUpdateRequired:true,atomicMemoryWithChapter:true,requiredWriteResourceRefs:memoryRefs,memoryScopeBound:true});
  const {readResource}=require('../src/main/mcp/novelResources'),resources=await Promise.all([ref,...memoryRefs].map(resourceRef=>readResource(entry,resourceRef)));
  const {syncNativeNovelWorkspace}=require('../src/main/codex-runtime/nativeNovelWorkspace'),workspace=await syncNativeNovelWorkspace(entry,path.join(temp,'workspaces'));
  const store=require('../src/main/store/roleplaySessions'),sessions=require('../src/main/store/chatRuns');
  const {prepareNovelPatch}=require('../src/main/mcp/writingTools'),ctx={novel:entry,novelDir:entry.dir,expectedRunId:run.runId};
  const snapshot={...run,entry:undefined,status:'running',workspaceRoot:workspace.root,roleplay:{id:noMemory.id}};
  Object.assign(noMemory,{status:'ready',craftContract:null,chapterResourceRef:ref,candidate:{revision:1,contents:{[ref]:'候选正文。\n'}}});
  await store.save(noMemory);
  await sessions.save(snapshot);
  const chapterOnly=await prepareNovelPatch({roleplaySessionId:noMemory.id,roleplayRevision:1},ctx);
  assert.equal(chapterOnly.preparedOnly,true);
  assert.deepEqual(chapterOnly.resources.map(resource=>resource.resourceRef),[ref]);
  const s={...noMemory,id:require('node:crypto').randomUUID(),taskConstraints:scope,candidate:{revision:1,contents:Object.fromEntries(resources.map(r=>[r.resourceRef,r.resourceRef===ref?'候选正文。\n':r.content]))}};
  await store.save(s);
  await sessions.save({...await sessions.get(run.runId),taskConstraints:scope,roleplay:{id:s.id}});
  const result=await prepareNovelPatch({roleplaySessionId:s.id,roleplayRevision:1},ctx);
  assert.equal(result.preparedOnly,true);
  assert.equal(result.resources.filter(r=>r.mode==='verify').length,65);
  assert.equal((result.patch.match(/\*\*\* Update File:/gu)||[]).length,1);
  for(const memoryRef of memoryRefs.slice(0,64)){
   const memory=JSON.parse(s.candidate.contents[memoryRef]);memory.lastUpdatedChapterRef=ref;
   s.candidate.contents[memoryRef]=JSON.stringify(memory)+'\n';
  }
  s.candidate.revision++;s.revision++;await store.save(s);
  await assert.rejects(prepareNovelPatch({roleplaySessionId:s.id,roleplayRevision:2},ctx),{code:'invalid_change_count'});
 }finally{await fs.rm(temp,{recursive:true,force:true});}
});


test('opening routing preserves compatible old checkpoints and detects old implicit future context',()=>{
 const editor='chapter:chapter-001.md',later='chapter:chapter-002.md';
 const frozen={protocolVersion:7,taskConstraints:{},context:{editorResourceRef:editor,recentChapterRefs:[editor],sharedSources:[{resourceRef:editor}]}};
 assert.equal(rp.chapterHistoryCompatible(frozen),true);
 const legacyFuture={...frozen,context:{...frozen.context,recentChapterRefs:[editor,later],sharedSources:[{resourceRef:editor},{resourceRef:later}]}};
 assert.equal(rp.chapterHistoryCompatible(legacyFuture),false);
 assert.equal(rp.chapterHistoryCompatible({...legacyFuture,taskConstraints:{targetResourceRefs:[later]}}),true);
 assert.equal(rp.chapterHistoryCompatible({...legacyFuture,context:{...legacyFuture.context,chapterHistoryBounded:true}}),true);
 const missing='chapter:chapter-001a.md';
 const missingContext={...legacyFuture.context,chapterHistoryBounded:true,sharedSources:[...legacyFuture.context.sharedSources,{resourceRef:missing,exists:false}]};
 assert.equal(rp.chapterHistoryCompatible({...frozen,taskConstraints:{targetResourceRefs:[missing]},context:missingContext}),false);
 assert.equal(rp.chapterHistoryCompatible({...frozen,taskConstraints:{targetResourceRefs:[missing]},context:{...missingContext,recentChapterRefs:[editor]}}),true);

});

test('rejected directory-cast candidate can bind a later author note to an accepted entrant',async()=>{
 const {s,run,service,temp}=await scenario({admit:true,directoryCast:true});
 try{
  assert.equal(s.status,'ready',s.error);assert(s.context.useDirectoryCast);
  const entrant='ephemeral:nurse',followup='保留刚才奶娘丙说过的话，只调整这段的文字。';
  assert(s.participants.some(p=>p.characterRef===entrant));
  assert(!s.context.characterDirectory.some(p=>p.characterRef===entrant));
  const history=require('../src/main/store/chatHistory'),runs=require('../src/main/store/chatRuns'),store=require('../src/main/store/roleplaySessions');
  const thread=await history.createThread({novelId:run.entry.id,title:'被拒草稿的续办'});
  await history.appendMessage(thread.id,{id:'original-user',role:'user',content:s.requestText});
  await history.appendMessage(thread.id,{id:'original-assistant',role:'assistant',content:'候选被拒',runtimeTaskRunId:run.runId});
  s.conversationId=thread.id;s.revision++;await store.save(s);
  await runs.save({...run,entry:undefined,conversationId:thread.id,status:'completed',userRejection:true,roleplay:summary(s)});
  const next={...run,runId:'continued',conversationId:thread.id,requestText:followup,roleplay:null};
  const inherited=await rp.inherit(service,next);
  assert.equal(inherited.continuationOf.sessionId,s.id);
  assert.deepEqual(inherited.events,s.events);
  assert(inherited.previousCandidate);
  const raw=structuredClone(Object.entries(s.outputs).find(([key])=>key.startsWith('requirements:'))[1]);
  raw.requirements.push({...raw.requirements[0],key:'preserve-entrance',sourceIndex:1,quote:followup,subjectRefs:[entrant],objectRefs:[],kind:'prohibition',strength:'direction'});
  const foreign=structuredClone(raw);foreign.requirements.at(-1).subjectRefs=['ephemeral:never-admitted'];
  assert.throws(()=>rp.validateStartHandoff(inherited,foreign),{code:'plot_requirements_invalid'});
  const proposed={...inherited,participants:[...inherited.participants,{characterRef:'ephemeral:never-admitted',name:'未接受的人'}]};
  assert.throws(()=>rp.validateStartHandoff(proposed,foreign),{code:'plot_requirements_invalid'});
  service.activeRuns.set(next.runId,next);
  let delivered;
  service.runOneShot=async options=>{
   if(options.purpose!=='roleplay_requirements')throw Error('test ends after requirements');
   delivered=JSON.parse(options.text);
   return {text:JSON.stringify(raw)};
  };
  await rp.execute(service,next,inherited,new AbortController());
  assert(delivered?.cast.some(actor=>actor.characterRef===entrant&&actor.name==='奶娘丙'),JSON.stringify(delivered?.cast));
  assert.equal(inherited.plotRequirements.requirements.at(-1).source.sourceIndex,1);
  assert.deepEqual(inherited.plotRequirements.requirements.at(-1).subjectRefs,[entrant]);
  assert.deepEqual(inherited.events,s.events);
  assert.equal((await store.get(s.id)).plotRequirements.id,s.plotRequirements.id);
  assert.equal(rp.validateStartHandoff(inherited,raw).id,inherited.plotRequirements.id);
 }finally{await fs.rm(temp,{recursive:true,force:true});}
});

test('opening count mismatch repairs in the same director before any private preparation',async()=>{
 const result=await scenario({directoryCast:true,repairOpeningCount:true});
 try{
  assert.equal(result.s.status,'ready',result.s.error);
  assert.deepEqual(result.s.participants.map(person=>person.characterRef),['character:a','character:b']);
  assert.equal(result.calls.filter(call=>call.purpose==='roleplay_setup').length,1);
  assert.equal(result.calls.filter(call=>call.purpose==='roleplay_setup_personal').length,2);
 }finally{await fs.rm(result.temp,{recursive:true,force:true});}
});


test('opening count cannot publish a half-correct result or bypass contradictory bound scope',async()=>{
 for(const options of [{directoryCast:true,rejectUncorrectedOpening:true},{conflictingOpeningCount:true}]){
  const result=await scenario(options);
  try{
   const {s,calls}=result;
   assert.equal(s.status,'failed',s.error);
   assert.equal(s.errorCode,options.conflictingOpeningCount?'participant_count_mismatch':'roleplay_opening_selection_invalid');
   assert.equal(s.narrativeState.revision,0);
   assert(!calls.some(call=>call.purpose==='roleplay_setup_personal'||call.purpose==='roleplay_actor'));
   if(options.conflictingOpeningCount)assert(!calls.some(call=>call.purpose==='roleplay_setup'));
   assert.equal(summary(s).canContinue,!options.conflictingOpeningCount);
  }finally{await fs.rm(result.temp,{recursive:true,force:true});}
 }
});


test('zero memory writes still allow declared actors to complete an opening',async()=>{
 const result=await scenario({zeroMemoryParticipants:true});
 try{
  assert.equal(result.s.status,'ready',result.s.error);
  assert.equal(result.actors,2);
  assert.equal(result.s.taskConstraints.memoryParticipantCount,0);
  assert.deepEqual(Object.keys(result.s.candidate.contents),['chapter:chapter-001.md']);
 }finally{await fs.rm(result.temp,{recursive:true,force:true});}
});

test('automatic theatre can choose a two-person subset of the parent three-person cast',async()=>{
 const result=await scenario({automatic:true,automaticSubset:true});
 try{
  const {s}=result;
  assert.equal(s.status,'ready',s.error);
  assert.equal(s.taskConstraints.memoryParticipantCount,3);
  assert.equal(s.theatres.length,2);
  for(const item of s.theatres){
   assert.equal(item.session.taskConstraints.memoryParticipantCount,null);
   assert.deepEqual(item.session.participants.map(p=>p.characterRef),['character:a','character:b']);
  }
 }finally{await fs.rm(result.temp,{recursive:true,force:true});}
});

test('two parent continuations gate the same unfinished opening without repeating its inputs',async()=>{
 const result=await scenario({directoryCast:true,captureOpening:true});
 try{
  const {openingCheckpoint,run}=result;
  assert(openingCheckpoint?.pendingNarrative.opening);
  assert(openingCheckpoint.consumedSources.includes('chapter:chapter-000.md'));
  const pending=openingCheckpoint.pendingNarrative.opening,calls=[];
  const store=require('../src/main/store/roleplaySessions'),runs=require('../src/main/store/chatRuns'),history=require('../src/main/store/chatHistory');
  const thread=await history.createThread({novelId:run.entry.id,title:'开场核验中断'});
  async function record(owner,session){
   await history.appendMessage(thread.id,{id:owner.runId+'-user',role:'user',content:owner.requestText});
   await history.appendMessage(thread.id,{id:owner.runId+'-assistant',role:'assistant',content:'开场核验时中断',runtimeTaskRunId:owner.runId});
   await store.save(session);
   await runs.save({...owner,entry:undefined,status:'interrupted',roleplay:summary(session)});
  }
  const original={...run,conversationId:thread.id,roleplay:null};
  const checkpoint={...openingCheckpoint,conversationId:thread.id,revision:result.s.revision+1,status:'interrupted'};
  await record(original,checkpoint);
  let previous=original;
  for(const ordinal of [1,2,3]){
   const owner={...original,runId:'opening-recovery-'+ordinal,userMessageId:'recovery-user-'+ordinal,continuedFromRunId:previous.runId,requestText:'继续未完成任务，保留已保存内容，只处理尚未完成的部分。'};
   const controller=new AbortController();let recovered;
   const reviewKey='state-review:'+pending.hash;
   const service={activeRuns:new Map([[owner.runId,owner]]),runRecords:new Map(),_emitEvent(){},async _checkpointRun(){
    if(ordinal===2&&recovered?.narrativeReviews?.[reviewKey]?.decision==='ready'&&recovered.pendingNarrative.opening)controller.abort();
   },async runOneShot(options){
    const input=JSON.parse(options.text);
    calls.push({profile:options.purpose,openingId:input.candidate?.id});
    if(options.purpose==='roleplay_resolution_review'&&input.stage==='opening'){
     if(ordinal===1){controller.abort();throw Error('opening review interrupted');}
     assert.equal(ordinal,2,'persisted ready review must not call another model');
     return {text:JSON.stringify({decision:'ready',feedback:'',issues:[]})};
    }
    throw Error('test ends before further enactment');
   }};
   recovered=await rp.inherit(service,owner);
   assert.equal(recovered.pendingNarrative.opening.id,pending.id);
   assert(sourceDependencies(recovered).some(source=>source.resourceRef==='chapter:chapter-000.md'));
   await rp.execute(service,owner,recovered,controller);
   if(ordinal<3){
    assert.equal(recovered.status,'interrupted');
    assert.equal(recovered.pendingNarrative.opening.id,pending.id);
    assert.equal(recovered.narrativeState.revision,pending.baseRevision);
    if(ordinal===2)assert.equal(recovered.narrativeReviews[reviewKey].decision,'ready');
    await record(owner,recovered);
   }else{
    assert(recovered.narrativeState.journal.some(entry=>entry.id===pending.id));
    assert.equal(recovered.personalBaselineReviewed,true);
   }
   previous=owner;
  }
  assert.deepEqual(calls.filter(call=>call.openingId),[{profile:'roleplay_resolution_review',openingId:pending.id},{profile:'roleplay_resolution_review',openingId:pending.id}]);
  assert(!calls.some(call=>call.profile==='roleplay_requirements'||call.profile==='roleplay_setup'||call.profile==='roleplay_setup_personal'));
  await result.data.writeChapterWithMeta(run.entry.dir,'chapter-000.md','被改写的较早依据。',{}, {baseContent:'较早开场依据。'});
  const blocked={...previous,runId:'opening-recovery-stale',roleplay:null};
  assert.equal(await rp.inherit({runRecords:new Map()},blocked),null);
  assert.match(blocked.roleplayRestartReason,/正式资料版本已变化/);
 }finally{await fs.rm(result.temp,{recursive:true,force:true});}
});

test('successive user continuations receive fresh opening retries after exhausted review',async()=>{
 const result=await scenario({directoryCast:true,rejectOpening:true,captureOpening:'exhausted-review'});
 try{
  const {s,run,entry,openingCheckpoint}=result;
  assert.equal(s.status,'paused');assert.equal(s.openingRepairAttempt,2);
  const store=require('../src/main/store/roleplaySessions'),runs=require('../src/main/store/chatRuns'),history=require('../src/main/store/chatHistory');
  const thread=await history.createThread({novelId:entry.id,title:'开场耗尽后主动续办'});
  async function record(owner,session){
   await history.appendMessage(thread.id,{id:owner.runId+'-user',role:'user',content:owner.requestText});
   await history.appendMessage(thread.id,{id:owner.runId+'-assistant',role:'assistant',content:'开场待修订',runtimeTaskRunId:owner.runId});
   await store.save(session);await runs.save({...owner,entry:undefined,roleplay:summary(session),status:'interrupted'});
  }
  let prior={...run,conversationId:thread.id,roleplay:null};
  const lastRejected=openingCheckpoint.pendingNarrative.opening;
  const rejectedKey='state-review:'+lastRejected.hash;
  assert.equal(openingCheckpoint.narrativeReviews[rejectedKey].decision,'revise');
  const interrupted={...openingCheckpoint,conversationId:thread.id,revision:s.revision+1,status:'interrupted'};
  await record(prior,interrupted);
  for(const attempt of [1,2]){
   const owner={...prior,runId:'opening-resume-'+attempt,userMessageId:'opening-user-'+attempt,roleplay:null,continuedFromRunId:prior.runId,requestText:'继续未完成任务，保留已保存内容，只处理尚未完成的部分。'};
   let reviewed=0;const decisions=[];
   const service={activeRuns:new Map([[owner.runId,owner]]),runRecords:new Map(),_emitEvent(){},async _checkpointRun(){},async runOneShot(options){
    const input=JSON.parse(options.text);
    if(options.purpose==='roleplay_resolution_review'&&input.stage==='opening'){
     reviewed++;const accepted=attempt===2&&reviewed===3;
     decisions.push({id:input.candidate.id,accepted});
     return {text:JSON.stringify(accepted?{decision:'ready',feedback:'',issues:[]}:{decision:'revise',feedback:'开场仍须调整',issues:[{targetId:input.candidate.id,owner:'director',sourceIds:[],revisionGoal:'修正开场'}]})};
    }
    if(['roleplay_setup','roleplay_setup_personal'].includes(options.purpose))return result.service.runOneShot(options);
    throw Error('test stops after opening');
   }};
   const resumed=await rp.inherit(service,owner);
   await rp.execute(service,owner,resumed,new AbortController());
   assert.equal(reviewed,3,'the new parent can use the full bounded opening attempt budget');
   assert.equal(new Set(decisions.map(item=>item.id)).size,3);
   assert(!decisions.some(item=>item.id===lastRejected.id));
   assert.equal(resumed.narrativeReviews[rejectedKey].decision,'revise');
   if(attempt===1){
    assert.equal(resumed.status,'paused');
    assert.equal(resumed.narrativeState.revision,0);
    owner.roleplay=summary(resumed);
    await runs.save({...owner,entry:undefined,status:'running'});
    const host=rp.attachHost(service);
    try{
     assert.equal((await rp.request(owner,'start')).status,'paused');
     assert.equal(reviewed,3);
    }finally{host.stop();await host.settled();}
    await record(owner,resumed);
   }else{
    assert.deepEqual(decisions.map(item=>item.accepted),[false,false,true]);
    assert.deepEqual(resumed.narrativeState.journal.map(entry=>entry.id),[decisions[2].id]);
   }
   prior=owner;
  }
  assert.deepEqual((await store.get(s.id)).pendingNarrative.opening,lastRejected);
 }finally{await fs.rm(result.temp,{recursive:true,force:true});}
});

test('explicit global replay preserves the requested prefix before applying an added author requirement',async()=>{
 const result=await scenario({twoScenes:true});
 try{
  const {s,run,entry}=result;
  assert.equal(s.status,'ready',s.error);assert.equal(s.round,2);
  const store=require('../src/main/store/roleplaySessions'),runs=require('../src/main/store/chatRuns'),history=require('../src/main/store/chatHistory');
  const thread=await history.createThread({novelId:entry.id,title:'指定第二轮重演'});
  const prior={...s,conversationId:thread.id,revision:s.revision+1,status:'paused',needsReplay:true,replayFromRound:1,error:'旧复核建议从第一轮重演'};
  await store.save(prior);
  await history.appendMessage(thread.id,{id:'prior-user',role:'user',content:s.requestText});
  await history.appendMessage(thread.id,{id:'prior-assistant',role:'assistant',content:'等待确认重演范围',runtimeTaskRunId:run.runId});
  await runs.save({...run,entry:undefined,conversationId:thread.id,status:'interrupted',roleplay:summary(prior)});
  const text='保留第一轮，从第二轮重演。第二轮甲不得透露账本位置。';
  const owner={...run,runId:'global-replay-parent',userMessageId:'replay-user',conversationId:thread.id,continuedFromRunId:run.runId,requestText:text,roleplay:null,status:'running'};
  await runs.save({...owner,entry:undefined});
  const raw=structuredClone(Object.entries(s.outputs).find(([key])=>key.startsWith('requirements:'))[1]);
  raw.requirements.push({...raw.requirements[0],key:'new-limit',quote:'第二轮甲不得透露账本位置。',sourceIndex:1,subjectRefs:['character:a'],objectRefs:[],kind:'prohibition',meaning:'甲不得在第二轮透露账本位置'});
  let directorInput;
  const service={activeRuns:new Map([[owner.runId,owner]]),runRecords:new Map(),_emitEvent(){},async _checkpointRun(){},async runOneShot(options){
   assert.equal(options.purpose,'roleplay_director','the retained opening and explicit author handoff need no repeated model calls');
   directorInput=JSON.parse(options.text);
   throw Error('test stops before the replayed round is adjudicated');
  }};
  const host=rp.attachHost(service);
  try{
   const plain={...owner,runId:'global-replay-without-correction',requestText:'继续未完成任务，保留已保存内容，只处理尚未完成的部分。'};
   service.activeRuns.set(plain.runId,plain);
   await runs.save({...plain,entry:undefined});
   await assert.rejects(rp.request(plain,'start',{fromRound:2}),{code:'roleplay_feedback_required'});
   assert.equal(plain.roleplay,null);
   await rp.request(owner,'start',{fromRound:2,plotRequirements:raw});
   await host.settled();
   const resumed=await store.get(owner.roleplay.id);
   assert.equal(resumed.continuationOf.sessionId,prior.id);
   assert.deepEqual(resumed.events,prior.events.filter(event=>event.round<2));
   assert.deepEqual(resumed.narrativeState.journal,prior.narrativeState.journal.filter(item=>item.round<2));
   assert.equal(resumed.round,1);
   assert.equal(resumed.scene,'第二场');
   assert.equal(resumed.needsReplay,false);
   assert.deepEqual(resumed.invalidations.map(record=>record.fromRound),[2]);
   const limit=directorInput.plotRequirements.requirements.find(item=>item.key==='new-limit');
   assert.equal(limit.source.sourceIndex,1);assert.deepEqual(limit.subjectRefs,['character:a']);
   assert.equal(limit.quote,'第二轮甲不得透露账本位置。');
   assert.deepEqual((await store.get(prior.id)).events,prior.events);
  }finally{host.stop();await host.settled();}
 }finally{await fs.rm(result.temp,{recursive:true,force:true});}
});

for(const mode of ['directions-only','accepted-fact','withdrawn-node'])test('global explicit replay interrupted again replaces unfinished proposals ('+mode+')',async()=>{
 const retainFact=mode==='accepted-fact';
 const result=await scenario({continuityPauses:true,globalRetarget:mode});
 try{
  const {s,calls}=result;
  assert.equal(s.status,'interrupted',s.error);
  const prefix=structuredClone(s.narrativeState.journal);
  const replay=await stagePausedContinuation(result,'first-global-retarget',{requestText:retargetFirst,replayArgs:{fromRound:interruptedRound}});
  const controller=new AbortController();
  interruptAtRoundCheckpoint(replay.service,replay.run,controller,retainFact?'approval':'proposal');
  await rp.execute(replay.service,replay.run,replay.s,controller);
  assert.equal(replay.s.status,'interrupted',replay.s.error);
  const abandoned=replay.s.rounds.at(-1);
  if(mode==='withdrawn-node')assert.equal(replay.s.plotProgress.find(progress=>progress.nodeId==='withdrawn')?.status,'pending');
  assert.equal(abandoned.proposals['character:a'].steps[0].text,'我先烧掉旧账页。');
  const prepared=replay.s.narrativeState.journal.at(-1);
  assert.equal(prepared.key,'prepare:'+interruptedRound);
  assert.deepEqual(replay.s.narrativeState.journal.slice(0,-1),prefix);
  const final=await stagePausedContinuation(replay,'second-global-retarget',{requestText:retargetSecond});
  final.service._checkpointRun=async()=>{};
  const start=calls.length;
  await rp.execute(final.service,final.run,final.s,new AbortController());
  const done=final.s;
  assert.equal(done.status,'ready',done.error);
  assert.deepEqual(done.narrativeState.journal.slice(0,prefix.length),prefix);
  assert.equal(done.narrativeState.journal.some(entry=>entry.id===prepared.id),retainFact,'only preparation with an accepted external fact may remain');
  assert.equal(done.events.filter(event=>event.description==='门外下起了雨。').length,Number(retainFact));
  if(mode==='withdrawn-node'){
   assert(done.plotPlan.some(node=>node.mandatory));
   assert(!done.plotPlan.some(node=>node.id==='withdrawn'));
   assert(done.plotProgress.every(progress=>progress.nodeId!=='withdrawn'&&progress.status==='completed'));
  }
  assert.equal(done.rounds[interruptedRound-1].proposals['character:a'].steps[0].text,'我先封存账页。');
  assert(!done.rounds.some(round=>round.proposals['character:a']?.proposalId===abandoned.proposals['character:a'].proposalId));
  assert(!calls.slice(start).some(call=>/^roleplay_setup/u.test(call.purpose)));
  const actorCalls=calls.slice(start).filter(call=>call.purpose==='roleplay_actor');
  assert.equal(actorCalls.length,retainFact?1:2);
  assert(actorCalls.every(call=>!call.text.includes('烧掉旧账页')));
  if(retainFact){
   assert.equal(done.invalidations.at(-1).reason,'author_contract_changed');
   const receiptFor=(session,ref)=>session.sourceDeliveries.find(item=>item.result.structuredContent.resourceRef===ref);
   const accepted=receiptFor(replay.s,'chapter:chapter-000a.md');
   const stale=receiptFor(replay.s,'chapter:chapter-000.md');
   assert(accepted&&stale&&accepted.executionRunId!==stale.executionRunId);
   assert.deepEqual(receiptFor(done,'chapter:chapter-000a.md'),accepted);
   assert.equal(receiptFor(done,'chapter:chapter-000.md'),undefined);
   assert(done.calls.find(call=>call.runId===stale.executionRunId)?.invalidated);
   assert(!done.calls.find(call=>call.runId===accepted.executionRunId)?.invalidated);
   assert(final.run.items.some(item=>item.id===accepted.id));
   assert(!final.run.items.some(item=>item.id===stale.id));
  }else{
   assert.deepEqual(done.invalidations.map(record=>record.fromRound),[interruptedRound,interruptedRound]);
   assert(done.calls.some(call=>call.key==='actor:'+interruptedRound+':character:a'&&call.invalidated));
   assert.equal(done.narrativeState.journal.filter(entry=>entry.key==='prepare:'+interruptedRound).length,1);
  }
  assert.match(done.candidate.contents[done.chapterResourceRef],/封存账页/u);
  assert.match(done.candidate.contents['character-memory:a'],/封存账页/u);
  assert(!JSON.stringify(done.candidate.contents).includes('烧掉旧账页'));
  const persisted=await require('../src/main/store/roleplaySessions').get(replay.s.id);
  assert.equal(persisted.rounds.at(-1).proposals['character:a'].steps[0].text,'我先烧掉旧账页。');
 }finally{await fs.rm(result.temp,{recursive:true,force:true});}
});

test('global rewind retires only source deliveries from the superseded round',async()=>{
 const result=await scenario({twoScenes:true,lateReplaySource:true});
 try{
  const {s,run}=result;
  assert.equal(s.status,'ready',s.error);
  const deliveryFor=(session,ref)=>session.sourceDeliveries.find(item=>item.result.structuredContent.resourceRef===ref);
  const first=deliveryFor(s,'chapter:chapter-000a.md'),second=deliveryFor(s,'chapter:chapter-000.md');
  assert(first&&second);assert.notEqual(first.executionRunId,second.executionRunId);
  const replay=structuredClone(s),runView={items:structuredClone(run.items)};
  rp.rewindFromRound(replay,2);
  const deliveries=require('../src/main/codex-runtime/narrativeDeliveries');
  deliveries.publish(replay,runView);
  assert.deepEqual(replay.events,s.events.filter(event=>event.round<2));
  assert.deepEqual(deliveryFor(replay,'chapter:chapter-000a.md'),first);
  assert.equal(deliveryFor(replay,'chapter:chapter-000.md'),undefined);
  assert(runView.items.some(item=>item.id===first.id));
  assert(!runView.items.some(item=>item.id===second.id));
  assert(replay.calls.find(call=>call.runId===second.executionRunId).invalidated);
  assert(!Object.keys(replay.outputBindings).some(key=>key.startsWith('direct:2')));
  assert(sourceDependencies(replay).some(source=>source.resourceRef==='chapter:chapter-000.md'));
  assert.equal(deliveryFor(s,'chapter:chapter-000.md').id,second.id);
  deliveries.record(replay,runView,[second.result.structuredContent],{runId:'fresh-replay-read'});
  assert.equal(deliveryFor(replay,'chapter:chapter-000.md').executionRunId,'fresh-replay-read');
  assert(runView.items.some(item=>item.id===second.id&&item.executionRunId==='fresh-replay-read'));
 }finally{await fs.rm(result.temp,{recursive:true,force:true});}
});

test('whole-scene and whole-chapter replay retire old source receipts and output bindings',async()=>{
 for(const options of [{twoScenes:true,lateReplaySource:true},{automatic:true,deliveryEvidence:true,lateReplaySource:true}]){
  const result=await scenario(options);
  try{
   const {s,run}=result;
   assert.equal(s.status,'ready',s.error);
   assert(s.sourceDeliveries?.length);
   assert(Object.keys(s.outputBindings||{}).length);
   const ids=new Set(s.sourceDeliveries.map(item=>item.id));
   if(options.automatic)assert(s.theatres.some(item=>item.session.sourceDeliveries?.length));
   const replay=structuredClone(s),runView={items:structuredClone(run.items)};
   runView.items.push({id:'prior-native-read',type:'mcpToolCall'});
   rp.applyContinuationReplay(replay,{replay:true,feedback:'从开场重新演绎'},true);
   require('../src/main/codex-runtime/narrativeDeliveries').publish(replay,runView);
   assert.deepEqual(replay.sourceDeliveries,[]);
   assert(!runView.items.some(item=>ids.has(item.id)));
   assert(runView.items.some(item=>item.id==='prior-native-read'));
   assert.deepEqual(replay.outputBindings,{});
   assert.deepEqual(sourceDependencies(replay),sourceDependencies(s));
   assert.equal(replay.round,0);assert.deepEqual(replay.events,[]);
   assert(s.sourceDeliveries.length);assert(s.round>0);
   if(options.automatic)assert(replay.automaticHistory.at(-1).theatres.some(item=>item.session.sourceDeliveries?.length));
  }finally{await fs.rm(result.temp,{recursive:true,force:true});}
 }
});

test('a stopped main turn before the theatre tool preserves the latest playable checkpoint and queued directions',async()=>{
 const result=await scenario({twoScenes:true});
 try{
  const {s,run,entry}=result,history=require('../src/main/store/chatHistory'),runs=require('../src/main/store/chatRuns'),store=require('../src/main/store/roleplaySessions');
  const thread=await history.createThread({novelId:entry.id,title:'重演中再次修改'});
  const taskId='retarget-task';
  const note='第二场乙先把门关上。',latest='第二轮甲把账册留在门边。';
  const first={...run,conversationId:thread.id,taskId,roleplay:summary(s),status:'interrupted'};
  s.conversationId=thread.id;s.userDirections=[latest];s.feedback.push(latest);s.revision++;await store.save(s);
  const planning={...first,continuedFromRunId:first.runId,runId:'planning',userMessageId:'planning-user',turnId:'main-turn',roleplay:null,requestText:note,savedResources:[]};
  for(const item of [first,planning]){
   await history.appendMessage(thread.id,{id:item.userMessageId||item.runId+'-user',role:'user',content:item.requestText});
   await history.appendMessage(thread.id,{id:item.runId+'-assistant',role:'assistant',content:'已停止',runtimeTaskRunId:item.runId});
   await runs.save({...item,entry:undefined});
  }
  const runNext={...planning,runId:'after-planning',userMessageId:'latest-user',continuedFromRunId:planning.runId,requestText:latest,status:'running'};
  let requirementSources;
  await runs.save({...runNext,entry:undefined});
  const service={runRecords:new Map(),activeRuns:new Map([[runNext.runId,runNext]]),_emitEvent(){},async _checkpointRun(){},async runOneShot(options){
   assert.equal(options.purpose,'roleplay_requirements');
   requirementSources=JSON.parse(options.text).sources;
   throw Error('test stops after reading the actual requirement packet');
  }};
  const ordinaryContinue={...runNext,requestText:'继续未完成任务，保留已保存内容，只处理尚未完成的部分。'};
  const queued=await rp.inherit(service,ordinaryContinue,{replayArgs:{fromRound:2}});
  assert.deepEqual(queued.userDirections,[latest,note]);
  assert.equal(queued.proseFeedback.at(-1),note);
  const host=rp.attachHost(service);
  try{await rp.request(runNext,'start',{fromRound:2});await host.settled();}
  finally{host.stop();await host.settled();}
  const resumed=await store.get(runNext.roleplay.id);
  assert.deepEqual(requirementSources,[s.requestText,latest,note,latest]);
  assert.equal(resumed.continuationOf.sessionId,s.id);
  assert.equal(resumed.round,1);
  assert.deepEqual(resumed.events,s.events.filter(event=>event.round===0||event.round===1));
  assert.deepEqual(resumed.userDirections,[latest,note,latest]);
  assert.equal(resumed.candidate,null);
  assert.equal((await store.get(s.id)).round,2);
  for(const change of [{executionMode:'ordinary',taskConstraints:{}},{taskId:'another-task'},{savedResources:[{resourceRef:s.chapterResourceRef}]},{taskResult:{goalVerified:true}}]){
   await runs.save({...planning,...change,entry:undefined});
   assert.equal(await rp.inherit(service,{...runNext,roleplay:null},{replayArgs:{fromRound:2}}),null);
  }
 }finally{await fs.rm(result.temp,{recursive:true,force:true});}
});
