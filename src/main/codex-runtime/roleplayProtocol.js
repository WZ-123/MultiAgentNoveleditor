'use strict';
const crypto=require('node:crypto');
const {contractError}=require('./contracts');
const object=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const string={type:'string'},bool={type:'boolean'},array=items=>({type:'array',items});
const choice=values=>({type:'string',enum:values.length?values:['__none__']});
const refs=values=>({...array(choice(values)),...(!values.length?{maxItems:0}:{})});
const fail=(code,message,details)=>{throw contractError(message,code,details);};
const uid=()=>crypto.randomUUID();
const viewFact=sourceRefs=>object({text:string,quote:string,sourceRef:choice(sourceRefs)});
const perception=characters=>object({recipient:choice(characters),channel:{type:'string',enum:['sight','hearing','body','other']},description:string,speechExcerpt:string});
const externalEvent=(characters,ids)=>object({description:string,basis:string,sourceEventIds:refs(ids),perceptions:array(perception(characters))});
function stateChangeSchema(){return object({domain:{type:'string',enum:require('./narrativeState').WORLD_DOMAINS},subject:string,key:string,value:string,previousValue:string,sourceIds:array(string),eventIndexes:array({type:'integer',minimum:0}),quote:string});}
function sourceReadSchema(){return object({resourceRefs:{...array(string),maxItems:3},cursor:{type:'integer',minimum:0}});}
function setupSchema(characters,sources,version=5){const schema=object({chapterResourceRef:string,scene:string,plotPlan:array(object({id:string,goal:string,mandatory:bool,origin:{type:'string',enum:['user','director']},sourceQuote:string,dependencies:array(string),completionCriteria:string})),participants:array(object({characterRef:choice(characters),selfFacts:array(viewFact(sources)),subjectiveBaseline:array(viewFact(sources))})),opening:array(externalEvent(characters,[]))});if(version>=7){schema.properties.stateChanges=array(stateChangeSchema());schema.properties.readRequest=sourceReadSchema();schema.required.push('stateChanges','readRequest');}return schema;}
function prepareSchema(characters,ids,sourceIds,nodes,version=5,requirementIds=[]){
 if(version>=6){const schema=object({activeCharacterRefs:refs(characters),directions:array(object({characterRef:choice(characters),kind:{type:'string',enum:['intention','emotion','plan']},text:string,requirementIds:refs(requirementIds),sourceIds:refs(sourceIds)})),events:array(externalEvent(characters,ids)),decision:{type:'string',enum:['autonomous','external_change','user_intervention','change_path','conclude']},causalAssessment:object({whyNotYet:string,motivation:string,conditions:string,opportunity:string,pacing:string,nextChange:string})});schema.properties.events.description='External circumstances; never substitute important autonomous speech/choices/thoughts. When actionPolicy is provided, ordinary uncontested background services may finish in one event under that policy, with actual perceptions. It does not delegate protected actors or important decisions. Where the author permits a new fictional continuation, create plausible present/future external opportunities compatible with the given world. A restriction on background sources does not mean every new fictional occurrence must already appear in the original. Do not invent past history, secret knowledge, contradict established facts, or force a character outcome. For a controlled retelling, keep its stated scope.';schema.properties.directions.items.properties.requirementIds.description='Only author requirements authorizing this current action/mental state. Do not include past/background requirement IDs as authorization; cite already-known personal history in sourceIds instead.';
 if(version>=7){schema.properties.stateChanges=array(stateChangeSchema());schema.properties.readRequest=sourceReadSchema();schema.properties.admissions=array(object({characterRef:string,name:string,sourceRef:string,sourceQuote:string,selfFacts:array(viewFact([])),subjectiveBaseline:array(viewFact([]))}));for(const field of ['selfFacts','subjectiveBaseline'])schema.properties.admissions.items.properties[field].items.properties.sourceRef=string;schema.required.push('stateChanges','readRequest','admissions');schema.properties.activeCharacterRefs.items=string;schema.properties.events.items.properties.perceptions.items.properties.recipient=string;schema.properties.directions.items.properties.characterRef=string;}
 return schema;}
 return object({activeCharacterRefs:refs(characters),directions:array(object({characterRef:choice(characters),objective:string,motivation:string,stopCondition:string,sourceIds:refs(sourceIds),nodeIds:refs(nodes)})),events:array(externalEvent(characters,ids))});}
const actorSchema=object({steps:{...array(object({kind:{type:'string',enum:['speak','act','wait']},target:string,delivery:string,text:string})),minItems:1,maxItems:6},emotion:string,privateIntent:string,blocker:string});
function actorSchemaFor(packet){
 const known=new Set(['']);
 function visit(value){if(!value||typeof value!=='object')return;for(const [key,child]of Object.entries(value)){if(['handle','subjectHandle','target'].includes(key)&&typeof child==='string'&&/^人物\d+$/u.test(child))known.add(child);else if(child&&typeof child==='object')visit(child);}}
 visit(packet);
 for(const handle of packet.readable?.knownHandles||[])if(/^人物\d+$/u.test(handle))known.add(handle);
 const schema=structuredClone(actorSchema);schema.properties.steps.items.properties.target={type:'string',enum:[...known],description:'Only a handle already present in your own information. If you know a person by name but no handle, use an empty target and describe your intended addressee/action naturally in text. Do not change your chosen words or actions just to fill target.'};
 if(packet.viewVersion===1){schema.properties.kind={type:'string',enum:['act','read']};schema.properties.readRequest=object({binding:{type:'string',enum:[packet.viewBinding]},kind:{type:'string',enum:['perceptions','choices','baseline']},cursor:{type:'integer',minimum:0}});schema.properties.mentalChanges=array(object({domain:{type:'string',enum:require('./narrativeState').MIND_DOMAINS},key:string,value:string,previousValue:string,sourceIds:array(string)}));schema.properties.steps.minItems=0;schema.properties.steps.items.properties.awaitFeedback=bool;schema.properties.steps.items.required.push('awaitFeedback');schema.required.push('kind','readRequest','mentalChanges');}
 return schema;
}
const authorSchema=object({content:string,needsReplay:bool,feedback:string,fromRound:{type:'integer',minimum:0}});
function resolutionSchema(characters,ids,stepIds,nodes,version=1,pacingVersion=0){const schema=object({outcomes:array(object({stepId:choice(stepIds),occurred:bool,description:string,basis:string,perceptions:array(perception(characters))})),events:array(externalEvent(characters,ids)),scene:string,sceneEnded:bool,blocker:string,plotProgress:array(object({nodeId:choice(nodes),status:{type:'string',enum:['pending','active','completed','failed']},eventIds:refs(ids),eventIndexes:array({type:'integer',minimum:0})}))});if(version>=2){schema.properties.continuation={type:'string',enum:['next_round','pause']};schema.required.push('continuation');}if(version>=3){schema.properties.nextActiveCharacterRefs={...refs(characters),description:'Nonempty schedules another autonomous actor response WITHOUT a prepare/guidance call. Empty requests a fresh director prepare on the next round. Consider cumulative schedulingHistory and unfinished author requirements: repeated waiting or repeated rejected actions may require fresh legitimate guidance/conditions, rather than scheduling the same unproductive loop. Do not fabricate an actor response or mark unmet requirements complete.'};schema.required.push('nextActiveCharacterRefs');}if(pacingVersion>=1){schema.properties.pacingAssessment=structuredClone(require('./roleplayPacing').schema);schema.required.push('pacingAssessment');if(pacingVersion>=2){schema.properties.pacingAssessment.properties.material=bool;schema.properties.pacingAssessment.properties.eventIndexes=array({type:'integer',minimum:0});schema.properties.pacingAssessment.required.push('material','eventIndexes');}}if(version>=4){schema.properties.chapterEnded=bool;schema.properties.nextScene=string;schema.required.push('chapterEnded','nextScene');schema.properties.stateChanges=array(stateChangeSchema());schema.properties.readRequest=sourceReadSchema();schema.required.push('stateChanges','readRequest');}return schema;}
const reviewSchema=object({decision:{type:'string',enum:['ready','revise']},feedback:string,issues:array(object({targetId:string,owner:{type:'string',enum:['director','actor']},sourceIds:array(string),revisionGoal:string}))});
function matchingPlanRequirements(node,contract){
 return require('./plotRequirements').applicable(contract).filter(row=>row.source.quote.includes(node.sourceQuote)||node.sourceQuote.includes(row.source.quote));
}
function mandatoryRequirement(row){return row.authority==='author'&&row.strength==='must'&&row.temporal!=='established'&&row.kind!=='open';}
function reconcilePlan(s,contract){
 const plan=structuredClone(s.plotPlan).filter(node=>{
  if(node.origin!=='user')return true;
  const matched=matchingPlanRequirements(node,contract);
  return node.mandatory?matched.some(mandatoryRequirement):matched.length>0;
 });
 const ids=new Set(plan.map(node=>node.id));
 for(const node of plan)node.dependencies=node.dependencies.filter(id=>ids.has(id));
 validatePlan(plan,contract.sources.map(source=>source.text),{...s,plotRequirements:contract});
 return plan;
}
function validatePlan(plan,requestTexts,s=null){
 if((!plan.length&&!(s?.protocolVersion>=6))||new Set(plan.map(n=>n.id)).size!==plan.length||plan.some(n=>!n.id.trim()||!n.goal.trim()||!n.completionCriteria.trim()))fail('roleplay_plot_invalid','剧情节点为空、重复或缺少完成判据');
 if(s?.protocolVersion>=6)for(const n of plan.filter(n=>n.origin==='user')){
  const matched=matchingPlanRequirements(n,s.plotRequirements);
  if(!matched.length||n.mandatory&&!matched.some(mandatoryRequirement))fail('roleplay_plot_invalid','用户剧情节点不能超出统一要求契约或把人物愿望升级为必然结果',{invalidNode:{id:n.id,sourceQuote:n.sourceQuote,mandatory:n.mandatory},source:'plotRequirements',matchingRequirements:matched.map(r=>({key:r.key,quote:r.quote,kind:r.kind,strength:r.strength,temporal:r.temporal,authority:r.authority}))});
  n.requirementIds=matched.map(r=>r.id);
 }
 const ids=new Set(plan.map(n=>n.id));
 for(const n of plan){if(n.origin==='user'&&(!n.sourceQuote.trim()||!requestTexts.some(t=>t.includes(n.sourceQuote))))fail('roleplay_plot_invalid','用户剧情节点 '+n.id+' 缺少逐字用户引文',{invalidNode:{id:n.id,sourceQuote:n.sourceQuote},source:'request'});if(n.mandatory&&n.origin!=='user')fail('roleplay_plot_invalid','导演补充节点不能冒充用户硬性要求');if(n.dependencies.some(id=>!ids.has(id)||id===n.id))fail('roleplay_plot_invalid','剧情依赖无效');}
 const visiting=new Set(),done=new Set();function visit(id){if(visiting.has(id))fail('roleplay_plot_invalid','剧情节点依赖成环');if(done.has(id))return;visiting.add(id);for(const d of plan.find(n=>n.id===id).dependencies)visit(d);visiting.delete(id);done.add(id);}for(const id of ids)visit(id);
}
function personalSourceIds(s,ref){const p=s.participants.find(p=>p.characterRef===ref);return [...(p?.selfFacts||[]),...(p?.subjectiveBaseline||[])].map(f=>f.id).concat((s.perceptions||[]).filter(p=>p.recipient===ref).map(p=>p.id));}
function bindParticipant(s,p){
 const inherited=s.protocolVersion===7&&s.narrativeSeed?.actors?.[p.characterRef];
 if(inherited)return {characterRef:p.characterRef,name:inherited.name,handle:inherited.handle,selfFacts:structuredClone(inherited.selfFacts||[]),subjectiveBaseline:structuredClone(inherited.subjectiveBaseline||[]),memory:s.context.actors.find(a=>a.characterRef===p.characterRef)?.subjectiveMemory?.content?JSON.parse(s.context.actors.find(a=>a.characterRef===p.characterRef).subjectiveMemory.content):null};
 const actor=s.context.actors.find(a=>a.characterRef===p.characterRef);
 if(!actor)fail('roleplay_self_view_invalid','角色不在当前资料中');
 const sources=[actor.card,actor.subjectiveMemory,...s.context.sharedSources.filter(x=>x.resourceRef!=='style:memory')].filter(Boolean);
 if(s.protocolVersion>=7)for(const f of [...p.selfFacts,...p.subjectiveBaseline]){if(!f.sourceRef?.startsWith('event:'))continue;const event=s.narrativeState?.journal.flatMap(j=>j.batch.events).find(e=>e.id===f.sourceRef.slice(6)&&e.occurred);if(event)sources.push({resourceRef:f.sourceRef,content:event.description});}
 function bind(f){
  const source=sources.find(x=>x.resourceRef===f.sourceRef);let supported=source?.content?.includes(f.quote),encoding='raw';
  if(!supported&&source?.content){try{const value=JSON.parse(source.content);const contains=x=>typeof x==='string'?x.includes(f.quote):x&&typeof x==='object'?Object.values(x).some(contains):false;supported=contains(value);if(supported)encoding='decoded_json_field';}catch{}}
  if(!f.text.trim()||!f.quote.trim()||!supported)fail('roleplay_self_view_invalid','个人视图缺少合法来源引文：'+p.characterRef+' / '+f.sourceRef+' / '+JSON.stringify(f.quote),{characterRef:p.characterRef,sourceRef:f.sourceRef,invalidQuote:f.quote,...(source?.content&&source.content.length<=24000?{sourceContent:source.content}:{})});return {...f,id:uid(),quoteEncoding:encoding};
 }
 return {...p,name:JSON.parse(actor.card.content).name||p.characterRef,selfFacts:p.selfFacts.map(bind),subjectiveBaseline:p.subjectiveBaseline.map(bind),memory:actor.subjectiveMemory?.content?JSON.parse(actor.subjectiveMemory.content):null};
}
function bindResponse(value,s,ref,packet){
 const decision=require('./roleplayAgency').bindDecision(s,value,packet);
 const handles=s.protocolVersion>=7&&packet?actorSchemaFor(packet).properties.steps.items.properties.target.enum:s.participants.map((p,i)=>p.handle||'人物'+(i+1));
 if(s.protocolVersion>=7){if(value.kind!=='act'||!value.steps.length||value.steps.some((step,i)=>step.awaitFeedback&&i!==value.steps.length-1))fail('roleplay_response_invalid','需等待外界反馈的步骤必须结束本次行动');const known=new Set([...(packet.self.facts||[]).map(f=>f.id),...(packet.subjectiveBaseline||[]).map(f=>f.id),...(s.narrativeState.actors[ref]?.perceptions||[]).map(p=>p.id),...(s.narrativeState.actors[ref]?.choices||[]).map(p=>p.proposalId)]);for(const c of value.mentalChanges){if(!c.sourceIds.length||c.sourceIds.some(id=>id==='self_choice'?!['emotion','intention'].includes(c.domain):!known.has(id)))fail('roleplay_response_invalid','人物认识仅能引用本人合法见闻；自身选择只支持情绪和意图');}}
 const visible=packet?JSON.stringify(packet):'';
 const steps=value.steps.map(step=>{
  let target=step.target;
  if(!['',...handles].includes(target)){
   // Resolve only an exact, unambiguous name already delivered to this actor.
   // Do not expose the cast list, guess identities or rewrite dialogue text.
   const matches=s.participants.flatMap((p,index)=>p.name===target&&visible.includes(p.name)?[handles[index]]:[]);
   if(matches.length===1)target=matches[0];
  }
  if(!['',...handles].includes(target)||step.kind!=='wait'&&!step.text.trim())fail('roleplay_response_invalid','响应对象或步骤内容无效');
  return {...step,target,id:uid()};
 });
 return {...value,...(decision?{decision}:{}),proposalId:uid(),steps};
}
function validateDirections(s,active,directions,events=[],decision){
 if(s.protocolVersion>=6){
  const cast=new Set(s.participants.map(p=>p.characterRef));
  const canConclude=decision==='conclude'&&s.round>0&&(s.plotPlan||[]).filter(n=>n.mandatory).every(n=>s.plotProgress?.some(p=>p.nodeId===n.id&&p.status==='completed'));
  if(new Set(active).size!==active.length||active.some(ref=>!cast.has(ref))||!active.length&&!events.length&&!canConclude)fail('roleplay_active_invalid','本轮须有实际行动者或外部变化');
  if(new Set(directions.map(d=>d.characterRef)).size!==directions.length)fail('roleplay_direction_invalid','同一人物只能收到一份当前心理或计划');
  for(const d of directions){
   const known=new Set(personalSourceIds(s,d.characterRef));
   const requirements=d.requirementIds.map(id=>require('./plotRequirements').applicable(s.plotRequirements).find(r=>r.id===id));
   const permits=r=>r&&r.authority==='author'&&r.temporal!=='established'&&r.strength!=='open'&&r.subjectRefs.includes(d.characterRef)&&['behavior','psychology','plan','relationship'].includes(r.kind);
   if(!active.includes(d.characterRef)||!d.text.trim()||!['intention','emotion','plan'].includes(d.kind)||d.sourceIds.some(id=>!known.has(id))||!requirements.length||requirements.some(r=>!permits(r)))fail('roleplay_direction_invalid','心理干预须来自适用本人的明确用户行为、心理、计划或关系要求，不能从结果造意图或补知识',{characterRef:d.characterRef,invalidSourceIds:d.sourceIds.filter(id=>!known.has(id)),requirementIds:d.requirementIds,invalidRequirements:requirements.flatMap((r,i)=>permits(r)?[]:[{id:d.requirementIds[i],quote:r?.quote||'',kind:r?.kind||null,temporal:r?.temporal||null,authority:r?.authority||null,subjectRefs:r?.subjectRefs||[]}]),validRequirementIds:requirements.filter(permits).map(r=>r.id)});
  }
  return;
 }
 if(!active.length||new Set(active).size!==active.length||directions.length!==active.length||new Set(directions.map(d=>d.characterRef)).size!==active.length)fail('roleplay_active_invalid','本轮行动者和个人指导必须一一对应');
 for(const d of directions){const known=new Set(personalSourceIds(s,d.characterRef));if(!active.includes(d.characterRef)||!d.objective.trim()||!d.stopCondition.trim()||d.sourceIds.some(id=>!known.has(id))||d.nodeIds.some(id=>!s.plotPlan.some(n=>n.id===id)))fail('roleplay_direction_invalid','个人指导引用了本人未获知的信息或未知剧情节点',{characterRef:d.characterRef,invalidSourceIds:d.sourceIds.filter(id=>!known.has(id)),invalidNodeIds:d.nodeIds.filter(id=>!s.plotPlan.some(n=>n.id===id))});}
}
// Objective events and individually addressed perceptions are published together.
function materialize(s,round,outcomes,externalEvents=[]){
 require('./roleplayDependencies').validateOutcomeReceipts(s,round.proposals||{},outcomes);
 const steps=Object.entries(round.proposals||{}).flatMap(([ref,p])=>p.steps.map(step=>({ref,proposal:p,step})));
 if(outcomes.length!==steps.length||new Set(outcomes.map(o=>o.stepId)).size!==steps.length||steps.some(x=>!outcomes.some(o=>o.stepId===x.step.id)))fail('roleplay_action_ownership','裁定必须逐一对应本轮全部真实步骤');
 const drafts=outcomes.map(o=>{const x=steps.find(x=>x.step.id===o.stepId);return {...o,origin:x.step.kind==='speak'?'speech':x.step.kind==='act'?'action':'wait',sourceProposalId:x.proposal.proposalId,sourceStepId:x.step.id,actorRef:x.ref,step:x.step,sourceEventIds:[]};}).concat(externalEvents.map(e=>({...e,origin:'environment',occurred:true})));
 const characters=new Set(s.participants.map(p=>p.characterRef)),known=new Set(s.events.map(e=>e.id)),events=[],perceptions=[];
 for(const draft of drafts){
  require('./roleplayActionBeats').validateRoutineReceipt(s,draft,events);
  if(!draft.basis.trim()||!(draft.origin==='speech'&&draft.occurred)&&!draft.description.trim()||(draft.sourceEventIds||[]).some(id=>!known.has(id)))fail('roleplay_invalid_delivery','事件描述或依据无效');
  if(new Set(draft.perceptions.map(p=>JSON.stringify([p.recipient,p.channel,p.description,p.speechExcerpt]))).size!==draft.perceptions.length)fail('roleplay_invalid_delivery','同一事件的个人见闻重复');
  const handle=draft.actorRef?(s.participants.find(p=>p.characterRef===draft.actorRef)?.handle||'人物'+(s.participants.findIndex(p=>p.characterRef===draft.actorRef)+1)):null;
  const description=draft.origin==='speech'&&draft.occurred?handle+'说：“'+draft.step.text+'”':draft.description;
  const event={...(draft.performerRef?{routinePerformerRef:draft.performerRef}:{}),id:uid(),round:round.number,origin:draft.origin,description,kind:draft.origin==='speech'&&draft.occurred?'statement':'observation',basis:draft.basis,sourceEventIds:draft.sourceEventIds||[],occurred:draft.occurred,recipients:[...new Set(draft.perceptions.map(p=>p.recipient))],...(draft.actorRef?{actorRef:draft.actorRef,sourceProposalId:draft.sourceProposalId,sourceStepId:draft.sourceStepId}:{} )};
  for(const p of draft.perceptions){
   if(!characters.has(p.recipient))fail('roleplay_invalid_delivery','个人见闻接收者无效');
   let text=p.description,kind='observation';
   if(p.speechExcerpt){if(!draft.occurred||p.channel!=='hearing'||!(draft.origin==='speech'&&draft.step.text.includes(p.speechExcerpt)||require('./roleplayActionBeats').enabled(s)&&draft.step&&require('./roleplayActionBeats').permitsExcerpt(draft.step,p.speechExcerpt)))fail('roleplay_action_ownership','听闻必须是本人实际台词的原文片段');text=handle+'说：“'+p.speechExcerpt+'”';kind='statement';}
   if(draft.origin==='speech'&&draft.occurred&&p.channel==='hearing'&&!p.speechExcerpt)fail('roleplay_action_ownership','实际听到台词时必须引用原文片段');
   if(!text.trim())fail('roleplay_invalid_delivery','个人见闻内容无效');
   perceptions.push({id:uid(),eventId:event.id,round:round.number,recipient:p.recipient,channel:p.channel,kind,description:text,subjectHandle:handle,sourceProposalId:draft.sourceProposalId||null,sourceStepId:draft.sourceStepId||null});
   // Exact speech and the speaker's experienced result are different facts.
   // Preserve both in the reviewed candidate; never extend a listener's quote
   // with the director's description or infer a response from its absence.
   if(require('./roleplayAgency').enabled(s)&&draft.origin==='speech'&&p.recipient===draft.actorRef&&p.speechExcerpt&&p.description?.trim()&&p.description!==text){
    perceptions.push({id:uid(),eventId:event.id,round:round.number,recipient:p.recipient,channel:p.channel,kind:'observation',description:p.description,subjectHandle:handle,sourceProposalId:draft.sourceProposalId,sourceStepId:draft.sourceStepId});
   }
  }
  events.push(event);
 }
 return {events,perceptions};
}
function reviewTargets(s,round){
 return [...s.plotPlan.map(n=>n.id),...s.events.map(e=>e.id),...(s.perceptions||[]).map(e=>e.id),...s.participants.flatMap(p=>[...p.selfFacts,...p.subjectiveBaseline].map(f=>f.id)),...(round.directions||[]).map(d=>d.id),...Object.values(round.proposals).flatMap(p=>[p.proposalId,...p.steps.map(step=>step.id)])];
}
function reviewSchemaFor(s,round){
 const schema=structuredClone(reviewSchema),ids=[...reviewTargets(s,round),...(s.protocolVersion>=7&&round.stateCandidate?[round.stateCandidate.id,...round.stateCandidate.batch.events.map(e=>e.id),...round.stateCandidate.batch.perceptions.map(p=>p.id)]:[])],resolutionId='director-resolution:'+round.number;
 schema.properties.issues.items.properties.targetId=choice(s.protocolVersion>=6?[...ids,resolutionId]:ids);
 if(s.protocolVersion>=6)schema.properties.issues.items.properties.targetId.description=resolutionId+' identifies this round\'s proposed director resolution, including pacing, sceneEnded and nextActiveCharacterRefs. Target it when only those decisions need correction; cite retained past evidence in sourceIds, rather than targeting a valid past event and requiring its replay. For protocol6, nextActiveCharacterRefs=[] is valid: it invokes a fresh director prepare, rather than halting the scene. Do not demand a nonempty list merely to keep an unfinished scene running.';
 if(s.protocolVersion>=6)schema.properties.issues.items.properties.owner.description='Director-injected current psychology requires author authorization. An actor may independently create motives, feelings and choices from legitimate personal inputs: lack of an explicit author instruction for that self-generated response is NOT an actor error. Only actual knowledge/ownership violations or a concrete conflict with an explicit story constraint justify actor repair; do not erase autonomous motives merely because the director was forbidden to prescribe them.';
 schema.properties.issues.items.properties.sourceIds=refs(s.protocolVersion>=7?[...ids,...(s.sources||[]).map(x=>x.resourceRef),...(s.plotRequirements?.requirements||[]).map(x=>x.id),...Object.values(s.narrativeState?.actors||{}).flatMap(a=>a.perceptions.map(p=>p.id))]:ids);return schema;
}
function publish(s,batch){s.events.push(...batch.events);s.perceptions=(s.perceptions||[]).concat(batch.perceptions);}
function validateProgressEvidence(result,batch){
 if(result.pacingAssessment?.material&&(!result.pacingAssessment.eventIndexes.length||result.pacingAssessment.eventIndexes.some(i=>!batch.events[i]?.occurred)))fail('roleplay_pacing_invalid','实质推进须引用本轮已发生事件的从0起算序号',{eventOrder:batch.events.map((e,index)=>({index,occurred:e.occurred,description:e.description}))});
}
function appendEvents(s,drafts,number){const batch=materialize(s,{number,proposals:{}},[],drafts);publish(s,batch);return batch;}
function plotProgress(s,result,batch){
 if(s.protocolVersion>=7&&!s.fragmentOnly){
  if(result.chapterEnded&&!result.sceneEnded)fail('roleplay_scene_transition_invalid','整章演绎结束时当前场景也必须结束');
  if(result.sceneEnded&&!result.chapterEnded&&!result.nextScene?.trim()&&result.continuation!=='pause')fail('roleplay_scene_transition_invalid','场景结束后须有下一场景或明确等待，不能冒充整章完成');
 }
 if(result.plotProgress.length!==s.plotPlan.length||new Set(result.plotProgress.map(n=>n.nodeId)).size!==s.plotPlan.length)fail('roleplay_plot_invalid','剧情进度必须覆盖全部节点');
 const known=new Set(s.events.map(e=>e.id));
 const progress=result.plotProgress.map(p=>{
  if(!s.plotPlan.some(n=>n.id===p.nodeId)||p.eventIds.some(id=>!known.has(id))||p.eventIndexes.some(i=>!Number.isSafeInteger(i)||!batch.events[i]))fail('roleplay_plot_invalid','剧情进度引用无效');
  const eventIds=[...p.eventIds,...p.eventIndexes.map(i=>batch.events[i].id)];
  if(['completed','failed'].includes(p.status)&&!eventIds.length)fail('roleplay_plot_invalid','剧情完成或失败必须有事件依据');
  return {nodeId:p.nodeId,status:p.status,eventIds};
 });
 for(const n of s.plotPlan){const p=progress.find(p=>p.nodeId===n.id);if(p.status==='completed'&&n.dependencies.some(id=>progress.find(p=>p.nodeId===id)?.status!=='completed'))fail('roleplay_plot_invalid','节点依赖尚未完成');}
 if((s.protocolVersion>=7&&!s.fragmentOnly?result.chapterEnded:result.sceneEnded)&&s.plotPlan.some(n=>n.mandatory&&progress.find(p=>p.nodeId===n.id)?.status!=='completed'))fail('roleplay_plot_incomplete','用户硬性剧情节点尚未完成，不能交付正文');
 return progress;
}
function memoryEvidenceIssues(value,input){
 const known=new Set((input.perceptions||[]).map(p=>p.id)),own=new Set((input.ownResponsesAndResults||[]).map(p=>p.proposalId)),baseline=new Set((input.subjectiveBaseline||[]).map(f=>f.id));
 return value.entries.flatMap((e,i)=>!e.summary.trim()||!(e.sourcePerceptionIds.length+e.sourceProposalIds.length)||e.sourcePerceptionIds.some(id=>!known.has(id))||e.sourceProposalIds.some(id=>!own.has(id))||e.supersedes.some(id=>!baseline.has(id))||e.sourceProposalIds.length&&(!['emotion','intention'].includes(e.basis)||e.category==='factsKnown')?[`entries.${i}：事实只引用本人实际perceptions；proposalId仅支持emotion/intention且不能用于factsKnown；认识修正只引用本人旧基线，保留有效长期变化。`]:[]);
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
module.exports={validateShape,validateProgressEvidence,stateChangeSchema,sourceReadSchema,memoryEvidenceIssues,reviewSchemaFor,object,string,bool,array,refs,choice,setupSchema,prepareSchema,actorSchema,actorSchemaFor,authorSchema,resolutionSchema,reviewSchema,reconcilePlan,validatePlan,bindParticipant,bindResponse,validateDirections,personalSourceIds,materialize,publish,appendEvents,plotProgress};
