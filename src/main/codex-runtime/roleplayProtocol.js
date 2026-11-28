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
function setupSchema(characters,sources){return object({chapterResourceRef:string,scene:string,plotPlan:array(object({id:string,goal:string,mandatory:bool,origin:{type:'string',enum:['user','director']},sourceQuote:string,dependencies:array(string),completionCriteria:string})),participants:array(object({characterRef:choice(characters),selfFacts:array(viewFact(sources)),subjectiveBaseline:array(viewFact(sources))})),opening:array(externalEvent(characters,[]))});}
function prepareSchema(characters,ids,sourceIds,nodes){return object({activeCharacterRefs:refs(characters),directions:array(object({characterRef:choice(characters),objective:string,motivation:string,stopCondition:string,sourceIds:refs(sourceIds),nodeIds:refs(nodes)})),events:array(externalEvent(characters,ids))});}
const actorSchema=object({steps:{...array(object({kind:{type:'string',enum:['speak','act','wait']},target:string,delivery:string,text:string})),minItems:1,maxItems:6},emotion:string,privateIntent:string,blocker:string});
const authorSchema=object({content:string,needsReplay:bool,feedback:string,fromRound:{type:'integer',minimum:0}});
function resolutionSchema(characters,ids,stepIds,nodes,version=1){const schema=object({outcomes:array(object({stepId:choice(stepIds),occurred:bool,description:string,basis:string,perceptions:array(perception(characters))})),events:array(externalEvent(characters,ids)),scene:string,sceneEnded:bool,blocker:string,plotProgress:array(object({nodeId:choice(nodes),status:{type:'string',enum:['pending','active','completed','failed']},eventIds:refs(ids),eventIndexes:array({type:'integer',minimum:0})}))});if(version===2){schema.properties.continuation={type:'string',enum:['next_round','pause']};schema.required.push('continuation');}return schema;}
const reviewSchema=object({decision:{type:'string',enum:['ready','revise']},feedback:string,issues:array(object({targetId:string,owner:{type:'string',enum:['director','actor']},sourceIds:array(string),revisionGoal:string}))});
function validatePlan(plan,requestTexts){
 if(!plan.length||new Set(plan.map(n=>n.id)).size!==plan.length||plan.some(n=>!n.id.trim()||!n.goal.trim()||!n.completionCriteria.trim()))fail('roleplay_plot_invalid','剧情节点为空、重复或缺少完成判据');
 const ids=new Set(plan.map(n=>n.id));
 for(const n of plan){if(n.origin==='user'&&(!n.sourceQuote.trim()||!requestTexts.some(t=>t.includes(n.sourceQuote))))fail('roleplay_plot_invalid','用户剧情节点 '+n.id+' 缺少逐字用户引文',{invalidNode:{id:n.id,sourceQuote:n.sourceQuote},source:'request'});if(n.mandatory&&n.origin!=='user')fail('roleplay_plot_invalid','导演补充节点不能冒充用户硬性要求');if(n.dependencies.some(id=>!ids.has(id)||id===n.id))fail('roleplay_plot_invalid','剧情依赖无效');}
 const visiting=new Set(),done=new Set();function visit(id){if(visiting.has(id))fail('roleplay_plot_invalid','剧情节点依赖成环');if(done.has(id))return;visiting.add(id);for(const d of plan.find(n=>n.id===id).dependencies)visit(d);visiting.delete(id);done.add(id);}for(const id of ids)visit(id);
}
function personalSourceIds(s,ref){const p=s.participants.find(p=>p.characterRef===ref);return [...(p?.selfFacts||[]),...(p?.subjectiveBaseline||[])].map(f=>f.id).concat((s.perceptions||[]).filter(p=>p.recipient===ref).map(p=>p.id));}
function bindParticipant(s,p){
 const actor=s.context.actors.find(a=>a.characterRef===p.characterRef);
 if(!actor)fail('roleplay_self_view_invalid','角色不在当前资料中');
 const sources=[actor.card,actor.subjectiveMemory,...s.context.sharedSources.filter(x=>x.resourceRef!=='style:memory')].filter(Boolean);
 function bind(f){
  const source=sources.find(x=>x.resourceRef===f.sourceRef);let supported=source?.content?.includes(f.quote),encoding='raw';
  if(!supported&&source?.content){try{const value=JSON.parse(source.content);const contains=x=>typeof x==='string'?x.includes(f.quote):x&&typeof x==='object'?Object.values(x).some(contains):false;supported=contains(value);if(supported)encoding='decoded_json_field';}catch{}}
  if(!f.text.trim()||!f.quote.trim()||!supported)fail('roleplay_self_view_invalid','个人视图缺少合法来源引文：'+p.characterRef+' / '+f.sourceRef+' / '+JSON.stringify(f.quote));return {...f,id:uid(),quoteEncoding:encoding};
 }
 return {...p,name:JSON.parse(actor.card.content).name||p.characterRef,selfFacts:p.selfFacts.map(bind),subjectiveBaseline:p.subjectiveBaseline.map(bind),memory:actor.subjectiveMemory?.content?JSON.parse(actor.subjectiveMemory.content):null};
}
function bindResponse(value,s,ref,packet){
 const handles=s.participants.map((_,i)=>'人物'+(i+1));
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
 return {...value,proposalId:uid(),steps};
}
function validateDirections(s,active,directions){
 if(!active.length||new Set(active).size!==active.length||directions.length!==active.length||new Set(directions.map(d=>d.characterRef)).size!==active.length)fail('roleplay_active_invalid','本轮行动者和个人指导必须一一对应');
 for(const d of directions){const known=new Set(personalSourceIds(s,d.characterRef));if(!active.includes(d.characterRef)||!d.objective.trim()||!d.stopCondition.trim()||d.sourceIds.some(id=>!known.has(id))||d.nodeIds.some(id=>!s.plotPlan.some(n=>n.id===id)))fail('roleplay_direction_invalid','个人指导引用了本人未获知的信息或未知剧情节点',{characterRef:d.characterRef,invalidSourceIds:d.sourceIds.filter(id=>!known.has(id)),invalidNodeIds:d.nodeIds.filter(id=>!s.plotPlan.some(n=>n.id===id))});}
}
// Objective events and individually addressed perceptions are published together.
function materialize(s,round,outcomes,externalEvents=[]){
 const steps=Object.entries(round.proposals||{}).flatMap(([ref,p])=>p.steps.map(step=>({ref,proposal:p,step})));
 if(outcomes.length!==steps.length||new Set(outcomes.map(o=>o.stepId)).size!==steps.length||steps.some(x=>!outcomes.some(o=>o.stepId===x.step.id)))fail('roleplay_action_ownership','裁定必须逐一对应本轮全部真实步骤');
 const drafts=outcomes.map(o=>{const x=steps.find(x=>x.step.id===o.stepId);return {...o,origin:x.step.kind==='speak'?'speech':x.step.kind==='act'?'action':'wait',sourceProposalId:x.proposal.proposalId,sourceStepId:x.step.id,actorRef:x.ref,step:x.step,sourceEventIds:[]};}).concat(externalEvents.map(e=>({...e,origin:'environment',occurred:true})));
 const characters=new Set(s.participants.map(p=>p.characterRef)),known=new Set(s.events.map(e=>e.id)),events=[],perceptions=[];
 for(const draft of drafts){
  if(!draft.basis.trim()||!(draft.origin==='speech'&&draft.occurred)&&!draft.description.trim()||(draft.sourceEventIds||[]).some(id=>!known.has(id)))fail('roleplay_invalid_delivery','事件描述或依据无效');
  if(new Set(draft.perceptions.map(p=>JSON.stringify([p.recipient,p.channel,p.description,p.speechExcerpt]))).size!==draft.perceptions.length)fail('roleplay_invalid_delivery','同一事件的个人见闻重复');
  const handle=draft.actorRef?'人物'+(s.participants.findIndex(p=>p.characterRef===draft.actorRef)+1):null;
  const description=draft.origin==='speech'&&draft.occurred?handle+'说：“'+draft.step.text+'”':draft.description;
  const event={id:uid(),round:round.number,origin:draft.origin,description,kind:draft.origin==='speech'&&draft.occurred?'statement':'observation',basis:draft.basis,sourceEventIds:draft.sourceEventIds||[],occurred:draft.occurred,recipients:[...new Set(draft.perceptions.map(p=>p.recipient))],...(draft.actorRef?{actorRef:draft.actorRef,sourceProposalId:draft.sourceProposalId,sourceStepId:draft.sourceStepId}:{} )};
  for(const p of draft.perceptions){
   if(!characters.has(p.recipient))fail('roleplay_invalid_delivery','个人见闻接收者无效');
   let text=p.description,kind='observation';
   if(p.speechExcerpt){if(draft.origin!=='speech'||!draft.occurred||p.channel!=='hearing'||!draft.step.text.includes(p.speechExcerpt))fail('roleplay_action_ownership','听闻必须是本人实际台词的原文片段');text=handle+'说：“'+p.speechExcerpt+'”';kind='statement';}
   if(draft.origin==='speech'&&draft.occurred&&p.channel==='hearing'&&!p.speechExcerpt)fail('roleplay_action_ownership','实际听到台词时必须引用原文片段');
   if(!text.trim())fail('roleplay_invalid_delivery','个人见闻内容无效');
   perceptions.push({id:uid(),eventId:event.id,round:round.number,recipient:p.recipient,channel:p.channel,kind,description:text,subjectHandle:handle,sourceProposalId:draft.sourceProposalId||null,sourceStepId:draft.sourceStepId||null});
  }
  events.push(event);
 }
 return {events,perceptions};
}
function reviewTargets(s,round){
 return [...s.plotPlan.map(n=>n.id),...s.events.map(e=>e.id),...(s.perceptions||[]).map(e=>e.id),...s.participants.flatMap(p=>[...p.selfFacts,...p.subjectiveBaseline].map(f=>f.id)),...(round.directions||[]).map(d=>d.id),...Object.values(round.proposals).flatMap(p=>[p.proposalId,...p.steps.map(step=>step.id)])];
}
function reviewSchemaFor(s,round){const schema=structuredClone(reviewSchema);const ids=reviewTargets(s,round);schema.properties.issues.items.properties.targetId=choice(ids);schema.properties.issues.items.properties.sourceIds=refs(ids);return schema;}
function publish(s,batch){s.events.push(...batch.events);s.perceptions=(s.perceptions||[]).concat(batch.perceptions);}
function appendEvents(s,drafts,number){const batch=materialize(s,{number,proposals:{}},[],drafts);publish(s,batch);return batch;}
function plotProgress(s,result,batch){
 if(result.plotProgress.length!==s.plotPlan.length||new Set(result.plotProgress.map(n=>n.nodeId)).size!==s.plotPlan.length)fail('roleplay_plot_invalid','剧情进度必须覆盖全部节点');
 const known=new Set(s.events.map(e=>e.id));
 const progress=result.plotProgress.map(p=>{
  if(!s.plotPlan.some(n=>n.id===p.nodeId)||p.eventIds.some(id=>!known.has(id))||p.eventIndexes.some(i=>!Number.isSafeInteger(i)||!batch.events[i]))fail('roleplay_plot_invalid','剧情进度引用无效');
  const eventIds=[...p.eventIds,...p.eventIndexes.map(i=>batch.events[i].id)];
  if(['completed','failed'].includes(p.status)&&!eventIds.length)fail('roleplay_plot_invalid','剧情完成或失败必须有事件依据');
  return {nodeId:p.nodeId,status:p.status,eventIds};
 });
 for(const n of s.plotPlan){const p=progress.find(p=>p.nodeId===n.id);if(p.status==='completed'&&n.dependencies.some(id=>progress.find(p=>p.nodeId===id)?.status!=='completed'))fail('roleplay_plot_invalid','节点依赖尚未完成');}
 if(result.sceneEnded&&s.plotPlan.some(n=>n.mandatory&&progress.find(p=>p.nodeId===n.id)?.status!=='completed'))fail('roleplay_plot_incomplete','用户硬性剧情节点尚未完成，不能交付正文');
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
module.exports={validateShape,memoryEvidenceIssues,reviewSchemaFor,object,string,bool,array,refs,choice,setupSchema,prepareSchema,actorSchema,authorSchema,resolutionSchema,reviewSchema,validatePlan,bindParticipant,bindResponse,validateDirections,personalSourceIds,materialize,publish,appendEvents,plotProgress};
