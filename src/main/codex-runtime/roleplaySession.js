'use strict';
const crypto=require('node:crypto');
const fs=require('node:fs/promises');
const path=require('node:path');
const store=require('../store/roleplaySessions');
const runs=require('../store/chatRuns');
const {paths}=require('../store/paths');
const {readResource}=require('../mcp/novelResources');
const {contractError}=require('./contracts');
const prompts=require('./roleplayPrompts');
const protocol=require('./roleplayProtocol');
const creation=require('./roleplayCreation');
const narrative=require('./narrativeState');
const narrativeRuntime=require('./narrativeRuntime');
const narrativeCast=require('./narrativeCast');
const agency=require('./roleplayAgency');
const {buildWritingContext,castCandidates}=require('./writingContext');
const {resolveRoleplayProfile,roleplayProfileInstructions}=require('../../domain/roleplayProfiles.mjs');
// Advance only after the technical and quality comparison receipts are read.
const DEFAULT_CREATION_PROTOCOL_VERSION=1;
const clone=x=>JSON.parse(JSON.stringify(x));
const object=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const string={type:'string'};
const array=items=>({type:'array',items});
const bool={type:'boolean'};
const categories=['factsKnown','emotionalMemory','relationshipDeltas','unresolvedIntentions','privateMisbeliefs'];
const memoryChecks=Object.freeze({
 chronology:'按本人见闻的先后顺序核对草稿，不倒置事件或发言。',
 hearsay:'区分亲眼观察、听到的陈述与已验证的事实；听闻不等于属实。',
 uncertainty:'只依据本人见闻，不把对他人感知、相信或动机的不确定判断写成事实。',
 unperceived:'未听见或未看见的信息，不预设其存在、内容或结果。',
 perspective:'不记录他人未公开的内心、秘密和私下意图。',
 proposal:'本人提案只支持意图和情绪，不能代替已经发生的事件。',
 preserve:'保留正式旧记忆，从本人合法基线及见闻重新生成本场增量。',
 ownership:'按self.handle核对本人发言与他人发言；用第一人称记录本人的经历。',
 concise:'简短合并重复见闻，保留长期影响和关键知识传递。'
});
const directory=()=>path.join(paths().root,'roleplay-requests');
function fail(code,message){throw contractError(message,code);}
function isRoleplay(run){return ['roleplay','auto_roleplay'].includes(run?.executionMode)||run?.selectedSkillName==='mana-character-roleplay'||run?.skillName==='mana-character-roleplay'||run?.taskConstraints?.writingMode==='roleplay';}
// Selection makes enactment available; only an actual/declared enactment owns its prose.
// Exact chapter maintenance must not be forced to invent a scene or participants.
function requiresCandidate(run,refs){return Boolean(run?.roleplay?.id||run?.taskConstraints?.operation==='roleplay')&&refs.some(ref=>ref.startsWith('chapter:')||run.roleplay?.id&&ref.startsWith('character-memory:'));}
const permanentFailure=s=>['narrative_version_unavailable','task_scope_violation','task_write_not_requested','task_constraints_invalid','roleplay_isolation_unavailable','roleplay_creation_protocol_unavailable','roleplay_autonomy_protocol_unavailable','automatic_protocol_unavailable','roleplay_participants_invalid','participant_count_mismatch','invalid_participant_scope'].includes(s.errorCode);
function activeTheatre(s){
 return s.chapterMode==='auto_roleplay'&&s.phase==='theatre'?s.theatres?.find(t=>t.status!=='fragment_ready'):null;
}
function recordPage(session,offset=0,includeRounds=true){
 const scene=activeTheatre(session)?.session||session;
 const records=narrative.enabled(scene)&&scene.chapterMode==='auto_roleplay'&&scene.automaticPrepared&&scene.narrativeState
  ?require('./automaticRoleplay').projectNarrativeRecords(scene):scene;
 const start=Math.max(0,Math.floor(Number(offset)||0)),events=records.events.slice(start,start+20);
 const ids=new Set(events.map(event=>event.id)),nextOffset=start+20<records.events.length?start+20:null;
 const page={recordSessionId:scene.id,events,perceptions:(records.perceptions||[]).filter(row=>ids.has(row.eventId)),nextOffset};
 if(includeRounds){
  const numbers=new Set(events.map(event=>event.round));
  // A pending response or a wait-only round can have no published event yet.
  const withEvents=new Set(records.events.map(event=>event.round));
  page.rounds=(scene.rounds||[]).filter(round=>numbers.has(round.number)||nextOffset===null&&!withEvents.has(round.number));
 }
 return page;
}
function summary(s){
 const active=activeTheatre(s);
 return {id:s.id,revision:s.revision,status:s.status,phase:s.phase,round:s.round,...store.roundProgress(s),participants:s.participants?.map(p=>p.characterRef)||[],eventCount:s.events.length,participantNames:Object.fromEntries((s.participants||[]).map(p=>[p.characterRef,p.name||p.characterRef])),error:s.error||null,errorCode:s.errorCode||null,pauseReason:s.pauseReason||null,historyNotice:s.historyNotice||null,...(s.continuationOf?{continuationOf:s.continuationOf}:{}),chapterResourceRef:s.chapterResourceRef,plotProgress:s.plotProgress||[],plotPlan:s.plotPlan||[],profileName:s.roleplayProfile?.name||null,canContinue:['paused','interrupted','failed'].includes(s.status)&&!permanentFailure(s),...(narrative.enabled(s)?{stateRevision:s.narrativeState?.revision||0,sceneStatus:s.ended?'ended':'open',chapterStatus:s.status==='ready'?'candidate_ready':'incomplete',stopReason:s.pauseReason||s.errorCode||null,activeActors:s.rounds?.at(-1)?.active||[]}:{}),...(active?.session?{activeTheatre:{sceneId:active.id,...summary(active.session)}}:{})};
}
function sceneHandle(s,ref){const index=s.participants.findIndex(p=>p.characterRef===ref);if(index<0)fail('roleplay_identity_denied','角色不属于本场演绎');return s.participants[index].handle||'人物'+(index+1);}
function castOf(s){return s.participants.map(p=>({characterRef:p.characterRef,name:p.name,handle:sceneHandle(s,p.characterRef)}));}
function memoryView(memory){
 if(typeof memory==='string'){try{memory=JSON.parse(memory);}catch{return [];}}
 if(!memory||typeof memory!=='object')return [];
 const replaced=new Set(categories.flatMap(k=>(memory[k]||[]).flatMap(e=>e.supersedes||[])));
 return categories.flatMap(category=>(memory[category]||[]).filter(e=>typeof e?.summary==='string'&&!replaced.has(e.id)).map(e=>({summary:e.summary,basis:e.basis||'legacy_unknown',category:category==='privateMisbeliefs'?'belief':category})));
}
function actorInput(s,ref,roundNumber=s.round+1){
 if(narrative.enabled(s)){
  const packet=narrative.actorView(s,ref),direction=s.rounds.find(r=>r.number===roundNumber)?.directions?.find(d=>d.characterRef===ref);
  if(direction)packet.currentDirection={[direction.kind]:direction.text};
  if(s.craftContract?.version>=3)packet.voice={cues:require('../import/styleVoice').actorView(s.context,s.participants.find(p=>p.characterRef===ref)).cues.map(({situation,move})=>({situation,move}))};
  return agency.enrichInput(s,packet);
 }
 const p=s.participants.find(p=>p.characterRef===ref);
 if(!p)fail('roleplay_identity_denied','角色不属于本场演绎');
 const perceptions=(s.perceptions||[]).filter(e=>e.recipient===ref).map(({id,round,channel,kind,description,subjectHandle})=>({id,round,channel,kind,description,subjectHandle}));
 const current=s.rounds.find(r=>r.number===roundNumber);
 const direction=current?.directions?.find(d=>d.characterRef===ref);
 const packet={self:{handle:sceneHandle(s,ref),facts:(p.selfFacts||[]).map(f=>({id:f.id,text:f.text}))},
  ...(s.craftContract?.version>=3?{voice:require('../import/styleVoice').actorView(s.context,p)}:{}),
  subjectiveBaseline:(p.subjectiveBaseline||[]).map(f=>({id:f.id,text:f.text,sourceStatus:'historical_subjective'})),
  currentSituation:{round:roundNumber,newPerceptionIds:perceptions.filter(e=>e.round===roundNumber||e.round===roundNumber-1).map(e=>e.id)},
  performanceDirection:direction?{objective:direction.objective,motivation:direction.motivation,stopCondition:direction.stopCondition,sourceIds:direction.sourceIds}:null,
  perceptions,ownResponsesAndResults:s.rounds.filter(r=>r.number<roundNumber).flatMap(r=>r.proposals?.[ref]?[{round:r.number,...r.proposals[ref],results:(s.perceptions||[]).filter(e=>e.recipient===ref&&e.sourceProposalId===r.proposals[ref].proposalId).map(({id,description,sourceStepId})=>({id,description,sourceStepId}))}]:[])};
 if(s.protocolVersion>=6){if(packet.voice)packet.voice={cues:packet.voice.cues.map(({situation,move})=>({situation,move}))};delete packet.performanceDirection;packet.currentSituation={newPerceptionIds:packet.currentSituation.newPerceptionIds};packet.perceptions=packet.perceptions.map(({round,...p})=>p);packet.ownResponsesAndResults=packet.ownResponsesAndResults.map(({round,...p})=>p);packet.currentMentalState=direction?{[direction.kind]:direction.text}:null;}
 return packet;
}
function personalInputReplayRound(s,r,review){
 const directionIds=new Set((r?.directions||[]).map(d=>d.id));
 const baselineIds=new Set((s.participants||[]).flatMap(p=>[...(p.selfFacts||[]),...(p.subjectiveBaseline||[])].map(f=>f.id)));
 if(review?.issues?.some(issue=>baselineIds.has(issue.targetId)))return null;
 if(review?.issues?.length&&review.issues.every(issue=>directionIds.has(issue.targetId)))return r.number;
 return s.personalBaselineReviewed?r?.number:null;
}
function validateShape(value,schema){
 if(schema.type==='array'&&schema.minItems!=null&&value?.length<schema.minItems)throw new Error('roleplay_invalid_array_length');
 if(schema.type==='array'&&schema.maxItems!=null&&value?.length>schema.maxItems)throw new Error('roleplay_invalid_array_length');
 if(schema.enum&&!schema.enum.includes(value))throw new Error('roleplay_invalid_enum');
 if(schema.type==='object'){
  if(!value||typeof value!=='object'||Array.isArray(value)||schema.required.some(k=>!Object.hasOwn(value,k))||Object.keys(value).some(k=>!Object.hasOwn(schema.properties,k)))throw new Error('roleplay_invalid_object');
  for(const [key,child]of Object.entries(schema.properties))validateShape(value[key],child);
 }else if(schema.type==='array'){
  if(!Array.isArray(value))throw new Error('roleplay_invalid_array');for(const item of value)validateShape(item,schema.items);
 }else if(schema.type==='integer'){if(!Number.isSafeInteger(value)||(schema.minimum!=null&&value<schema.minimum))throw new Error('roleplay_invalid_integer');
 }else if(typeof value!==schema.type)throw new Error('roleplay_invalid_type');
}
const appendEvents=protocol.appendEvents;
function materializeOutcomes(s,round,outcomes){return protocol.materialize(s,round,outcomes);}
function resetForReplay(s){
 if(narrative.enabled(s)){
  const childDeliveryIds=(s.theatres||[]).flatMap(item=>(item.session?.sourceDeliveries||[]).map(receipt=>receipt.id));
  require('./narrativeDeliveries').retire(s,()=>true,childDeliveryIds);
 }
 s.invalidations=[...(s.invalidations||[]),{fromRound:0,callKeys:Object.keys(s.outputs),candidateRevision:s.candidateRevision||null}];
 for(const call of s.calls)call.invalidated=true;
 s.composition=null;s.writerDialogue=null;s.pendingReadHistory=[];s.creationBinding=null;s.outputs={};s.outputBindings={};s.personalBaselineReviewed=false;s.events=[];s.perceptions=[];s.plotPlan=[];s.plotProgress=[];s.previousCandidate=null;s.validationFeedback={};s.rounds=[];s.round=0;s.ended=false;s.needsReplay=false;s.participants=[];s.candidate=null;s.phase='setup';if(narrative.enabled(s)){s.narrativeState=narrative.create(s,s.narrativeSeed);s.initialNarrativeParticipants=[];s.pendingNarrative={};s.narrativeReviews={};}
 if(s.chapterMode==='auto_roleplay'){s.automaticHistory=[...(s.automaticHistory||[]),{plan:s.automaticPlan,theatres:s.theatres,passageParts:s.passageParts,draft:s.automaticDraft,postwrite:s.postwrite}];s.automaticPlan=null;s.theatres=[];s.passageParts=[];s.automaticDraft=null;s.automaticPrepared=false;s.postwrite=undefined;delete s.automaticReplayDirectionScenes;}
 s.partialDraft=null;s.chapterCompletion=null;s.postwrite=null;s.postwriteSeed=null;
 s.sceneTransitions=[];s.standardPassageRepairs={};s.replayFromRound=null;

}
function freezeSessionInstructions(s){
 // A resumed scene keeps the exact duties used to produce its cached outputs.
 // Legacy scenes have no reconstructible prompt: replay the whole scene only
 // when execution is requested, leaving stored candidates/history untouched.
 if(s.instructionSnapshot)return;
 if(Object.keys(s.outputs||{}).length||s.participants.length||s.candidate){
  resetForReplay(s);
  s.historyNotice='旧演绎没有指令快照，本次从场景开头重新演绎；历史结果保留，不复用旧输出。';
 }
 const activePrompts=s.protocolVersion>=7?require('./roleplayNarrativePrompts'):s.protocolVersion>=6?require('./roleplayAutonomyPrompts'):prompts;
 s.instructionSnapshot=Object.fromEntries(Object.entries(activePrompts).map(([identity,text])=>{const combined=text+(identity==='actor'?roleplayProfileInstructions(s.roleplayProfile):'')+require('./roleplayActionBeats').instructionSuffix(s,identity)+agency.instructionSuffix(s,identity)+require('./roleplayDependencies').instructionSuffix(s,identity);return [identity,agency.prompt(s,identity,combined)];}));
 s.craftContract=s.creationProtocolVersion===1?clone(require('./fictionCraft').contract):null;
 s.authorInputVersion=s.creationProtocolVersion===1?3:2;
 s.resolutionInputVersion=s.protocolVersion>=7?4:s.protocolVersion>=6?3:s.creationProtocolVersion===1?2:1;
 s.memoryInputVersion=s.creationProtocolVersion===1?2:1;
 s.instructionVersion=crypto.createHash('sha256').update(JSON.stringify(s.instructionSnapshot)).digest('hex');
}
function rewindAutomaticRound(s,fromRound){
 let offset=0;
 const index=(s.theatres||[]).findIndex(item=>{
  const child=item.session;
  if(!child)return false;
  const last=offset+child.round;
  if(fromRound<=last||!child.ended&&fromRound===last+1)return true;
  offset=last;
  return false;
 });
 if(index<0){
  if(fromRound===1&&!offset){resetForReplay(s);return;}
  fail('roleplay_revision_round_invalid','没有可从此轮重演的小剧场');
 }
 const item=s.theatres[index],child=clone(item.session),localRound=fromRound-offset;
 const sceneIndex=s.automaticPlan.interactions.findIndex(scene=>scene.id===item.id);
 if(sceneIndex<0)fail('automatic_checkpoint_invalid','小剧场缺少对应的章节计划');
 if(narrative.enabled(s)&&!child.narrativeSeed)fail('automatic_checkpoint_invalid','缺少子场开场检查点，请选择整章重演');
 if(localRound===1&&!child.initialScene&&!child.outputs.setup)resetForReplay(child);
 else rewindFromRound(child,localRound);
 const direction=s.feedback.at(-1);
 const superseded=s.automaticReplayFeedback||[];
 child.feedback=child.feedback.filter(value=>value===direction||!superseded.includes(value));
 if(direction&&!child.feedback.includes(direction))child.feedback.push(direction);
 delete child.fragment;
 child.status='running';
 child.error=null;
 child.errorCode=null;
 require('./automaticRoleplay').restoreReplaySourceBoundary(s,item,child);
 const keepPart=part=>part.index<sceneIndex||part.index===sceneIndex&&part.kind==='standard';
 s.automaticHistory=[...(s.automaticHistory||[]),{fromRound,theatres:s.theatres.slice(index),passageParts:s.passageParts.filter(part=>!keepPart(part)),draft:s.automaticDraft,postwrite:s.postwrite}];
 s.theatres=[...s.theatres.slice(0,index),{...item,status:'running',session:child}];
 s.passageParts=s.passageParts.filter(keepPart);
 s.rounds=s.rounds.filter(round=>round.number<=offset);
 s.round=offset;
 if(narrative.enabled(s)){
  s.narrativeState=clone(child.narrativeSeed);
  s.narrativeState.branchId=s.id;
  Object.assign(s,require('./automaticRoleplay').projectNarrativeRecords(s));
  s.participants=s.participants.filter(person=>Object.hasOwn(s.narrativeState.actors,person.characterRef));
 }else{
  const prefix=s.theatres.slice(0,index);
  const eventIds=new Set(prefix.flatMap(scene=>scene.session.events.map(event=>scene.idMapping?.[event.id]||scene.id+':'+event.id)));
  const people=new Set(prefix.flatMap(scene=>scene.session.participants.map(person=>person.characterRef)));
  s.events=s.events.filter(event=>eventIds.has(event.id));
  s.perceptions=(s.perceptions||[]).filter(row=>eventIds.has(row.eventId));
  s.participants=s.participants.filter(person=>people.has(person.characterRef));
 }
 s.automaticPrepared=false;
 s.automaticDraft=null;
 s.ended=false;
 s.needsReplay=false;
 s.replayFromRound=null;
 s.phase='theatre';
 s.pendingNarrative={};
 s.narrativeReviews={};
 s.standardPassageRepairs={};
 s.candidate=null;
 s.previousCandidate=null;
 s.partialDraft=null;
 s.chapterCompletion=null;
 s.postwrite=null;
 s.postwriteSeed=null;
 s.composition=null;
 s.writerDialogue=null;
 s.pendingReadHistory=[];
 s.creationBinding=null;
 const invalidKey=key=>creation.invalidatedKey(key)||/^(postwrite|memory)/u.test(key);
 const keys=Object.keys(s.outputs).filter(invalidKey);
 s.invalidations=[...(s.invalidations||[]),{fromRound,callKeys:keys,candidateRevision:s.candidateRevision||null}];
 for(const key of keys){delete s.outputs[key];if(s.outputBindings)delete s.outputBindings[key];}
 for(const call of s.calls)if(invalidKey(call.key))call.invalidated=true;
}
function retireCallDeliveries(s,invalidKey){
 const invalidatedExecutions=new Set();
 for(const call of s.calls)if(invalidKey(call.key)){call.invalidated=true;if(call.runId)invalidatedExecutions.add(call.runId);}
 if(narrative.enabled(s)&&!s.fragmentOnly)require('./narrativeDeliveries').retire(s,receipt=>invalidatedExecutions.has(receipt.executionRunId));
}
function rewindFromRound(s,fromRound){
 if(Number.isSafeInteger(fromRound)&&fromRound>=1&&s.chapterMode==='auto_roleplay'){rewindAutomaticRound(s,fromRound);return;}
 if(!Number.isSafeInteger(fromRound)||fromRound<1||fromRound>s.round+1)fail('roleplay_revision_round_invalid','修订轮次必须属于当前演绎或下一未完成轮次');
 const prior=s.rounds.find(r=>r.number===fromRound-1);
 const scene=fromRound===1?s.outputs.setup?.scene||s.initialScene:(s.sceneTransitions||[]).find(t=>t.afterRound===fromRound-1)?.to||prior?.sceneAfter;
 if(typeof scene!=='string')fail('roleplay_revision_round_invalid','该检查点没有可核验的场景状态，请从第1轮重演');
 const reviewKeys=new Set(narrative.enabled(s)&&!s.fragmentOnly?
  [...s.narrativeState.journal,...Object.values(s.pendingNarrative||{}),...s.rounds.map(round=>round.stateCandidate).filter(Boolean)]
   .filter(candidate=>candidate.round>=fromRound).map(candidate=>'state-review:'+candidate.hash):[]);
 const invalidKey=key=>reviewKeys.has(key)||creation.invalidatedKey(key)||key.startsWith('memory:')||key.startsWith('memory-guidance:')||/^(direct|actor|resolve|resolution-review|personal-input-review|personal-input-correction|local-routing|actor-repair):/u.test(key)&&Number(key.split(':')[1])>=fromRound;
 const keys=Object.keys(s.outputs).filter(invalidKey);
 s.invalidations=[...(s.invalidations||[]),{fromRound,callKeys:keys,candidateRevision:s.candidateRevision||null}];
 for(const key of keys){delete s.outputs[key];if(s.outputBindings)delete s.outputBindings[key];}
 retireCallDeliveries(s,invalidKey);
 s.composition=null;s.writerDialogue=null;s.pendingReadHistory=[];s.creationBinding=null;s.previousCandidate=null;s.validationFeedback={};s.perceptions=(s.perceptions||[]).filter(e=>e.round<fromRound);s.plotProgress=s.plotPlan.map(node=>prior?.plotProgressAfter?.find(progress=>progress.nodeId===node.id)||{nodeId:node.id,status:'pending',eventIds:[]});s.events=s.events.filter(e=>e.round<fromRound);s.rounds=s.rounds.filter(r=>r.number<fromRound);s.round=fromRound-1;s.scene=scene;s.ended=false;s.needsReplay=false;s.candidate=null;s.phase='directing';narrative.rewind(s,fromRound);
 if(narrative.enabled(s)){
  s.events=s.narrativeState.journal.flatMap(entry=>entry.batch.events);
  s.perceptions=s.narrativeState.journal.flatMap(entry=>entry.batch.perceptions);
 }
 s.sceneTransitions=(s.sceneTransitions||[]).filter(transition=>transition.afterRound<fromRound);
 s.partialDraft=null;s.chapterCompletion=null;s.postwrite=null;s.postwriteSeed=null;
 s.forcePrepareOnNextRound=true;

}
function chapterHistoryCompatible(s) {
 if(!narrative.enabled(s))return true;
 const context=s.context,editor=context?.editorResourceRef,recent=context?.recentChapterRefs;
 if(!recent?.length)return true;
 const targets=(s.taskConstraints?.targetResourceRefs||[]).filter(ref=>ref.startsWith('chapter:')).sort();
 const first=targets[0];
 if(first&&context.sharedSources?.some(source=>source.resourceRef===first&&source.exists===false))return recent.every(ref=>ref<first);
 if(!first&&!context.chapterHistoryBounded&&editor?.startsWith('chapter:')&&context.sharedSources?.some(source=>source.resourceRef===editor&&source.exists!==false))return recent.at(-1)===editor;
 return true;
}
function sourceDependencies(s) {
 const deferred=new Set(s.context?.deferredChapterRefs||[]);
 const consumed=new Set(s.consumedSources||[]);
 return (s.sources||[]).filter(source=>!deferred.has(source.resourceRef)||consumed.has(source.resourceRef)||source.resourceRef===s.chapterResourceRef);
}
async function matchesSource(source,entry) {
 const actual=await readResource(entry,source.resourceRef).catch(error=>{if(error.code==='ENOENT'||error.details?.reason==='resource_not_found')return null;throw error;});
 return (actual?.sourceHash||null)===(source.hash||null);
}
function* retainedSourceDependencies(s){
 const pending=[s];
 while(pending.length){
  const session=pending.pop();
  yield* sourceDependencies(session);
  for(const theatre of session.theatres||[])if(theatre.session)pending.push(theatre.session);
 }
}
async function currentSources(s,entry){
 const expected=new Map();
 for(const source of retainedSourceDependencies(s)){
  const prev=expected.get(source.resourceRef);
  if(prev&&prev.hash!==source.hash)return false;
  expected.set(source.resourceRef,source);
 }
 for(const source of expected.values())if(!await matchesSource(source,entry))return false;
 return true;
}
async function consumeSources(s,entry,documents) {
 const deferred=new Set(s.context?.deferredChapterRefs||[]);
 const refs=new Set(documents.filter(doc=>deferred.has(doc.resourceRef)).map(doc=>doc.resourceRef));
 if(!refs.size)return;
 for(const ref of refs){
  const frozen=s.sources.find(source=>source.resourceRef===ref);
  if(!frozen||!await matchesSource(frozen,entry))fail('roleplay_sources_changed','补读原文已偏离会话冻结版本：'+ref);
 }
 s.consumedSources=[...new Set([...(s.consumedSources||[]),...refs])];
}
async function checkpoint(service,run,s,live=()=>{}){
 live();s.revision++;await store.save(s,{assertCurrent:live});live();run.roleplay=summary(s);
 if(s.status==='ready'&&s.candidate)run.roleplayCandidateRevision=s.candidate.revision;
 service._emitEvent({type:'roleplay_progress',runId:run.runId,conversationId:run.conversationId});
 await service._checkpointRun(run.runId);live();
}
function validateOpeningSelection(s,run,setup,castRefs){
 const selected=setup.participants.map(person=>person.characterRef);
 const {participantCharacterRefs:bound=[]}=run.taskConstraints;
 const memoryParticipantCount=require('./writingScope').participantCountConstraint(run.taskConstraints);
 const failSelection=(message,extra)=>{throw contractError(message,'roleplay_opening_selection_invalid',{selected,...extra});};
 if(!selected.length||new Set(selected).size!==selected.length||castRefs&&selected.some(ref=>!castRefs.includes(ref)))failSelection('开场必须选择实际存在且互不重复的角色');
 if(bound.length){
  const mayStartWithSubset=narrative.enabled(s)&&!s.taskConstraints.memoryUpdateRequired;
  if(selected.some(ref=>!bound.includes(ref))||!mayStartWithSubset&&selected.length!==bound.length)failSelection('导演不能改变已绑定参与者范围',{bound,mayStartWithSubset});
 }
 const scopeCount=narrative.enabled(s)&&bound.length?bound.length:selected.length;
 if(memoryParticipantCount!=null&&scopeCount!==memoryParticipantCount)failSelection('本次要求 '+memoryParticipantCount+' 位角色，实际绑定 '+scopeCount+' 位',{requestedCount:memoryParticipantCount});
}
async function invoke(service,run,s,key,profile,input,schema,controller,live){
 live();s.lastCallKey=key;
 if(narrative.enabled(s)&&profile==='setup'&&!input.setupStage)input={...input,cast:castCandidates(s.context),context:narrativeRuntime.compactContext(s.context,{includeStyle:false}),sourceDirectory:narrativeRuntime.sourceDirectory(s.context)};
 input=narrativeRuntime.compactInput(s,input);schema=require('./roleplayActionBeats').decorateSchema(s,profile,schema);
 const deliveredSetupSources=new Set(['setup','setup_personal'].includes(profile)?narrativeRuntime.contextSources(input.context).map(source=>source.resourceRef):[]);
 const binding=narrative.enabled(s)?creation.digest({input,profile,taskRoute:require('./taskInferencePolicy').resolve(run.route,{purpose:'roleplay_'+profile,...(profile==='resolution_review'&&run.route?.model?.id==='gpt-6.1-sol'?{attemptTimeoutMs:180000}:{}),taskPhase:input.stage})?.reasoningEffort||null,protocol:s.protocolVersion,instructions:s.instructionVersion,route:s.routeIdentity,stateRevision:s.narrativeState?.revision,sources:input.setupStage==='scene'&&s.context.useDirectoryCast?s.sources.filter(source=>!/^character(?:-memory)?:/u.test(source.resourceRef)):s.sources}):null;
 if(s.outputs[key]&&(!binding||s.outputBindings?.[key]===binding)){
  if(profile!=='setup')return clone(s.outputs[key]);
  try{
   validateOpeningSelection(s,run,s.outputs[key],input.cast?.map(person=>person.characterRef));
   return clone(s.outputs[key]);
  }catch(error){
   if(error.code!=='roleplay_opening_selection_invalid')throw error;
   delete s.outputs[key];
  }
 }
 if(binding&&s.outputs[key])delete s.outputs[key];
 const deliveredDocuments=['setup','setup_personal'].includes(profile)?narrativeRuntime.contextSources(input.context):[];
 if(narrative.enabled(s)&&profile==='resolution_review')await consumeSources(s,run.entry,[...(input.context?.personal||[]),...(input.context?.evidence||[])]);
 const callStarted=Date.now();let readCount=0;const readKeys=new Set();
 if(profile==='actor'&&s.protocolVersion>=6)schema=protocol.actorSchemaFor(input);
 schema=agency.decorateSchema(s,profile,schema,input);
 const response=await service.runOneShot({text:JSON.stringify(input),identityInstructions:profile==='local_repair_review'?require('./roleplayLocalRepair')[s.protocolVersion>=7?'routingInstructionsV7':'routingInstructions']:s.instructionSnapshot[profile==='setup_personal'?'setup_personal':profile==='director'?'director_'+input.stage:profile],outputSchema:schema,readOnly:true,isolatedIdentity:true,abortSignal:controller.signal,purpose:'roleplay_'+profile,taskPhase:input.stage,parentRunId:run.runId,route:run.route,...(narrative.enabled(s)?{retryTransient:true,traceLifecycle:true,onActivity:event=>{s.callActivity=[...(s.callActivity||[]),{key,...event}].slice(-300);}}:{}),
  ...(narrative.enabled(s)&&profile==='actor'?{maxTurns:4,identityDialogue:async response=>{live();const value=JSON.parse(response.text);validateShape(value,schema);if(value.kind!=='read'){try{const ref=s.participants.find(p=>sceneHandle(s,p.characterRef)===input.self.handle)?.characterRef,proposal=protocol.bindResponse(value,s,ref,input);narrative.prepare(s,{key:'actor-validation',proposals:{[ref]:proposal},changes:narrative.mentalChanges(ref,proposal,s.narrativeState,s.agencyVersion)});return null;}catch(error){if(!['roleplay_response_invalid','narrative_delta_invalid','narrative_state_stale','narrative_identity_denied'].includes(error.code))throw error;return JSON.stringify({validationError:error.message,instruction:'只修正本人提案的格式、前值与依据；key直接用currentMentalState该领域记录的key，previousValue逐字用其value，尚无记录则用空字符串，不能复制内部索引。自己选择的emotion/intention可用sourceIds=[\"self_choice\"]；其他认识仅引用本人基线或见闻ID。不要添加新知识、不要改变未涉及的自主选择。'});}}if(value.steps.length||value.mentalChanges.length)fail('roleplay_response_invalid','补读请求不能同时行动');try{agency.bindDecision(s,value,input);}catch(error){if(error.code!=='roleplay_response_invalid')throw error;return JSON.stringify({validationError:error.message,instruction:'这是补读请求；decision.kind=read，stake为空、basisIds与stepIndexes为空数组，dependency.kind=none、stepIndex=-1、target和condition为空。保留本人的合法补读范围，不在补读同时行动。'});}const requestKey=creation.digest(value.readRequest);if(readCount++>=3||readKeys.has(requestKey))fail('roleplay_read_budget','个人补读重复或超过三页');readKeys.add(requestKey);return JSON.stringify({readResult:narrative.readActor(s,s.participants.find(p=>sceneHandle(s,p.characterRef)===input.self.handle)?.characterRef,value.readRequest)});}}:{}),
  ...(profile==='requirements'||s.creationProtocolVersion===1&&['setup','setup_personal'].includes(profile)||s.memoryInputVersion===2&&profile==='memory'||s.resolutionInputVersion>=2&&profile==='director'&&['resolve','prepare'].includes(input.stage)?{maxTurns:narrative.enabled(s)&&['director','setup','setup_personal'].includes(profile)?4:3,identityDialogue:async response=>{live();const value=JSON.parse(response.text);validateShape(value,schema);if(narrative.enabled(s)&&['setup','setup_personal'].includes(profile)&&value.readRequest?.resourceRefs?.length){if(readCount++>=3)fail('roleplay_read_budget','建场原文补读超过三页');if(value.readRequest.resourceRefs.some(ref=>!input.sourceDirectory.some(x=>x.resourceRef===ref)))fail('roleplay_read_denied','建场补读超出本次身份资料范围');const pages=narrativeRuntime.readSources(s,value.readRequest);await consumeSources(s,run.entry,pages);await checkpoint(service,run,s,live);for(const page of pages)deliveredSetupSources.add(page.resourceRef);deliveredDocuments.push(...pages);return JSON.stringify({readResult:pages});}if(profile==='setup_personal'){try{if(value.characterRef!==input.personalCharacterRef||!s.narrativeSeed?.actors?.[value.characterRef]&&[...value.selfFacts,...value.subjectiveBaseline].some(f=>!deliveredSetupSources.has(f.sourceRef)))fail('roleplay_self_view_invalid','个人基线只能引用本次已投递或补读的来源');protocol.bindParticipant(s,value);return null;}catch(error){if(error.code!=='roleplay_self_view_invalid')throw error;return JSON.stringify({validationError:error.message,instruction:'只修正当前人物的来源引文和合法见闻，返回同一人物完整基线。'});}}if(profile==='requirements'){try{validateRequirements(value,input.sources,input.cast.map(p=>p.characterRef),s);return null;}catch(error){if(!['plot_requirements_invalid','roleplay_plot_invalid'].includes(error.code))throw error;s.validationAttempts=[...(s.validationAttempts||[]),{key,profile,value,error:error.message}];await checkpoint(service,run,s,live);return JSON.stringify({validationError:error.message,...(error.details||{}),existingPlotPlan:s.plotPlan,instruction:'只修正原文引文、来源序号、人物引用及依赖，不扩写要求，返回完整同一契约。'});}}if(profile==='director'){if(narrative.enabled(s)&&value.readRequest?.resourceRefs?.length){if(readCount++>=3)fail('roleplay_read_budget','导演原文补读超过三页');try{const pages=await narrativeRuntime.readForDirector(s,run,value.readRequest);await checkpoint(service,run,s,live);deliveredDocuments.push(...pages);return JSON.stringify({readResult:pages});}catch(error){if(error.code!=='roleplay_read_denied')throw error;s.validationAttempts=[...(s.validationAttempts||[]),{key,profile,value,error:error.message}];await checkpoint(service,run,s,live);return JSON.stringify({readError:{code:'roleplay_read_denied',message:'所请求的资料不存在或不在本次可读范围，未返回原文。'},instruction:'只使用当前sourceDirectory或availableCharacters中的合法资源ID。尚未创建的目标正文不能补读，已演绎内容从当前narrativeState及已投递见闻续接。修正补读请求或依据已有合法资料返回完整同一阶段对象；不得猜测缺失原文，不改变已接受事实。'});}}try{if(input.stage==='prepare'){const admitted=narrative.enabled(s)?await narrativeCast.admissions(s,run,value.admissions):{participants:[],context:s.context,sources:s.sources};const view={...s,context:admitted.context,sources:admitted.sources,participants:[...s.participants,...admitted.participants]};protocol.validateDirections(view,value.activeCharacterRefs,value.directions,value.events,value.decision);const batch=protocol.materialize(view,{number:s.round+1,proposals:{}},[],value.events);if(narrative.enabled(s))narrative.prepare(view,{key:'prepare-validation',round:s.round+1,batch,changes:value.stateChanges,admissions:admitted.participants});return null;}if(agency.lean(s)&&value.actorIssues?.length)return null;const round=s.rounds.at(-1);const batch=protocol.materialize(s,round,value.outcomes,value.events);protocol.plotProgress(s,value,batch);protocol.validateProgressEvidence(value,batch);if(narrative.enabled(s))narrative.prepare(s,{key:'validation',round:round.number,batch,changes:[...value.stateChanges,...Object.entries(round.proposals).flatMap(([ref,p])=>narrative.mentalChanges(ref,p,s.narrativeState,s.agencyVersion))],proposals:round.proposals});return null;}catch(error){if(!['roleplay_invalid_delivery','roleplay_pacing_invalid','roleplay_action_ownership','roleplay_dependency_receipt_missing','roleplay_plot_invalid','roleplay_plot_incomplete','roleplay_scene_transition_invalid','roleplay_direction_invalid','roleplay_active_invalid','narrative_delta_invalid','narrative_state_stale','narrative_identity_denied','narrative_admission_invalid','roleplay_self_view_invalid'].includes(error.code))throw error;s.validationAttempts=[...(s.validationAttempts||[]),{key,profile,error:error.message,value}];await checkpoint(service,run,s,live);return JSON.stringify({validationError:error.message,...(error.details||{}),instruction:input.stage==='prepare'?'只修正本轮导演指导、人物加入及引用。sourceQuote和个人quote须从sourceContent或已读原文逐字复制，不能把双引号改成单引号；缺原文应readRequest补读。对照actorViews各人的self、subjectiveBaseline及perceptions选择该人实际可见ID，不能把全局事件ID或另一人的见闻当作个人依据。没有用户要求支持的个人干预应移除，不向人物补未知信息；返回完整同一prepare对象。':'只修正裁定和投递格式，对照actualProposals保留人物真实步骤及逐字speechExcerpt，description不可凭空补未知信息；未听见不投递。节点必须有实际事件依据，不得靠改写人物提案完成。返回完整同一裁定对象。'});}}if(profile==='memory'){const issues=protocol.memoryEvidenceIssues(value,input);if(!issues.length)return null;s.validationAttempts=[...(s.validationAttempts||[]),{key,profile,issues,value}];await checkpoint(service,run,s,live);return JSON.stringify({validationErrors:issues,instruction:'仅修正本人记忆的依据或认识分类；不能用删光有长期影响的经历来逃避核对。合法无增量时entries为空。返回完整同一对象。'});}try{validateOpeningSelection(s,run,value,input.cast?.map(person=>person.characterRef));protocol.validatePlan(value.plotPlan,[s.requestText,...(s.userDirections||[])],s);if(input.setupStage==='scene'&&s.context.useDirectoryCast)return null;if(narrative.enabled(s)&&value.participants.some(p=>!s.narrativeSeed?.actors?.[p.characterRef]&&[...p.selfFacts,...p.subjectiveBaseline].some(f=>!deliveredSetupSources.has(f.sourceRef))))fail('roleplay_self_view_invalid','请先通过readRequest补读个人基线所引用的原始来源，目录不等于已经读过原文');const participants=value.participants.map(p=>protocol.bindParticipant(s,p));const batch=protocol.materialize({...s,participants},{number:0,proposals:{}},[],value.opening);if(narrative.enabled(s)){const view={...s,participants,narrativeState:narrative.register(narrative.create(s,s.narrativeSeed),participants)};narrative.prepare(view,{key:'opening-validation',batch,changes:value.stateChanges});}return null;}catch(error){if(!['roleplay_opening_selection_invalid','roleplay_self_view_invalid','roleplay_plot_invalid','roleplay_invalid_delivery','roleplay_pacing_invalid','roleplay_action_ownership','narrative_delta_invalid','narrative_state_stale'].includes(error.code))throw error;s.validationAttempts=[...(s.validationAttempts||[]),{key,profile,error:error.message,value}];await checkpoint(service,run,s,live);return JSON.stringify({validationError:error.message,...(error.details||{}),instruction:error.code==='roleplay_opening_selection_invalid'?'只按已绑定范围和本次人数修正开场人物，删除重复身份。保留已合法的剧情节点与事实；同步移除不在本场人物的开场见闻投递。返回完整同一建场对象。':'针对invalidNode修正sourceQuote：从当前request连续逐字复制对应原文，不能用同义词替换任何字词；保留已合法节点及人物事实。个人quote仍逐字复制context实际来源字段，不概括，不替人物补未知知识。返回完整同一建场对象。'});}}}:{}),
  onStarted:async execution=>{live();s.calls.push({key,...execution});await checkpoint(service,run,s,live);}});
 live();if(narrative.enabled(s))require('./narrativeDeliveries').record(s,run,deliveredDocuments,response);let value;try{value=JSON.parse(response.text);validateShape(value,schema);if(profile==='setup')validateOpeningSelection(s,run,value,input.cast?.map(person=>person.characterRef));}catch(error){s.failedOutputs=[...(s.failedOutputs||[]),{key,profile,text:response.text,error:error.message}];await checkpoint(service,run,s,live);throw error;}s.outputs[key]=value;if(binding){s.outputBindings={...s.outputBindings,[key]:binding};s.callMetrics=[...(s.callMetrics||[]),{key,modelId:response.modelId||run.route?.model?.id||null,reasoningEffort:response.reasoningEffort||null,inputChars:JSON.stringify(input).length,durationMs:Date.now()-callStarted,usage:response.usage||null}];}
 await checkpoint(service,run,s,live);return clone(value);
}
async function concurrent(items,limit,fn){let index=0,failed=false;const settled=await Promise.allSettled(Array.from({length:Math.min(limit,items.length)},async()=>{while(!failed&&index<items.length){const item=items[index++];try{await fn(item);}catch(error){failed=true;throw error;}}}));const rejection=settled.find(r=>r.status==='rejected');if(rejection)throw rejection.reason;}
function activateSceneRequirements(run){
 const declared={...(run.taskConstraints.intentBinding?.declaredRequirements||{}),...(run.explicitTaskConstraints||{})};
 // Activate scene obligations only when the host actually starts an enactment.
 run.taskConstraints=require('./taskLedger').normalizeTaskConstraints({...run.taskConstraints,
  operation:'roleplay',writingMode:'roleplay',savePolicy:run.taskConstraints.savePolicy||'project',
  memoryUpdateRequired:declared.memoryUpdateRequired??true,
  atomicMemoryWithChapter:declared.atomicMemoryWithChapter??true});
}
async function createSession(run){
 const creationVersion=run.creationProtocolVersion??(process.env.MANA_COOPERATIVE_WRITING==='1'?1:process.env.MANA_COOPERATIVE_WRITING==='0'?0:DEFAULT_CREATION_PROTOCOL_VERSION);
 if(![0,1].includes(creationVersion))fail('roleplay_creation_protocol_unavailable','当前应用不支持此创作协议');
 activateSceneRequirements(run);
 // New writing tasks use the accepted-state pipeline without test-only setup.
 // Explicit legacy sessions and the rollback affect creation, never restore.
 if(run.narrativeStateVersion!=null&&![0,1].includes(run.narrativeStateVersion))fail('narrative_version_unavailable','未知叙事状态版本');
 const narrativeVersion=creationVersion===1&&(run.narrativeStateVersion===1||run.narrativeStateVersion!==0&&process.env.MANA_NARRATIVE_STATE!=='0')?1:0;
 const context=await buildWritingContext(run.entry,run,{includeDefaults:true,selectedCharactersOnly:!!narrativeVersion,freezeHistoricalChapters:!!narrativeVersion});
 if(narrativeVersion&&run.fragmentOnly&&run.narrativeSeedChapters){
  const frozen=new Map(run.narrativeSeedChapters.map(source=>[source.resourceRef,source]));
  context.sharedSources=context.sharedSources.map(source=>frozen.get(source.resourceRef)||source);
 }
 if(!castCandidates(context).length&&run.executionMode!=='auto_roleplay')fail('roleplay_no_characters','请先创建角色卡再进行角色扮演');
 const s={schemaVersion:1,protocolVersion:narrativeVersion?7:creationVersion===1?6:5,creationProtocolVersion:creationVersion,...(creationVersion===1?{autonomyInputVersion:1,pacingVersion:narrativeVersion?2:1}:{}),automaticRevisionCount:0,chapterMode:run.executionMode==='auto_roleplay'?'auto_roleplay':'roleplay',...(run.executionMode==='auto_roleplay'?{automaticProtocolVersion:narrativeVersion?5:require('./automaticRoleplay').version}:{}),creationArchitecture:run.creationArchitecture||'composition_writer',id:crypto.randomUUID(),novelId:run.entry.id,conversationId:run.conversationId,ownerRunId:run.runId,originRunId:run.runId,userMessageId:run.userMessageId,generation:1,revision:0,status:'running',phase:'setup',round:0,participants:[],events:[],perceptions:[],plotPlan:[],plotProgress:[],rounds:[],outputs:{},calls:[],requestText:run.taskRequestText||run.requestText,taskConstraints:clone(run.taskConstraints),context,sources:[...context.sharedSources,...context.actors.flatMap(a=>[a.card,a.subjectiveMemory].filter(Boolean))].map(({resourceRef,hash})=>({resourceRef,hash:hash||null})),feedback:[],candidate:null};
 if(run.fragmentOnly&&run.parentChapterId&&run.inheritedPlotRequirements?.scope)s.plotRequirements=clone(run.inheritedPlotRequirements);
 if(narrativeVersion){s.actionBeatsVersion=require('./roleplayActionBeats').version;if(run.agencyVersion!=null&&![0,1,agency.version].includes(run.agencyVersion))fail('narrative_version_unavailable','未知人物选择协议版本');s.agencyVersion=run.agencyVersion??agency.version;}
 s.roleplayProfile=clone(resolveRoleplayProfile(run.route?.connection,run.route?.model));
 if(narrativeVersion){s.taskReasoningPolicy=1;s.outputSchemaPolicy=2;if(run.route)run.route={...run.route,taskReasoningPolicy:1,outputSchemaPolicy:2};for(const source of run.narrativeSeedSources??run.narrativeSeed?.sources??[]){const current=s.sources.find(x=>x.resourceRef===source.resourceRef);if(current&&current.hash!==source.hash)fail('roleplay_sources_changed','跨场景来源版本已变化');if(!current)s.sources.push(clone(source));if(s.context.deferredChapterRefs?.includes(source.resourceRef))s.consumedSources=[...new Set([...(s.consumedSources||[]),source.resourceRef])];}s.narrativeState=narrative.create(s,run.narrativeSeed);s.narrativeSeed=run.narrativeSeed?clone(run.narrativeSeed):null;s.initialNarrativeParticipants=[];}
 freezeSessionInstructions(s);
 s.routeIdentity={connectionId:run.route?.connection?.id||null,modelId:run.route?.model?.id||null,baseUrl:run.route?.connection?.baseUrl||null,effort:run.route?.reasoningEffort||null,...(narrativeVersion?{taskReasoningPolicy:1,outputSchemaPolicy:2}:{})};
 if(run.roleplayRestartReason||run.continuedFromRunId&&isRoleplay(await runs.get(run.continuedFromRunId)))s.historyNotice=[run.roleplayRestartReason,'本次基于当前正式资源新建演绎；历史部分未计入本次多 agent 演绎证据。'].filter(Boolean).join('');
 return s;
}
async function allowedSession(run,id){
 const s=await store.get(id);
 if(!s||s.novelId!==run.entry?.id||s.conversationId!==run.conversationId||s.ownerRunId!==run.runId)fail('roleplay_scope_denied','演绎不属于当前小说、分支和任务');
 return s;
}
function clearUnacceptedOpening(s){
 s.participants=[];s.initialNarrativeParticipants=[];s.narrativeState=narrative.create(s,s.narrativeSeed);
 s.pendingNarrative={};s.plotPlan=[];s.plotProgress=[];
}
async function inherit(service,run,{useCurrentProfile=false,replayArgs}={}){
 if(useCurrentProfile)return null;
 if(run.roleplay?.id)return allowedSession(run,run.roleplay.id);
 const sourceId=run.continuedFromRunId||service.runRecords.get(run.runId)?.retryRequest?.retryFromRunId;
 // Rejected candidates are eligible only from the immediately preceding visible branch.
 const history=run.conversationId?await require('../store/chatHistory').getThread(run.conversationId):null;
 const branch=history?require('../store/chatHistory').getBranch(history):[];
 const visible=branch.filter(m=>m.runtimeTaskRunId&&m.runtimeTaskRunId!==run.runId);
 let source=sourceId?await runs.get(sourceId):await runs.get(visible.at(-1)?.runtimeTaskRunId||'');
 if(!source||(!sourceId&&!source.userRejection))return null;
 const authorizedRetry=sourceId&&service.runRecords.get(run.runId)?.retryRequest?.retryFromRunId===source.runId&&run.userMessageId===source.userMessageId&&branch.some(m=>m.id===source.userMessageId&&m.role==='user');
 if((!branch.some(m=>m.runtimeTaskRunId===source.runId)&&!authorizedRetry)||source.novelId!==run.entry.id)return null;
 const skipped=[];
 source=await require('./taskContinuation').executionCheckpoint(source,branch,{
  skipped,canSkip:attempt=>!attempt.roleplay?.id&&!attempt.userRejection&&!attempt.taskResult?.goalVerified&&
   !attempt.savedResources?.length&&!attempt.taskResult?.savedResources?.length&&
   (!attempt.turnId||(['interrupted','failed'].includes(attempt.status)&&isRoleplay(attempt)))&&
   (!attempt.executionMode||attempt.executionMode===run.executionMode)
 });
 if(!source?.roleplay?.id)return null;
 const prior=await store.get(source.roleplay.id);if(!prior||!(run.creationProtocolVersion===0?prior.protocolVersion===5:[6,7].includes(prior.protocolVersion))||prior.creationProtocolVersion!=null&&![0,1].includes(prior.creationProtocolVersion))return null;
 if(prior.protocolVersion>=6&&prior.autonomyInputVersion!==1)return null;
 if(narrative.enabled(prior)&&!narrative.compatible(prior.narrativeState)){run.roleplayRestartReason='旧检查点的叙事规则版本已变化，原记录保留。';return null;}
 if((prior.chapterMode||'roleplay')!==(run.executionMode==='auto_roleplay'?'auto_roleplay':'roleplay'))return null;
 if(prior.chapterMode==='auto_roleplay'&&![4,5].includes(prior.automaticProtocolVersion))return null;
 if(narrative.enabled(prior)&&run.route)run.route={...run.route,taskReasoningPolicy:prior.taskReasoningPolicy||1,...(prior.outputSchemaPolicy?{outputSchemaPolicy:prior.outputSchemaPolicy}:{})};
 const routeIdentity={connectionId:run.route?.connection?.id||null,modelId:run.route?.model?.id||null,baseUrl:run.route?.connection?.baseUrl||null,effort:run.route?.reasoningEffort||null,...(narrative.enabled(prior)?{taskReasoningPolicy:prior.taskReasoningPolicy||1,...(prior.outputSchemaPolicy?{outputSchemaPolicy:prior.outputSchemaPolicy}:{})}:{})};
 const routeChanged=JSON.stringify(prior.routeIdentity)!==JSON.stringify(routeIdentity);
 const handoff=require('./narrativeHandoff');if(routeChanged&&!handoff.allowed(prior,routeIdentity,{authorized:process.env.MANA_NARRATIVE_QUOTA_HANDOFF==='1'}))return null;
 // A new attempt gets a distinct session; old result publishers have no authority here.
 const s=routeChanged?handoff.fork(prior,{ownerRunId:run.runId,userMessageId:run.userMessageId,target:routeIdentity,authorized:true}):clone(prior);s.id=crypto.randomUUID();s.ownerRunId=run.runId;s.userMessageId=run.userMessageId;s.generation++;if(narrative.enabled(s))s.narrativeState.branchId=s.id;s.revision=0;s.automaticRevisionCount=0;s.pendingReadHistory=s.writerDialogue?.pages||[];s.writerDialogue=null;s.creationBinding=null;s.status='running';s.error=null;s.errorCode=null;
 s.continuationOf={sessionId:prior.id,round:prior.round,eventCount:prior.events.length};
 s.historyNotice='本次继承真实角色检查点；新会话标识用于隔离旧执行的发布权限，并非从头重建。实际保留与回退范围以当前轮次、事件及失效记录为准。';
 const automatic=require('./automaticRoleplay'),incompleteAutomaticRecord=automatic.preparedRecordMissing(s);
 if(incompleteAutomaticRecord){
  const saved=[...(source.savedResources||[]),...(source.taskResult?.savedResources||[]),...(source.taskResult?.reusedSavedResources||[]),...(run.reusedSavedResources||[])];
  if(saved.some(resource=>resource.resourceRef===s.chapterResourceRef))fail('roleplay_automatic_recovery_required','旧候选缺少子场事实，目标章节已有正式保存。已保存正文保持原样；如需重写，请发起新任务。');
 }
 const isDirection=text=>text&&text!==prior.requestText&&text!=='继续未完成任务，保留已保存内容，只处理尚未完成的部分。';
 // A stopped chat turn can carry user instructions before the theatre itself starts.
 const queued=skipped.reverse().map(attempt=>attempt.requestText?.trim()).filter(isDirection);
 const currentRequest=run.requestText?.trim();
 const followup=isDirection(currentRequest)?currentRequest:queued.pop();
 for(const text of queued){
  if(s.userDirections?.at(-1)!==text){
   s.userDirections=[...(s.userDirections||[]),text];s.feedback.push(text);
  }
 }
 const newDirection=!!followup;
 const explicitReplay=replayArgs?.replay||replayArgs?.fromRound!=null;
 if(explicitReplay&&!replayArgs.feedback?.trim()&&newDirection)replayArgs={...replayArgs,feedback:followup};
 const preciseAutomaticReplay=s.chapterMode==='auto_roleplay'&&replayArgs?.fromRound!=null;
 if(preciseAutomaticReplay)applyContinuationReplay(s,replayArgs,true);
 if(!chapterHistoryCompatible(s)){run.roleplayRestartReason='旧检查点包含演绎目标章之后的资料，原记录保留。';return null;}
 if(!await currentSources(s,run.entry)){if(preciseAutomaticReplay)fail('roleplay_sources_changed','保留的前序或子场依据已变化，无法从指定轮次续演；原记录保留。');run.roleplayRestartReason='旧检查点使用的正式资料版本已变化，原记录保留。';return null;}
 const pending=s.pendingNarrative?.opening;
 const openingReview=pending&&s.narrativeReviews?.['state-review:'+pending.hash];
 if(narrative.enabled(s)&&s.phase==='setup'&&!s.personalBaselineReviewed&&(s.openingRepairAttempt||0)>=2&&
  (openingReview?.decision==='revise'||!pending&&prior.status==='paused'&&prior.errorCode==='narrative_delta_rejected')){
  if(openingReview?.decision==='revise'){
   const correction=JSON.stringify({stage:'opening',feedback:openingReview.feedback,issues:openingReview.issues});
   if(!s.feedback.includes(correction))narrativeRuntime.addStateFeedback(s,correction);
  }
  clearUnacceptedOpening(s);
  s.openingRepairAttempt=0;
 }
 if(newDirection&&(preciseAutomaticReplay||s.userDirections?.at(-1)!==followup)){
  s.userDirections=[...(s.userDirections||[]),followup];if(s.feedback.at(-1)!==followup)s.feedback.push(followup);
  const replayScene=preciseAutomaticReplay?s.theatres.at(-1):null;
  if(replayScene){
   s.automaticReplayDirectionScenes={...s.automaticReplayDirectionScenes,[s.userDirections.length]:replayScene.id};
   if(!s.automaticReplayFeedback.includes(followup))s.automaticReplayFeedback.push(followup);
  }
 }
 let recoveredAutomatic=false;
 if(incompleteAutomaticRecord&&!preciseAutomaticReplay){
  try{
   recoveredAutomatic=automatic.recoverPreparedRecord(s);
   s.historyNotice='已找回旧候选遗漏的已接受子场记录。保留演绎，重新写作并审阅本章；旧稿保留在原会话。';
  }catch(error){
   if(error.code!=='automatic_checkpoint_invalid')throw error;
   run.roleplayRestartReason='旧候选缺少子场事实，后续记录基于不同前序，需从正式资源新建演绎；旧会话保留。';
   return null;
  }
 }
 if(prior.needsReplay&&!preciseAutomaticReplay){
  narrative.enabled(s)?narrativeRuntime.addStateFeedback(s,prior.error||'作者要求回到演绎修订'):s.feedback.push(prior.error||'作者要求回到演绎修订');
  // Resetting an unpublished personal view invalidates its IDs, but must retain
  // the reviewer's concrete correction instead of only a generic pause label.
  const replayReview=Object.entries(prior.outputs||{}).filter(([key,value])=>/^(personal-input-review|resolution-review):/u.test(key)&&value.decision==='revise').at(-1)?.[1];
  if(replayReview){const feedback=JSON.stringify({review:replayReview.feedback,corrections:replayReview.issues.map(issue=>issue.revisionGoal)});narrative.enabled(s)?narrativeRuntime.addStateFeedback(s,feedback):s.feedback.push(feedback);}
  if(!explicitReplay){
   if(s.protocolVersion>=6&&replayReview&&Object.entries(prior.outputs||{}).filter(([key,value])=>key.startsWith('personal-input-review:')&&value.decision==='revise').at(-1)?.[1]===replayReview)s.replayFromRound=personalInputReplayRound(prior,prior.rounds.at(-1),replayReview);
   if(s.replayFromRound)rewindFromRound(s,s.replayFromRound);else resetForReplay(s);
  }
 }
 if(explicitReplay&&!preciseAutomaticReplay)applyContinuationReplay(s,replayArgs,true);
 if(s.creationProtocolVersion===1){
  s.composition=null;
  for(const key of Object.keys(s.outputs))if(creation.invalidatedKey(key))delete s.outputs[key];
  // Resume the completed editorial work only when the new run differs by
  // execution identity alone. Recorder/tool permissions keep the new binding.
  if(prior.phase==='memory'&&!routeChanged&&!newDirection&&!source.userRejection&&!prior.needsReplay&&!explicitReplay&&!recoveredAutomatic&&prior.creationBinding){
   const oldBinding=prior.creationBinding;
   const oldIdentity={id:prior.id,ownerRunId:prior.ownerRunId,generation:prior.generation};
   const keyFor=(session,binding)=>'author:'+creation.digest({binding,composition:prior.composition,feedback:session.feedback,previous:session.previousCandidate?.contents?.[session.chapterResourceRef]});
   const oldKey=keyFor(prior,oldBinding),author=prior.outputs[oldKey];
   if(author?.content?.trim()&&!author.needsReplay&&keyFor(s,oldBinding)===oldKey&&
    creation.snapshot(prior,castOf(prior)).binding===oldBinding&&
    creation.snapshot({...s,...oldIdentity},castOf(s)).binding===oldBinding){
    const {binding}=creation.snapshot(s,castOf(s));
    const newKey=keyFor(s,binding);
    const rebinding=new Map([[oldKey,newKey]]);
    const sizeCheck=require('./roleplayActionBeats').completionCheck(prior,author.content);
    const oldLengthKey=sizeCheck?'author:length:'+creation.digest({binding:oldBinding,content:author.content,sizeCheck}):null;
    const revised=oldLengthKey?prior.outputs[oldLengthKey]:null;
    if(revised)rebinding.set(oldLengthKey,'author:length:'+creation.digest({binding,content:author.content,sizeCheck}));
    const reviewed=prior.postwrite?.phase==='completed'&&[author,revised].filter(Boolean).find(value=>prior.postwrite.key===creation.digest({binding:oldBinding,author:value}));
    s.creationBinding=binding;s.composition=clone(prior.composition);
    for(const [from,to] of rebinding)s.outputs[to]=clone(prior.outputs[from]);
    const compositionOutput=prior.outputs['composition:'+oldBinding];
    if(compositionOutput)s.outputs['composition:'+binding]=clone(compositionOutput);
    s.lengthRevisionKeys=(prior.lengthRevisionKeys||[]).map(key=>rebinding.get(key)||key);
    s.automaticRevisionCount=prior.automaticRevisionCount||0;
    if(reviewed)s.postwrite.key=creation.digest({binding,author:reviewed});
    if(prior.writerDialogue?.binding===oldBinding){
     s.writerDialogue={...clone(prior.writerDialogue),key:rebinding.get(prior.writerDialogue.key)||prior.writerDialogue.key,binding,
      pages:prior.writerDialogue.pages.map(page=>({...page,binding}))};
     s.pendingReadHistory=[];
    }
   }
  }
 }
 if(source.userRejection&&!recoveredAutomatic&&!explicitReplay){s.previousCandidate=s.candidate;if(s.chapterMode==='auto_roleplay')s.automaticDraft=s.previousCandidate?.contents?.[s.chapterResourceRef]||s.automaticDraft;s.candidate=null;s.phase='author';for(const key of Object.keys(s.outputs))if(key.startsWith('author:'))delete s.outputs[key];}
 return s;
}
function approvedPendingResolution(s,round){
 if(!narrative.enabled(s)||!round.resolveAttempt)return null;
 const attempt=round.resolveAttempt-1,key='resolve:'+round.number+':'+attempt;
 const result=s.outputs[key],candidate=round.stateCandidate;
 if(!result||!candidate||candidate.key!==key||candidate.baseRevision!==s.narrativeState.revision||s.pendingNarrative?.[key]?.hash!==candidate.hash)return null;
 const binding=narrativeRuntime.inputBinding(s,creation.digest({result,proposals:round.proposals}));
 if(candidate.metadata?.inputBinding!==binding)return null;
 const adjudication=round.adjudication;
 if(adjudication?.mode==='single_pass'&&adjudication.callKey===key&&adjudication.candidateHash===candidate.hash)return result;
 const review=s.outputs['resolution-review:'+round.number+':'+attempt];
 return review?.decision==='ready'&&round.resolutionReviews?.at(-1)?.decision==='ready'&&creation.digest(round.resolutionReviews.at(-1))===creation.digest(review)?result:null;
}
async function execute(service,run,s,controller){
 if(s.taskReasoningPolicy===1&&run.route)run.route={...run.route,taskReasoningPolicy:1,...(s.outputSchemaPolicy?{outputSchemaPolicy:s.outputSchemaPolicy}:{})};
 activateSceneRequirements(run);
 if(s.chapterMode==='auto_roleplay'&&s.automaticPrepared&&s.taskConstraints.memoryUpdateRequired===false&&s.plotRequirements?.delivery?.memory?.policy!=='update'&&run.explicitTaskConstraints?.memoryUpdateRequired==null){
  run.taskConstraints={...run.taskConstraints,memoryUpdateRequired:false,atomicMemoryWithChapter:false};
 }
 const live=()=>{if(controller.signal.aborted||run.interruptionRequested||run.userRejection||run.finalizing||service.activeRuns.get(run.runId)!==run)fail('turn_interrupted','演绎已停止');};
 const call=(key,profile,input,schema)=>invoke(service,run,s,key,profile,input,schema,controller,live);
 const setPhase=async phase=>{live();if(s.phase===phase)return;s.phase=phase;await checkpoint(service,run,s,live);};
 const authorScope=require('./roleplayAuthorInput');
 const write=async(snap,key,extra={})=>{if(s.outputs[key])return s.outputs[key];
    const unboundLimited=authorScope.unboundLimitedFocus(s);
    if(s.chapterMode==='auto_roleplay'){
     const ordinary=require('./ordinaryWriting'),payload={text:s.requestText,editorContext:{resourceRef:s.chapterResourceRef}};
     const input=ordinary.preparationInput(payload,run,[],[]),context={...(narrative.enabled(s)?creation.packet(snap).referenceContext:snap.input.referenceContext),personalBaselines:snap.input.personalBaselines};
     const schema=input.outputSchema(s.context);
     if(unboundLimited)schema.properties.narrativePerspective=object({mode:{type:'string',enum:['limited']},focusCharacterRef:{type:'null'}});
     const response=await service.runOneShot({text:input.text+'\n'+JSON.stringify({context,writingContract:s.craftContract,perspectiveNotice:snap.input.perspectiveNotice,theatreRecords:snap.input.recorder,...(s.deferredTheatreProse?{passageSequence:require('./automaticRoleplay').writerSequence(s,snap.input.recorder),compositionInstruction:'依passageSequence的先后顺序，把theatreRecords中已核验交互写成有声音的完整正文，保留标准片段的有效文字与位置。事件ID只用于对齐，不能照抄内部标识。不得把对白概括为流程记录，不新增关键事实或人物知情。'}:{}),previousCandidate:extra.previousProse?{changes:[{resourceRef:s.chapterResourceRef,content:extra.previousProse}]}:null,postwrite:extra.postwrite||null,instruction:extra.postwrite?.lengthTarget?extra.postwrite.instructions:!extra.postwrite&&s.deferredTheatreProse?'你是整章writer。按passageSequence顺序，依据theatreRecords中已核验的实际台词、选择、见闻与后果创作完整章节。保留标准片段有效文字；把交互写成小说，不照抄内部记录，不将有效直接对白统一概述。组织人物声音与节奏，但不得改变关键事实、行动归属、知情先后或补写尚未发生的结果。当前没有旧全文，不编造返修过程。changes只交唯一目标章节完整content，不产生人物记忆。':'保留有效的叙述和人物声音，根据有正文引用的审查意见修订跨段承接、情绪推进及表达问题。不要把小剧场改写为梗概或从头另写一章，不按事件逐条扩写，不以机械合段解决衔接。记录约束事实和知情范围。本次changes只交目标章节完整content，不产生人物记忆。'}),outputSchema:schema,readOnly:true,isolatedIdentity:true,purpose:extra.postwrite?'writing_revision':'automatic_chapter_writer',parentRunId:run.runId,route:run.route,abortSignal:controller.signal,onStarted:async execution=>{live();s.calls.push({key,...execution});await checkpoint(service,run,s,live);}});live();
     const value=JSON.parse(response.text);if(value.changes?.length!==1||value.changes[0].resourceRef!==s.chapterResourceRef||!value.changes[0].content?.trim())fail('roleplay_invalid_author','整章标准writer必须返回唯一目标章节的完整正文');
     const authored={content:value.changes[0].content,needsReplay:false,feedback:'',fromRound:0};s.outputs[key]=authored;await checkpoint(service,run,s,live);return authored;
    }
    // A retained limited-view page must belong to this exact authority snapshot.
    const retainedPages=s.writerDialogue?.binding===snap.binding?s.writerDialogue.pages:
     s.taskConstraints.narrativePerspective?.mode==='limited'?[]:(s.pendingReadHistory||[]).map(page=>({...page,binding:snap.binding}));
    const dialogue=s.writerDialogue?.key===key&&s.writerDialogue.binding===snap.binding?s.writerDialogue:{key,pages:retainedPages,requests:[],binding:snap.binding};s.writerDialogue=dialogue;s.pendingReadHistory=[];
    let final;const writerPacket=creation.packet(snap),writerSources=narrative.enabled(s)?narrativeRuntime.contextSources(writerPacket.referenceContext):[];
    const response=await service.runOneShot({text:JSON.stringify({...writerPacket,composition:s.composition,readHistory:dialogue.pages,...(s.fragmentOnly?{passageScope:'仅本场完整角色交互片段，不重写前文或预写场外内容',previousNarrativeText:unboundLimited?'':s.previousNarrativeText||''}:{}),...extra}),identityInstructions:s.instructionSnapshot.author,outputSchema:creation.writerSchemaFor(snap),readOnly:true,isolatedIdentity:true,abortSignal:controller.signal,purpose:'roleplay_author',parentRunId:run.runId,route:run.route,maxTurns:4,
     onStarted:async execution=>{live();s.calls.push({key,...execution});await checkpoint(service,run,s,live);},
     identityDialogue:async response=>{
      live();if(!await currentSources(s,run.entry))fail('roleplay_sources_changed','补读时来源已变化');
      const value=JSON.parse(response.text);validateShape(value,creation.writerSchemaFor(snap));
      if(value.kind!=='read'){if(value.kind==='draft'&&(!value.content.trim()||value.fromRound!==0)||value.kind==='replay'&&(value.content.trim()||!value.feedback.trim()))fail('roleplay_invalid_author','作者输出类型与内容冲突');final=value;return null;}
      if(value.content.trim())fail('roleplay_invalid_author','补读请求不能同时发布正文');
      if(dialogue.requests.length>=3)fail('roleplay_read_budget','作者已用完三轮补读，保留资料检查点等待继续');
      const page=creation.readRecorder(s,snap,value.readRequest);await consumeSources(s,run.entry,page.sources||[]);const requestKey=creation.digest(value.readRequest);
      if(dialogue.requests.includes(requestKey))fail('roleplay_read_no_progress','作者重复读取同一页，已暂停');
      dialogue.requests.push(requestKey);dialogue.pages.push(page);writerSources.push(...(page.sources||[]));await checkpoint(service,run,s,live);return JSON.stringify({readResult:page});
     }});
    live();if(narrative.enabled(s))require('./narrativeDeliveries').record(s,run,writerSources,response);if(!final){const value=JSON.parse(response.text);validateShape(value,creation.writerSchemaFor(snap));if(value.kind==='read')fail('roleplay_read_budget','作者未完成正文');final=value;}
    const value={content:final.content,needsReplay:final.kind==='replay',feedback:final.feedback,fromRound:final.fromRound};s.outputs[key]=value;await checkpoint(service,run,s,live);
    return value;
 };
 const pendingOpening=()=>narrative.enabled(s)&&s.phase==='setup'&&!s.personalBaselineReviewed?s.pendingNarrative?.opening:null;
 async function acceptOpening(candidate){
  const policy=run.taskConstraints.savePolicy;
  const scoped=await require('./writingScope').bindCandidateScope(run.entry,{...run.taskConstraints,savePolicy:null},{participantCharacterRefs:s.boundParticipantRefs,resourceRefs:[s.chapterResourceRef]});
  scoped.savePolicy=policy;
  if(!s.sources.some(source=>source.resourceRef===s.chapterResourceRef)){
   const chapter=await readResource(run.entry,s.chapterResourceRef).catch(error=>{if(error.code==='ENOENT'||error.details?.reason==='resource_not_found')return null;throw error;});
   s.sources.push({resourceRef:s.chapterResourceRef,hash:chapter?.sourceHash||null});
  }
  await checkpoint(service,run,s,live);
  await narrativeRuntime.gate({service,run,s,controller,live,checkpoint:()=>checkpoint(service,run,s,live),candidate,updates:{phase:'directing',personalBaselineReviewed:true,openingRepairAttempt:0}});
  run.taskConstraints=scoped;s.taskConstraints=clone(scoped);
 }
 const pauseForLength=async content=>{const result=require('./roleplayActionBeats').completionCheck(s,content);if(!result)return false;require('./roleplayActionBeats').deferCompletion(s,content,result);await checkpoint(service,run,s,live);return true;};
 try{
  if(narrative.enabled(s))narrative.assertCompatible(s.narrativeState);
  if(s.chapterMode==='auto_roleplay'&&![4,5].includes(s.automaticProtocolVersion))fail('automatic_protocol_unavailable','自动片段协议已变化，请开始新尝试；历史结果保留');
  if(s.protocolVersion>=6&&s.autonomyInputVersion!==1)fail('roleplay_autonomy_protocol_unavailable','人物自主输入协议不兼容，请从正式资料开始新尝试，历史记录保留');
  if(s.creationProtocolVersion!=null&&![0,1].includes(s.creationProtocolVersion))fail('roleplay_creation_protocol_unavailable','不能执行未知创作协议');
  if(!chapterHistoryCompatible(s))fail('narrative_version_unavailable','旧检查点包含演绎目标章之后的资料，请从正式资料开始新尝试');
  if(!await currentSources(s,run.entry))fail('roleplay_sources_changed','演绎依据已变化，请重新开始本场演绎');
  freezeSessionInstructions(s);
  if(s.participants.length&&!pendingOpening()){const policy=run.taskConstraints.savePolicy;run.taskConstraints=await require('./writingScope').bindCandidateScope(run.entry,{...run.taskConstraints,savePolicy:null},{participantCharacterRefs:require('./automaticRoleplay').candidateParticipants(s,run.taskConstraints),resourceRefs:[s.chapterResourceRef]});run.taskConstraints.savePolicy=policy;}
  s.status='running';s.error=null;s.errorCode=null;s.pauseReason=null;await checkpoint(service,run,s,live);
  if(s.protocolVersion>=6){
   const requirements=require('./plotRequirements'),texts=[s.requestText,...(s.userDirections||[])];
   if(!(s.fragmentOnly&&s.parentChapterId===run.parentChapterId&&s.plotRequirements?.scope)&&(!s.plotRequirements||JSON.stringify(s.plotRequirements.sources.map(x=>x.text))!==JSON.stringify(texts))){
    if(narrative.enabled(s)&&s.phase==='setup'&&!s.personalBaselineReviewed){
     if(pendingOpening())clearUnacceptedOpening(s);
     s.openingRepairAttempt=0;
    }
    await setPhase('requirements');
    const cast=requirementsCast(s);
    const input={sources:texts,cast,existingPlotPlan:s.plotPlan,previousContract:s.plotRequirements||null,instruction:'续办时保留既有剧情节点的原始要求与出处，同时提取追加来源；现有节点不是新的作者要求，不可把导演节点升级为硬要求。复合句按内容区分行为、个人心理/身体反应和抽象结果；作者明确给出的具体个人反应须保留及其触发条件，不因它写在“最后/终于”之后就只归为抽象result而丢失。不得从笼统结局自行补具体内心。仅针对导演指导或资料核验的限制是执行边界，不是禁止角色自主生成相应的动机、情绪、反问或策略；不能将这种方法限制误提取成演员故事禁令。'};
    if(texts.length>1)input.instruction+=' sources按作者发送顺序。后续明确撤销或替换早先要求时，从当前生效requirements中移除被撤销或替换的条目，保留其余有效要求和原始引文。已接受的历史事实仍然成立；本契约只管继续生成的剧情，撤销旧要求不等同于禁止角色自主采取相同行动。';
    const key='requirements:'+creation.digest(texts);
    const raw=s.pendingPlotRequirements||await call(key,'requirements',input,requirements.schemaFor(narrative.enabled(s)));
    try{
     const nextContract=validateRequirements(raw,texts,cast.map(person=>person.characterRef),s);
     const previous=s.plotRequirements;
     if(previous&&previous.id!==nextContract.id){
      const globalScene=s.chapterMode!=='auto_roleplay'&&!s.fragmentOnly;
      const plan=globalScene?protocol.reconcilePlan(s,nextContract):null;
      if(narrative.enabled(s)){
       const nextRound=s.round+1;
       const acceptedEffects=s.narrativeState.journal.some(entry=>entry.round>=nextRound&&
        (entry.batch.events.length||entry.batch.perceptions.length||entry.changes.length||entry.admissions.length));
       if(globalScene&&!acceptedEffects&&s.rounds.some(round=>round.number===nextRound)){
        // Direction-only preparation can be checkpointed before its actors finish.
        // Retire that plan and its calls while preserving any accepted external facts.
        rewindFromRound(s,nextRound);
       }else{
        if(globalScene){
         const staleReviews=new Set(s.rounds.filter(round=>round.number===nextRound&&round.stateCandidate)
          .map(round=>'state-review:'+round.stateCandidate.hash));
         retireCallDeliveries(s,key=>staleReviews.has(key)||
          /^(actor|resolve|resolution-review|personal-input-review|personal-input-correction|local-routing|actor-repair):/u.test(key)&&Number(key.split(':')[1])===nextRound);
        }
        narrative.invalidateUnpublished(s,'author_contract_changed');
       }
      }
      if(plan){
       s.plotPlan=plan;
       const retainedNodes=new Set(plan.map(node=>node.id));
       s.plotProgress=s.plotProgress.filter(progress=>retainedNodes.has(progress.nodeId));
      }
      s.plotRequirementsHistory=[...(s.plotRequirementsHistory||[]),clone(previous)];
     }
     s.plotRequirements=nextContract;
     s.forcePrepareOnNextRound=true;
    }catch(error){s.failedOutputs=[...(s.failedOutputs||[]),{key,profile:'requirements',value:raw,error:error.message}];s.pendingPlotRequirements=null;delete s.outputs[key];throw error;}
    s.pendingPlotRequirements=null;if(s.participants.length)protocol.validatePlan(s.plotPlan,texts,s);await checkpoint(service,run,s,live);
   }
    const policy=s.plotRequirements.delivery?.memory?.policy;
    if(!s.fragmentOnly&&policy&&policy!=='unspecified'){
     const required=policy==='update',explicit={...(run.taskConstraints.intentBinding?.declaredRequirements||{}),...(run.explicitTaskConstraints||{})};
     if(explicit.memoryUpdateRequired!=null&&explicit.memoryUpdateRequired!==required)fail('task_constraints_invalid','记忆交付取舍与已绑定要求冲突，请核对原文');
     run.taskConstraints={...run.taskConstraints,memoryUpdateRequired:required,atomicMemoryWithChapter:required&&explicit.atomicMemoryWithChapter!==false};s.taskConstraints=clone(run.taskConstraints);
    }
    await checkpoint(service,run,s,live);
  }
  if(s.chapterMode==='auto_roleplay'&&!narrative.enabled(s)&&!s.automaticPrepared)await require('./automaticRoleplay').prepare({service,run,s,controller,live,checkpoint:()=>checkpoint(service,run,s,live)});
  if(!s.participants.length&&!s.automaticPrepared&&require('./narrativeBootstrap').inheritScene(s,run))await checkpoint(service,run,s,live);
  if(pendingOpening()){
   try{await acceptOpening(pendingOpening());}catch(error){
    if(error.code!=='narrative_delta_rejected'||(s.openingRepairAttempt||0)>=2)throw error;
    s.openingRepairAttempt=(s.openingRepairAttempt||0)+1;clearUnacceptedOpening(s);await checkpoint(service,run,s,live);
   }
  }
  if(!s.participants.length&&!s.automaticPrepared&&(s.chapterMode!=='auto_roleplay'||s.context.actors.length&&!s.context.useDirectoryCast)){
   const {participantCharacterRefs:boundRefs=[]}=run.taskConstraints;
   const memoryParticipantCount=require('./writingScope').participantCountConstraint(run.taskConstraints);
   if(boundRefs.length&&memoryParticipantCount!=null&&boundRefs.length!==memoryParticipantCount)fail('participant_count_mismatch','明确绑定 '+boundRefs.length+' 位角色，但本次要求 '+memoryParticipantCount+' 位角色');
   await setPhase('setup');
   for(let setupAttempt=s.openingRepairAttempt||0;;setupAttempt++){
   const refs=s.context.actors.filter(a=>a.card&&a.card.exists!==false).map(a=>a.characterRef);
   const sources=[...s.context.sharedSources,...s.context.actors.flatMap(a=>[a.card,a.subjectiveMemory].filter(Boolean))].filter(x=>x.resourceRef!=='style:memory').map(x=>x.resourceRef);
   const setupKey=setupAttempt?'setup:state-repair:'+setupAttempt:'setup',setupInput={request:s.requestText,userDirections:s.userDirections||[],feedback:s.feedback,context:s.context,...(narrative.enabled(s)?{entryNarrativeState:narrative.directorView(s.context.useDirectoryCast?{...s,sources:s.sources.filter(source=>!/^character(?:-memory)?:/u.test(source.resourceRef))}:s),inheritedParticipantRefs:Object.keys(s.narrativeSeed?.actors||{})}:{}),plotRequirements:s.plotRequirements||null,sceneScope:s.sceneScope||null};
   const bootstrap=require('./narrativeBootstrap');
   const setup=bootstrap.staged(s)?await bootstrap.prepare({s,run,input:setupInput,key:setupKey,call,concurrent}):await call(setupKey,'setup',setupInput,protocol.setupSchema(refs,sources,s.protocolVersion));
   if(!/^chapter:.+\.md$/u.test(setup.chapterResourceRef))fail('roleplay_target_invalid','导演未选择有效章节');
   const selected=setup.participants.map(p=>p.characterRef);
   const bound=run.taskConstraints.participantCharacterRefs;
   const policy=run.taskConstraints.savePolicy;
   if(!narrative.enabled(s)){run.taskConstraints=await require('./writingScope').bindCandidateScope(run.entry,{...run.taskConstraints,savePolicy:null},{participantCharacterRefs:selected,resourceRefs:[setup.chapterResourceRef]});run.taskConstraints.savePolicy=policy;}
   s.taskConstraints=clone(run.taskConstraints);
   protocol.validatePlan(setup.plotPlan,[s.requestText,...(s.userDirections||[])],s);
   s.chapterResourceRef=setup.chapterResourceRef;s.scene=setup.scene;s.initialScene=setup.scene;s.plotPlan=setup.plotPlan;s.plotProgress=setup.plotPlan.map(n=>({nodeId:n.id,status:'pending',eventIds:[]}));
   s.participants=setup.participants.map(p=>{const bound=protocol.bindParticipant(s,p),old=s.narrativeSeed?.actors?.[p.characterRef];return old?{...bound,selfFacts:clone(old.selfFacts||bound.selfFacts),subjectiveBaseline:clone(old.subjectiveBaseline||bound.subjectiveBaseline)}:bound;});
   if(narrative.enabled(s)){
    s.participants=narrativeCast.assignHandles(s.participants,Object.values(s.narrativeSeed?.actors||{}));s.boundParticipantRefs=[...(bound.length?bound:selected)];s.initialNarrativeParticipants=clone(s.participants);narrative.register(s.narrativeState,s.participants);
    const candidate=narrativeRuntime.retain(s,'opening',{round:0,batch:protocol.materialize(s,{number:0,proposals:{}},[],setup.opening),changes:setup.stateChanges});
    try{await acceptOpening(candidate);}catch(error){
     if(error.code!=='narrative_delta_rejected'||setupAttempt>=2)throw error;
     s.openingRepairAttempt=setupAttempt+1;clearUnacceptedOpening(s);await checkpoint(service,run,s,live);continue;
    }
   }else{appendEvents(s,setup.opening,0);s.phase='directing';await checkpoint(service,run,s,live);}
   if(!narrative.enabled(s)&&!s.sources.some(source=>source.resourceRef===s.chapterResourceRef)){
    const chapter=await readResource(run.entry,s.chapterResourceRef).catch(error=>{if(error.code==='ENOENT'||error.details?.reason==='resource_not_found')return null;throw error;});
    s.sources.push({resourceRef:s.chapterResourceRef,hash:chapter?.sourceHash||null});
   }
   break;}
  }
  if(s.chapterMode==='auto_roleplay'&&narrative.enabled(s)&&!s.automaticPrepared&&s.context.useDirectoryCast&&!s.chapterResourceRef){
   s.chapterResourceRef=s.taskConstraints.targetResourceRefs?.find(ref=>ref.startsWith('chapter:'))||s.context.editorResourceRef;
   if(!s.chapterResourceRef)fail('roleplay_target_invalid','自动写作缺少目标章节');
  }
  if(s.chapterMode==='auto_roleplay'&&narrative.enabled(s)&&!s.automaticPrepared)await require('./automaticRoleplay').prepare({service,run,s,controller,live,checkpoint:()=>checkpoint(service,run,s,live)});
  if(narrative.enabled(s))require('./narrativeDeliveries').publish(s,run);
  for(const source of narrative.enabled(s)?[]:[...s.context.sharedSources,...s.context.actors.flatMap(a=>[a.card,a.subjectiveMemory].filter(Boolean))]){
   if(source.exists===false||!source.hash)continue;
   if(!run.items.some(item=>item.id==='roleplay-source:'+s.id+':'+source.resourceRef))run.items.push({id:'roleplay-source:'+s.id+':'+source.resourceRef,type:'roleplaySourceDelivery',origin:'host',executionRunId:s.calls.find(c=>c.key==='setup')?.runId,status:'completed',result:{structuredContent:source}});
  }
  let refs=s.participants.map(p=>p.characterRef);const limit=s.round+12;
  while(!s.ended&&s.round<limit){
   let r=s.rounds.find(r=>r.number===s.round+1);
   if(!r){r={number:s.round+1,proposals:{}};s.rounds.push(r);}
   await setPhase('directing');
   if(!r.prepared&&s.protocolVersion>=6&&!s.forcePrepareOnNextRound){const previous=s.rounds.find(x=>x.number===r.number-1);if(previous?.nextActiveCharacterRefs?.length&&!narrativeRuntime.requiresPreparation(s,previous.nextActiveCharacterRefs)){r.active=previous.nextActiveCharacterRefs;r.directions=[];r.directorDecision='autonomous';r.prepared=true;await checkpoint(service,run,s,live);}}
   if(!r.prepared){
    for(let prepareAttempt=0;;prepareAttempt++){
    const prepareKey='direct:'+r.number+(prepareAttempt?':state-repair:'+prepareAttempt:'');
    const next=await call(prepareKey,'director',{stage:'prepare',cast:castOf(s),request:s.requestText,plotRequirements:s.plotRequirements||null,context:s.context,scene:s.scene,plotPlan:s.plotPlan,plotProgress:s.plotProgress,...(!narrative.enabled(s)?{events:s.events,rounds:s.rounds,actorViews:refs.map(ref=>({characterRef:ref,...actorInput(s,ref,r.number)}))}:{}),feedback:s.feedback},protocol.prepareSchema(refs,s.events.map(e=>e.id),refs.flatMap(ref=>protocol.personalSourceIds(s,ref)),s.plotPlan.map(n=>n.id),s.protocolVersion,s.plotRequirements?.requirements.map(r=>r.id)||[]));
    try{
     if(narrative.enabled(s)){
      const admitted=await narrativeCast.admissions(s,run,next.admissions);s.context=admitted.context;s.sources=admitted.sources;const view={...s,context:admitted.context,sources:admitted.sources,participants:[...s.participants,...admitted.participants]};
      protocol.validateDirections(view,next.activeCharacterRefs,next.directions,next.events,next.decision);
      if(next.events.length||next.stateChanges.length||next.directions.length||admitted.participants.length){
       const preparedRound={...r,active:next.activeCharacterRefs,directions:next.directions.map(d=>({...d,id:crypto.randomUUID()})),directorDecision:next.decision,causalAssessment:next.causalAssessment,interventionContractId:s.plotRequirements?.id||null,prepared:true,personalInputReviewed:true};
       const candidate=narrativeRuntime.retain(s,'prepare:'+r.number,{inputBinding:creation.digest(next),round:r.number,batch:protocol.materialize(view,{number:r.number,proposals:{}},[],next.events),changes:next.stateChanges,admissions:admitted.participants,metadata:{directions:preparedRound.directions,decision:next.decision,preparedRound}});await checkpoint(service,run,s,live);
       s.context=admitted.context;s.sources=admitted.sources;await checkpoint(service,run,s,live);await narrativeRuntime.gate({service,run,s,controller,live,checkpoint:()=>checkpoint(service,run,s,live),candidate,updates:{rounds:s.rounds.map(old=>old===r?candidate.metadata.preparedRound:old),forcePrepareOnNextRound:false}});
       // Commit operated on the same session contents, with newly read sources.
       const committed=await store.get(s.id);Object.assign(s,committed);
      }
      refs=s.participants.map(p=>p.characterRef);r=s.rounds.find(x=>x.number===r.number);r.personalInputReviewed=true;
     }else{protocol.validateDirections(s,next.activeCharacterRefs,next.directions,next.events,next.decision);appendEvents(s,next.events,r.number);}
    }catch(error){delete s.outputs[prepareKey];if(error.code==='narrative_delta_rejected'&&prepareAttempt<2){await checkpoint(service,run,s,live);continue;}throw error;}
    if(r.prepared){break;}
    r.directorDecision=next.decision||null;r.causalAssessment=next.causalAssessment||null;r.interventionContractId=s.plotRequirements?.id||null;
    r.active=next.activeCharacterRefs;r.directions=next.directions.map(d=>({...d,id:crypto.randomUUID()}));r.prepared=true;s.forcePrepareOnNextRound=false;await checkpoint(service,run,s,live);break;}
   }
   if(agency.lean(s)&&r.directorDecision==='conclude'&&!r.active.length&&!r.directions.length&&!Object.keys(r.proposals).length
      &&!s.narrativeState.journal.some((entry,index)=>index>=(s.narrativeSeed?.journal.length||0)&&entry.round===r.number)){
    // Pure closure needs no actor or second director result. The prepare
    // validation already checked the completed mandatory nodes. Inherited
    // child-local round numbers do not describe the current scene.
    protocol.validateDirections(s,[],[],[],'conclude');
    s.rounds=s.rounds.filter(round=>round!==r);
    s.ended=true;
    await checkpoint(service,run,s,live);
    break;
   }
   if(narrative.enabled(s)&&!Object.keys(r.proposals).length){
    const scheduled=narrativeRuntime.completeResponseSchedule(s,r.active);
    if(JSON.stringify(scheduled)!==JSON.stringify(r.active)){r.responseHandoff={requested:clone(r.active),scheduled:clone(scheduled)};r.active=scheduled;await checkpoint(service,run,s,live);}
   }
   if(s.protocolVersion>=6&&!r.personalInputReviewed&&(!s.personalBaselineReviewed||r.directions.length)){
    while(!r.personalInputReviewed){
    await setPhase('validating');
    const correctionCount=r.personalInputCorrections?.length||0;
    const checked=await call('personal-input-review:'+r.number+(correctionCount?':'+correctionCount:''),'personal_input_review',{cast:castOf(s),request:s.requestText,context:s.context,plotRequirements:s.plotRequirements,actorViews:refs.map(ref=>({characterRef:ref,...actorInput(s,ref,r.number)})),directions:r.directions},protocol.reviewSchemaFor(s,r));
    r.personalInputReview=checked;
    if(checked.decision==='ready'&&checked.issues.length)fail('roleplay_review_invalid','个人输入通过意见不能包含未解决问题');
    const directionIds=new Set(r.directions.map(d=>d.id));
    if(checked.decision!=='ready'&&checked.issues.length&&checked.issues.every(issue=>issue.owner==='director'&&directionIds.has(issue.targetId))&&!Object.keys(r.proposals).length&&correctionCount<2){
     const schema=protocol.prepareSchema(refs,s.events.map(e=>e.id),refs.flatMap(ref=>protocol.personalSourceIds(s,ref)),s.plotPlan.map(n=>n.id),s.protocolVersion,s.plotRequirements?.requirements.map(q=>q.id)||[]);schema.properties.events.maxItems=0;
     await setPhase('directing');
     const corrected=await call('personal-input-correction:'+r.number+':'+correctionCount,'director',{stage:'prepare',cast:castOf(s),request:s.requestText,plotRequirements:s.plotRequirements,context:s.context,scene:s.scene,plotPlan:s.plotPlan,plotProgress:s.plotProgress,events:s.events,actorViews:refs.map(ref=>({characterRef:ref,...actorInput(s,ref,r.number)})),feedback:s.feedback,repair:{review:checked,originalDirections:r.directions,activeCharacterRefs:r.active,instruction:'仅修正尚未交给演员的当前指导中被独立核验定位的内容；保持原行动者集合，events必须为空。世界事件已发布，不得重复创建或改写。删除导演的未授权预设，不将删除内容变成演员不得自主产生的禁令。不改人物基线，不预写演员回应。返回完整prepare对象，随后重新接受独立个人输入核验。'}},schema);
     if(corrected.activeCharacterRefs.length!==r.active.length||corrected.activeCharacterRefs.some(ref=>!r.active.includes(ref))||corrected.events.length)fail('roleplay_guidance_repair_scope','指导修正不能更换行动者或增改世界事件');
     r.personalInputCorrections=[...(r.personalInputCorrections||[]),{review:checked,originalDirections:clone(r.directions),corrected}];r.directions=corrected.directions.map(d=>({...d,id:crypto.randomUUID()}));r.directorDecision=corrected.decision;await checkpoint(service,run,s,live);continue;
    }
    if(checked.decision!=='ready'){s.status='paused';s.error=checked.feedback;s.needsReplay=true;s.replayFromRound=personalInputReplayRound(s,r,checked);await checkpoint(service,run,s,live);return;}
    r.personalInputReviewed=true;s.personalBaselineReviewed=true;await checkpoint(service,run,s,live);
    }
   }
   await setPhase('acting');
   // Freeze all packets before any actor output is accepted.
   const packets=Object.fromEntries(r.active.map(ref=>[ref,clone(actorInput(s,ref,r.number))]));
   await concurrent(r.active,3,async ref=>{
    if(r.proposals[ref])return;
    const key='actor:'+r.number+':'+ref;
    const response=await call(key,'actor',packets[ref],protocol.actorSchema);
    try{r.proposals[ref]=protocol.bindResponse(response,s,ref,packets[ref]);}catch(error){delete s.outputs[key];throw error;}
    await checkpoint(service,run,s,live);
   });
   await setPhase('resolving');
   const localRepair=()=>require('./roleplayLocalRepair').repair({personalProtocolVersion:s.protocolVersion,round:r,review:r.resolutionReviews.at(-1),packetFor:ref=>actorInput(s,ref,r.number),call:async(...args)=>{await setPhase(args[1]==='actor'?'acting':'validating');return call(...args);},checkpoint:()=>checkpoint(service,run,s,live),bindResponse:(value,ref,packet)=>protocol.bindResponse(value,s,ref,packet),actorSchema:protocol.actorSchema,verifySources:async()=>{live();if(!await currentSources(s,run.entry))fail('roleplay_sources_changed','局部修正时演绎依据已变化');}});
   if(s.resolutionInputVersion>=2&&r.resolutionReviews?.at(-1)?.issues?.some(i=>i.owner==='actor')&&!r.actorRepairs?.some(j=>j.reviewIndex===r.resolutionReviews.length-1&&j.status==='completed')){if(!await localRepair()){s.status='paused';s.error=r.resolutionReviews.at(-1).feedback;s.needsReplay=true;s.replayFromRound=r.number;await checkpoint(service,run,s,live);return;}s.needsReplay=false;s.replayFromRound=null;}
   // The approval checkpoint may have reached disk immediately before a stop.
   // Commit that exact pending result without asking the director to decide again.
   let result=approvedPendingResolution(s,r);const attemptLimit=(r.resolveAttempt||0)+3;
   while(!result&&(r.resolveAttempt||0)<attemptLimit){
    const attempt=r.resolveAttempt||0;
    await setPhase('resolving');
    const resolveKey='resolve:'+r.number+':'+attempt;
    result=await call(resolveKey,'director',{stage:'resolve',cast:castOf(s),request:s.requestText,plotRequirements:s.plotRequirements||null,context:s.context,scene:s.scene,plotPlan:s.plotPlan,plotProgress:s.plotProgress,...(!narrative.enabled(s)?{confirmedEvents:s.events,schedulingHistory:s.rounds.filter(prior=>prior.resolved).map(prior=>({number:prior.number,active:prior.active,directorDecision:prior.directorDecision,sceneAfter:prior.sceneAfter,plotProgressAfter:prior.plotProgressAfter,pacingAssessment:prior.pacingAssessment}))}:{}),actualProposals:r.proposals,directions:r.directions,feedback:[...s.feedback,...(r.resolutionReviews||[]).filter(v=>v.decision==='revise').map(v=>v.feedback)]},protocol.resolutionSchema(refs,s.events.map(e=>e.id),Object.values(r.proposals).flatMap(p=>p.steps.map(step=>step.id)),s.plotPlan.map(n=>n.id),s.resolutionInputVersion,s.pacingVersion));
    if(agency.lean(s)&&result.actorIssues.length){
     const checked={decision:'revise',issues:result.actorIssues,feedback:'裁定发现未发布提案与本人合法输入或明确约束冲突。',origin:'adjudication'};
     r.resolutionReviews=[...(r.resolutionReviews||[]),checked];r.resolveAttempt=attempt+1;await checkpoint(service,run,s,live);
     if(await localRepair()){result=null;continue;}s.status='paused';s.error=checked.feedback;s.needsReplay=true;s.replayFromRound=r.number;await checkpoint(service,run,s,live);return;
    }
    if(s.pacingVersion>=1&&(!['advanced','held','stalled'].includes(result.pacingAssessment?.status)||!result.pacingAssessment.reason?.trim()||result.pacingAssessment.status==='advanced'&&!result.pacingAssessment.change?.trim())){delete s.outputs[resolveKey];fail('roleplay_pacing_invalid','节奏判断缺少真实变化或依据，不能把空记录视为推进');}
    let batch,progress;
    try{batch=protocol.materialize(s,r,result.outcomes,result.events);progress=protocol.plotProgress(s,result,batch);if(narrative.enabled(s)){r.stateCandidate=narrativeRuntime.retain(s,'resolve:'+r.number+':'+attempt,{round:r.number,batch,inputBinding:creation.digest({result,proposals:r.proposals}),changes:[...result.stateChanges,...Object.entries(r.proposals).flatMap(([ref,p])=>narrative.mentalChanges(ref,p,s.narrativeState,s.agencyVersion))],proposals:r.proposals,metadata:{lifecycle:{scope:s.fragmentOnly?'scene':'chapter',sceneEnded:result.sceneEnded,chapterEnded:result.chapterEnded,nextScene:result.nextScene}}});batch=r.stateCandidate.batch;progress=protocol.plotProgress(s,result,batch);protocol.validateProgressEvidence(result,batch);}}catch(error){delete s.outputs[resolveKey];throw error;}
    const formalSettlements=batch.events.filter(event=>event.routinePerformerRef&&!event.routinePerformerRef.startsWith('ephemeral:'));
    if(agency.lean(s)&&!formalSettlements.length){r.resolveAttempt=attempt+1;r.adjudication={mode:'single_pass',callKey:resolveKey,candidateHash:r.stateCandidate.hash};await checkpoint(service,run,s,live);break;}
    await setPhase('validating');
    const checked=await call('resolution-review:'+r.number+':'+attempt,'resolution_review',{cast:castOf(s),request:s.requestText,plotRequirements:s.plotRequirements||null,context:narrative.enabled(s)?narrativeRuntime.reviewSources(s,r.stateCandidate):s.context,plotPlan:s.plotPlan,plotProgress:s.plotProgress,scene:s.scene,confirmedEvents:narrative.enabled(s)?s.events.slice(-20):s.events,...(formalSettlements.length?{settlementSources:require('./roleplayActionBeats').settlementSources(s,formalSettlements)}:{}),...(s.protocolVersion>=6?{schedulingContract:{nextActiveNonempty:'通常直接自主回应；若仍有适用于该人的作者行为/心理要求，宿主先prepare，防止跳过有据个人指导。',nextActiveEmpty:'合法请求下一轮导演prepare，场景仍可保持未结束，不是停演；可用于重新考察条件与有据指导。'}}:{}),actorViews:refs.map(ref=>({characterRef:ref,...actorInput(s,ref,r.number)})),directions:r.directions,actualProposals:r.proposals,localRepairHistory:r.actorRepairs||[],...(s.protocolVersion>=6?{actorResponseContract:'只有导演投递的当前心理需要用户逐项授权。演员可以依本人合法信息自主产生未被作者规定的意图、情绪与选择，不能仅因作者未指定该自发动机就判actor错误；禁止导演设置某种动机不等于禁止演员本人产生它。真正越过已知信息、行动归属或明确故事限制时才返修。人物可以猜测、试探、说谎或误解；其发言只作为statement记录，不自动证实世界事实。缺乏真实证据不等于角色不能自主编出试探说辞；不得把此类说辞投递成已证实历史、本人凭空获得的真相或全知叙述。'}:{}),localRepairPolicy:'局部修正不得改变关键行为、结果、知情和关系。对照修前提案核验；需要这些变化时归actor责任，不能把旧的未通过提案当作已发生事实。',proposedResolution:result,...(narrative.enabled(s)?{stateCandidate:r.stateCandidate,narrativeState:narrative.directorView(s)}:{})},protocol.reviewSchemaFor(s,r));
    if(checked.decision==='ready'&&checked.issues.length||checked.issues.some(issue=>!issue.targetId.trim()||!issue.revisionGoal.trim())){delete s.outputs['resolution-review:'+r.number+':'+attempt];fail('roleplay_review_invalid','核对意见缺少定位或修订目标');}
    r.resolutionReviews=[...(r.resolutionReviews||[]),checked];r.resolveAttempt=attempt+1;await checkpoint(service,run,s,live);
    if(checked.decision==='ready')break;
    const baselineTargets=new Set(s.participants.flatMap(p=>[...p.selfFacts,...p.subjectiveBaseline].map(f=>f.id)));
    const affected=checked.issues.map(issue=>baselineTargets.has(issue.targetId)?0:(s.events.find(e=>e.id===issue.targetId)||s.perceptions.find(e=>e.id===issue.targetId))?.round??r.number);
    if(s.resolutionInputVersion>=2&&checked.issues.some(issue=>issue.owner==='actor')&&!affected.some(n=>n<r.number)&&await localRepair()){result=null;continue;}
    if(checked.issues.some(issue=>issue.owner==='actor')||affected.some(n=>n<r.number)){s.status='paused';s.error=checked.feedback;s.needsReplay=true;s.replayFromRound=Math.min(...affected);await checkpoint(service,run,s,live);return;}
    result=null;
   }
   if(!result){s.status='paused';s.error='裁定与角色提案仍有冲突，保留本轮提案，可继续核对。'+(r.resolutionReviews?.at(-1)?.feedback||'');await checkpoint(service,run,s,live);return;}
   const batch=narrative.enabled(s)?r.stateCandidate.batch:protocol.materialize(s,r,result.outcomes,result.events);
   const progress=protocol.plotProgress(s,result,batch);
   if(s.protocolVersion>=6){if(new Set(result.nextActiveCharacterRefs).size!==result.nextActiveCharacterRefs.length)fail('roleplay_active_invalid','下一轮行动者重复');r.nextActiveCharacterRefs=result.nextActiveCharacterRefs;}
   const sceneTransition=narrative.enabled(s)&&!s.fragmentOnly&&result.sceneEnded&&!result.chapterEnded;
   const acceptedRound={...r,...(sceneTransition?{nextActiveCharacterRefs:[]}:{}),...(s.pacingVersion>=1?{pacingAssessment:result.pacingAssessment}:{}),resolved:true,sceneAfter:result.scene,plotProgressAfter:progress};
   if(narrative.enabled(s)){await narrativeRuntime.commit({service,run,s,live,candidate:r.stateCandidate,updates:{rounds:s.rounds.map(old=>old===r?acceptedRound:old),plotProgress:progress,scene:sceneTransition&&result.nextScene.trim()?result.nextScene:result.scene,ended:s.fragmentOnly?result.sceneEnded:result.chapterEnded,round:r.number,forcePrepareOnNextRound:sceneTransition||s.forcePrepareOnNextRound,sceneTransitions:sceneTransition?[...(s.sceneTransitions||[]),{afterRound:r.number,from:s.scene,to:result.nextScene||null}]:s.sceneTransitions||[]}});r=s.rounds.find(x=>x.number===s.round);}else{Object.assign(r,acceptedRound);protocol.publish(s,batch);s.plotProgress=progress;s.scene=result.scene;s.ended=result.sceneEnded;s.round=r.number;await checkpoint(service,run,s,live);}
   if(s.pacingVersion>=1){const pacing=require('./roleplayPacing').assess(s.rounds,s.ended,s.pacingVersion);s.pacing=pacing;if(pacing.forcePrepare){s.forcePrepareOnNextRound=true;r.nextActiveCharacterRefs=[];if(pacing.repeatedRounds>=4)r.repetitionRescheduled=true;}const responseRecipients=pacing.pause?narrativeRuntime.responseContinuation(s):[];if(responseRecipients.length){pacing.pause=false;pacing.responseGrace=true;r.responseGrace={recipients:responseRecipients};r.nextActiveCharacterRefs=responseRecipients;s.forcePrepareOnNextRound=false;}if(pacing.pause){s.status='paused';s.pauseReason='stalled';s.errorCode='roleplay_stalled';s.error='连续四轮未产生新的情势、认识或选择，已保留真实记录并暂停，尚未完成。';await checkpoint(service,run,s,live);return;}await checkpoint(service,run,s,live);}
   if((s.resolutionInputVersion>=2?result.continuation==='pause':result.blocker.trim())&&!s.ended){s.status='paused';s.error=result.blocker;await checkpoint(service,run,s,live);return;}
  }
  if(!s.ended){s.status='paused';s.pauseReason='round_budget';s.error='已完成12轮，场景尚未结束；可继续演绎。';await checkpoint(service,run,s,live);return;}
  if(require('./narrativeBootstrap').finishAsRecord(s,run)){await checkpoint(service,run,s,live);return;}
  if(authorScope.unboundLimitedFocus(s)&&!s.historyNotice?.includes(authorScope.unboundLimitedNotice))
   s.historyNotice=[s.historyNotice,authorScope.unboundLimitedNotice].filter(Boolean).join(' ');
  await setPhase('author');
  let author,authorKey;
  if(s.creationProtocolVersion===1){
   const snap=creation.snapshot(s,castOf(s));
   if(s.creationBinding!==snap.binding){for(const key of Object.keys(s.outputs))if(creation.invalidatedKey(key))delete s.outputs[key];s.composition=null;s.writerDialogue=null;s.creationBinding=snap.binding;}
   if(!agency.lean(s)&&!s.composition&&s.creationArchitecture!=='writer'&&s.chapterMode!=='auto_roleplay'){
    await setPhase('composition');
    const value=await call('composition:'+snap.binding,'composition',{...(narrative.enabled(s)?creation.packet(snap):snap.input),binding:snap.binding},creation.compositionSchemaFor(snap));
    try{creation.validateComposition(value,snap);}catch(error){s.failedOutputs=[...(s.failedOutputs||[]),{key:'composition:'+snap.binding,value,error:error.message}];delete s.outputs['composition:'+snap.binding];throw error;}
    s.composition=value;await checkpoint(service,run,s,live);
   }
   await setPhase('author');
   const key=authorKey='author:'+creation.digest({binding:snap.binding,composition:s.composition,feedback:s.feedback,previous:s.previousCandidate?.contents?.[s.chapterResourceRef]});
   if(s.outputs[key])author=s.outputs[key];
   else if(s.chapterMode==='auto_roleplay'&&s.automaticDraft&&!s.deferredTheatreProse&&!authorScope.unboundLimitedFocus(s)){author={content:s.automaticDraft,needsReplay:false,feedback:'',fromRound:0};s.outputs[key]=author;}
   else {
    author=await write(snap,key);
   }
  }else{
   authorKey='author:'+(authorScope.unboundLimitedFocus(s)?authorScope.unboundLimitedVersion+':':'')+s.feedback.length;
   author=await call(authorKey,'author',authorScope.authorInput(s,castOf(s)),protocol.authorSchema);
  }
  if(author.needsReplay&&author.fromRound>s.round){delete s.outputs[authorKey];fail('roleplay_revision_round_invalid','作者请求的重演轮次超出当前演绎');}
  if(author.needsReplay){s.status='paused';s.error=author.feedback||'作者需要调整演绎';s.needsReplay=true;s.replayFromRound=author.fromRound||null;await checkpoint(service,run,s,live);return;}
  if(!author.content.trim()){delete s.outputs[authorKey];fail('roleplay_empty_author','作者未返回正文');}
  if(s.creationProtocolVersion===1&&s.automaticRevisionCount>0&&s.previousCandidate?.contents?.[s.chapterResourceRef]?.trim()===author.content.trim())fail('roleplay_revision_no_progress','返修未改变正文，已暂停等待用户反馈');
  if(s.fragmentOnly&&run.fragmentOnly&&s.parentChapterId===run.parentChapterId){s.fragment={content:author.content,creationBinding:s.creationBinding};s.status='fragment_ready';s.phase='fragment_ready';await checkpoint(service,run,s,live);return;}
  const sizeCheck=require('./roleplayActionBeats').completionCheck(s,author.content);
  if(sizeCheck&&s.creationProtocolVersion===1){
   const snap=creation.snapshot(s,castOf(s)),key='author:length:'+creation.digest({binding:snap.binding,content:author.content,sizeCheck});
   const charged=s.lengthRevisionKeys?.includes(key);
   if(charged||s.automaticRevisionCount<2){
    await setPhase('revising');
    const revised=await write(snap,key,{previousProse:author.content,postwrite:{lengthTarget:sizeCheck,instructions:'按lengthTarget修改完整旧稿。优先用现有材料展开有作用的叙述、视角和心理承接，或压缩重复与赘述；保留已接受的关键事实、选择、有效对白和知情顺序。正文可展开材料中已有的后果，不加新关键事件、不凑字。确实缺少关键事实才指出需要重演的具体节点。'}});
    if(!charged){s.lengthRevisionKeys=[...(s.lengthRevisionKeys||[]),key];s.automaticRevisionCount++;await checkpoint(service,run,s,live);}
    if(!revised.needsReplay&&revised.content?.trim()){
     const nextSize=require('./roleplayActionBeats').completionCheck(s,revised.content);
     const distance=check=>check?.status==='below_target'?check.acceptedMinimum-check.actual:check?.status==='over_target'?check.actual-check.acceptedMaximum:0;
     if(distance(nextSize)<distance(sizeCheck))author=revised;
    }
   }
  }
  if(await pauseForLength(author.content))return;
  if(s.craftContract?.postwriteProtocol===1){
   const snap=creation.snapshot(s,castOf(s)),key=creation.digest({binding:snap.binding,author});
   if(s.postwrite?.key!==key){if(s.postwrite)s.postwriteHistory=[...(s.postwriteHistory||[]),s.postwrite];s.postwrite={...require('./postwrite').create(),...(s.postwriteSeed||{}),key,budgetBase:Math.max(0,(s.automaticRevisionCount||0)-(s.postwriteSeed?.revisionCount||0)),content:author.content};s.postwriteSeed=null;}
   await require('./roleplayPostwrite').run({service,run,s,snap,controller,live,checkpoint:()=>checkpoint(service,run,s,live),setPhase,write});
   author={...author,content:s.postwrite.content};
   if(await pauseForLength(author.content))return;
  }
  await setPhase('memory');
  const memoryRefs=s.taskConstraints.memoryUpdateRequired?(narrative.enabled(s)?s.boundParticipantRefs||[]:refs):[];
  const memories={};
  const inheritedEntryIds=new Set(s.narrativeSeed?.journal.map(entry=>entry.id)||[]);
  const journal=s.narrativeState?.journal.filter(entry=>!inheritedEntryIds.has(entry.id));
  const localPerceptions=journal?journal.flatMap(entry=>entry.batch.perceptions):s.perceptions||[];
  const evidenceFor=ref=>({
   known:localPerceptions.filter(p=>p.recipient===ref).map(p=>p.id),
   own:(journal||s.rounds).map(entry=>entry.proposals?.[ref]?.proposalId).filter(Boolean)
  });
  const evidenceByRef=new Map(memoryRefs.map(ref=>[ref,evidenceFor(ref)]));
  const eligible=narrative.enabled(s)?memoryRefs.filter(ref=>{const {known,own}=evidenceByRef.get(ref);return known.length||own.length;}):memoryRefs;
  const declared={...(run.taskConstraints.intentBinding?.declaredRequirements||{}),...(run.explicitTaskConstraints||{})};
  const explicitMemory=declared.memoryUpdateRequired===true||declared.atomicMemoryWithChapter===true||declared.memoryParticipantCount!=null||s.plotRequirements?.delivery?.memory?.policy==='update';
  const optionalAbsentMemories=new Set();
  const preserveMemory=ref=>{
   const resourceRef='character-memory:'+ref.slice('character:'.length);
   const source=s.context.actors.find(actor=>actor.characterRef===ref)?.subjectiveMemory;
   if(source?.exists===false||typeof source?.content!=='string'){
    if(explicitMemory||s.taskConstraints.targetResourceRefs.includes(resourceRef))fail('roleplay_memory_no_delta','本次没有可保存的新增记忆，且要求覆盖的角色记忆尚不存在：'+ref);
    optionalAbsentMemories.add(resourceRef);
    return;
   }
   memories[resourceRef]=source.content;
  };
  if(narrative.enabled(s))for(const ref of memoryRefs)if(!eligible.includes(ref))preserveMemory(ref);
  let guidance={};
  if(s.feedback.length&&eligible.length){
   const key='memory-guidance:'+s.feedback.length;
   const schema=object(Object.fromEntries(eligible.map(ref=>[ref,array(object({check:{type:'string',enum:Object.keys(memoryChecks)},sourceIds:protocol.refs(evidenceByRef.get(ref).known),targetMemoryId:protocol.choice(['',...s.participants.find(p=>p.characterRef===ref).subjectiveBaseline.map(f=>f.id)])}))])));
   guidance=await call(key,'memory_guidance',{feedback:s.feedback,checkCatalog:memoryChecks,cast:castOf(s),views:eligible.map(ref=>({characterRef:ref,...actorInput(s,ref)}))},schema);
  }
  await concurrent(eligible,3,async ref=>{
   const memoryKey='memory:'+s.feedback.length+':'+ref;
   const input=actorInput(s,ref),p=s.participants.find(p=>p.characterRef===ref),{known,own}=evidenceByRef.get(ref);
   // Directions and rejected drafts are not memory evidence or personal feedback.
   delete input.performanceDirection;delete input.currentDirection;if(!narrative.enabled(s))delete input.currentMentalState;else{const a=s.narrativeState.actors[ref];input.perceptions=a.perceptions.filter(p=>known.includes(p.id)).map(({id,channel,kind,description,subjectHandle})=>({id,channel,kind,description,subjectHandle}));input.ownResponsesAndResults=a.choices.filter(p=>own.includes(p.proposalId));}
   const baseline=p.subjectiveBaseline.map(e=>e.id);
   const value=await call(memoryKey,'memory',{...input,feedback:[...(guidance[ref]||[]).map(({check,sourceIds,targetMemoryId})=>({instruction:memoryChecks[check],sourceIds,targetMemoryId})),...(s.validationFeedback?.[memoryKey]?[{instruction:s.validationFeedback[memoryKey],sourceIds:[],targetMemoryId:''}]:[])]},object({entries:array(object({category:{type:'string',enum:categories},summary:string,basis:{type:'string',enum:['experienced','heard','inferred','believed','intention','emotion']},sourcePerceptionIds:protocol.refs(known),sourceProposalIds:protocol.refs(own),supersedes:protocol.refs(baseline)}))}));
   if(protocol.memoryEvidenceIssues(value,input).length){delete s.outputs[memoryKey];s.validationFeedback={...s.validationFeedback,[memoryKey]:'事实引用本人perceptions；本人proposalId仅用于emotion或intention，不能支持factsKnown。空增量合法。'};fail('roleplay_memory_evidence','记忆依据或认识修正引用无效');}
   if(narrative.enabled(s)&&!value.entries.length){preserveMemory(ref);return;}
   const id=ref.slice('character:'.length);
   const memory=p.memory?clone(p.memory):{schemaVersion:1,characterId:id,lastUpdatedChapterRef:'',...Object.fromEntries(categories.map(k=>[k,[]]))};
   for(const entry of value.entries){const supersedes=entry.supersedes.flatMap(viewId=>{const f=p.subjectiveBaseline.find(f=>f.id===viewId);return categories.flatMap(k=>(p.memory?.[k]||[]).filter(e=>e.summary?.includes(f.quote)).map(e=>e.id)).filter(Boolean);});memory[entry.category].push({...entry,supersedes,id:crypto.randomUUID(),sourceSessionId:s.id});}
   if(value.entries.length||!p.memory)memory.lastUpdatedChapterRef=s.chapterResourceRef;
   memories['character-memory:'+id]=JSON.stringify(memory,null,2)+'\n';
  });
  if(narrative.enabled(s)&&memoryRefs.length){
   for(const binding of [run.taskConstraints,s.taskConstraints]){
    binding.roleplayImplicitAbsentMemoryRefs=[...optionalAbsentMemories];
    binding.requiredWriteResourceRefs=[...new Set([...binding.requiredWriteResourceRefs,...Object.keys(memories)])].filter(ref=>!optionalAbsentMemories.has(ref));
   }
  }
  if(!await currentSources(s,run.entry))fail('roleplay_sources_changed','创作期间依据已变化，请重新演绎');
  live();
  const contents={[s.chapterResourceRef]:author.content.replace(/\n?$/u,'\n'),...memories};
  s.candidate={revision:(s.candidateRevision||0)+1,contents,...(authorScope.unboundLimitedFocus(s)?{authorPerspectiveProof:creation.digest({view:authorScope.unboundLimitedVersion,contents})}:{})};
  s.candidateRevision=s.candidate.revision;s.status='ready';s.phase='ready';s.error=null;
  await checkpoint(service,run,s,live);
 }catch(error){
  if(s.phase==='setup'&&!pendingOpening()&&error.code!=='narrative_version_unavailable'){s.participants=[];s.events=[];s.perceptions=[];s.plotPlan=[];s.plotProgress=[];delete s.outputs.setup;if(narrative.enabled(s)){s.narrativeState=narrative.create(s,s.narrativeSeed);s.pendingNarrative={};s.initialNarrativeParticipants=[];}}
  s.status=controller.signal.aborted||run.interruptionRequested||run.userRejection?'interrupted':['narrative_delta_rejected','identity_validation_budget','roleplay_read_budget','roleplay_read_no_progress','roleplay_revision_no_progress','postwrite_revision_limit','postwrite_no_progress','postwrite_replay_required','automatic_theatre_incomplete','roleplay_memory_no_delta'].includes(error.code)?'paused':'failed';s.error=error.message;s.errorCode=error.code||'roleplay_failed';s.errorKind=require('./inferencePolicy').classify(error);s.revision++;
  await store.save(s);run.roleplay=summary(s);
  if(service.activeRuns.get(run.runId)===run){service._emitEvent({type:'roleplay_progress',runId:run.runId,conversationId:run.conversationId});await service._checkpointRun(run.runId);}
 }
}
// Only the host runs identities. MCP writes a small request and waits a bounded time.
async function request(run,action,args={},signal){
 const {readJson,writeJson}=require('../store/jsonStore');
 const deadline=Date.now()+25000;
 const id=crypto.randomUUID(),file=path.join(directory(),id+'.json');
 const staged=file+'.writing';
 let cancellation;
 const cancelQueued=()=>{cancellation=withdraw(file).then(removed=>({removed}),error=>({error}));};
 if(signal?.aborted)fail('turn_interrupted','演绎请求已取消');
 await fs.mkdir(directory(),{recursive:true,mode:0o700});
 try{
  // The host claims a published request by rename. Cancellation can withdraw it
  // until that point. Once claimed, return the host's outcome to the caller.
  await writeJson(staged,{id,runId:run.runId,action,args,deadline},{mode:0o600});
  if(signal?.aborted)fail('turn_interrupted','演绎请求已取消');
  await fs.rename(staged,file);
  signal?.addEventListener('abort',cancelQueued,{once:true});
  if(signal?.aborted)cancelQueued();
  while(Date.now()<deadline){
   if(cancellation){
    const outcome=await cancellation;
    if(outcome.error)throw outcome.error;
    if(outcome.removed)fail('turn_interrupted','演绎请求已取消');
   }
   const current=await runs.get(run.runId);
   if(!current||current.cancelRequested||!['starting','running','waiting-approval'].includes(current.status))fail('turn_interrupted','演绎请求所属任务已停止');
   const result=await readJson(file+'.result',null);
   if(result){if(!result.ok)fail(result.code,result.error);return result.value;}
   await new Promise(resolve=>setTimeout(resolve,100));
  }
  fail('roleplay_host_timeout','宿主演绎请求超时，可重新查询当前状态');
 }finally{
  signal?.removeEventListener('abort',cancelQueued);
  await fs.rm(file,{force:true});
  await fs.rm(file+'.claimed',{force:true});
  await fs.rm(file+'.result',{force:true});
  await fs.rm(staged,{force:true});
 }
}
async function withdraw(file){
 try{await fs.unlink(file);return true;}
 catch(error){if(error.code==='ENOENT')return false;throw error;}
}
async function publishResult(file,value){
 const pending=file+'.result-writing';await require('../store/jsonStore').writeJson(pending,value,{mode:0o600});
 // Publish only after transaction readback. A fast reader may remove the final
 // result immediately; it must not race writeJson's own verification read.
 await fs.rename(pending,file+'.result');
}
function validateRequirements(value,texts,refs,session){
 const contract=require('./plotRequirements').bind(value,texts,refs,{narrative:narrative.enabled(session)});
 if(session?.plotPlan?.length){
  if(session.chapterMode!=='auto_roleplay'&&!session.fragmentOnly&&session.plotRequirements&&session.plotRequirements.id!==contract.id)
   protocol.reconcilePlan(session,contract);
  else protocol.validatePlan(clone(session.plotPlan),texts,{...session,plotRequirements:contract});
 }
 return contract;
}
function requirementsCast(s) {
 const cast=castCandidates(s.context);
 if(!narrative.enabled(s))return cast;
 const roster=new Map(cast.map(person=>[person.characterRef,person]));
 const acceptedEntries=new Set((s.narrativeState?.journal||[]).flatMap(entry=>(entry.admissions||[]).map(person=>person.characterRef)));
 for(const {characterRef,name} of s.participants||[]){
  if(acceptedEntries.has(characterRef)&&!roster.has(characterRef))roster.set(characterRef,{characterRef,name});
 }
 return [...roster.values()];
}
function validateStartHandoff(session,value){
 const refs=session.protocolVersion===7?requirementsCast(session):session.context.actors;
 return validateRequirements(value,[session.requestText,...(session.userDirections||[])],refs.map(person=>person.characterRef),session);
}
function applyContinuationReplay(s,args,inherited){
 if(!args.replay&&args.fromRound==null)return;
 if(!inherited)fail('roleplay_resume_requires_user','重演启动只适用于新的、已关联用户继续任务，不能绕过当前父任务暂停');
 if(!args.feedback?.trim())fail('roleplay_feedback_required','重演需要具体修正意见');
 const automatic=s.chapterMode==='auto_roleplay';
 if(automatic&&!s.automaticReplayFeedback&&s.automaticReplayDirectionScenes){
  // Older automatic checkpoints already know the source index of the replay.
  const index=Math.max(0,...Object.keys(s.automaticReplayDirectionScenes).map(Number));
  const previous=s.userDirections?.[index-1];
  if(previous)s.automaticReplayFeedback=[previous];
 }
 if(automatic&&s.automaticReplayFeedback?.length){
  const superseded=s.automaticReplayFeedback;
  s.feedback=s.feedback.filter(value=>value===args.feedback||!superseded.includes(value));
  s.proseFeedback=(s.proseFeedback||[]).filter(value=>value===args.feedback||!superseded.includes(value));
 }
 if(s.feedback.at(-1)!==args.feedback)s.feedback.push(args.feedback);
 if(s.proseFeedback?.at(-1)!==args.feedback)s.proseFeedback=[...(s.proseFeedback||[]),args.feedback];
 if(args.fromRound!=null)rewindFromRound(s,args.fromRound);else resetForReplay(s);
 if(automatic)s.automaticReplayFeedback=[args.feedback];
}
function attachHost(service){
 const executing=new Map();let scanning=false,stopped=false;
 const launch=(run,s)=>{
  if(stopped||executing.has(run.runId))return;
  const controller=new AbortController();const job={controller,run};executing.set(run.runId,job);
  job.promise=execute(service,run,s,controller).catch(error=>{service._emitEvent({type:'checkpoint_failed',runId:run.runId,conversationId:run.conversationId,error:error.message});}).finally(()=>{if(executing.get(run.runId)===job)executing.delete(run.runId);});
 };
 const dispatching=new Map();
 async function dispatch(file,job,run){
  try{
   const assertActive=()=>{
    if(stopped||run.interruptionRequested||run.userRejection||run.finalizing||service.activeRuns.get(run.runId)!==run)fail('turn_interrupted','演绎所属任务已停止');
   };
   if(!isRoleplay(run))fail('roleplay_mode_required','请先选择角色扮演模式');
   let s=run.roleplay?.id?await allowedSession(run,run.roleplay.id):null;
   assertActive();
   if(s?.status==='ready')assertCandidateContext(s);
   if(job.action==='start'){
    if(!s){
     const inherited=await inherit(service,run,{useCurrentProfile:job.args.useCurrentProfile===true,replayArgs:job.args});
     s=inherited||await createSession(run);
     if(!inherited)applyContinuationReplay(s,job.args,false);
     if(job.args.plotRequirements&&s.protocolVersion>=6){validateStartHandoff(s,job.args.plotRequirements);s.pendingPlotRequirements=job.args.plotRequirements;}
     await checkpoint(service,run,s,assertActive);
    }
    else if(job.args.replay||job.args.fromRound!=null)fail('roleplay_resume_requires_user','当前父任务已经启动；请保留检查点，等待新的用户继续任务');
    if(s.status==='failed'&&permanentFailure(s))fail(s.errorCode,'演绎要求存在冲突，不能原样重试：'+s.error);
    if(!executing.has(run.runId)&&!['ready','paused','failed','interrupted'].includes(s.status)){s.status='running';s.error=null;s.errorCode=null;await checkpoint(service,run,s,assertActive);launch(run,s);}
   }else if(job.action==='revise'){
    if(!s)fail('roleplay_missing','当前任务没有演绎会话');
    if(executing.has(run.runId)){if(s.status==='ready')await executing.get(run.runId).promise;else fail('roleplay_busy','请先等待演绎完成');}
    if(['paused','failed','interrupted'].includes(s.status))fail('roleplay_resume_requires_user','本轮已暂停或失败，请先向用户说明并结束，等待用户主动继续；不能用修订绕过暂停。');
    if(!job.args.feedback?.trim())fail('roleplay_feedback_required','修订需要具体意见');
    const automatic=s.creationProtocolVersion===1&&(job.args.reviewRevision!=null||run.candidateReview?.decision==='revise'&&run.candidateReview.candidateRevision===s.candidate?.revision);
    const requestedReplay=job.args.replay||job.args.fromRound!=null;
    const target=job.args.target||(automatic||!requestedReplay?'writer':'replay');
    const fromRound=target==='replay'?job.args.fromRound:undefined;
    const preciseAutomaticReplay=s.chapterMode==='auto_roleplay'&&fromRound!=null;
    if(!preciseAutomaticReplay){
     if(!chapterHistoryCompatible(s))fail('narrative_version_unavailable','旧检查点包含演绎目标章之后的资料，请从正式资料开始新尝试');
     if(!await currentSources(s,run.entry))fail('roleplay_sources_changed','资料已变，请开始新的演绎');
    }
    if(s.creationProtocolVersion===1&&job.args.reviewRevision!=null&&job.args.reviewRevision!==s.candidate?.revision)fail('roleplay_candidate_stale','返修意见不属于当前正文');
    if(automatic&&s.creationProtocolVersion===1){if(job.args.reviewRevision==null)fail('roleplay_review_stale','审查返修必须携本版revisionRequest');const review=run.candidateReview;if(review?.decision!=='revise'||review.candidateRevision!==job.args.reviewRevision||review.revisionRoute.target!==target||review.revisionRoute.target==='replay'&&review.revisionRoute.fromRound!==(fromRound??0))fail('roleplay_review_stale','返修路由不匹配当前审查');}
    if(automatic&&(s.automaticRevisionCount||0)>=2){s.status='paused';s.error='自动创作返修已达两轮，请查看意见后主动继续。';await checkpoint(service,run,s,assertActive);}
    else {
    if(automatic){s.automaticRevisionCount=(s.automaticRevisionCount||0)+1;if(s.craftContract?.postwriteProtocol===1)s.postwriteSeed={revisionCount:1,budgetBase:s.automaticRevisionCount-1,reviews:[{report:run.candidateReview.report}],revisions:[{kind:'review_routed_writer_revision',previousCandidate:s.candidate}]};}
    if(target==='composition'){s.composition=null;for(const key of Object.keys(s.outputs))if(creation.invalidatedKey(key))delete s.outputs[key];}
    s.pendingReadHistory=s.writerDialogue?.pages||s.pendingReadHistory||[];s.writerDialogue=null;
    s.feedback.push(job.args.feedback);s.proseFeedback=[...(s.proseFeedback||[]),job.args.feedback];s.previousCandidate=s.candidate;if(s.chapterMode==='auto_roleplay')s.automaticDraft=s.previousCandidate?.contents?.[s.chapterResourceRef]||s.automaticDraft;s.candidate=null;s.status='running';s.error=null;s.errorCode=null;
    if(target==='replay'&&!requestedReplay)fail('roleplay_revision_round_invalid','重演需指定最早受影响轮次');
    if(fromRound!=null){
     rewindFromRound(s,fromRound);
     if(preciseAutomaticReplay){
      if(!chapterHistoryCompatible(s))fail('narrative_version_unavailable','保留的旧检查点包含演绎目标章之后的资料，请从正式资料开始新尝试');
      if(!await currentSources(s,run.entry))fail('roleplay_sources_changed','保留的前序或子场依据已变化，无法从指定轮次续演；原记录保留。');
     }
    }
    else if(target==='replay'){resetForReplay(s);}
    await checkpoint(service,run,s,assertActive);launch(run,s);
    }
   }else if(job.action!=='state')fail('roleplay_action_invalid','未知演绎操作');
   if(!s)fail('roleplay_missing','请先启动演绎');
   const latest=job.action==='state'?s:await store.get(s.id)||s;
   const inlineCandidate=['chat_only','read_only'].includes(run.taskConstraints.savePolicy);
   if(latest.status==='ready'&&inlineCandidate)await validateReadyCandidate(latest,run,latest.candidate?.revision);
   assertActive();
   if(job.action==='start'&&latest.status==='ready'&&run.roleplayCandidateRevision!==latest.candidate.revision){
    run.roleplayCandidateRevision=latest.candidate.revision;
    run.roleplay=summary(latest);
    await service._checkpointRun(run.runId);
    assertActive();
   }
   const value={...summary(latest),...recordPage(latest,job.args.offset,false),
    ...(latest.status==='ready'?{candidate:{revision:latest.candidate.revision,resourceRefs:Object.keys(latest.candidate.contents),...(inlineCandidate?{contents:latest.candidate.contents}:{})},instruction:inlineCandidate?'按用户要求在聊天中交付本版候选内容。':'使用 roleplaySessionId 和 roleplayRevision 调用 prepare_novel_patch；宿主自动取用作者正文和角色记忆，不转抄内容。需修订时调用 revise_roleplay，完成后重新准备。'}:{instruction:permanentFailure(latest)?'当前要求冲突或模型缺少隔离契约，不能原样重试。说明具体错误并结束本轮；用户修正要求后开始新任务。':['failed','paused','interrupted'].includes(latest.status)?'本轮暂停或失败，必须先向用户说明原因并结束；用户主动继续后由新父任务重建上下文，不得在同一任务反复 start_roleplay。':'演绎正在运行，用 get_roleplay_state 等待并查询。不要自己代演或起稿。'})};
   await publishResult(file,{ok:true,value});
  }catch(error){await publishResult(file,{ok:false,code:error.code||'roleplay_failed',error:error.message});}
  finally{
   // A timeout or stopped parent may have withdrawn interest during dispatch.
   if(!await fs.stat(file+'.claimed').then(()=>true,()=>false))await fs.rm(file+'.result',{force:true});
  }
 }
 const timer=setInterval(async()=>{
  for(const job of executing.values())if(job.run.interruptionRequested||job.run.userRejection||job.run.finalizing||service.activeRuns.get(job.run.runId)!==job.run)job.controller.abort();
  if(scanning||stopped)return;scanning=true;
  try{
   for(const name of await fs.readdir(directory()).catch(()=>[])){
    if(!/^[a-f0-9-]{36}\.json(?:\.(?:claimed|result|writing|result-writing))?$/u.test(name))continue;
    const file=path.join(directory(),name);
    // Reap abandoned requests and receipts, including files from older clients.
    const stat=await fs.stat(file).catch(()=>null);
    if(!stat)continue;
    if(Date.now()-stat.mtimeMs>60000){await fs.rm(file,{force:true});continue;}
    if(!name.endsWith('.json'))continue;
    const job=await require('../store/jsonStore').readJson(file,null),run=service.activeRuns.get(job?.runId);
    if(!job)continue;
    if(!job.deadline&&await fs.stat(file+'.result').then(()=>true,()=>false))continue;
    if(Date.now()>=(job.deadline??stat.mtimeMs+25000)){await withdraw(file);continue;}
    if(!run?.entry||run.interruptionRequested||run.userRejection||run.finalizing)continue;
    if(stopped||dispatching.has(run.runId))continue;
    try{await fs.rename(file,file+'.claimed');}catch(error){if(error.code==='ENOENT')continue;throw error;}
    const task=dispatch(file,job,run)
     .catch(error=>service._emitEvent({type:'checkpoint_failed',runId:run.runId,conversationId:run.conversationId,error:error.message}))
     .finally(()=>dispatching.delete(run.runId));
    dispatching.set(run.runId,task);
   }
  }finally{scanning=false;}
 },100);timer.unref?.();
 return {cancel(runId){executing.get(runId)?.controller.abort();},stop(){stopped=true;clearInterval(timer);for(const job of executing.values())job.controller.abort();},async settled(){while(scanning)await new Promise(resolve=>setTimeout(resolve,5));await Promise.allSettled(dispatching.values());await Promise.allSettled([...executing.values()].map(j=>j.promise));}};
}
function assertCandidateContext(s){
 if(narrative.enabled(s))narrative.assertCompatible(s.narrativeState);
 if(!chapterHistoryCompatible(s))fail('narrative_version_unavailable','旧检查点包含演绎目标章之后的资料，请从正式资料开始新尝试');
 if(require('./automaticRoleplay').preparedRecordMissing(s))fail('roleplay_automatic_recovery_required','旧候选缺少已接受子场记录。请继续未完成任务，由新一轮检查旧记录并重新交付正文。');
}
async function validateReadyCandidate(s,run,revision){
 assertCandidateContext(s);
 if(s.status!=='ready'||!s.candidate||s.candidate.revision!==revision)fail('roleplay_candidate_stale','演绎候选未完成或版本已变化');
 const authorScope=require('./roleplayAuthorInput');
 if(authorScope.unboundLimitedFocus(s)&&s.candidate.authorPerspectiveProof!==creation.digest({view:authorScope.unboundLimitedVersion,contents:s.candidate.contents}))
  fail('roleplay_author_scope_recovery_required','旧稿无法确认有限视角的资料范围。请在当前对话继续任务，从受限资料重新生成候选。');
 if(s.craftContract?.postwriteProtocol===1&&(s.postwrite?.phase!=='completed'||typeof s.postwrite.content!=='string'||s.postwrite.content.trim()!==s.candidate.contents[s.chapterResourceRef]?.trim()))fail('roleplay_postwrite_incomplete','正文尚未完成同版写后修订与复审');
 if(!await currentSources(s,run.entry||{id:run.novelId,dir:run.novelDir}))fail('roleplay_sources_changed','演绎资料版本已变化');
}
async function candidateFor(run,id,revision){
 const s=await allowedSession({...run,entry:run.entry||{id:run.novelId}},id);
 await validateReadyCandidate(s,run,revision);
 return s;
}
async function completeCandidateEvidence(run,evidence){
 if(!requiresCandidate(run,evidence.map(e=>e.resourceRef)))return evidence;
 const s=await candidateFor(run,run.roleplay?.id,run.roleplayCandidateRevision),expected=s.candidate.contents;
 const canonical=require('../mcp/mutationService').canonicalCandidate;
 if(evidence.some(e=>!Object.hasOwn(expected,e.resourceRef)||typeof e.afterContent!=='string'||canonical(e.resourceRef,e.afterContent)!==canonical(e.resourceRef,expected[e.resourceRef])))fail('roleplay_candidate_mismatch','补丁必须与作者正文和全部角色记忆候选一致');
 const completed=[];
 for(const [ref,content]of Object.entries(expected)){
  const supplied=evidence.find(e=>e.resourceRef===ref),actual=await readResource(run.entry,ref).catch(error=>{if(error.code==='ENOENT'||error.details?.reason==='resource_not_found')return null;throw error;});
  const unchanged=ref.startsWith('character-memory:')&&actual&&canonical(ref,content)===canonical(ref,actual.content);
  if(!supplied&&!unchanged)fail('roleplay_candidate_mismatch','补丁缺少已变化的角色演绎资源');
  completed.push(unchanged?{resourceRef:ref,mode:'verify',beforeContent:actual.content,afterContent:content,beforeHash:actual.sourceHash,afterHash:actual.sourceHash}:supplied);
 }
 return completed;
}
async function assertEvidence(run,evidence){
 if(!requiresCandidate(run,evidence.map(e=>e.resourceRef)))return;
 await completeCandidateEvidence(run,evidence);
}
module.exports={recordPage,personalInputReplayRound,requiresCandidate,completeCandidateEvidence,isRoleplay,summary,actorInput,memoryView,validateShape,appendEvents,materializeOutcomes,rewindFromRound,currentSources,chapterHistoryCompatible,sourceDependencies,retainedSourceDependencies,consumeSources,createSession,execute,inherit,attachHost,request,candidateFor,assertEvidence,categories,validateStartHandoff,applyContinuationReplay};
