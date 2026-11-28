'use strict';
// Standard passages hand off accepted state. Protocol 7 defers theatre prose
// to one chapter writer; legacy sessions retain their per-theatre writers.
const {contractError}=require('./contracts');
const plotRequirements=require('./plotRequirements');
const version=4;
const narrative=require('./narrativeState'),narrativeRuntime=require('./narrativeRuntime');
const clone=value=>structuredClone(value);
function actorName(actor){try{return JSON.parse(actor.card.content).name||actor.characterRef;}catch{return actor.characterRef;}}
const digest=require('./roleplayCreation').digest;
const object=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
function replaySceneScopes(scene,index){
 const number=index+1,digits='零一二三四五六七八九';
 const scopes=['','本场','本场景','这场','当前场','当前场景','当前小剧场','本小剧场',scene.id,scene.requestQuote,`第${number}场`,`第${number}个小剧场`];
 if(number<100){
  const tens=Math.floor(number/10),units=number%10;
  const ordinal=tens?(tens===1?'十':digits[tens]+'十')+(units?digits[units]:''):digits[units];
  scopes.push(`第${ordinal}场`,`第${ordinal}个小剧场`);
 }
 return new Set(scopes.map(scope=>scope.normalize('NFKC').trim()));
}
function planSchema(refs,optimized=false,optionalOffsets=false){
 const scene=object({
  id:{type:'string'},participantRefs:{type:'array',minItems:2,items:{type:'string',enum:refs}},
  requestQuote:{type:'string'},scopeStartQuote:{type:'string'},scopeEndQuote:{type:'string'},
  ...(optimized?{scopeStart:{type:'integer',minimum:-1},scopeEnd:{type:'integer',minimum:-1}}:{}),
  constraintQuotes:{type:'array',items:{type:'string'}},interactionReason:{type:'string'},entryState:{type:'string'},exitCondition:{type:'string'}
 });
 if(optionalOffsets)scene.required=scene.required.filter(key=>key!=='scopeStart'&&key!=='scopeEnd');
 return object({...(optimized?{boundaryNarration:object({beforeFirst:{type:'boolean'},afterLast:{type:'boolean'}})}:{}),interactions:{type:'array',items:scene}});
}

const planning='识别本章真正需要小剧场的交互，不写逐段提纲或正文。单人独白、心理、景物、回忆、想象中的人物、低密度接触由标准writer自行写作，不启动角色。只有至少两位实际人物需要交替回应、协商、冲突或改变判断时才列interactions；人数只是最低条件，不是密度评分。相连交互尽量作为一个场景，不按每句对白拆场。requestQuote只放用户要求/所给梗概中连续逐字摘取的原文，不能附加引号、编号说明、括注、省略号或场景依据说明；这些解释放interactionReason；entryState与exitCondition仅说明开始状态和结束条件，不预写人物台词、私密知识或未来事实。scopeStartQuote和scopeEndQuote分别逐字摘取该交互在原梗概中的起点和终点，须按原文先后排列；宿主只把两者之间的连续原始材料交小剧场。新协议有scopeStart和scopeEnd时，引文在原文唯一时可省略两个坐标，要求必填的格式可都填-1；起止引文能组成多个有效区间时，填原始request的UTF-16字符区间，scopeStart为起点引文首字符下标，scopeEnd为终点引文之后的下标，从0计。包括触发交互所需的初见/援助，结束于交互完成，不能把前后独白、漫游或本章全部材料包进去。requestQuote可摘本场对应的全章要求或范围内原文；起止引文单独限定实际演绎材料。constraintQuotes只摘全章适用的事实/知情/行为限制，不摘完整章节剧情目标或场外独白；不能把场外剧情以限制之名带回小剧场。这不是逐段正文方案。没有合适交互时返回空数组。';
function locateScene(scene,request){
 const {scopeStartQuote:opening,scopeEndQuote:closing,scopeStart,scopeEnd}=scene;
 const explicit=scopeStart!==undefined||scopeEnd!==undefined;
 const auto=!explicit||scopeStart===-1&&scopeEnd===-1;
 if(!opening?.trim()||!closing?.trim()||!auto&&(!Number.isSafeInteger(scopeStart)||!Number.isSafeInteger(scopeEnd)))throw contractError('小剧场起止引文不能为空','automatic_plan_invalid');
 const start=auto?request.indexOf(opening):scopeStart;
 const earliestClosing=start+Math.max(0,opening.length-closing.length);
 const closingStart=auto?request.indexOf(closing,earliestClosing):scopeEnd-closing.length;
 const end=closingStart+closing.length;
 // A repeated phrase is harmless if only one ordered pair can form the span.
 const nextOpening=auto?request.indexOf(opening,start+1):-1;
 const ambiguous=auto&&(request.indexOf(closing,closingStart+1)!==-1||
  nextOpening>=0&&nextOpening<=closingStart&&nextOpening+opening.length<=end);
 if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||closingStart<start||end>request.length||
    !request.startsWith(opening,start)||!request.startsWith(closing,closingStart)||start+opening.length>end||ambiguous){
  throw contractError('小剧场起止引文必须准确定位；存在多个有效区间时需填写匹配原文的scopeStart和scopeEnd','automatic_plan_invalid');
 }
 return {start,end};
}
function validatePlan(plan,request,refs){
 if(plan.boundaryNarration&&(['beforeFirst','afterLast'].some(key=>typeof plan.boundaryNarration[key]!=='boolean')||Object.keys(plan.boundaryNarration).some(key=>!['beforeFirst','afterLast'].includes(key))))throw contractError('首尾叙述边界判断必须是明确布尔值','automatic_plan_invalid');
 const ids=new Set(),allowed=new Set(refs);let previousEnd=0;
 for(const scene of plan.interactions){
  if(!scene.id?.trim()||ids.has(scene.id)||new Set(scene.participantRefs).size<2||scene.participantRefs.some(ref=>!allowed.has(ref))||!scene.requestQuote?.trim()||!request.includes(scene.requestQuote)||![scene.interactionReason,scene.entryState,scene.exitCondition].every(x=>x?.trim()))throw contractError('自动小剧场缺少真实交互、人物或梗概依据','automatic_plan_invalid');
  const {start,end}=locateScene(scene,request);
  if(start<previousEnd||!Array.isArray(scene.constraintQuotes)||scene.constraintQuotes.some(q=>!q?.trim()||!request.includes(q)))throw contractError('小剧场范围必须连续、有序、互不重叠，且限制须逐字引用原文','automatic_plan_invalid');
  previousEnd=end;ids.add(scene.id);
 }
}
function emptyBoundary(s,index,next){
 const scenes=s.automaticPlan.interactions,boundaries=s.automaticPlan.boundaryNarration;
 if(!scenes.length)return false;
 const before=index===0&&boundaries?.beforeFirst===false,after=next===null&&boundaries?.afterLast===false;
 if(!before&&!after)return false;
 const {start:first}=locateScene(scenes[0],s.requestText),{end:last}=locateScene(scenes.at(-1),s.requestText);
 // A planner's empty boundary cannot discard an explicit uncovered obligation.
 return !require('./plotRequirements').applicable(s.plotRequirements).some(r=>r.authority==='author'&&r.strength!=='open'&&r.temporal!=='established'&&!['prohibition','open'].includes(r.kind)&&r.source.sourceIndex===0&&(before&&r.source.end<=first||after&&r.source.start>=last));
}
function resumeTheatre(prior,childRun,parent){
 if(prior.ownerRunId===childRun.runId)return prior;
 const routeChanged=JSON.stringify(prior.routeIdentity)!==JSON.stringify(parent.routeIdentity),handoff=require('./narrativeHandoff');
 if(!prior.ownerRunId||routeChanged&&!handoff.allowed(prior,parent.routeIdentity,{authorized:!!parent.modelHandoff}))throw contractError('小剧场检查点身份或模型路线不一致','automatic_checkpoint_invalid');
 const rp=require('./roleplaySession'),next=routeChanged?handoff.fork(prior,{ownerRunId:childRun.runId,userMessageId:childRun.userMessageId,target:parent.routeIdentity,authorized:true}):clone(prior);
 next.id=require('node:crypto').randomUUID();next.ownerRunId=childRun.runId;next.userMessageId=childRun.userMessageId;next.generation=(prior.generation||0)+1;next.revision=0;
 if(narrative.enabled(next))next.narrativeState.branchId=next.id;
 next.continuationOf={sessionId:prior.id,round:prior.round,eventCount:prior.events.length};next.historyNotice='本次继承同一小剧场真实检查点；新标识隔离旧发布权限，实际保留与回退范围以当前事件和失效记录为准。';
 next.pendingReadHistory=prior.writerDialogue?.pages||[];next.writerDialogue=null;next.creationBinding=null;next.automaticRevisionCount=0;
 const direction=parent.userDirections?.at(-1);
 const target=parent.automaticReplayDirectionScenes?.[parent.userDirections?.length];
 if(direction&&(!target||target===childRun.automaticSceneId&&parent.feedback?.includes(direction))&&!next.feedback.includes(direction))next.feedback.push(direction);
 const incoming=childRun.inheritedPlotRequirements;
 if(incoming?.scope&&(incoming.id!==next.plotRequirements?.id||digest(incoming.scope)!==digest(next.plotRequirements?.scope||null))){
  const plan=require('./roleplayProtocol').reconcilePlan(next,incoming);
  const retainedNodes=new Set(plan.map(node=>node.id));
  if(next.plotRequirements)next.plotRequirementsHistory=[...(next.plotRequirementsHistory||[]),clone(next.plotRequirements)];
  next.plotRequirements=clone(incoming);next.plotPlan=plan;next.forcePrepareOnNextRound=true;
  // A packet prepared against an old author contract cannot be published as
  // if it had used the new one. Only the unpublished next round is invalidated.
  if(!next.needsReplay&&next.rounds.some(r=>r.number>next.round))rp.rewindFromRound(next,next.round+1);
  next.plotProgress=next.plotProgress.filter(progress=>retainedNodes.has(progress.nodeId));
 }
 if(next.needsReplay){
  const r=prior.rounds.at(-1),review=r?.personalInputReview;
  const fromRound=review?.decision==='revise'?rp.personalInputReplayRound(prior,r,review):next.replayFromRound;
  if(review)next.feedback.push(JSON.stringify({review:review.feedback,corrections:review.issues.map(issue=>issue.revisionGoal)}));
  rp.applyContinuationReplay(next,{...(fromRound?{fromRound}:{replay:true}),feedback:prior.error||'按实际核验问题修正小剧场，保留无关既有事实。'},true);
 }
 next.status='running';next.error=null;next.errorCode=null;next.pauseReason=null;
 return next;
}
function projectNarrativeRecords(s){
 // The parent uses chapter round numbers. Accepted child journals keep their local rounds and hashes.
 const offsets=new Map();
 let offset=0;
 for(const item of s.theatres||[]){
  const child=item.session;
  if(child.status!=='fragment_ready'||!child.narrativeState)continue;
  const ownStart=child.narrativeSeed?.journal.length||0;
  for(const entry of child.narrativeState.journal.slice(ownStart)){
   if(!offsets.has(entry.id))offsets.set(entry.id,offset);
  }
  offset+=child.round;
 }
 const events=[],perceptions=[];
 for(const entry of s.narrativeState.journal){
  const roundOffset=offsets.get(entry.id)||0;
  const project=value=>roundOffset&&value.round>0?{...value,round:value.round+roundOffset}:value;
  events.push(...entry.batch.events.map(project));
  perceptions.push(...entry.batch.perceptions.map(project));
 }
 return {events,perceptions};
}
function mergeChildRecord(parent,child){
 const parentJournal=parent.narrativeState.journal,childJournal=child.narrativeState.journal;
 // Later passages may already extend this child during a resumed parent run.
 // Only a proper extension can advance the parent. A divergent journal must
 // never replace previously accepted history.
 const commonLength=Math.min(parentJournal.length,childJournal.length);
 for(let i=0;i<commonLength;i++){
  if(parentJournal[i].id!==childJournal[i].id||parentJournal[i].hash!==childJournal[i].hash)throw contractError('小剧场已接受记录与父场景检查点不一致','automatic_checkpoint_invalid');
 }
 if(childJournal.length>parentJournal.length){
  parent.narrativeState=clone(child.narrativeState);
  parent.narrativeState.branchId=parent.id;
 }
 Object.assign(parent,projectNarrativeRecords(parent));
 const people=new Map(parent.participants.map(person=>[person.characterRef,person]));
 for(const person of child.participants)if(!people.has(person.characterRef))people.set(person.characterRef,clone(person));
 parent.participants=[...people.values()];
 parent.sourceDeliveries=[...new Map([...(parent.sourceDeliveries||[]),...(child.sourceDeliveries||[])].map(item=>[item.id,item])).values()];
 parent.consumedSources=[...new Set([...(parent.consumedSources||[]),...(child.consumedSources||[])])];
 parent.sources=[...new Map([...parent.sources,...child.sources].map(source=>[source.resourceRef,source])).values()];
 parent.context.actors=[...new Map([...parent.context.actors,...child.context.actors].map(actor=>[actor.characterRef,actor])).values()];
 parent.context.sharedSources=[...new Map([...parent.context.sharedSources,...child.context.sharedSources].map(source=>[source.resourceRef,source])).values()];
}
function preparedChildren(s){
 return (s.theatres||[]).filter(item=>item.session?.status==='fragment_ready'&&item.session.narrativeState).map(item=>item.session);
}
function preparedRecordMissing(s){
 if(!narrative.enabled(s)||s.chapterMode!=='auto_roleplay'||!s.automaticPrepared)return false;
 const events=new Set(s.events.map(event=>event.id)),perceptions=new Set(s.perceptions.map(perception=>perception.id));
 const parent=s.narrativeState.journal;
 return preparedChildren(s).some(child=>child.narrativeState.journal.some((entry,index)=>
  parent[index]?.hash!==entry.hash||entry.batch.events.some(event=>!events.has(event.id))||entry.batch.perceptions.some(perception=>!perceptions.has(perception.id))
 ));
}
function recoverPreparedRecord(s){
 if(!preparedRecordMissing(s))return false;
 for(const child of preparedChildren(s))mergeChildRecord(s,child);
 s.candidate=null;
 s.previousCandidate=null;
 s.partialDraft=null;
 s.chapterCompletion=null;
 s.postwrite=null;
 s.postwriteSeed=null;
 s.pendingReadHistory=[];
 s.needsReplay=false;
 s.replayFromRound=null;
 s.automaticDraft=s.passageParts.map(part=>part.content).filter(Boolean).join('\n\n');
 s.deferredTheatreProse=s.theatres.some(item=>item.session.fragment?.deferred);
 s.phase='author';
 return true;
}
function sourceBoundary(s){
 return {
  sources:s.sources.map(({resourceRef,hash})=>({resourceRef,hash})),
  consumedSources:[...(s.consumedSources||[])],
  deliveryIds:(s.sourceDeliveries||[]).map(receipt=>receipt.id),
  actorRefs:s.context.actors.map(actor=>actor.characterRef),
  sharedSourceRefs:s.context.sharedSources.map(source=>source.resourceRef),
 };
}
function restoreReplaySourceBoundary(s,item,child){
 if(!narrative.enabled(s))return;
 const boundary=item.sourceBoundary;
 let retainedIds;
 if(boundary){
  const retainedDependencies=new Set([...boundary.consumedSources,...(child.consumedSources||[])]);
  const refreshRefs=new Set((s.consumedSources||[]).filter(ref=>!retainedDependencies.has(ref)));
  for(const session of [s,child]){
   const shared=new Set(session===s?boundary.sharedSourceRefs:session.context.sharedSources.map(source=>source.resourceRef));
   session.replayRefreshSourceRefs=(session.context.deferredChapterRefs||[]).filter(ref=>refreshRefs.has(ref)&&shared.has(ref)&&ref!==session.chapterResourceRef);
  }
  s.sources=clone(boundary.sources);
  s.consumedSources=[...boundary.consumedSources];
  retainedIds=new Set(boundary.deliveryIds);
  const actors=new Set(boundary.actorRefs),shared=new Set(boundary.sharedSourceRefs);
  s.context={...s.context,actors:s.context.actors.filter(actor=>actors.has(actor.characterRef)),sharedSources:s.context.sharedSources.filter(source=>shared.has(source.resourceRef))};
 }else{
  // Older checkpoints cannot attribute parent writer reads to a specific side
  // of this boundary. Keep frozen dependencies but only retain provable receipts.
  retainedIds=new Set(s.theatres.slice(0,s.theatres.indexOf(item)).flatMap(previous=>(previous.session.sourceDeliveries||[]).map(receipt=>receipt.id)));
 }
 const acceptedReviews=new Set(child.narrativeState.journal.map(entry=>'state-review:'+entry.hash));
 const droppedExecutions=new Set(child.calls.filter(call=>call.invalidated||call.key?.startsWith('state-review:')&&!acceptedReviews.has(call.key)).map(call=>call.runId).filter(Boolean));
 const childReceipts=child.sourceDeliveries||[];
 const parentReceipts=s.sourceDeliveries||[];
 child.sourceDeliveries=childReceipts.filter(receipt=>!droppedExecutions.has(receipt.executionRunId));
 s.sourceDeliveries=parentReceipts.filter(receipt=>retainedIds.has(receipt.id));
 const childRetainedIds=new Set(child.sourceDeliveries.map(receipt=>receipt.id));
 s.retiredSourceDeliveryIds=[...new Set([...(s.retiredSourceDeliveryIds||[]),
  ...parentReceipts.filter(receipt=>!retainedIds.has(receipt.id)&&!childRetainedIds.has(receipt.id)).map(receipt=>receipt.id),
  ...childReceipts.filter(receipt=>!childRetainedIds.has(receipt.id)).map(receipt=>receipt.id),
 ])];
}
async function refreshReplaySources(s,entry){
 if(!s.replayRefreshSourceRefs?.length)return;
 const {readResource}=require('../mcp/novelResources');
 const updated=new Map();
 for(const resourceRef of s.replayRefreshSourceRefs){
  const actual=await readResource(entry,resourceRef).catch(error=>{
   if(error.code==='ENOENT'||error.details?.reason==='resource_not_found')return null;
   throw error;
  });
  updated.set(resourceRef,actual?{...actual,hash:actual.sourceHash,mode:'content',offset:0}:{resourceRef,kind:'chapter',mode:'content',exists:false,hash:null,content:null});
 }
 s.sources=s.sources.map(source=>updated.has(source.resourceRef)?{resourceRef:source.resourceRef,hash:updated.get(source.resourceRef).hash}:source);
 s.context.sharedSources=s.context.sharedSources.map(source=>updated.get(source.resourceRef)||source);
 if(s.theatres){
  for(const item of s.theatres)if(item.status==='running'&&item.sourceBoundary){
   const retained=new Set(s.sources.map(source=>source.resourceRef));
   item.sourceBoundary.sources=item.sourceBoundary.sources.map(source=>retained.has(source.resourceRef)&&updated.has(source.resourceRef)?{resourceRef:source.resourceRef,hash:updated.get(source.resourceRef).hash}:source);
  }
 }
 s.replayRefreshSourceRefs=[];
}
async function prepare({service,run,s,controller,live,checkpoint,executeTheatre}){
 if(s.automaticProtocolVersion==null&&!s.automaticPlan)s.automaticProtocolVersion=version;
 if(![4,5].includes(s.automaticProtocolVersion))throw contractError('自动写作片段协议已变化，请开始新章节尝试，历史结果保留','automatic_protocol_unavailable');
 if(s.retiredSourceDeliveryIds?.length&&run.items){
  const retired=new Set(s.retiredSourceDeliveryIds);
  run.items=run.items.filter(receipt=>!retired.has(receipt.id));
  s.retiredSourceDeliveryIds=[];
  await checkpoint();
 }
 if(s.automaticPrepared)return;
 await refreshReplaySources(s,run.entry);
 const rp=require('./roleplaySession');
 const cast=narrative.enabled(s)?require('./writingContext').castCandidates(s.context):s.context.actors.filter(a=>a.card&&a.card.exists!==false).map(a=>({characterRef:a.characterRef,name:actorName(a)}));
 const refs=cast.map(a=>a.characterRef);
 if(!s.automaticPlan&&refs.length<2){s.automaticPlan={interactions:[]};s.theatres=[];s.passageParts=[];await checkpoint();}
 if(!s.automaticPlan){
  s.phase='interaction_planning';await checkpoint();
  const response=await service.runOneShot({maxTurns:3,identityDialogue:async response=>{live();const value=JSON.parse(response.text);try{validatePlan(value,s.requestText,refs);return null;}catch(error){if(error.code!=='automatic_plan_invalid')throw error;s.planningAttempts=[...(s.planningAttempts||[]),{value,error:error.message}];await checkpoint();return JSON.stringify({error:error.message,instruction:'返回完整同一计划，只修正人物范围和引用。requestQuote必须是request中的连续逐字原文，不加引号或任何说明；引文重复时用scopeStart/scopeEnd定位，解释写进interactionReason。不得改写request以适配计划。'});}},text:planning+(narrative.enabled(s)?'\n同时判定boundaryNarration：只有明确无需首场之前/末场之后的标准叙述时，beforeFirst/afterLast才为false。有未覆盖的开篇、独白、收尾或叙述要求时为true，不得为减少调用遗漏内容。中间过渡始终另行生成。':'')+'\n'+JSON.stringify({request:s.requestText,plotRequirements:s.plotRequirements||null,cast,referenceContext:narrative.enabled(s)?narrativeRuntime.compactContext(require('./roleplayCreation').visibleInput(s,[]).referenceContext):require('./roleplayCreation').visibleInput(s,[]).referenceContext,...(narrative.enabled(s)?{narrativeState:require('./roleplayCreation').visibleInput(s,[]).narrativeState}:{})}),outputSchema:planSchema(refs,narrative.enabled(s),run.route?.outputSchemaPolicy===2),readOnly:true,isolatedIdentity:true,purpose:'automatic_interaction_plan',parentRunId:run.runId,route:run.route,abortSignal:controller.signal});live();
  const plan=JSON.parse(response.text);validatePlan(plan,s.requestText,refs);s.automaticPlan=plan;s.theatres=[];s.passageParts=[];await checkpoint();
 }
 const declared={...(run.taskConstraints?.intentBinding?.declaredRequirements||{}),...(run.explicitTaskConstraints||{})};
 if(narrative.enabled(s)&&!s.automaticPlan.interactions.length&&s.plotRequirements?.delivery?.memory?.policy!=='update'&&declared.memoryUpdateRequired!==true&&s.taskConstraints.memoryParticipantCount==null&&!s.taskConstraints.requiredWriteResourceRefs?.length){
  s.taskConstraints={...s.taskConstraints,memoryUpdateRequired:false,atomicMemoryWithChapter:false};
  if(run.taskConstraints)run.taskConstraints={...run.taskConstraints,memoryUpdateRequired:false,atomicMemoryWithChapter:false};
 }
 s.passageParts||=[];
 const unboundLimited=require('./roleplayAuthorInput').unboundLimitedFocus(s);
 const priorText=()=>s.passageParts.map(p=>p.content).filter(Boolean).join('\n\n');
 const finishTheatre=async(item,index)=>{
  const child=item.session;
  if(narrative.enabled(s)){
   mergeChildRecord(s,child);
   require('./narrativeDeliveries').publish(s,run);
  }
  s.passageParts.push({id:s.id+':theatre:'+item.id,kind:'theatre',index,sceneId:item.id,content:child.fragment.content});
  item.status='fragment_ready';
  await checkpoint();
 };
 const standardPart=async(index,next)=>{
  if(s.passageParts.some(p=>p.kind==='standard'&&p.index===index))return;
  s.phase='standard_passage';await checkpoint();
  const view=require('./roleplayCreation').visibleInput(s,s.participants.map(p=>({characterRef:p.characterRef,name:p.name})));
  const previous=s.theatres.filter(t=>t.status==='fragment_ready').at(-1)?.session;
  const previousView=previous?require('./roleplayCreation').visibleInput(previous,previous.participants.map(p=>({characterRef:p.characterRef,name:p.name}))):null;
  const scope={operation:'append_only',afterPassageId:s.passageParts.at(-1)?.id||'chapter_start',beforeSceneId:next?.id||'chapter_end',previousTextHash:digest(priorText())};
  if(narrative.enabled(s)&&emptyBoundary(s,index,next)){
   s.passageParts.push({id:s.id+':standard:'+index,kind:'standard',index,scope,content:'',skipped:'planned_empty_boundary'});await checkpoint();return;
  }
  const scopeSchema=object(Object.fromEntries(Object.entries(scope).map(([key,value])=>[key,{type:'string',enum:[value]}])));
  const standardSchema=object({scope:scopeSchema,appendText:{type:'string'}});
  if(narrative.enabled(s)){
   const protocol=require('./roleplayProtocol');
   const event=protocol.prepareSchema(s.participants.map(person=>person.characterRef),view.recorder.chronology,[],[],7,[]).properties.events.items;
   event.properties.quote={type:'string'};
   event.required.push('quote');
   Object.assign(standardSchema.properties,{events:{type:'array',items:event},stateChanges:{type:'array',items:protocol.stateChangeSchema()},readRequest:protocol.sourceReadSchema()});
   standardSchema.required.push('events','stateChanges','readRequest');
  }
  let readCount=0;const readKeys=new Set(),deliveredDocuments=narrative.enabled(s)?narrativeRuntime.contextSources(narrativeRuntime.compactContext(view.referenceContext)):[];
  const repairKey='standard:'+index;
  for(;;){
  const repairHistory=s.standardPassageRepairs?.[repairKey]||[],previousRepair=repairHistory.at(-1);
  if(previousRepair&&(previousRepair.baseRevision!==s.narrativeState.revision||digest(previousRepair.scope)!==digest(scope)))throw contractError('片段返修的状态或边界已经变化，保留旧稿等待重新准备','automatic_passage_invalid');
  const currentAttempts=repairHistory.filter(repair=>repair.attemptOwnerRunId===run.runId||!repair.attemptOwnerRunId&&!s.continuationOf).length;
  if(currentAttempts>=2)throw contractError('本次执行的标准片段两次核验未通过，保留返修记录，可继续后再核对','narrative_delta_rejected');
  const response=await service.runOneShot({identityInstructions:(narrative.enabled(s)?require('./roleplayNarrativePrompts').director_resolve+'\n标准片段的events与每项stateChanges必须各带quote，逐字引用appendText。本段新增变化用eventIndexes指向本段events；sourceIds只能引用输入中已有来源或已接受事件，不能把writerJobId、片段ID或scope哈希当来源。正文里人物本人实际经历的行走或变化应合理投递给本人，不能只投递他看见的别人。事件仅写本段确实发生的内容与分别感知；正文没有人物得到信息，就不为他投递；不预演下一小剧场。sourceDirectory不是原文；需要旧资料时用readRequest，不能同时交正文；无需补读时resourceRefs=[]、cursor=0。': '')+'你是当前片段的续写writer，操作是append_only。chapterReference中的整章要求仅作背景；本次只能追加当前边界之间尚未写出的内容，绝不能返回合并前文后的完整章。前文已结束本章时appendText为空。返回绑定本次边界的scope及appendText。',text:JSON.stringify({activeScope:scope,...(narrative.enabled(s)?{writerJobId:previousRepair?.writerJobId||s.id+':standard:'+index,narrativeState:view.narrativeState,...(previousRepair&&!unboundLimited?{revisionRequest:{previousValue:previousRepair.value,review:previousRepair.review,rejectedTargets:previousRepair.targets,instruction:'你仍负责原片段writer任务。只依据同一合法输入修正当前未接受候选的正文与状态交接，保留已有效正文，不改写前面已核验片段。补齐正文中人物实际获知的经历，不能为了过审删除有作用的过渡或给人物补未知事实。返回同一边界的完整结构，并重新接受独立核验。'}}:{})}:{}),chapterReference:s.requestText,plotRequirements:s.plotRequirements||null,writingContract:s.craftContract,referenceContext:narrative.enabled(s)?narrativeRuntime.compactContext(view.referenceContext):view.referenceContext,...(narrative.enabled(s)?{sourceDirectory:narrativeRuntime.sourceDirectory(view.referenceContext)}:{}),personalBaselines:view.personalBaselines,perspectiveNotice:view.perspectiveNotice,previousText:unboundLimited?'':priorText(),previousTheatre:previousView&&!unboundLimited?{scene:previousView.scene,recorder:previousView.recorder,personalBaselines:previousView.personalBaselines}:null,nextTheatre:unboundLimited&&next?{id:next.id,requestQuote:next.requestQuote}:next||null,instruction:next?'使用标准小说写法，只写从前段结尾到下一个小剧场开场前的完整低交互片段。可以写单人独白、心理、环境和必要概述；不预写该小剧场的交替对白，不重写已完成前文。若中间无需过渡，可以为空。':'使用标准小说写法，只写已完成前文之后直到本章结束的部分。没有前文时写本章完整的单人/低交互叙述。保持注意、情绪和人物状态承接，不重写已有小剧场，不补金句或强行总结；若场景结束就是本章结束可以为空。'}),outputSchema:standardSchema,...(narrative.enabled(s)?{maxTurns:4,identityDialogue:async response=>{live();const value=JSON.parse(response.text);rp.validateShape(value,standardSchema);if(!value.readRequest.resourceRefs.length){try{
    if(Object.keys(value.scope).length!==Object.keys(scope).length||Object.entries(scope).some(([key,val])=>value.scope[key]!==val))throw contractError('标准片段边界不一致','automatic_passage_invalid');
    if(!value.appendText.trim()&&!value.events.length&&!value.stateChanges.length)return null;
    if(value.events.some(event=>!event.quote.trim()||!value.appendText.includes(event.quote)))throw contractError('标准片段事件缺少正文依据','automatic_passage_invalid');
    narrativeRuntime.retain(s,repairKey,{round:s.round,batch:require('./roleplayProtocol').materialize(s,{number:s.round,proposals:{}},[],value.events),changes:value.stateChanges,passage:{id:s.id+':standard:'+index,kind:'standard',index,scope,content:value.appendText}});await checkpoint();return null;
   }catch(error){
    if(!['automatic_passage_invalid','narrative_delta_invalid','narrative_state_stale','roleplay_invalid_delivery','roleplay_action_ownership'].includes(error.code))throw error;
    s.standardValidationAttempts=[...(s.standardValidationAttempts||[]),{key:repairKey,value:clone(value),error:error.message}];await checkpoint();
    return JSON.stringify({validationError:s.taskConstraints?.narrativePerspective?.mode==='omniscient'?error.message:'当前候选未通过结构或依据核验。',instruction:'你仍是原片段writer。只依据同一合法输入修正本候选并返回完整JSON；scope逐字保持原边界，保留有效正文。sourceIds只用已有来源/事件，不用writerJobId、片段ID或scope哈希；本段新变化用eventIndexes引用本段events，若无旧来源可用sourceIds=[]。previousValue和key对照合法当前状态，不编造引用。每项变化与事件都须有正文逐字quote。'});
   }}const key=digest(value.readRequest);if(readCount++>=3||readKeys.has(key))throw contractError('标准片段补读重复或超过三页','roleplay_read_budget');if(value.appendText.trim()||value.events.length||value.stateChanges.length)throw contractError('补读不能同时发布正文和状态','automatic_passage_invalid');readKeys.add(key);const pages=narrativeRuntime.readSources({...s,context:view.referenceContext},value.readRequest);await rp.consumeSources(s,run.entry,pages);await checkpoint();deliveredDocuments.push(...pages);return JSON.stringify({readResult:pages});}}:{}),readOnly:true,isolatedIdentity:true,purpose:'automatic_standard_part',parentRunId:run.runId,route:run.route,abortSignal:controller.signal});live();
  if(narrative.enabled(s))require('./narrativeDeliveries').record(s,run,deliveredDocuments,response);
  const value=JSON.parse(response.text);if(narrative.enabled(s))rp.validateShape(value,standardSchema);if(typeof value.appendText!=='string'||(!value.scope||Object.keys(value.scope).length!==Object.keys(scope).length||Object.entries(scope).some(([key,val])=>value.scope[key]!==val)))throw contractError('标准片段缺少同版边界或追加正文','automatic_passage_invalid');
  const part={id:s.id+':standard:'+index,kind:'standard',index,scope,content:value.appendText};
  if(narrative.enabled(s)){
   if(!value.appendText.trim()&&!value.events?.length&&!value.stateChanges?.length){s.passageParts.push(part);await checkpoint();return;}
   if(!Array.isArray(value.events)||!Array.isArray(value.stateChanges)||value.events.some(e=>!e.quote?.trim()||!value.appendText.includes(e.quote)))throw contractError('标准片段事件缺少正文依据','automatic_passage_invalid');
   const candidate=narrativeRuntime.retain(s,'standard:'+index,{round:s.round,batch:require('./roleplayProtocol').materialize(s,{number:s.round,proposals:{}},[],value.events),changes:value.stateChanges,passage:part});await checkpoint();
   try{await narrativeRuntime.gate({service,run,s,controller,live,checkpoint,candidate,updates:{passageParts:[...s.passageParts,part]}});}
   catch(error){
    const issues=error.details?.issues||[],targets=[...candidate.batch.events,...candidate.batch.perceptions],owned=new Set([candidate.id,...targets.map(item=>item.id)]);
    if(error.code!=='narrative_delta_rejected'||!issues.length||issues.some(issue=>!owned.has(issue.targetId)))throw error;
    const omniscient=s.taskConstraints?.narrativePerspective?.mode==='omniscient';
    const review={feedback:omniscient?error.message:'当前候选未通过独立核验；请按本段合法输入核对目标的依据、投递及正文中的本人经历。',issues:issues.map(issue=>({targetId:issue.targetId,owner:issue.owner,...(omniscient?{revisionGoal:issue.revisionGoal,sourceIds:issue.sourceIds}:{})}))};
    s.standardPassageRepairs={...s.standardPassageRepairs,[repairKey]:[...repairHistory,{writerJobId:previousRepair?.writerJobId||part.id,attemptOwnerRunId:run.runId,baseRevision:s.narrativeState.revision,scope:clone(scope),value:clone(value),review,targets:clone(targets),rejectedCandidateId:candidate.id}]};
    await checkpoint();continue;
   }
  }else{s.passageParts.push(part);await checkpoint();}
  return;
  }
 };
 for(const scene of s.automaticPlan.interactions){
  const index=s.automaticPlan.interactions.indexOf(scene);await standardPart(index,scene);
  live();let item=s.theatres.find(t=>t.id===scene.id);
  if(item?.session?.status==='fragment_ready'){
   if(!s.passageParts.some(p=>p.kind==='theatre'&&p.sceneId===scene.id))await finishTheatre(item,index);
   else if(narrative.enabled(s)){
    const journal=item.session.narrativeState.journal,last=journal.at(-1);
    const lastWithEvents=journal.findLast(entry=>entry.batch.events.length);
    const journalMerged=!last||s.narrativeState.journal[journal.length-1]?.hash===last.hash;
    const eventsProjected=!lastWithEvents||s.events.some(event=>event.id===lastWithEvents.batch.events.at(-1).id);
    const castProjected=item.session.participants.every(person=>s.participants.some(current=>current.characterRef===person.characterRef));
    if(!journalMerged||!eventsProjected||!castProjected){
     mergeChildRecord(s,item.session);
     require('./narrativeDeliveries').publish(s,run);
     await checkpoint();
    }
   }
   continue;
  }
  s.phase='theatre';await checkpoint();
  const {start:sourceStart,end:sourceEnd}=locateScene(scene,s.requestText);
  const sceneScope={version:s.automaticProtocolVersion,chapterRequestHash:digest(s.requestText),start:sourceStart,end:sourceEnd,sourceText:s.requestText.slice(sourceStart,sourceEnd),constraintQuotes:scene.constraintQuotes};
  if(narrative.enabled(s))require('./writingScope').assertWriteScope({...s.taskConstraints,savePolicy:null,memoryUpdateRequired:false},[s.chapterResourceRef]);
  const childRun={...run,agencyVersion:s.agencyVersion||0,narrativeStateVersion:narrative.enabled(s)?1:0,...(narrative.enabled(s)?{narrativeStateVersion:1,narrativeSeed:clone(s.narrativeState),narrativeSeedSources:rp.sourceDependencies(s),narrativeSeedChapters:s.context.sharedSources.filter(source=>s.context.deferredChapterRefs?.includes(source.resourceRef)),deferTheatreProse:true}:{}),runId:s.id+':theatre:'+scene.id,roleplay:null,fragmentOnly:true,parentChapterId:s.id,executionMode:'roleplay',creationArchitecture:'writer',items:[],preparationStage:null,requestText:`只演绎本章这个实际交互，然后由角色writer整合本场完整片段，不重写场外部分、不单独润色、不整理记忆。\n开场：${scene.entryState}\n结束条件：${scene.exitCondition}\n本场原始材料（仅此范围建立剧情节点，不演绎前后标准独白）：${sceneScope.sourceText}\n全章适用限制（不作为额外剧情节点）：${scene.constraintQuotes.join('\n')}`,taskConstraints:{...run.taskConstraints,...(narrative.enabled(s)?{targetResourceRefs:[s.chapterResourceRef]}:{}),participantCharacterRefs:scene.participantRefs,memoryParticipantCount:null,memoryScopeBound:false,requiredWriteResourceRefs:[],memoryUpdateRequired:false,atomicMemoryWithChapter:false}};
  if(s.plotRequirements){
   const contract=plotRequirements.forScene(s.plotRequirements,sourceStart,sourceEnd,scene.constraintQuotes);
   // An unspecified or relative scope inherits the scene explicitly targeted by this user turn.
   const localScopes=replaySceneScopes(scene,index);
   const ids=new Set(contract.scope.applicableRequirementIds);
   for(const row of contract.requirements){
    const target=s.automaticReplayDirectionScenes?.[row.source.sourceIndex];
    if(!target)continue;
    if(target===scene.id&&localScopes.has(row.sceneScope.normalize('NFKC').trim()))ids.add(row.id);
    else ids.delete(row.id);
   }
   contract.scope.applicableRequirementIds=[...ids];
   childRun.inheritedPlotRequirements=contract;
  }
  if(narrative.enabled(s)&&childRun.inheritedPlotRequirements){
   const applicable=new Set(plotRequirements.applicable(childRun.inheritedPlotRequirements).map(r=>r.id));
   childRun.inheritedScene={chapterResourceRef:s.chapterResourceRef,scene:scene.entryState,plotPlan:clone(s.plotPlan.filter(n=>n.requirementIds?.length&&n.requirementIds.every(id=>applicable.has(id))&&childRun.requestText.includes(n.sourceQuote)))};
  }
  childRun.automaticSceneId=scene.id;childRun.taskRequestText=childRun.requestText;childRun.explicitTaskConstraints={memoryUpdateRequired:false,atomicMemoryWithChapter:false};
  const childHost={...service,activeRuns:new Map([[childRun.runId,childRun]]),runOneShot:service.runOneShot.bind(service),_emitEvent:()=>{},_checkpointRun:async()=>{live();await checkpoint();}};
  const child=item?.session?resumeTheatre(item.session,childRun,s):await rp.createSession(childRun);
  await refreshReplaySources(child,run.entry);child.fragmentOnly=true;child.parentChapterId=s.id;child.sceneScope=sceneScope;child.previousNarrativeText=priorText();
  if(!item){item={id:scene.id,status:'running',session:child,...(narrative.enabled(s)?{sourceBoundary:sourceBoundary(s)}:{})};s.theatres.push(item);await checkpoint();}
  else if(item.session!==child){item.session=child;item.status='running';await checkpoint();}
  await (executeTheatre||rp.execute)(childHost,childRun,child,controller);live();
  if(child.status!=='fragment_ready'){
   item.status=child.status;await checkpoint();
   throw contractError(child.error||'小剧场未完成，保留检查点',child.errorKind==='quota'?child.errorCode:'automatic_theatre_incomplete');
  }
  await finishTheatre(item,index);
 }
 await standardPart(s.automaticPlan.interactions.length,null);
 const participants=new Map(),events=[],perceptions=[],rounds=[];let offset=0;
 for(const item of s.theatres){
  const child=item.session;for(const person of child.participants)if(!participants.has(person.characterRef))participants.set(person.characterRef,clone(person));
  const ids=new Set([...child.events.map(e=>e.id),...child.perceptions.map(p=>p.id),...child.rounds.flatMap(r=>Object.values(r.proposals||{}).flatMap(p=>[p.proposalId,...p.steps.map(step=>step.id)]))].filter(Boolean));
  const mapping=new Map([...ids].map(id=>[id,narrative.enabled(s)?id:item.id+':'+id]));
  const idKeys=new Set(['id','eventId','proposalId','sourceStepId','sourceProposalId','sourceEventIds','sourcePerceptionIds','sourceProposalIds','eventIds','stepId','sourceIds']);
  const remap=(value,key='')=>Array.isArray(value)?value.map(v=>remap(v,key)):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).map(([k,v])=>[k,remap(v,k)])):idKeys.has(key)&&typeof value==='string'&&mapping.has(value)?mapping.get(value):value;
  if(!narrative.enabled(s)){
   events.push(...child.events.map(e=>({...remap(e),round:e.round+offset})));
   perceptions.push(...child.perceptions.map(p=>({...remap(p),round:p.round+offset})));
  }
  rounds.push(...child.rounds.map(r=>({...remap(r),number:r.number+offset})));offset+=child.round;
  item.idMapping=Object.fromEntries(mapping);
 }
 s.participants=[...participants.values()];
 if(narrative.enabled(s)){
  s.boundParticipantRefs=s.taskConstraints.participantCharacterRefs?.filter(ref=>ref.startsWith('character:'))||[];
  Object.assign(s,projectNarrativeRecords(s));
 }else Object.assign(s,{events,perceptions});
 s.rounds=rounds;s.round=offset;s.ended=true;s.plotPlan=[];s.plotProgress=[];
 s.chapterResourceRef=s.taskConstraints.targetResourceRefs?.find(ref=>ref.startsWith('chapter:'))||s.chapterResourceRef||s.context.editorResourceRef;
 if(!s.chapterResourceRef)throw contractError('自动写作缺少目标章节','roleplay_target_invalid');
 if(narrative.enabled(s)&&s.taskConstraints.memoryUpdateRequired){
  const refs=s.taskConstraints.participantCharacterRefs?.length?s.taskConstraints.participantCharacterRefs:s.participants.filter(p=>!p.ephemeral).map(p=>p.characterRef);
  if(!refs.length||refs.some(ref=>!participants.has(ref)))throw contractError('要求整理记忆的角色须有实际演绎记录','roleplay_scope_changed');
  const policy=run.taskConstraints.savePolicy;
  run.taskConstraints=await require('./writingScope').bindCandidateScope(run.entry,{...run.taskConstraints,savePolicy:null},{participantCharacterRefs:refs,resourceRefs:[s.chapterResourceRef]});
  run.taskConstraints.savePolicy=policy;s.taskConstraints=clone(run.taskConstraints);s.boundParticipantRefs=[...refs];
 }

 s.deferredTheatreProse=s.theatres.some(t=>t.session.fragment?.deferred);s.automaticDraft=priorText();s.automaticPrepared=true;s.scene='标准片段与角色片段已完成，完整章节统一后处理';await checkpoint();
}
function candidateParticipants(session,constraints){
 const actual=session.participants.map(p=>p.characterRef).filter(ref=>ref.startsWith('character:'));
 if(narrative.enabled(session)&&session.boundParticipantRefs?.length)return [...session.boundParticipantRefs];
 if(session.chapterMode!=='auto_roleplay')return actual;
 // An in-progress parent projects only the already accepted children. Its
 // final participant/required-memory scope is bound after all scenes finish.
 if(narrative.enabled(session)&&!session.automaticPrepared)return undefined;
 if(constraints.participantScopeFixed&&constraints.participantCharacterRefs?.length){
  if(actual.some(ref=>!constraints.participantCharacterRefs.includes(ref)))throw contractError('自动交互人物超出已绑定章节范围','roleplay_scope_changed');
  return [...constraints.participantCharacterRefs];
 }
 return actual.length?actual:undefined;
}
function writerSequence(s,recorder){
 const visible=new Set(recorder.chronology),unboundLimited=require('./roleplayAuthorInput').unboundLimitedFocus(s);
 return s.passageParts.map(part=>{
  const content=unboundLimited?'':part.content;
  if(!part.sceneId)return {kind:part.kind,index:part.index,content};
  const child=s.theatres.find(t=>t.id===part.sceneId)?.session,seed=new Set(child?.narrativeSeed?.journal.flatMap(j=>j.batch.events.map(e=>e.id))||[]);
  return {kind:part.kind,index:part.index,content,sceneId:part.sceneId,eventIds:(child?.events||[]).filter(e=>!seed.has(e.id)&&visible.has(e.id)).map(e=>e.id)};
 });
}
module.exports={version,planSchema,validatePlan,locateScene,planning,prepare,candidateParticipants,resumeTheatre,writerSequence,emptyBoundary,preparedRecordMissing,recoverPreparedRecord,projectNarrativeRecords,restoreReplaySourceBoundary};
