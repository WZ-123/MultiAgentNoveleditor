'use strict';
const {MAX_PATCH_RESOURCES}=require('./limits');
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
const permanentFailure=s=>['task_scope_violation','task_write_not_requested','task_constraints_invalid','roleplay_isolation_unavailable','roleplay_creation_protocol_unavailable','automatic_protocol_unavailable','roleplay_participants_invalid','participant_count_mismatch','invalid_participant_scope'].includes(s.errorCode);
function summary(s){return {id:s.id,revision:s.revision,status:s.status,phase:s.phase,round:s.round,participants:s.participants?.map(p=>p.characterRef)||[],eventCount:s.events.length,participantNames:Object.fromEntries((s.participants||[]).map(p=>[p.characterRef,p.name||p.characterRef])),error:s.error||null,errorCode:s.errorCode||null,historyNotice:s.historyNotice||null,chapterResourceRef:s.chapterResourceRef,plotProgress:s.plotProgress||[],plotPlan:s.plotPlan||[],profileName:s.roleplayProfile?.name||null,canContinue:['paused','interrupted','failed'].includes(s.status)&&!permanentFailure(s)};}
function sceneHandle(s,ref){const index=s.participants.findIndex(p=>p.characterRef===ref);if(index<0)fail('roleplay_identity_denied','角色不属于本场演绎');return '人物'+(index+1);}
function castOf(s){return s.participants.map(p=>({characterRef:p.characterRef,name:p.name,handle:sceneHandle(s,p.characterRef)}));}
function memoryView(memory){
 if(typeof memory==='string'){try{memory=JSON.parse(memory);}catch{return [];}}
 if(!memory||typeof memory!=='object')return [];
 const replaced=new Set(categories.flatMap(k=>(memory[k]||[]).flatMap(e=>e.supersedes||[])));
 return categories.flatMap(category=>(memory[category]||[]).filter(e=>typeof e?.summary==='string'&&!replaced.has(e.id)).map(e=>({summary:e.summary,basis:e.basis||'legacy_unknown',category:category==='privateMisbeliefs'?'belief':category})));
}
function actorInput(s,ref,roundNumber=s.round+1){
 const p=s.participants.find(p=>p.characterRef===ref);
 if(!p)fail('roleplay_identity_denied','角色不属于本场演绎');
 const perceptions=(s.perceptions||[]).filter(e=>e.recipient===ref).map(({id,round,channel,kind,description,subjectHandle})=>({id,round,channel,kind,description,subjectHandle}));
 const current=s.rounds.find(r=>r.number===roundNumber);
 const direction=current?.directions?.find(d=>d.characterRef===ref);
 return {self:{handle:sceneHandle(s,ref),facts:(p.selfFacts||[]).map(f=>({id:f.id,text:f.text}))},
  ...(s.craftContract?.version>=3?{voice:require('../import/styleVoice').actorView(s.context,p)}:{}),
  subjectiveBaseline:(p.subjectiveBaseline||[]).map(f=>({id:f.id,text:f.text,sourceStatus:'historical_subjective'})),
  currentSituation:{round:roundNumber,newPerceptionIds:perceptions.filter(e=>e.round===roundNumber||e.round===roundNumber-1).map(e=>e.id)},
  performanceDirection:direction?{objective:direction.objective,motivation:direction.motivation,stopCondition:direction.stopCondition,sourceIds:direction.sourceIds}:null,
  perceptions,ownResponsesAndResults:s.rounds.filter(r=>r.number<roundNumber).flatMap(r=>r.proposals?.[ref]?[{round:r.number,...r.proposals[ref],results:(s.perceptions||[]).filter(e=>e.recipient===ref&&e.sourceProposalId===r.proposals[ref].proposalId).map(({id,description,sourceStepId})=>({id,description,sourceStepId}))}]:[])};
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
 s.invalidations=[...(s.invalidations||[]),{fromRound:0,callKeys:Object.keys(s.outputs),candidateRevision:s.candidateRevision||null}];
 for(const call of s.calls)call.invalidated=true;
 s.composition=null;s.writerDialogue=null;s.pendingReadHistory=[];s.creationBinding=null;s.outputs={};s.events=[];s.perceptions=[];s.plotPlan=[];s.plotProgress=[];s.previousCandidate=null;s.validationFeedback={};s.rounds=[];s.round=0;s.ended=false;s.needsReplay=false;s.participants=[];s.candidate=null;s.phase='setup';
 if(s.chapterMode==='auto_roleplay'){s.automaticHistory=[...(s.automaticHistory||[]),{plan:s.automaticPlan,theatres:s.theatres,passageParts:s.passageParts,draft:s.automaticDraft,postwrite:s.postwrite}];s.automaticPlan=null;s.theatres=[];s.passageParts=[];s.automaticDraft=null;s.automaticPrepared=false;s.postwrite=undefined;}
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
 s.instructionSnapshot=Object.fromEntries(Object.entries(prompts).map(([identity,text])=>[identity,text+(identity==='actor'?roleplayProfileInstructions(s.roleplayProfile):'')]));
 s.craftContract=s.creationProtocolVersion===1?clone(require('./fictionCraft').contract):null;
 s.authorInputVersion=s.creationProtocolVersion===1?3:2;
 s.resolutionInputVersion=s.creationProtocolVersion===1?2:1;
 s.memoryInputVersion=s.creationProtocolVersion===1?2:1;
 s.instructionVersion=crypto.createHash('sha256').update(JSON.stringify(s.instructionSnapshot)).digest('hex');
}
function rewindFromRound(s,fromRound){
 if(!Number.isSafeInteger(fromRound)||fromRound<1||fromRound>s.round+1)fail('roleplay_revision_round_invalid','修订轮次必须属于当前演绎或下一未完成轮次');
 if(s.chapterMode==='auto_roleplay'){resetForReplay(s);return;}
 const prior=s.rounds.find(r=>r.number===fromRound-1);
 const scene=fromRound===1?s.outputs.setup?.scene:prior?.sceneAfter;
 if(typeof scene!=='string')fail('roleplay_revision_round_invalid','该检查点没有可核验的场景状态，请从第1轮重演');
 const invalidKey=key=>creation.invalidatedKey(key)||key.startsWith('memory:')||key.startsWith('memory-guidance:')||/^(direct|actor|resolve|resolution-review):/u.test(key)&&Number(key.split(':')[1])>=fromRound;
 const keys=Object.keys(s.outputs).filter(invalidKey);
 s.invalidations=[...(s.invalidations||[]),{fromRound,callKeys:keys,candidateRevision:s.candidateRevision||null}];
 for(const key of keys)delete s.outputs[key];
 for(const call of s.calls)if(invalidKey(call.key))call.invalidated=true;
 s.composition=null;s.writerDialogue=null;s.pendingReadHistory=[];s.creationBinding=null;s.previousCandidate=null;s.validationFeedback={};s.perceptions=(s.perceptions||[]).filter(e=>e.round<fromRound);s.plotProgress=prior?.plotProgressAfter||s.plotPlan.map(n=>({nodeId:n.id,status:'pending',eventIds:[]}));s.events=s.events.filter(e=>e.round<fromRound);s.rounds=s.rounds.filter(r=>r.number<fromRound);s.round=fromRound-1;s.scene=scene;s.ended=false;s.needsReplay=false;s.candidate=null;s.phase='directing';
}
async function currentSources(s,entry){
 for(const source of s.sources){
  const actual=await readResource(entry,source.resourceRef).catch(error=>{if(error.code==='ENOENT'||error.details?.reason==='resource_not_found')return null;throw error;});
  if((actual?.sourceHash||null)!==(source.hash||null))return false;
 }
 return true;
}
async function checkpoint(service,run,s,live=()=>{}){
 live();s.revision++;await store.save(s);live();run.roleplay=summary(s);
 service._emitEvent({type:'roleplay_progress',runId:run.runId,conversationId:run.conversationId});
 await service._checkpointRun(run.runId);live();
}
async function invoke(service,run,s,key,profile,input,schema,controller,live){
 live();s.lastCallKey=key;if(s.outputs[key])return clone(s.outputs[key]);
 const response=await service.runOneShot({text:JSON.stringify(input),identityInstructions:profile==='local_repair_review'?require('./roleplayLocalRepair').routingInstructions:s.instructionSnapshot[profile==='director'?'director_'+input.stage:profile],outputSchema:schema,readOnly:true,isolatedIdentity:true,abortSignal:controller.signal,purpose:'roleplay_'+profile,parentRunId:run.runId,route:run.route,
  ...(s.creationProtocolVersion===1&&profile==='setup'||s.memoryInputVersion===2&&profile==='memory'||s.resolutionInputVersion===2&&profile==='director'&&['resolve','prepare'].includes(input.stage)?{maxTurns:3,identityDialogue:async response=>{live();const value=JSON.parse(response.text);validateShape(value,schema);if(profile==='director'){try{if(input.stage==='prepare'){protocol.validateDirections(s,value.activeCharacterRefs,value.directions);protocol.materialize(s,{number:s.round+1,proposals:{}},[],value.events);return null;}const round=s.rounds.at(-1);const batch=protocol.materialize(s,round,value.outcomes,value.events);protocol.plotProgress(s,value,batch);return null;}catch(error){if(!['roleplay_invalid_delivery','roleplay_action_ownership','roleplay_plot_invalid','roleplay_plot_incomplete','roleplay_direction_invalid'].includes(error.code))throw error;s.validationAttempts=[...(s.validationAttempts||[]),{key,profile,error:error.message,value}];await checkpoint(service,run,s,live);return JSON.stringify({validationError:error.message,...(error.details||{}),instruction:input.stage==='prepare'?'只修正本轮导演指导和引用。对照actorViews各人的self、subjectiveBaseline及perceptions选择该人实际可见ID，不能把全局事件ID或另一人的见闻当作个人依据。不得删除必要指导来逃避核验，不向人物补未知信息；返回完整同一prepare对象。':'只修正裁定和投递格式，对照actualProposals保留人物真实步骤及逐字speechExcerpt，description不可凭空补未知信息；未听见不投递。节点必须有实际事件依据，不得靠改写人物提案完成。返回完整同一裁定对象。'});}}if(profile==='memory'){const issues=protocol.memoryEvidenceIssues(value,input);if(!issues.length)return null;s.validationAttempts=[...(s.validationAttempts||[]),{key,profile,issues,value}];await checkpoint(service,run,s,live);return JSON.stringify({validationErrors:issues,instruction:'仅修正本人记忆的依据或认识分类；不能用删光有长期影响的经历来逃避核对。合法无增量时entries为空。返回完整同一对象。'});}try{protocol.validatePlan(value.plotPlan,[s.requestText,...(s.userDirections||[])]);const participants=value.participants.map(p=>protocol.bindParticipant(s,p));protocol.materialize({...s,participants},{number:0,proposals:{}},[],value.opening);return null;}catch(error){if(!['roleplay_self_view_invalid','roleplay_plot_invalid','roleplay_invalid_delivery','roleplay_action_ownership'].includes(error.code))throw error;s.validationAttempts=[...(s.validationAttempts||[]),{key,profile,error:error.message,value}];await checkpoint(service,run,s,live);return JSON.stringify({validationError:error.message,...(error.details||{}),instruction:'针对invalidNode修正sourceQuote：从当前request连续逐字复制对应原文，不能用同义词替换任何字词；保留已合法节点及人物事实。个人quote仍逐字复制context实际来源字段，不概括，不替人物补未知知识。返回完整同一建场对象。'});}}}:{}),
  onStarted:async execution=>{live();s.calls.push({key,...execution});await checkpoint(service,run,s,live);}});
 live();const value=JSON.parse(response.text);validateShape(value,schema);s.outputs[key]=value;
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
 if(Math.max(run.taskConstraints.participantCharacterRefs?.length||0,run.taskConstraints.memoryParticipantCount||0)+1>MAX_PATCH_RESOURCES)fail('roleplay_participants_invalid','正文与所有参与者记忆必须同批提交，合计不能超过64项资源；请先减少参与者。');
 const context=await require('./writingContext').buildWritingContext(run.entry,run,{includeDefaults:true});
 const cards=context.actors.filter(a=>a.card&&a.card.exists!==false);
 if(!cards.length&&run.executionMode!=='auto_roleplay')fail('roleplay_no_characters','请先创建角色卡再进行角色扮演');
 const s={schemaVersion:1,protocolVersion:5,creationProtocolVersion:creationVersion,automaticRevisionCount:0,chapterMode:run.executionMode==='auto_roleplay'?'auto_roleplay':'roleplay',...(run.executionMode==='auto_roleplay'?{automaticProtocolVersion:require('./automaticRoleplay').version}:{}),creationArchitecture:run.creationArchitecture||'composition_writer',id:crypto.randomUUID(),novelId:run.entry.id,conversationId:run.conversationId,ownerRunId:run.runId,originRunId:run.runId,userMessageId:run.userMessageId,generation:1,revision:0,status:'running',phase:'setup',round:0,participants:[],events:[],perceptions:[],plotPlan:[],plotProgress:[],rounds:[],outputs:{},calls:[],requestText:run.taskRequestText||run.requestText,taskConstraints:clone(run.taskConstraints),context,sources:[...context.sharedSources,...context.actors.flatMap(a=>[a.card,a.subjectiveMemory].filter(Boolean))].map(({resourceRef,hash})=>({resourceRef,hash:hash||null})),feedback:[],candidate:null};
 s.roleplayProfile=clone(resolveRoleplayProfile(run.route?.connection,run.route?.model));
 freezeSessionInstructions(s);
 s.routeIdentity={connectionId:run.route?.connection?.id||null,modelId:run.route?.model?.id||null,baseUrl:run.route?.connection?.baseUrl||null,effort:run.route?.reasoningEffort||null};
 if(run.continuedFromRunId&&isRoleplay(await runs.get(run.continuedFromRunId)))s.historyNotice='本次基于当前正式资源新建演绎；历史部分未计入本次多 agent 演绎证据。';
 return s;
}
async function allowedSession(run,id){
 const s=await store.get(id);
 if(!s||s.novelId!==run.entry?.id||s.conversationId!==run.conversationId||s.ownerRunId!==run.runId)fail('roleplay_scope_denied','演绎不属于当前小说、分支和任务');
 return s;
}
async function inherit(service,run,{useCurrentProfile=false}={}){
 if(useCurrentProfile)return null;
 if(run.roleplay?.id)return allowedSession(run,run.roleplay.id);
 const sourceId=run.continuedFromRunId||service.runRecords.get(run.runId)?.retryRequest?.retryFromRunId;
 // Rejected candidates are eligible only from the immediately preceding visible branch.
 const history=run.conversationId?await require('../store/chatHistory').getThread(run.conversationId):null;
 const branch=history?require('../store/chatHistory').getBranch(history):[];
 const visible=branch.filter(m=>m.runtimeTaskRunId&&m.runtimeTaskRunId!==run.runId);
 const source=sourceId?await runs.get(sourceId):await runs.get(visible.at(-1)?.runtimeTaskRunId||'');
 if(!source?.roleplay?.id||(!sourceId&&!source.userRejection))return null;
 const authorizedRetry=sourceId&&service.runRecords.get(run.runId)?.retryRequest?.retryFromRunId===source.runId&&run.userMessageId===source.userMessageId&&branch.some(m=>m.id===source.userMessageId&&m.role==='user');
 if((!branch.some(m=>m.runtimeTaskRunId===source.runId)&&!authorizedRetry)||source.novelId!==run.entry.id)return null;
 const prior=await store.get(source.roleplay.id);if(!prior||prior.protocolVersion!==5||prior.creationProtocolVersion!=null&&![0,1].includes(prior.creationProtocolVersion))return null;
 if((prior.chapterMode||'roleplay')!==(run.executionMode==='auto_roleplay'?'auto_roleplay':'roleplay'))return null;
 if(prior.chapterMode==='auto_roleplay'&&prior.automaticProtocolVersion!==require('./automaticRoleplay').version)return null;
 const routeIdentity={connectionId:run.route?.connection?.id||null,modelId:run.route?.model?.id||null,baseUrl:run.route?.connection?.baseUrl||null,effort:run.route?.reasoningEffort||null};
 if(JSON.stringify(prior.routeIdentity)!==JSON.stringify(routeIdentity))return null;
 // A new attempt gets a distinct session; old result publishers have no authority here.
 const s=clone(prior);s.id=crypto.randomUUID();s.ownerRunId=run.runId;s.userMessageId=run.userMessageId;s.generation++;s.revision=0;s.automaticRevisionCount=0;s.pendingReadHistory=s.writerDialogue?.pages||[];s.writerDialogue=null;s.creationBinding=null;s.status='running';s.error=null;s.errorCode=null;
 if(!await currentSources(s,run.entry))return null;
 if(s.needsReplay){s.feedback.push(prior.error||'作者要求回到演绎修订');if(s.replayFromRound)rewindFromRound(s,s.replayFromRound);else resetForReplay(s);}
 if(s.creationProtocolVersion===1){s.composition=null;for(const key of Object.keys(s.outputs))if(creation.invalidatedKey(key))delete s.outputs[key];}
 if(source.userRejection){s.userDirections=[...(s.userDirections||[]),run.requestText];s.feedback.push(run.requestText);s.previousCandidate=s.candidate;if(s.chapterMode==='auto_roleplay')s.automaticDraft=s.previousCandidate?.contents?.[s.chapterResourceRef]||s.automaticDraft;s.candidate=null;s.phase='author';for(const key of Object.keys(s.outputs))if(key.startsWith('author:'))delete s.outputs[key];}
 return s;
}
async function execute(service,run,s,controller){
 activateSceneRequirements(run);
 const live=()=>{if(controller.signal.aborted||run.interruptionRequested||run.userRejection||run.finalizing||service.activeRuns.get(run.runId)!==run)fail('turn_interrupted','演绎已停止');};
 const call=(key,profile,input,schema)=>invoke(service,run,s,key,profile,input,schema,controller,live);
 const setPhase=async phase=>{s.phase=phase;await checkpoint(service,run,s,live);};
 const write=async(snap,key,extra={})=>{if(s.outputs[key])return s.outputs[key];
    if(s.chapterMode==='auto_roleplay'){
     const ordinary=require('./ordinaryWriting'),payload={text:s.requestText,editorContext:{resourceRef:s.chapterResourceRef}};
     const input=ordinary.preparationInput(payload,run,[],[]),context={...snap.input.referenceContext,personalBaselines:snap.input.personalBaselines};
     const schema=input.outputSchema(s.context);
     const response=await service.runOneShot({text:input.text+'\n'+JSON.stringify({context,writingContract:s.craftContract,theatreRecords:snap.input.recorder,previousCandidate:extra.previousProse?{changes:[{resourceRef:s.chapterResourceRef,content:extra.previousProse}]}:null,postwrite:extra.postwrite||null,instruction:'你负责已完成全文的统一后处理。完整旧稿已包含标准writer的低交互片段与角色writer的小剧场片段；保留有效的叙述和人物声音，根据有正文引用的审查意见修订跨段承接、情绪推进及表达问题。不要把小剧场改写为梗概或从头另写一章，不按事件逐条扩写，不以机械合段解决衔接。记录约束事实和知情范围。本次changes只交目标章节完整content，不产生人物记忆。'}),outputSchema:schema,readOnly:true,isolatedIdentity:true,purpose:extra.postwrite?'writing_revision':'automatic_chapter_writer',parentRunId:run.runId,route:run.route,abortSignal:controller.signal,onStarted:async execution=>{live();s.calls.push({key,...execution});await checkpoint(service,run,s,live);}});live();
     const value=JSON.parse(response.text);if(value.changes?.length!==1||value.changes[0].resourceRef!==s.chapterResourceRef||!value.changes[0].content?.trim())fail('roleplay_invalid_author','整章标准writer必须返回唯一目标章节的完整正文');
     const authored={content:value.changes[0].content,needsReplay:false,feedback:'',fromRound:0};s.outputs[key]=authored;await checkpoint(service,run,s,live);return authored;
    }
    const dialogue=s.writerDialogue?.key===key?s.writerDialogue:{key,pages:(s.pendingReadHistory||[]).map(page=>({...page,binding:snap.binding})),requests:[],binding:snap.binding};s.writerDialogue=dialogue;s.pendingReadHistory=[];
    let final;
    const response=await service.runOneShot({text:JSON.stringify({...creation.packet(snap),composition:s.composition,readHistory:dialogue.pages,...(s.fragmentOnly?{passageScope:'仅本场完整角色交互片段，不重写前文或预写场外内容',previousNarrativeText:s.previousNarrativeText||''}:{}),...extra}),identityInstructions:s.instructionSnapshot.author,outputSchema:creation.writerSchemaFor(snap),readOnly:true,isolatedIdentity:true,abortSignal:controller.signal,purpose:'roleplay_author',parentRunId:run.runId,route:run.route,maxTurns:4,
     onStarted:async execution=>{live();s.calls.push({key,...execution});await checkpoint(service,run,s,live);},
     identityDialogue:async response=>{
      live();if(!await currentSources(s,run.entry))fail('roleplay_sources_changed','补读时来源已变化');
      const value=JSON.parse(response.text);validateShape(value,creation.writerSchema);
      if(value.kind!=='read'){if(value.kind==='draft'&&(!value.content.trim()||value.fromRound!==0)||value.kind==='replay'&&(value.content.trim()||!value.feedback.trim()))fail('roleplay_invalid_author','作者输出类型与内容冲突');final=value;return null;}
      if(value.content.trim())fail('roleplay_invalid_author','补读请求不能同时发布正文');
      if(dialogue.requests.length>=3)fail('roleplay_read_budget','作者已用完三轮补读，保留资料检查点等待继续');
      const page=creation.readRecorder(s,snap,value.readRequest);const requestKey=creation.digest(value.readRequest);
      if(dialogue.requests.includes(requestKey))fail('roleplay_read_no_progress','作者重复读取同一页，已暂停');
      dialogue.requests.push(requestKey);dialogue.pages.push(page);await checkpoint(service,run,s,live);return JSON.stringify({readResult:page});
     }});
    live();if(!final){const value=JSON.parse(response.text);validateShape(value,creation.writerSchema);if(value.kind==='read')fail('roleplay_read_budget','作者未完成正文');final=value;}
    const value={content:final.content,needsReplay:final.kind==='replay',feedback:final.feedback,fromRound:final.fromRound};s.outputs[key]=value;await checkpoint(service,run,s,live);
    return value;
 };
 try{
  if(s.chapterMode==='auto_roleplay'&&s.automaticProtocolVersion!==require('./automaticRoleplay').version)fail('automatic_protocol_unavailable','自动片段协议已变化，请开始新尝试；历史结果保留');
  if(s.creationProtocolVersion!=null&&![0,1].includes(s.creationProtocolVersion))fail('roleplay_creation_protocol_unavailable','不能执行未知创作协议');
  if(!await currentSources(s,run.entry))fail('roleplay_sources_changed','演绎依据已变化，请重新开始本场演绎');
  freezeSessionInstructions(s);
  if(s.participants.length){const policy=run.taskConstraints.savePolicy;run.taskConstraints=await require('./writingScope').bindCandidateScope(run.entry,{...run.taskConstraints,savePolicy:null},{participantCharacterRefs:s.participants.map(p=>p.characterRef),resourceRefs:[s.chapterResourceRef]});run.taskConstraints.savePolicy=policy;}
  s.status='running';s.error=null;s.errorCode=null;await checkpoint(service,run,s,live);
  if(s.chapterMode==='auto_roleplay'&&!s.automaticPrepared)await require('./automaticRoleplay').prepare({service,run,s,controller,live,checkpoint:()=>checkpoint(service,run,s,live)});
  if(!s.participants.length&&!s.automaticPrepared){
   const refs=s.context.actors.filter(a=>a.card&&a.card.exists!==false).map(a=>a.characterRef);
   const sources=[...s.context.sharedSources,...s.context.actors.flatMap(a=>[a.card,a.subjectiveMemory].filter(Boolean))].filter(x=>x.resourceRef!=='style:memory').map(x=>x.resourceRef);
   const setup=await call('setup','setup',{request:s.requestText,userDirections:s.userDirections||[],feedback:s.feedback,context:s.context},protocol.setupSchema(refs,sources));
   if(!/^chapter:.+\.md$/u.test(setup.chapterResourceRef))fail('roleplay_target_invalid','导演未选择有效章节');
   const selected=setup.participants.map(p=>p.characterRef);
   if(!selected.length||new Set(selected).size!==selected.length||selected.length+1>MAX_PATCH_RESOURCES)fail('roleplay_participants_invalid','参与者为空、重复或超过同批64项资源上限');
   if(run.taskConstraints.participantCharacterRefs.length&&JSON.stringify([...selected].sort())!==JSON.stringify([...run.taskConstraints.participantCharacterRefs].sort()))fail('roleplay_scope_changed','导演不能改变已绑定参与者');
   const policy=run.taskConstraints.savePolicy;
   run.taskConstraints=await require('./writingScope').bindCandidateScope(run.entry,{...run.taskConstraints,savePolicy:null},{participantCharacterRefs:selected,resourceRefs:[setup.chapterResourceRef]});run.taskConstraints.savePolicy=policy;
   s.taskConstraints=clone(run.taskConstraints);
   protocol.validatePlan(setup.plotPlan,[s.requestText,...(s.userDirections||[])]);
   s.chapterResourceRef=setup.chapterResourceRef;s.scene=setup.scene;s.plotPlan=setup.plotPlan;s.plotProgress=setup.plotPlan.map(n=>({nodeId:n.id,status:'pending',eventIds:[]}));
   s.participants=setup.participants.map(p=>protocol.bindParticipant(s,p));
   appendEvents(s,setup.opening,0);s.phase='directing';await checkpoint(service,run,s,live);
   const chapter=await readResource(run.entry,s.chapterResourceRef).catch(error=>{if(error.code==='ENOENT'||error.details?.reason==='resource_not_found')return null;throw error;});
   if(!s.sources.some(x=>x.resourceRef===s.chapterResourceRef))s.sources.push({resourceRef:s.chapterResourceRef,hash:chapter?.sourceHash||null});
  }
  for(const source of [...s.context.sharedSources,...s.context.actors.flatMap(a=>[a.card,a.subjectiveMemory].filter(Boolean))]){
   if(source.exists===false||!source.hash)continue;
   if(!run.items.some(item=>item.id==='roleplay-source:'+s.id+':'+source.resourceRef))run.items.push({id:'roleplay-source:'+s.id+':'+source.resourceRef,type:'roleplaySourceDelivery',origin:'host',executionRunId:s.calls.find(c=>c.key==='setup')?.runId,status:'completed',result:{structuredContent:source}});
  }
  const refs=s.participants.map(p=>p.characterRef);const limit=s.round+12;
  while(!s.ended&&s.round<limit){
   let r=s.rounds.find(r=>r.number===s.round+1);
   if(!r){r={number:s.round+1,proposals:{}};s.rounds.push(r);}
   await setPhase('directing');
   if(!r.prepared){
    const next=await call('direct:'+r.number,'director',{stage:'prepare',cast:castOf(s),request:s.requestText,context:s.context,scene:s.scene,plotPlan:s.plotPlan,plotProgress:s.plotProgress,events:s.events,rounds:s.rounds,actorViews:refs.map(ref=>({characterRef:ref,...actorInput(s,ref,r.number)})),feedback:s.feedback},protocol.prepareSchema(refs,s.events.map(e=>e.id),refs.flatMap(ref=>protocol.personalSourceIds(s,ref)),s.plotPlan.map(n=>n.id)));
    try{protocol.validateDirections(s,next.activeCharacterRefs,next.directions);appendEvents(s,next.events,r.number);}catch(error){delete s.outputs['direct:'+r.number];throw error;}
    r.active=next.activeCharacterRefs;r.directions=next.directions.map(d=>({...d,id:crypto.randomUUID()}));r.prepared=true;await checkpoint(service,run,s,live);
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
   const localRepair=()=>require('./roleplayLocalRepair').repair({round:r,review:r.resolutionReviews.at(-1),packetFor:ref=>actorInput(s,ref,r.number),call:async(...args)=>{await setPhase(args[1]==='actor'?'acting':'validating');return call(...args);},checkpoint:()=>checkpoint(service,run,s,live),bindResponse:(value,ref,packet)=>protocol.bindResponse(value,s,ref,packet),actorSchema:protocol.actorSchema,verifySources:async()=>{live();if(!await currentSources(s,run.entry))fail('roleplay_sources_changed','局部修正时演绎依据已变化');}});
   if(s.resolutionInputVersion===2&&r.resolutionReviews?.at(-1)?.issues?.some(i=>i.owner==='actor')&&!r.actorRepairs?.some(j=>j.reviewIndex===r.resolutionReviews.length-1&&j.status==='completed')){if(!await localRepair()){s.status='paused';s.error=r.resolutionReviews.at(-1).feedback;s.needsReplay=true;s.replayFromRound=r.number;await checkpoint(service,run,s,live);return;}s.needsReplay=false;s.replayFromRound=null;}
   let result;const attemptLimit=(r.resolveAttempt||0)+3;
   while((r.resolveAttempt||0)<attemptLimit){
    const attempt=r.resolveAttempt||0;
    await setPhase('resolving');
    const resolveKey='resolve:'+r.number+':'+attempt;
    result=await call(resolveKey,'director',{stage:'resolve',cast:castOf(s),request:s.requestText,context:s.context,scene:s.scene,plotPlan:s.plotPlan,plotProgress:s.plotProgress,confirmedEvents:s.events,actualProposals:r.proposals,directions:r.directions,feedback:[...s.feedback,...(r.resolutionReviews||[]).filter(v=>v.decision==='revise').map(v=>v.feedback)]},protocol.resolutionSchema(refs,s.events.map(e=>e.id),Object.values(r.proposals).flatMap(p=>p.steps.map(step=>step.id)),s.plotPlan.map(n=>n.id),s.resolutionInputVersion));
    let batch,progress;
    try{batch=protocol.materialize(s,r,result.outcomes,result.events);progress=protocol.plotProgress(s,result,batch);}catch(error){delete s.outputs[resolveKey];throw error;}
    await setPhase('validating');
    const checked=await call('resolution-review:'+r.number+':'+attempt,'resolution_review',{cast:castOf(s),request:s.requestText,context:s.context,plotPlan:s.plotPlan,plotProgress:s.plotProgress,scene:s.scene,confirmedEvents:s.events,actorViews:refs.map(ref=>({characterRef:ref,...actorInput(s,ref,r.number)})),directions:r.directions,actualProposals:r.proposals,localRepairHistory:r.actorRepairs||[],localRepairPolicy:'局部修正不得改变关键行为、结果、知情和关系。对照修前提案核验；需要这些变化时归actor责任，不能把旧的未通过提案当作已发生事实。',proposedResolution:result},protocol.reviewSchemaFor(s,r));
    if(checked.decision==='ready'&&checked.issues.length||checked.issues.some(issue=>!issue.targetId.trim()||!issue.revisionGoal.trim())){delete s.outputs['resolution-review:'+r.number+':'+attempt];fail('roleplay_review_invalid','核对意见缺少定位或修订目标');}
    r.resolutionReviews=[...(r.resolutionReviews||[]),checked];r.resolveAttempt=attempt+1;await checkpoint(service,run,s,live);
    if(checked.decision==='ready')break;
    const baselineTargets=new Set(s.participants.flatMap(p=>[...p.selfFacts,...p.subjectiveBaseline].map(f=>f.id)));
    const affected=checked.issues.map(issue=>baselineTargets.has(issue.targetId)?0:(s.events.find(e=>e.id===issue.targetId)||s.perceptions.find(e=>e.id===issue.targetId))?.round??r.number);
    if(s.resolutionInputVersion===2&&checked.issues.some(issue=>issue.owner==='actor')&&!affected.some(n=>n<r.number)&&await localRepair()){result=null;continue;}
    if(checked.issues.some(issue=>issue.owner==='actor')||affected.some(n=>n<r.number)){s.status='paused';s.error=checked.feedback;s.needsReplay=true;s.replayFromRound=Math.min(...affected);await checkpoint(service,run,s,live);return;}
    result=null;
   }
   if(!result){s.status='paused';s.error='裁定与角色提案仍有冲突，保留本轮提案，可继续核对。'+(r.resolutionReviews?.at(-1)?.feedback||'');await checkpoint(service,run,s,live);return;}
   const batch=protocol.materialize(s,r,result.outcomes,result.events);
   const progress=protocol.plotProgress(s,result,batch);
   protocol.publish(s,batch);r.resolved=true;r.sceneAfter=result.scene;r.plotProgressAfter=progress;s.plotProgress=progress;s.scene=result.scene;s.ended=result.sceneEnded;s.round=r.number;await checkpoint(service,run,s,live);
   if((s.resolutionInputVersion===2?result.continuation==='pause':result.blocker.trim())&&!s.ended){s.status='paused';s.error=result.blocker;await checkpoint(service,run,s,live);return;}
  }
  if(!s.ended){s.status='paused';s.error='已完成12轮，场景尚未结束；可继续演绎。';await checkpoint(service,run,s,live);return;}
  await setPhase('author');
  let author,authorKey;
  if(s.creationProtocolVersion===1){
   const snap=creation.snapshot(s,castOf(s));
   if(s.creationBinding!==snap.binding){for(const key of Object.keys(s.outputs))if(creation.invalidatedKey(key))delete s.outputs[key];s.composition=null;s.writerDialogue=null;s.creationBinding=snap.binding;}
   if(!s.composition&&s.creationArchitecture!=='writer'&&s.chapterMode!=='auto_roleplay'){
    await setPhase('composition');
    const value=await call('composition:'+snap.binding,'composition',{...snap.input,binding:snap.binding},creation.compositionSchemaFor(snap));
    try{creation.validateComposition(value,snap);}catch(error){s.failedOutputs=[...(s.failedOutputs||[]),{key:'composition:'+snap.binding,value,error:error.message}];delete s.outputs['composition:'+snap.binding];throw error;}
    s.composition=value;await checkpoint(service,run,s,live);
   }
   await setPhase('author');
   const key=authorKey='author:'+creation.digest({binding:snap.binding,composition:s.composition,feedback:s.feedback,previous:s.previousCandidate?.contents?.[s.chapterResourceRef]});
   if(s.outputs[key])author=s.outputs[key];
   else if(s.chapterMode==='auto_roleplay'&&s.automaticDraft){author={content:s.automaticDraft,needsReplay:false,feedback:'',fromRound:0};s.outputs[key]=author;}
   else {
    author=await write(snap,key);
   }
  }else {authorKey='author:'+s.feedback.length;author=await call(authorKey,'author',require('./roleplayAuthorInput').authorInput(s,castOf(s)),protocol.authorSchema);}
  if(author.needsReplay&&author.fromRound>s.round){delete s.outputs[authorKey];fail('roleplay_revision_round_invalid','作者请求的重演轮次超出当前演绎');}
  if(author.needsReplay){s.status='paused';s.error=author.feedback||'作者需要调整演绎';s.needsReplay=true;s.replayFromRound=author.fromRound||null;await checkpoint(service,run,s,live);return;}
  if(!author.content.trim()){delete s.outputs[authorKey];fail('roleplay_empty_author','作者未返回正文');}
  if(s.creationProtocolVersion===1&&s.automaticRevisionCount>0&&s.previousCandidate?.contents?.[s.chapterResourceRef]?.trim()===author.content.trim())fail('roleplay_revision_no_progress','返修未改变正文，已暂停等待用户反馈');
  if(s.fragmentOnly&&run.fragmentOnly&&s.parentChapterId===run.parentChapterId){s.fragment={content:author.content,creationBinding:s.creationBinding};s.status='fragment_ready';s.phase='fragment_ready';await checkpoint(service,run,s,live);return;}
  if(s.craftContract?.postwriteProtocol===1){
   const snap=creation.snapshot(s,castOf(s)),key=creation.digest({binding:snap.binding,author});
   if(s.postwrite?.key!==key){if(s.postwrite)s.postwriteHistory=[...(s.postwriteHistory||[]),s.postwrite];s.postwrite={...require('./postwrite').create(),key,budgetBase:s.automaticRevisionCount||0,content:author.content,...(s.postwriteSeed||{})};s.postwriteSeed=null;}
   await require('./roleplayPostwrite').run({service,run,s,snap,controller,live,checkpoint:()=>checkpoint(service,run,s,live),setPhase,write});
   author={...author,content:s.postwrite.content};
  }
  await setPhase('memory');
  let guidance={};
  if(s.feedback.length){
   const key='memory-guidance:'+s.feedback.length;
   const schema=object(Object.fromEntries(refs.map(ref=>[ref,array(object({check:{type:'string',enum:Object.keys(memoryChecks)},sourceIds:protocol.refs((s.perceptions||[]).filter(p=>p.recipient===ref).map(p=>p.id)),targetMemoryId:protocol.choice(['',...s.participants.find(p=>p.characterRef===ref).subjectiveBaseline.map(f=>f.id)])}))])));
   guidance=await call(key,'memory_guidance',{feedback:s.feedback,checkCatalog:memoryChecks,cast:castOf(s),views:refs.map(ref=>({characterRef:ref,...actorInput(s,ref)}))},schema);
  }
  const memories={};
  await concurrent(refs,3,async ref=>{
   const memoryKey='memory:'+s.feedback.length+':'+ref;
   const input=actorInput(s,ref),p=s.participants.find(p=>p.characterRef===ref);
   // Directions and rejected drafts are not memory evidence or personal feedback.
   delete input.performanceDirection;
   const known=(s.perceptions||[]).filter(e=>e.recipient===ref).map(e=>e.id),own=s.rounds.map(r=>r.proposals?.[ref]?.proposalId).filter(Boolean),baseline=p.subjectiveBaseline.map(e=>e.id);
   const value=await call(memoryKey,'memory',{...input,feedback:[...(guidance[ref]||[]).map(({check,sourceIds,targetMemoryId})=>({instruction:memoryChecks[check],sourceIds,targetMemoryId})),...(s.validationFeedback?.[memoryKey]?[{instruction:s.validationFeedback[memoryKey],sourceIds:[],targetMemoryId:''}]:[])]},object({entries:array(object({category:{type:'string',enum:categories},summary:string,basis:{type:'string',enum:['experienced','heard','inferred','believed','intention','emotion']},sourcePerceptionIds:protocol.refs(known),sourceProposalIds:protocol.refs(own),supersedes:protocol.refs(baseline)}))}));
   if(protocol.memoryEvidenceIssues(value,input).length){delete s.outputs[memoryKey];s.validationFeedback={...s.validationFeedback,[memoryKey]:'事实引用本人perceptions；本人proposalId仅用于emotion或intention，不能支持factsKnown。空增量合法。'};fail('roleplay_memory_evidence','记忆依据或认识修正引用无效');}
   const id=ref.slice('character:'.length);
   const memory=p.memory?clone(p.memory):{schemaVersion:1,characterId:id,lastUpdatedChapterRef:'',...Object.fromEntries(categories.map(k=>[k,[]]))};
   for(const entry of value.entries){const supersedes=entry.supersedes.flatMap(viewId=>{const f=p.subjectiveBaseline.find(f=>f.id===viewId);return categories.flatMap(k=>(p.memory?.[k]||[]).filter(e=>e.summary?.includes(f.quote)).map(e=>e.id)).filter(Boolean);});memory[entry.category].push({...entry,supersedes,id:crypto.randomUUID(),sourceSessionId:s.id});}
   if(value.entries.length||!p.memory)memory.lastUpdatedChapterRef=s.chapterResourceRef;
   memories['character-memory:'+id]=JSON.stringify(memory,null,2)+'\n';
  });
  live();s.candidate={revision:(s.candidateRevision||0)+1,contents:{[s.chapterResourceRef]:author.content.replace(/\n?$/u,'\n'),...memories}};s.candidateRevision=s.candidate.revision;s.status='ready';s.phase='ready';s.error=null;
  run.roleplayCandidateRevision=s.candidate.revision;
  if(!await currentSources(s,run.entry))fail('roleplay_sources_changed','创作期间依据已变化，请重新演绎');
  await checkpoint(service,run,s,live);
 }catch(error){
  if(s.phase==='setup'){s.participants=[];s.events=[];s.perceptions=[];s.plotPlan=[];s.plotProgress=[];delete s.outputs.setup;}
  s.status=controller.signal.aborted||run.interruptionRequested||run.userRejection?'interrupted':['identity_validation_budget','roleplay_read_budget','roleplay_read_no_progress','roleplay_revision_no_progress','postwrite_revision_limit','postwrite_no_progress','postwrite_replay_required','automatic_theatre_incomplete'].includes(error.code)?'paused':'failed';s.error=error.message;s.errorCode=error.code||'roleplay_failed';s.revision++;
  await store.save(s);run.roleplay=summary(s);
  if(service.activeRuns.get(run.runId)===run){service._emitEvent({type:'roleplay_progress',runId:run.runId,conversationId:run.conversationId});await service._checkpointRun(run.runId);}
 }
}
// Only the host runs identities. MCP writes a small request and waits a bounded time.
async function request(run,action,args={},signal){
 await fs.mkdir(directory(),{recursive:true,mode:0o700});const id=crypto.randomUUID(),file=path.join(directory(),id+'.json');
 await require('../store/jsonStore').writeJson(file,{id,runId:run.runId,action,args},{mode:0o600});
 const deadline=Date.now()+25000;
 while(Date.now()<deadline){
  if(signal?.aborted)fail('turn_interrupted','演绎请求已取消');
  const current=await runs.get(run.runId);if(!current||current.cancelRequested||!['starting','running','waiting-approval'].includes(current.status))fail('turn_interrupted','演绎请求所属任务已停止');
  const result=await require('../store/jsonStore').readJson(file+'.result',null);
  if(result){await fs.rm(file,{force:true});await fs.rm(file+'.result',{force:true});if(!result.ok)fail(result.code,result.error);return result.value;}
  await new Promise(resolve=>setTimeout(resolve,100));
 }
 fail('roleplay_host_timeout','宿主演绎请求超时，可重新查询当前状态');
}
async function publishResult(file,value){
 const pending=file+'.result-writing';await require('../store/jsonStore').writeJson(pending,value,{mode:0o600});
 // Publish only after transaction readback. A fast reader may remove the final
 // result immediately; it must not race writeJson's own verification read.
 await fs.rename(pending,file+'.result');
}
function attachHost(service){
 const executing=new Map();let scanning=false,stopped=false;
 const launch=(run,s)=>{
  if(stopped||executing.has(run.runId))return;
  const controller=new AbortController();const job={controller,run};executing.set(run.runId,job);
  job.promise=execute(service,run,s,controller).catch(error=>{service._emitEvent({type:'checkpoint_failed',runId:run.runId,conversationId:run.conversationId,error:error.message});}).finally(()=>{if(executing.get(run.runId)===job)executing.delete(run.runId);});
 };
 const timer=setInterval(async()=>{
  for(const job of executing.values())if(job.run.interruptionRequested||job.run.userRejection||job.run.finalizing||service.activeRuns.get(job.run.runId)!==job.run)job.controller.abort();
  if(scanning||stopped)return;scanning=true;
  try{
   for(const name of await fs.readdir(directory()).catch(()=>[])){
    if(!/^[a-f0-9-]{36}\.json$/u.test(name))continue;
    const file=path.join(directory(),name);if(await fs.stat(file+'.result').then(()=>true,()=>false))continue;
    const job=await require('../store/jsonStore').readJson(file,null),run=service.activeRuns.get(job?.runId);
    if(!run?.entry||run.interruptionRequested||run.userRejection||run.finalizing)continue;
    try{
     if(!isRoleplay(run))fail('roleplay_mode_required','请先选择角色扮演模式');
     let s=run.roleplay?.id?await allowedSession(run,run.roleplay.id):null;
     if(job.action==='start'){
      if(!s){s=await inherit(service,run,{useCurrentProfile:job.args.useCurrentProfile===true})||await createSession(run);await checkpoint(service,run,s);}
      if(s.status==='failed'&&permanentFailure(s))fail(s.errorCode,'演绎要求存在冲突，不能原样重试：'+s.error);
      if(!executing.has(run.runId)&&!['ready','paused','failed','interrupted'].includes(s.status)){s.status='running';s.error=null;s.errorCode=null;await checkpoint(service,run,s);launch(run,s);}
      if(s.status==='ready'){run.roleplayCandidateRevision=s.candidate.revision;await checkpoint(service,run,s);}
     }else if(job.action==='revise'){
      if(!s)fail('roleplay_missing','当前任务没有演绎会话');
      if(executing.has(run.runId)){if(s.status==='ready')await executing.get(run.runId).promise;else fail('roleplay_busy','请先等待演绎完成');}
      if(['paused','failed','interrupted'].includes(s.status))fail('roleplay_resume_requires_user','本轮已暂停或失败，请先向用户说明并结束，等待用户主动继续；不能用修订绕过暂停。');
      if(!job.args.feedback?.trim())fail('roleplay_feedback_required','修订需要具体意见');
      if(!await currentSources(s,run.entry))fail('roleplay_sources_changed','资料已变，请开始新的演绎');
      if(s.creationProtocolVersion===1&&job.args.reviewRevision!=null&&job.args.reviewRevision!==s.candidate?.revision)fail('roleplay_candidate_stale','返修意见不属于当前正文');
      const automatic=s.creationProtocolVersion===1&&(job.args.reviewRevision!=null||run.candidateReview?.decision==='revise'&&run.candidateReview.candidateRevision===s.candidate?.revision);
      if(automatic&&s.creationProtocolVersion===1){if(job.args.reviewRevision==null)fail('roleplay_review_stale','审查返修必须携本版revisionRequest');const review=run.candidateReview;if(review?.decision!=='revise'||review.candidateRevision!==job.args.reviewRevision||review.revisionRoute.target!==(job.args.target||'writer')||review.revisionRoute.target==='replay'&&review.revisionRoute.fromRound!==(job.args.fromRound??0))fail('roleplay_review_stale','返修路由不匹配当前审查');}
      if(automatic&&(s.automaticRevisionCount||0)>=2){s.status='paused';s.error='自动创作返修已达两轮，请查看意见后主动继续。';await checkpoint(service,run,s);}
      else {
      if(automatic){s.automaticRevisionCount=(s.automaticRevisionCount||0)+1;if(s.craftContract?.postwriteProtocol===1)s.postwriteSeed={revisionCount:1,budgetBase:s.automaticRevisionCount-1,reviews:[{report:run.candidateReview.report}],revisions:[{kind:'review_routed_writer_revision',previousCandidate:s.candidate}]};}
      if(job.args.target==='composition'){s.composition=null;for(const key of Object.keys(s.outputs))if(creation.invalidatedKey(key))delete s.outputs[key];}
      s.writerDialogue=null;
      s.feedback.push(job.args.feedback);s.previousCandidate=s.candidate;if(s.chapterMode==='auto_roleplay')s.automaticDraft=s.previousCandidate?.contents?.[s.chapterResourceRef]||s.automaticDraft;s.candidate=null;s.status='running';s.error=null;s.errorCode=null;
      if(job.args.target==='replay'&&!job.args.replay&&job.args.fromRound==null)fail('roleplay_revision_round_invalid','重演需指定最早受影响轮次');
      if(job.args.fromRound!=null){rewindFromRound(s,job.args.fromRound);}
      else if(job.args.replay||s.needsReplay){resetForReplay(s);}
      await checkpoint(service,run,s);launch(run,s);
      }
     }else if(job.action!=='state')fail('roleplay_action_invalid','未知演绎操作');
     if(!s)fail('roleplay_missing','请先启动演绎');
     const latest=await store.get(s.id)||s;
     const offset=Math.max(0,Number(job.args.offset)||0);const limit=20;
     const value={...summary(latest),events:latest.events.slice(offset,offset+limit),perceptions:latest.perceptions||[],nextOffset:offset+limit<latest.events.length?offset+limit:null,
      ...(latest.status==='ready'?{candidate:{revision:latest.candidate.revision,resourceRefs:Object.keys(latest.candidate.contents),...(['chat_only','read_only'].includes(run.taskConstraints.savePolicy)?{contents:latest.candidate.contents}:{})},instruction:'使用 roleplaySessionId 和 roleplayRevision 调用 prepare_novel_patch；宿主自动取用作者正文和角色记忆，不转抄内容。需修订时调用 revise_roleplay，完成后重新准备。'}:{instruction:permanentFailure(latest)?'当前要求冲突或模型缺少隔离契约，不能原样重试。说明具体错误并结束本轮；用户修正要求后开始新任务。':['failed','paused','interrupted'].includes(latest.status)?'本轮暂停或失败，必须先向用户说明原因并结束；用户主动继续后由新父任务重建上下文，不得在同一任务反复 start_roleplay。':'演绎正在运行，用 get_roleplay_state 等待并查询。不要自己代演或起稿。'})};
     await publishResult(file,{ok:true,value});
    }catch(error){await publishResult(file,{ok:false,code:error.code||'roleplay_failed',error:error.message});}
   }
  }finally{scanning=false;}
 },100);timer.unref?.();
 return {cancel(runId){executing.get(runId)?.controller.abort();},stop(){stopped=true;clearInterval(timer);for(const job of executing.values())job.controller.abort();},async settled(){await Promise.allSettled([...executing.values()].map(j=>j.promise));while(scanning)await new Promise(resolve=>setTimeout(resolve,5));}};
}
async function candidateFor(run,id,revision){
 const s=await allowedSession({...run,entry:run.entry||{id:run.novelId}},id);
 if(s.status!=='ready'||!s.candidate||s.candidate.revision!==revision)fail('roleplay_candidate_stale','演绎候选未完成或版本已变化');
 if(s.craftContract?.postwriteProtocol===1&&(s.postwrite?.phase!=='completed'||s.postwrite.content.trim()!==s.candidate.contents[s.chapterResourceRef]?.trim()))fail('roleplay_postwrite_incomplete','正文尚未完成同版写后修订与复审');
 if(!await currentSources(s,run.entry||{id:run.novelId,dir:run.novelDir}))fail('roleplay_sources_changed','演绎资料版本已变化');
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
module.exports={requiresCandidate,completeCandidateEvidence,isRoleplay,summary,actorInput,memoryView,validateShape,appendEvents,materializeOutcomes,rewindFromRound,currentSources,createSession,execute,inherit,attachHost,request,candidateFor,assertEvidence,categories};
