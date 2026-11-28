'use strict';
const {contractError}=require('./contracts');
const {readResource}=require('../mcp/novelResources');
const protocol=require('./roleplayProtocol');
const copy=value=>structuredClone(value);
const fail=(message,details)=>{throw contractError(message,'narrative_admission_invalid',details);};
function assignHandles(participants,existing=[]){
 const used=new Set(existing.map(p=>p.handle));let ordinal=Math.max(0,...existing.map(p=>Number(p.handle?.slice(2))||0));
 return participants.map(p=>{const prior=existing.find(x=>x.characterRef===p.characterRef);if(prior?.handle)return {...p,handle:prior.handle};if(p.handle&&!used.has(p.handle)){used.add(p.handle);return p;}let handle;do{handle='人物'+(++ordinal);}while(used.has(handle));used.add(handle);return {...p,handle};});
}
async function readExisting(s,run,ref){
 const frozen=s.context.characterDirectory?.find(p=>p.characterRef===ref);
 if(s.context.characterDirectory&&!frozen)fail('当前角色目录中不存在该稳定身份');
 const card=await readResource(run.entry,ref);let memory=null;
 try{memory=await readResource(run.entry,'character-memory:'+ref.slice(10));}catch(error){if(error.code!=='ENOENT'&&error.details?.reason!=='resource_not_found')throw error;}
 if(frozen&&(card.sourceHash!==frozen.cardHash||(memory?.sourceHash||null)!==frozen.memoryHash))throw contractError('新人物资料已偏离会话冻结版本，请从当前正式资料建立新分支','roleplay_sources_changed');
 return {characterRef:ref,card:{...card,hash:card.sourceHash},subjectiveMemory:memory?{...memory,hash:memory.sourceHash}:{resourceRef:'character-memory:'+ref.slice(10),kind:'character-memory',exists:false,hash:null,content:null}};
}
async function admissions(s,run,requests=[]){
 if(!requests.length)return {participants:[],context:s.context,sources:s.sources};
 const context=copy(s.context),sources=copy(s.sources),result=[],seen=new Map(s.participants.map(p=>[p.characterRef,p]));
 for(const request of requests){
  const ref=request.characterRef;
  if(ref&&seen.has(ref)){
   const existing=seen.get(ref);
   // Repeating an identity is harmless; changing its established baseline is not.
   const changed=['selfFacts','subjectiveBaseline'].some(key=>(request[key]||[]).some(fact=>!(existing[key]||[]).some(old=>old.text===fact.text&&old.sourceRef===fact.sourceRef&&old.quote===fact.quote)));
   if(request.name!==existing.name||changed)fail('重复入场不得修改已有人物的姓名或个人基线',{duplicateCharacterRef:ref});
   continue;
  }
  if(!ref||!request.name?.trim()||!request.sourceQuote?.trim())fail('新人物缺少稳定身份、姓名或出场依据');
  if((s.plotRequirements?.delivery?.cast?.policy==='closed'||run.explicitTaskConstraints?.participantScopeFixed===true)&&!s.taskConstraints.participantCharacterRefs?.includes(ref))fail('人物加入超出明确绑定范围');
  if(ref.startsWith('character:')){
   if(!context.actors.some(a=>a.characterRef===ref)){
    const actor=await readExisting(s,run,ref);context.actors.push(actor);
    for(const source of [actor.card,actor.subjectiveMemory].filter(Boolean))if(!sources.some(x=>x.resourceRef===source.resourceRef))sources.push({resourceRef:source.resourceRef,hash:source.hash});
   }
  }else if(/^ephemeral:[a-zA-Z0-9_-]{1,80}$/u.test(ref)){
   if(!context.actors.some(a=>a.characterRef===ref))context.actors.push({characterRef:ref,card:{resourceRef:ref,exists:true,content:JSON.stringify({name:request.name}),hash:null},subjectiveMemory:null});
  }else fail('人物ID必须指向现有角色或本场临时人物');
  const all=[...context.sharedSources,...context.actors.flatMap(a=>[a.card,a.subjectiveMemory].filter(Boolean))],source=all.find(x=>x.resourceRef===request.sourceRef)||((request.sourceRef||'').startsWith('event:')?s.narrativeState?.journal.flatMap(j=>j.batch.events).filter(e=>e.occurred).map(e=>({resourceRef:'event:'+e.id,content:e.description})).find(x=>x.resourceRef===request.sourceRef):null);
  if(!source?.content?.includes(request.sourceQuote))fail('人物出场依据不是当前来源原文',{sourceRef:request.sourceRef,invalidQuote:request.sourceQuote,...(source?.content?.length<=24000?{sourceContent:source.content}:{})});
  const p=protocol.bindParticipant({...s,context},{characterRef:ref,selfFacts:request.selfFacts,subjectiveBaseline:request.subjectiveBaseline});
  // Admission does not create a card, bind memory writes or imply that this
  // actor knows the narrator's information in its entry quotation.
  const admitted={...p,name:ref.startsWith('ephemeral:')?request.name:p.name,admission:{sourceRef:request.sourceRef,quote:request.sourceQuote},ephemeral:ref.startsWith('ephemeral:')};result.push(admitted);seen.set(ref,admitted);
 }
 return {participants:assignHandles(result,[...s.participants,...Object.values(s.narrativeState?.actors||{})]),context,sources};
}
module.exports={assignHandles,admissions,readExisting};
