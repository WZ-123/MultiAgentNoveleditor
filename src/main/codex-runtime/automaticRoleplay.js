'use strict';
// Each writer owns its complete passage. The next passage receives the prior
// text and enacted state; only the assembled chapter gets a postwrite pass.
const {contractError}=require('./contracts');
const version=3;
const clone=value=>structuredClone(value);
function actorName(actor){try{return JSON.parse(actor.card.content).name||actor.characterRef;}catch{return actor.characterRef;}}
const digest=require('./roleplayCreation').digest;
const object=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
function planSchema(refs){return object({interactions:{type:'array',items:object({id:{type:'string'},participantRefs:{type:'array',minItems:2,items:{type:'string',enum:refs}},requestQuote:{type:'string'},scopeStartQuote:{type:'string'},scopeEndQuote:{type:'string'},constraintQuotes:{type:'array',items:{type:'string'}},interactionReason:{type:'string'},entryState:{type:'string'},exitCondition:{type:'string'}})}});}
const planning='识别本章真正需要小剧场的交互，不写逐段提纲或正文。单人独白、心理、景物、回忆、想象中的人物、低密度接触由标准writer自行写作，不启动角色。只有至少两位实际人物需要交替回应、协商、冲突或改变判断时才列interactions；人数只是最低条件，不是密度评分。相连交互尽量作为一个场景，不按每句对白拆场。requestQuote只放用户要求/所给梗概中连续逐字摘取的原文，不能附加引号、编号说明、括注、省略号或场景依据说明；这些解释放interactionReason；entryState与exitCondition仅说明开始状态和结束条件，不预写人物台词、私密知识或未来事实。scopeStartQuote和scopeEndQuote分别逐字摘取该交互在原梗概中的起点和终点，须各自唯一且按原文先后排列；宿主只把两者之间的连续原始材料交小剧场。包括触发交互所需的初见/援助，结束于交互完成，不能把前后独白、漫游或本章全部材料包进去。requestQuote可摘本场对应的全章要求或范围内原文；起止引文单独限定实际演绎材料。constraintQuotes只摘全章适用的事实/知情/行为限制，不摘完整章节剧情目标或场外独白；不能把场外剧情以限制之名带回小剧场。这不是逐段正文方案。没有合适交互时返回空数组。';
function validatePlan(plan,request,refs){
 const ids=new Set(),allowed=new Set(refs);let previousEnd=0;
 for(const scene of plan.interactions){
  if(!scene.id?.trim()||ids.has(scene.id)||new Set(scene.participantRefs).size<2||scene.participantRefs.some(ref=>!allowed.has(ref))||!scene.requestQuote?.trim()||!request.includes(scene.requestQuote)||![scene.interactionReason,scene.entryState,scene.exitCondition].every(x=>x?.trim()))throw contractError('自动小剧场缺少真实交互、人物或梗概依据','automatic_plan_invalid');
  const start=request.indexOf(scene.scopeStartQuote),last=request.indexOf(scene.scopeEndQuote),end=last+(scene.scopeEndQuote?.length||0);
  if(!scene.scopeStartQuote?.trim()||!scene.scopeEndQuote?.trim()||start<previousEnd||last<start||request.indexOf(scene.scopeStartQuote,start+1)!==-1||request.indexOf(scene.scopeEndQuote,last+1)!==-1||!Array.isArray(scene.constraintQuotes)||scene.constraintQuotes.some(q=>!q?.trim()||!request.includes(q)))throw contractError('小剧场范围必须引用连续、唯一、有序的原始交互材料','automatic_plan_invalid');
  previousEnd=end;ids.add(scene.id);
 }
}
async function prepare({service,run,s,controller,live,checkpoint,executeTheatre}){
 if(s.automaticProtocolVersion==null&&!s.automaticPlan)s.automaticProtocolVersion=version;
 if(s.automaticProtocolVersion!==version)throw contractError('自动写作片段协议已变化，请开始新章节尝试，历史结果保留','automatic_protocol_unavailable');
 if(s.automaticPrepared)return;
 const rp=require('./roleplaySession');
 const refs=s.context.actors.filter(a=>a.card&&a.card.exists!==false).map(a=>a.characterRef);
 if(!s.automaticPlan&&refs.length<2){s.automaticPlan={interactions:[]};s.theatres=[];s.passageParts=[];await checkpoint();}
 if(!s.automaticPlan){
  s.phase='interaction_planning';await checkpoint();
  const response=await service.runOneShot({maxTurns:3,identityDialogue:async response=>{live();const value=JSON.parse(response.text);try{validatePlan(value,s.requestText,refs);return null;}catch(error){if(error.code!=='automatic_plan_invalid')throw error;s.planningAttempts=[...(s.planningAttempts||[]),{value,error:error.message}];await checkpoint();return JSON.stringify({error:error.message,instruction:'返回完整同一计划，只修正人物范围和引用。requestQuote必须是request中的连续逐字原文，不加引号或任何说明；引用位置和解释写进interactionReason。不得改写request以适配计划。'});}},text:planning+'\n'+JSON.stringify({request:s.requestText,cast:s.context.actors.map(a=>({characterRef:a.characterRef,name:actorName(a)})),referenceContext:require('./roleplayCreation').visibleInput(s,[]).referenceContext}),outputSchema:planSchema(refs),readOnly:true,isolatedIdentity:true,purpose:'automatic_interaction_plan',parentRunId:run.runId,route:run.route,abortSignal:controller.signal});live();
  const plan=JSON.parse(response.text);validatePlan(plan,s.requestText,refs);s.automaticPlan=plan;s.theatres=[];s.passageParts=[];await checkpoint();
 }
 s.passageParts||=[];
 const priorText=()=>s.passageParts.map(p=>p.content).filter(Boolean).join('\n\n');
 const standardPart=async(index,next)=>{
  if(s.passageParts.some(p=>p.kind==='standard'&&p.index===index))return;
  s.phase='standard_passage';await checkpoint();
  const view=require('./roleplayCreation').visibleInput(s,s.participants.map(p=>({characterRef:p.characterRef,name:p.name})));
  const previous=s.theatres.filter(t=>t.status==='fragment_ready').at(-1)?.session;
  const previousView=previous?require('./roleplayCreation').visibleInput(previous,previous.participants.map(p=>({characterRef:p.characterRef,name:p.name}))):null;
  const scope={operation:'append_only',afterPassageId:s.passageParts.at(-1)?.id||'chapter_start',beforeSceneId:next?.id||'chapter_end',previousTextHash:digest(priorText())};
  const scopeSchema=object(Object.fromEntries(Object.entries(scope).map(([key,value])=>[key,{type:'string',enum:[value]}])));
  const response=await service.runOneShot({identityInstructions:'你是当前片段的续写writer，操作是append_only。chapterReference中的整章要求仅作背景；本次只能追加当前边界之间尚未写出的内容，绝不能返回合并前文后的完整章。前文已结束本章时appendText为空。返回绑定本次边界的scope及appendText。',text:JSON.stringify({activeScope:scope,chapterReference:s.requestText,writingContract:s.craftContract,referenceContext:view.referenceContext,personalBaselines:view.personalBaselines,previousText:priorText(),previousTheatre:previousView?{scene:previousView.scene,recorder:previousView.recorder,personalBaselines:previousView.personalBaselines}:null,nextTheatre:next||null,instruction:next?'使用标准小说写法，只写从前段结尾到下一个小剧场开场前的完整低交互片段。可以写单人独白、心理、环境和必要概述；不预写该小剧场的交替对白，不重写已完成前文。若中间无需过渡，可以为空。':'使用标准小说写法，只写已完成前文之后直到本章结束的部分。没有前文时写本章完整的单人/低交互叙述。保持注意、情绪和人物状态承接，不重写已有小剧场，不补金句或强行总结；若场景结束就是本章结束可以为空。'}),outputSchema:object({scope:scopeSchema,appendText:{type:'string'}}),readOnly:true,isolatedIdentity:true,purpose:'automatic_standard_part',parentRunId:run.runId,route:run.route,abortSignal:controller.signal});live();
  const value=JSON.parse(response.text);if(typeof value.appendText!=='string'||(!value.scope||Object.keys(value.scope).length!==Object.keys(scope).length||Object.entries(scope).some(([key,val])=>value.scope[key]!==val)))throw contractError('标准片段缺少同版边界或追加正文','automatic_passage_invalid');
  s.passageParts.push({id:s.id+':standard:'+index,kind:'standard',index,scope,content:value.appendText});await checkpoint();
 };
 for(const scene of s.automaticPlan.interactions){
  const index=s.automaticPlan.interactions.indexOf(scene);await standardPart(index,scene);
  live();let item=s.theatres.find(t=>t.id===scene.id);
  if(item?.status==='fragment_ready'){
   if(!s.passageParts.some(p=>p.kind==='theatre'&&p.sceneId===scene.id)){s.passageParts.push({id:s.id+':theatre:'+scene.id,kind:'theatre',index,sceneId:scene.id,content:item.session.fragment.content});await checkpoint();}
   continue;
  }
  s.phase='theatre';await checkpoint();
  const sourceStart=s.requestText.indexOf(scene.scopeStartQuote),sourceEnd=s.requestText.indexOf(scene.scopeEndQuote)+scene.scopeEndQuote.length;
  const sceneScope={version,chapterRequestHash:digest(s.requestText),start:sourceStart,end:sourceEnd,sourceText:s.requestText.slice(sourceStart,sourceEnd),constraintQuotes:scene.constraintQuotes};
  const childRun={...run,runId:s.id+':theatre:'+scene.id,roleplay:null,fragmentOnly:true,parentChapterId:s.id,executionMode:'roleplay',creationArchitecture:'writer',items:[],preparationStage:null,requestText:`只演绎本章这个实际交互，然后由角色writer整合本场完整片段，不重写场外部分、不单独润色、不整理记忆。\n开场：${scene.entryState}\n结束条件：${scene.exitCondition}\n本场原始材料（仅此范围建立剧情节点，不演绎前后标准独白）：${sceneScope.sourceText}\n全章适用限制（不作为额外剧情节点）：${scene.constraintQuotes.join('\n')}`,taskConstraints:{...run.taskConstraints,participantCharacterRefs:scene.participantRefs,memoryUpdateRequired:false,atomicMemoryWithChapter:false}};
  childRun.taskRequestText=childRun.requestText;childRun.explicitTaskConstraints={memoryUpdateRequired:false,atomicMemoryWithChapter:false};
  const childHost={...service,activeRuns:new Map([[childRun.runId,childRun]]),runOneShot:service.runOneShot.bind(service),_emitEvent:()=>{},_checkpointRun:async()=>{live();await checkpoint();}};
  const child=item?.session||await rp.createSession(childRun);child.fragmentOnly=true;child.parentChapterId=s.id;child.sceneScope=sceneScope;child.previousNarrativeText=priorText();
  if(!item){item={id:scene.id,status:'running',session:child};s.theatres.push(item);await checkpoint();}
  await (executeTheatre||rp.execute)(childHost,childRun,child,controller);live();item.status=child.status;await checkpoint();
  if(child.status!=='fragment_ready')throw contractError(child.error||'小剧场未完成，保留检查点','automatic_theatre_incomplete');
  s.passageParts.push({id:s.id+':theatre:'+scene.id,kind:'theatre',index,sceneId:scene.id,content:child.fragment.content});await checkpoint();
 }
 await standardPart(s.automaticPlan.interactions.length,null);
 const participants=new Map(),events=[],perceptions=[],rounds=[];let offset=0;
 for(const item of s.theatres){
  const child=item.session;for(const person of child.participants)if(!participants.has(person.characterRef))participants.set(person.characterRef,clone(person));
  const ids=new Set([...child.events.map(e=>e.id),...child.perceptions.map(p=>p.id),...child.rounds.flatMap(r=>Object.values(r.proposals||{}).flatMap(p=>[p.proposalId,...p.steps.map(step=>step.id)]))].filter(Boolean));
  const mapping=new Map([...ids].map(id=>[id,item.id+':'+id]));
  const idKeys=new Set(['id','eventId','proposalId','sourceStepId','sourceProposalId','sourceEventIds','sourcePerceptionIds','sourceProposalIds','eventIds','stepId','sourceIds']);
  const remap=(value,key='')=>Array.isArray(value)?value.map(v=>remap(v,key)):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).map(([k,v])=>[k,remap(v,k)])):idKeys.has(key)&&typeof value==='string'&&mapping.has(value)?mapping.get(value):value;
  events.push(...child.events.map(e=>({...remap(e),round:e.round+offset})));
  perceptions.push(...child.perceptions.map(p=>({...remap(p),round:p.round+offset})));
  rounds.push(...child.rounds.map(r=>({...remap(r),number:r.number+offset})));offset+=child.round;
  item.idMapping=Object.fromEntries(mapping);
 }
 s.participants=[...participants.values()];s.events=events;s.perceptions=perceptions;s.rounds=rounds;s.round=offset;s.ended=true;s.plotPlan=[];s.plotProgress=[];
 s.chapterResourceRef=s.taskConstraints.targetResourceRefs?.find(ref=>ref.startsWith('chapter:'))||s.context.editorResourceRef;
 if(!s.chapterResourceRef)throw contractError('自动写作缺少目标章节','roleplay_target_invalid');
 s.automaticDraft=priorText();s.automaticPrepared=true;s.scene='标准片段与角色片段已完成，完整章节统一后处理';await checkpoint();
}
module.exports={version,planSchema,validatePlan,planning,prepare};
