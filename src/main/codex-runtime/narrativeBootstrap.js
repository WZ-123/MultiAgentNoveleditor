'use strict';
const runtime=require('./narrativeRuntime');
const protocol=require('./roleplayProtocol');
function inheritScene(s,run){
 const entry=run.inheritedScene;
 if(s.protocolVersion!==7||!run.fragmentOnly||!run.parentChapterId||s.parentChapterId!==run.parentChapterId||!s.plotRequirements?.scope||!entry||!s.narrativeSeed?.revision||!s.taskConstraints.targetResourceRefs?.includes(entry.chapterResourceRef))return false;
 const refs=s.taskConstraints.participantCharacterRefs||[];
 if(!refs.length||refs.some(ref=>!s.narrativeSeed.actors[ref]||!s.context.actors.some(a=>a.characterRef===ref)))return false;
 const plan=structuredClone(entry.plotPlan),ids=new Set(plan.map(n=>n.id));
 if(plan.some(n=>n.dependencies.some(id=>!ids.has(id))))return false;
 try{protocol.validatePlan(plan,[s.requestText],s);}catch(error){if(error.code==='roleplay_plot_invalid')return false;throw error;}
 s.participants=refs.map(ref=>structuredClone(s.narrativeSeed.actors[ref])).map(({characterRef,name,handle,selfFacts,subjectiveBaseline})=>({characterRef,name,handle,selfFacts,subjectiveBaseline}));
 s.initialNarrativeParticipants=structuredClone(s.participants);s.boundParticipantRefs=[...refs];
 s.chapterResourceRef=entry.chapterResourceRef;s.scene=entry.scene;s.initialScene=entry.scene;
 s.plotPlan=plan;s.plotProgress=plan.map(n=>({nodeId:n.id,status:'pending',eventIds:[]}));
 s.events=s.narrativeState.journal.flatMap(j=>structuredClone(j.batch.events));s.perceptions=s.narrativeState.journal.flatMap(j=>structuredClone(j.batch.perceptions));
 s.personalBaselineReviewed=true;s.phase='directing';s.sceneEntryInherited=true;
 return true;
}
function finishAsRecord(s,run){
 if(s.protocolVersion!==7||!s.ended||!run.deferTheatreProse||!run.fragmentOnly||!run.parentChapterId||s.parentChapterId!==run.parentChapterId)return false;
 s.fragment={content:'',deferred:true};s.status='fragment_ready';s.phase='fragment_ready';return true;
}
// Large casts used to require one response to curate everybody's knowledge
// and construct the entire opening. Keep the scene and personal work separate;
// neither phase publishes anything before the existing opening review commits.
function staged(s){return s.protocolVersion===7&&(s.context.useDirectoryCast||s.context.actors.length>1&&JSON.stringify(runtime.compactContext(s.context,{includeStyle:false})).length>48000);}
function context(s,ref){
 const compact=runtime.compactContext(s.context,{includeStyle:false});
 return {...compact,actors:ref?compact.actors.filter(a=>a.characterRef===ref):[],taskScope:{narrativePerspective:s.taskConstraints.narrativePerspective,targetResourceRefs:(s.taskConstraints.targetResourceRefs||[]).filter(ref=>ref.startsWith('chapter:'))}};
}
function personalSchema(ref,sources){const full=protocol.setupSchema([ref],sources,7);return {type:'object',properties:{...full.properties.participants.items.properties,readRequest:full.properties.readRequest},required:['characterRef','selfFacts','subjectiveBaseline','readRequest'],additionalProperties:false};}
async function prepare({s,run,input,key,call,concurrent}){
 const sceneContext=context(s),cast=require('./writingContext').castCandidates(s.context),refs=cast.map(a=>a.characterRef),directory=runtime.sourceDirectory({...s.context,actors:s.context.useDirectoryCast?[]:s.context.actors});
 const sceneSchema=protocol.setupSchema(refs,directory.map(x=>x.resourceRef),7);
 for(const field of ['selfFacts','subjectiveBaseline'])sceneSchema.properties.participants.items.properties[field].maxItems=0;
 const scene=await call(key+':scene','setup',{...input,context:sceneContext,setupStage:'scene',sourceDirectory:directory.map(({preview,...source})=>source.resourceRef.startsWith('character:')||source.resourceRef.startsWith('character-memory:')?source:{...source,preview}),cast,requiredParticipants:s.taskConstraints.memoryUpdateRequired?s.taskConstraints.participantCharacterRefs:[],instruction:'只安排当前开场实际出场者，后场人物可稍后有据加入；参与者在任务范围内选择，requiredParticipants非空时完整保留。selfFacts和subjectiveBaseline均为空，下一阶段会逐人准备，不在本次重复编写。不要提前推进完整章节。'},sceneSchema);
 const selected=scene.participants.map(p=>p.characterRef);
 if(!selected.length||new Set(selected).size!==selected.length||selected.some(ref=>!refs.includes(ref)))throw require('./contracts').contractError('开场必须选择实际存在且互不重复的角色','roleplay_participants_invalid');
 if(s.context.useDirectoryCast){
  const novelCast=require('./narrativeCast');
  const missing=selected.filter(ref=>!s.context.actors.some(a=>a.characterRef===ref));
  const loaded=new Map();
  await concurrent(missing,3,async ref=>loaded.set(ref,await novelCast.readExisting(s,run,ref)));
  for(const ref of missing){
   const actor=loaded.get(ref);s.context.actors.push(actor);
   for(const source of [actor.card,actor.subjectiveMemory])if(!s.sources.some(x=>x.resourceRef===source.resourceRef))s.sources.push({resourceRef:source.resourceRef,hash:source.hash});
  }
 }
 const personalDirectory=runtime.sourceDirectory(s.context),participants=new Map();
 await concurrent(scene.participants,3,async selected=>{
  const ref=selected.characterRef;if(s.narrativeSeed?.actors?.[ref]){participants.set(ref,{characterRef:ref,selfFacts:[],subjectiveBaseline:[]});return;}const ownContext=context(s,ref),ownDirectory=personalDirectory.filter(x=>!x.resourceRef.startsWith('character:')&&!x.resourceRef.startsWith('character-memory:')||x.resourceRef===ref||x.resourceRef==='character-memory:'+ref.slice(10));
  const value=await call(key+':personal:'+ref,'setup_personal',{setupStage:'personal',personalCharacterRef:ref,scene:scene.scene,request:input.request,context:ownContext,sourceDirectory:ownDirectory,instruction:'只准备这一个人物合法的个人基线；保留声音、重要亲历和关系依据，未知秘密及他人内心不能投递。没有资格知道的原文不转成个人事实；此阶段不演行动或安排当前心理。缺少历史证据时用readRequest补读当前目录。'},personalSchema(ref,ownDirectory.map(x=>x.resourceRef)));
  participants.set(ref,{characterRef:ref,selfFacts:value.selfFacts,subjectiveBaseline:value.subjectiveBaseline});
 });
 return {...structuredClone(scene),participants:scene.participants.map(p=>participants.get(p.characterRef))};
}
module.exports={staged,context,personalSchema,prepare,inheritScene,finishAsRecord};
