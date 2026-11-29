'use strict';
const { currentSources, consumeSources } = require('./roleplaySources');
const { summary } = require('./roleplayProgress');
const state=require('./narrativeState');
const protocol=require('./roleplayProtocol');
const store=require('../store/roleplaySessions');
const {contractError}=require('./contracts');
const instructions=`你执行现有独立语义核验，不创作、不代演。candidate是尚未发布的同一版本候选；不要把它当成既成事实。currentActorViews是当前已接受的个人状态，proposedActorViews是同一候选的试算投影，只用于核验。候选见闻应在proposedActorViews中出现；审查通过并原子提交前，它不应出现在currentActorViews中，不能要求提前发布。核对原始sourceDocuments与authorRequirements：引用存在不代表足以支持全部断言，也要指出人物当前需要却被遗漏的合法经历/原话。人物本人合法知道的暗号、时间、名字须保留具体值，不能因为要对别人保密就只写“知道某秘密”。区分世界事实、陈述、人物信念和作者计划。听到不等于相信，旧信念不会因世界变化自动刷新；人物可以合法说谎、猜测、误解、自主决定，不能以未获作者预先指定为由删除这些选择。核对候选感知投递、个人基线、worldChanges和mentalChanges，防止其他人的秘密/内心/未来进入个人视图。开场和外部事件只可建立有据历史或符合创作范围的新外部机会，不代替人物自主回答/行动。标准片段变化须有正文原句，不能预先完成下一小剧场的交互。对当前新事件的合理性和进展判断负责，不能靠增加微小动作逃避停滞。必要人物必须独立回应，不允许导演代答。ready时issues为空；revise必须给候选或基线的具体targetId、依据和修订目标。仅输出简短公开业务意见，不输出推理过程。`;
function schema(s,candidate){
 const ids=[candidate.id,...candidate.batch.events.map(e=>e.id),...candidate.batch.perceptions.map(p=>p.id),...(s.participants||[]).flatMap(p=>[...(p.selfFacts||[]),...(p.subjectiveBaseline||[])].map(f=>f.id)),...candidate.admissions.flatMap(p=>[...p.selfFacts,...p.subjectiveBaseline].map(f=>f.id))];
 const result=structuredClone(protocol.reviewSchema);result.properties.issues.items.properties.targetId=protocol.choice(ids);return result;
}
function contextSources(context){return [...context.sharedSources,...context.actors.flatMap(a=>[a.card,a.subjectiveMemory].filter(Boolean))];}
function sourceDirectory(context){return contextSources(context).filter(s=>s.exists!==false&&typeof s.content==='string').map(s=>({resourceRef:s.resourceRef,hash:s.hash,preview:context.deferredChapterRefs?.includes(s.resourceRef)?'':s.content.split('\n',1)[0].slice(0,80),length:s.content.length}));}
function compactContext(context,{includeStyle=true}={}){
 const chapters=context.sharedSources.filter(s=>s.resourceRef.startsWith('chapter:')&&s.exists!==false),recent=new Set(context.recentChapterRefs||chapters.slice(-2).map(s=>s.resourceRef));
 const {characterDirectory,useDirectoryCast,deferredChapterRefs,chapterHistoryBounded,...rest}=context;
 return {...rest,sharedSources:context.sharedSources.filter(s=>(includeStyle||s.resourceRef!=='style:memory')&&(!s.resourceRef.startsWith('chapter:')||recent.has(s.resourceRef)))};
}
function relevantSources(s,candidate){
 const people=[...(s.participants||[]),...candidate.admissions],refs=new Set([...people.flatMap(p=>[...(p.selfFacts||[]),...(p.subjectiveBaseline||[])].map(f=>f.sourceRef)),...candidate.admissions.map(p=>p.admission?.sourceRef),...candidate.changes.flatMap(c=>c.sourceIds)]);
 const active=new Set(people.map(p=>p.characterRef)),compact=compactContext(s.context,{includeStyle:false});
 const initial=contextSources({...compact,actors:compact.actors.filter(a=>active.has(a.characterRef))});
 return [...new Map([...initial,...contextSources(s.context).filter(source=>refs.has(source.resourceRef))].filter(x=>x.resourceRef!=='style:memory').map(s=>[s.resourceRef,s])).values()];
}
function reviewPeople(s,candidate,projected){
 const changed=new Set([...Object.keys(candidate.proposals||{}),...candidate.batch.perceptions.map(p=>p.recipient),...candidate.admissions.map(p=>p.characterRef),...candidate.changes.map(c=>c.subject).filter(ref=>projected.actors[ref])]);
 if(candidate.key==='opening')for(const p of s.participants)changed.add(p.characterRef);
 for(const ref of Object.keys(projected.actors))if(state.digest(s.narrativeState.actors[ref]??null)!==state.digest(projected.actors[ref]))changed.add(ref);
 const unchangedObservers=s.participants.filter(p=>!changed.has(p.characterRef)).map(p=>{const actor=s.narrativeState.actors[p.characterRef];return {characterRef:p.characterRef,name:p.name,handle:p.handle,location:structuredClone(s.narrativeState.world.location?.[p.characterRef]||{}),recentPerceptions:structuredClone((actor?.perceptions||[]).slice(-3)),lastActions:structuredClone(actor?.choices.at(-1)?.steps||[])};});
 return {changed,unchangedObservers};
}
async function review({service,run,s,controller,live,checkpoint,candidate}){
 live();const projected=state.project(s,candidate);
 const key='state-review:'+candidate.hash;
 if(s.narrativeReviews?.[key])return s.narrativeReviews[key];
 const participants=[...s.participants,...candidate.admissions],people=reviewPeople(s,candidate,projected);
 const started=Date.now(),packet={...(require('./roleplayActionBeats').enabled(s)?{actionPolicy:require('./roleplayActionBeats').context(s,{planning:false})}:{}),stage:candidate.key,admissionEventEvidence:s.narrativeState.journal.flatMap(j=>j.batch.events).filter(e=>e.occurred&&[...candidate.admissions.flatMap(p=>[p.admission?.sourceRef,...(p.selfFacts||[]).map(f=>f.sourceRef),...(p.subjectiveBaseline||[]).map(f=>f.sourceRef)])].includes('event:'+e.id)),referencedAcceptedEvents:s.narrativeState.journal.flatMap(j=>j.batch.events).filter(e=>candidate.batch.perceptions.some(p=>p.eventId===e.id)),settlementSources:require('./roleplayActionBeats').settlementSources(s,candidate.batch.events),authorRequirements:s.plotRequirements||null,request:s.requestText,sourceDocuments:relevantSources(s,candidate),currentState:state.directorView(s),candidate,unchangedObservers:people.unchangedObservers,currentActorViews:s.participants.filter(p=>people.changed.has(p.characterRef)).map(p=>({characterRef:p.characterRef,...state.actorView(s,p.characterRef)})),proposedActorViews:participants.filter(p=>people.changed.has(p.characterRef)).map(p=>({characterRef:p.characterRef,...state.actorView({...s,participants,narrativeState:projected},p.characterRef)}))};
 await consumeSources(s,run.entry,packet.sourceDocuments);
 const response=await service.runOneShot({text:JSON.stringify(packet),identityInstructions:instructions+require('./roleplayAgency').instructionSuffix(s,'resolution_review')+(require('./roleplayActionBeats').enabled(s)?require('./roleplayActionBeats').reviewInstructions:'')+(candidate.key.startsWith('prepare:')?' 本次是行动前准备核验，不是回合结果核验。只核验新机会的依据、时序、可感知投递、人物权限与独立性。合法新期限、可行动条件或必要人物的入场必须先通过准备，角色才能独立回应；不能以尚无角色选择、答复、后果或剧情推进为由拒绝这类准备，不能要求导演提前代写结果。重复无作用环境仍须指出具体为何没有新增条件；后续回合的推进与停滞另行核验。':''),outputSchema:schema(s,candidate),readOnly:true,isolatedIdentity:true,purpose:'roleplay_resolution_review',...(run.route?.model?.id==='gpt-6.1-sol'?{attemptTimeoutMs:180000,retryTransient:true}:{}),parentRunId:run.runId,route:run.route,abortSignal:controller.signal,onStarted:async execution=>{live();s.calls.push({key,...execution});await checkpoint();}});
 live();require('./narrativeDeliveries').record(s,run,packet.sourceDocuments,response);const value=JSON.parse(response.text);require('./roleplayProtocol').validateShape(value,schema(s,candidate));
 if(value.decision==='ready'&&value.issues.length||value.decision==='revise'&&!value.issues.length)throw contractError('状态核验意见缺少具体定位','roleplay_review_invalid');
 s.narrativeReviews={...s.narrativeReviews,[key]:value};s.callMetrics=[...(s.callMetrics||[]),{key,purpose:'state_review',modelId:response.modelId||run.route?.model?.id||null,reasoningEffort:response.reasoningEffort||null,inputChars:JSON.stringify(packet).length,durationMs:Date.now()-started,usage:response.usage||null}];await checkpoint();return value;
}
async function commit({service,run,s,live,candidate,updates={}}){
 live();
 const refs=[...candidate.changes.flatMap(change=>change.sourceIds),...candidate.admissions.flatMap(person=>[person.admission?.sourceRef,...person.selfFacts.map(fact=>fact.sourceRef),...person.subjectiveBaseline.map(fact=>fact.sourceRef)])];
 await consumeSources(s,run.entry,refs.map(resourceRef=>({resourceRef})));
 if(run.entry&&!await currentSources(s,run.entry))throw contractError('发布前来源版本已变化','roleplay_sources_changed');live();const next=structuredClone(s);next.narrativeState=state.project(s,candidate);
 if(s.narrativeState.journal.some(j=>j.id===candidate.id))return;
 next.participants.push(...structuredClone(candidate.admissions));protocol.publish(next,candidate.batch);Object.assign(next,structuredClone(updates));
 next.pendingNarrative={...next.pendingNarrative};delete next.pendingNarrative[candidate.key];next.revision=s.revision+1;
 // Session persistence is authoritative; no consumer sees in-memory events
 // until the complete event/perception/projection checkpoint is durable.
 await store.save(next,{expectedRevision:s.revision,expectedGeneration:s.generation,assertCurrent:live});
 Object.assign(s,next);run.roleplay=summary(s);service._emitEvent({type:'roleplay_progress',runId:run.runId,conversationId:run.conversationId});await service._checkpointRun(run.runId);
}
async function gate(options){const checked=await review(options);if(checked.decision!=='ready'){
 addStateFeedback(options.s,JSON.stringify({stage:options.candidate.key,feedback:checked.feedback,issues:checked.issues}));delete options.s.pendingNarrative[options.candidate.key];
 throw contractError(checked.feedback||'状态候选尚未通过核验','narrative_delta_rejected',{issues:checked.issues});
 }await commit(options);return checked;}
function addStateFeedback(s,text){s.feedback.push(text);s.stateReviewFeedback=[...(s.stateReviewFeedback||[]),text];}
function inputBinding(s,input){
 return state.digest({input,sources:s.sources,instructions:s.instructionVersion,route:s.routeIdentity,requirements:s.plotRequirements?.id,feedback:s.feedback});
}
function retain(s,key,args){
 const batch=args.batch||{events:[],perceptions:[]},positions=new Map(batch.events.map((e,i)=>[e.id,i]));
 const canonical={...args,batch:{events:batch.events.map(({id,sequence,recordedAtRevision,...e})=>e),perceptions:batch.perceptions.map(({id,eventId,learnedAtRevision,...p})=>({...p,event:positions.has(eventId)?{index:positions.get(eventId)}:{id:eventId}}))}};
 const binding=inputBinding(s,args.inputBinding||canonical);
 const pending=s.pendingNarrative?.[key];if(pending&&pending.baseRevision===s.narrativeState.revision&&pending.metadata.inputBinding===binding){state.project(s,pending);return pending;}
 const candidate=state.prepare(s,{...args,key,metadata:{...args.metadata,inputBinding:binding}});s.pendingNarrative={...s.pendingNarrative,[key]:candidate};return candidate;
}
function reviewSources(s,candidate){
 const sources=[...s.context.sharedSources,...s.context.actors.flatMap(a=>[a.card,a.subjectiveMemory].filter(Boolean))];
 const personal=s.participants.flatMap(p=>[...p.selfFacts,...p.subjectiveBaseline].map(f=>{const source=sources.find(x=>x.resourceRef===f.sourceRef),at=source?.content?.indexOf(f.quote)??-1;return {resourceRef:f.sourceRef,hash:source?.hash,quote:f.quote,context:at<0?f.quote:source.content.slice(Math.max(0,at-250),at+f.quote.length+250)};}));
 const refs=new Set((candidate?.changes||[]).flatMap(c=>c.sourceIds||[]));
 return {personal,evidence:sources.filter(source=>refs.has(source.resourceRef)&&source.resourceRef!=='style:memory').map(({resourceRef,hash,content})=>({resourceRef,hash,content}))};
}
function compactInput(s,input){
 if(state.enabled(s)&&input.stateCandidate){
  const projected=state.project(s,input.stateCandidate),people=reviewPeople(s,input.stateCandidate,projected),retained=new Set((input.confirmedEvents||[]).map(e=>e.id));
  return {...input,...(require('./roleplayActionBeats').enabled(s)?{actionPolicy:require('./roleplayActionBeats').context(s,{planning:false})}:{}),actorViews:(input.actorViews||[]).filter(p=>people.changed.has(p.characterRef)),unchangedObservers:people.unchangedObservers,...(input.narrativeState?{narrativeState:{...input.narrativeState,recentEvents:(input.narrativeState.recentEvents||[]).filter(e=>!retained.has(e.id))}}:{})};
 }
 if(!state.enabled(s)||!['prepare','resolve'].includes(input.stage))return input;
 const {context,events,rounds,confirmedEvents,schedulingHistory,actorViews,...rest}=input;
 const current=state.directorView(s),lean=require('./roleplayAgency').lean(s),active=Object.keys(input.actualProposals||{});
 delete current.sources; // Identical catalogue is already supplied as sourceDirectory.
 if(lean&&input.stage==='resolve'){delete current.recentScheduling;current.recentEvents=current.recentEvents.map(({id,round,origin,description,occurred,recipients,actorRef})=>({id,round,origin,description,occurred,recipients,actorRef}));}
 const directory=(s.sources||[]).filter(x=>x.hash!=null).map(({resourceRef})=>({resourceRef}));
 const judgeView=ref=>{const {readable,viewBinding,viewVersion,...view}=state.actorView(s,ref);return {characterRef:ref,...view,ownResponsesAndResults:view.ownResponsesAndResults.slice(-2)};};
 const dependencyContext=require('./roleplayDependencies').context(s);
 if(lean&&input.stage==='resolve'){dependencyContext.dependencies=dependencyContext.dependencies.map(({ownerRef,targetRef,kind,status,responseNeeded,condition,sourceEventIds})=>({ownerRef,targetRef,kind,status,responseNeeded,condition,sourceEventIds}));delete dependencyContext.schedulingHistory;}
 return {...rest,...(require('./roleplayAgency').enabled(s)?{dependencyContext}:{}),...(require('./roleplayActionBeats').enabled(s)?{actionPolicy:require('./roleplayActionBeats').context(s,{planning:!(lean&&input.stage==='resolve')})}:{}),...(input.stage==='prepare'?{availableCharacters:(s.context.characterDirectory||[]).map(({characterRef,name,aliases,role,memoryHash})=>({characterRef,name,aliases:aliases||[],role:role||'',hasMemory:memoryHash!=null}))}:{}),enactmentScope:s.fragmentOnly?'scene':'chapter',narrativeState:current,actorViews:input.stage==='prepare'?[]:lean?active.map(judgeView):(actorViews||[]).filter(a=>Object.hasOwn(input.actualProposals||{},a.characterRef)),...(lean&&input.stage==='resolve'?{sourceEvidence:{acceptedBaselineRevision:s.narrativeState.revision},observers:s.participants.filter(p=>!active.includes(p.characterRef)).map(p=>({characterRef:p.characterRef,handle:p.handle,recentPerceptions:structuredClone(s.narrativeState.actors[p.characterRef]?.perceptions.slice(-3)||[])}))}:{}),sourceDirectory:directory,sourceReadContract:{maxPages:3,pageChars:8000,instruction:'需要原文时返回readRequest；只引用当前已读证据，不从目录猜测内容。'}};
}
function readSources(s,request){
 const all=[...s.context.sharedSources,...s.context.actors.flatMap(a=>[a.card,a.subjectiveMemory].filter(Boolean))];
 if(!Number.isSafeInteger(request.cursor)||request.cursor<0||!request.resourceRefs.length||request.resourceRefs.length>3||request.resourceRefs.some(ref=>!all.some(x=>x.resourceRef===ref)))throw contractError('资料不存在或不在当前快照','roleplay_read_denied');
 return request.resourceRefs.slice(0,3).map(ref=>{const source=all.find(x=>x.resourceRef===ref),text=source.content||'';return {resourceRef:ref,hash:source.hash,kind:source.kind,mode:'content',exists:source.exists!==false,offset:Buffer.byteLength(text.slice(0,request.cursor),'utf8'),content:text.slice(request.cursor,request.cursor+8000),nextCursor:request.cursor+8000<text.length?request.cursor+8000:null};});
}
async function readForDirector(s,run,request){
 if(!Array.isArray(request.resourceRefs)||!request.resourceRefs.length||request.resourceRefs.length>3||!Number.isSafeInteger(request.cursor)||request.cursor<0)throw contractError('资料不存在或不在当前快照','roleplay_read_denied');
 for(const requested of request.resourceRefs){
  if(contextSources(s.context).some(source=>source.resourceRef===requested))continue;
  const ref=requested.startsWith('character-memory:')?'character:'+requested.slice(17):requested;
  if(!ref.startsWith('character:')||!s.context.characterDirectory?.some(p=>p.characterRef===ref))throw contractError('资料不存在或不在当前快照','roleplay_read_denied');
  const actor=await require('./narrativeCast').readExisting(s,run,ref);
  if(!s.context.actors.some(p=>p.characterRef===ref))s.context.actors.push(actor);
  for(const source of [actor.card,actor.subjectiveMemory].filter(Boolean))if(!s.sources.some(p=>p.resourceRef===source.resourceRef))s.sources.push({resourceRef:source.resourceRef,hash:source.hash});
 }
 const pages=readSources(s,request);
 await consumeSources(s,run.entry,pages);
 return pages;
}
function requiresPreparation(s,refs){
 if(!state.enabled(s))return false;
 if(require('./roleplayAgency').lean(s))return require('./roleplayDependencies').project(s).some(d=>refs.includes(d.ownerRef)&&d.kind==='other_response'&&d.status==='external_condition_unbound'&&!d.newPerceptions.length);
 return require('./plotRequirements').applicable(s.plotRequirements).some(r=>{
  if(r.authority!=='author'||r.strength==='open'||r.temporal==='established'||!['behavior','psychology','plan','relationship'].includes(r.kind)||!r.subjectRefs.some(ref=>refs.includes(ref)))return false;
  const nodes=(s.plotPlan||[]).filter(n=>n.requirementIds?.includes(r.id));
  return !nodes.length||nodes.some(n=>!s.plotProgress?.some(p=>p.nodeId===n.id&&p.status==='completed'));
 });
}
function completeResponseSchedule(s,refs){
 if(!state.enabled(s))return refs;
 if(require('./roleplayAgency').enabled(s))return require('./roleplayDependencies').completeResponseSchedule(s,refs);
 const scheduled=[...refs],journal=s.narrativeState.journal||[],participants=s.participants||[];
 for(const ref of participants.map(p=>p.characterRef)){
  const last=journal.findLastIndex(entry=>entry.proposals?.[ref]);if(last<0)continue;
  const proposal=journal[last].proposals[ref];
  for(const step of proposal.steps||[]){
   if(!step.awaitFeedback||!['wait','speak'].includes(step.kind))continue;
   const explicit=participants.find(p=>p.handle===step.target||p.characterRef===step.target);
   const eventIds=new Set((journal[last].batch?.events||[]).filter(e=>e.occurred&&e.origin==='speech'&&e.sourceStepId===step.id&&e.actorRef===ref).map(e=>e.id));
   const heard=[...new Set((journal[last].batch?.perceptions||[]).filter(p=>p.channel==='hearing'&&eventIds.has(p.eventId)&&p.recipient!==ref).map(p=>p.recipient))];
   const target=explicit||(!step.target&&heard.length===1?participants.find(p=>p.characterRef===heard[0]):null);if(!target||target.characterRef===ref)continue;
   // A counterpart already called in the same or a later accepted batch has
   // had the opportunity to answer or decline. Do not keep summoning them.
   if(journal.slice(last).some(entry=>entry.proposals?.[target.characterRef]))continue;
   if(!scheduled.includes(target.characterRef))scheduled.push(target.characterRef);
  }
 }
 return scheduled;
}
function responseContinuation(s){
 if(!state.enabled(s))return [];
 const rounds=s.rounds.filter(r=>r.resolved),lastMaterial=rounds.findLastIndex(r=>r.pacingAssessment?.material);
 if(rounds.slice(lastMaterial+1).some(r=>r.responseGrace))return [];
 const journal=s.narrativeState.journal||[],current=journal.at(-1);if(!current||current.round!==s.round)return [];
 const recipients=new Set(require('./roleplayAgency').enabled(s)?require('./roleplayDependencies').project(s).filter(d=>d.responseNeeded&&d.sinceRound===s.round).map(d=>d.targetRef):[]);
 // A real question may be addressed by delivery rather than an internal handle.
 // Use only the sole actual hearer of the accepted speech, never guess a target.
 for(const [ref,proposal]of Object.entries(current.proposals||{}))for(const step of proposal.steps||[]){
  if(step.kind!=='speak'||!step.awaitFeedback)continue;
  const ids=new Set(current.batch.events.filter(e=>e.occurred&&e.origin==='speech'&&e.actorRef===ref&&e.sourceStepId===step.id).map(e=>e.id));
  const heard=[...new Set(current.batch.perceptions.filter(p=>p.channel==='hearing'&&ids.has(p.eventId)&&p.recipient!==ref).map(p=>p.recipient))];
  const target=step.target?s.participants.find(p=>p.handle===step.target||p.characterRef===step.target)?.characterRef:heard.length===1?heard[0]:null;
  if(target&&heard.includes(target)&&!current.proposals[target])recipients.add(target);
 }
 for(const participant of s.participants||[]){
  const ref=participant.characterRef,last=journal.slice(0,-1).findLastIndex(j=>j.proposals?.[ref]);if(last<0)continue;
  for(const step of journal[last].proposals[ref].steps||[]){
   if(step.kind!=='wait'||!step.awaitFeedback||!step.target)continue;
   const target=s.participants.find(p=>p.handle===step.target||p.characterRef===step.target);if(!target)continue;
   if(journal.slice(last,-1).some(j=>j.proposals?.[target.characterRef]))continue;
   const speechIds=new Set(current.batch.events.filter(e=>e.occurred&&e.origin==='speech'&&e.actorRef===target.characterRef).map(e=>e.id));
   if(current.batch.perceptions.some(p=>p.recipient===ref&&p.channel==='hearing'&&speechIds.has(p.eventId)))recipients.add(ref);
  }
 }
 return [...recipients];
}
module.exports={inputBinding,addStateFeedback,instructions,schema,review,commit,gate,retain,compactInput,readSources,reviewSources,compactContext,contextSources,sourceDirectory,relevantSources,requiresPreparation,readForDirector,completeResponseSchedule,responseContinuation,reviewPeople};
