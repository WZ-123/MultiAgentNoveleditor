'use strict';
const crypto=require('node:crypto');
const {contractError}=require('./contracts');
const digest=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const copy=value=>JSON.parse(JSON.stringify(value));
const recordKind=event=>['speech','action','environment'].includes(event.origin)?event.origin:'other';
const fail=message=>{throw contractError(message,'roleplay_read_denied');};
const {object,string,array}=require('./roleplayProtocol');
const compositionSchema=object({intent:string,readerExperience:string,revelationStrategy:string,styleClaimIds:array(string),factIds:array(string)});
const readSchema=object({binding:string,eventIds:array(string),round:{type:'integer',minimum:0},kind:{type:'string',enum:['all','speech','action','environment','other','choices','perceptions']},characterRef:string,cursor:{type:'integer',minimum:0}});
const writerSchema=object({kind:{type:'string',enum:['draft','read','replay']},content:string,feedback:string,fromRound:{type:'integer',minimum:0},readRequest:readSchema});
function visibleInput(s,cast){
 if(s.protocolVersion===7&&s.chapterMode==='auto_roleplay'&&s.automaticPrepared&&s.narrativeState)
  s={...s,...require('./automaticRoleplay').projectNarrativeRecords(s)};
 const input=require('./roleplayAuthorInput').authorInput({...s,authorInputVersion:2},cast);
 const perspective=s.taskConstraints.narrativePerspective||{};
 const omniscient=perspective.mode==='omniscient',focus=perspective.focusCharacterRef;
 input.referenceContext=copy(input.referenceContext);
 // Raw cards and old subjective memories are author-side knowledge, not a
 // substitute for the scene's explicitly projected personal baseline.
 if(!omniscient){
  input.referenceContext.actors=[];delete input.referenceContext.characterDirectory;delete input.referenceContext.deferredChapterRefs;delete input.referenceContext.useDirectoryCast;delete input.referenceContext.chapterHistoryBounded;
  input.referenceContext.sharedSources=input.referenceContext.sharedSources.filter(x=>x.resourceRef==='style:memory');
  input.personalBaselines=s.participants.filter(p=>p.characterRef===focus).map(p=>({characterRef:p.characterRef,selfFacts:p.selfFacts,subjectiveBaseline:p.subjectiveBaseline}));
  if(focus){
   const allowed=new Set((s.perceptions||[]).filter(p=>p.recipient===focus).map(p=>p.eventId));
   for(const group of Object.values(input.recorder.records))for(const [id,event]of Object.entries(group)){
    if(!allowed.has(id)){delete group[id];continue;}
    const perceptions=event.perceptions.filter(p=>p.recipient===focus);
    // Partial hearing must not expand back to the canonical full utterance.
    const full=perceptions.some(p=>p.descriptionFromEvent);group[id]={id:event.id,round:event.round,sequence:event.sequence,origin:event.origin,occurred:event.occurred,description:full?event.description:perceptions.map(p=>p.description).join('\n'),perceptions};
   }
   input.recorder.chronology=input.recorder.chronology.filter(id=>allowed.has(id));
   input.recorder.unlinkedPerceptions=input.recorder.unlinkedPerceptions.filter(p=>p.recipient===focus);
   input.recorder.choices=input.recorder.choices.map(r=>({...r,proposals:Object.fromEntries(Object.entries(r.proposals).filter(([ref])=>ref===focus))}));
   input.scene={opening:'以本人合法基线与见闻为准',current:'以本人合法基线与见闻为准'};
  }
 }
 if(s.protocolVersion===7&&s.narrativeState){input.narrativeState={version:1,revision:s.narrativeState.revision,...(omniscient?{world:copy(s.narrativeState.world),people:copy(s.narrativeState.actors)}:focus&&s.narrativeState.actors[focus]?{personal:require('./narrativeState').actorView(s,focus)}:{}),narration:copy(s.narrativeState.narration)};}
 if(require('./roleplayAgency').lean(s)&&input.narrativeState?.people){input.narrativeState.people=Object.fromEntries(Object.entries(input.narrativeState.people).map(([ref,a])=>[ref,{characterRef:a.characterRef,name:a.name,handle:a.handle,selfFacts:a.selfFacts,subjectiveBaseline:a.subjectiveBaseline,mind:require('./roleplayAgency').mindForInput(a.mind)}]));}
 if(!s.craftContract)return input;
 input.writingContract=copy(s.craftContract);
 const readable=new Set(input.recorder.chronology);
 input.verificationNotes=(s.verificationNotes||[]).filter(n=>
  (omniscient||(focus&&n.recipient===focus))&&typeof n.note==='string'&&n.note.trim()&&Array.isArray(n.sourceEventIds)&&n.sourceEventIds.length&&n.sourceEventIds.every(id=>readable.has(id))
 ).map(n=>({sourceEventIds:[...n.sourceEventIds],note:String(n.note||'')}));
 if(require('./roleplayAgency').lean(s))input.verificationNotes=[];
 return input;
}
function snapshot(s,cast){
 const input=visibleInput(s,cast);
 const binding=digest({id:s.id,novelId:s.novelId,conversationId:s.conversationId,ownerRunId:s.ownerRunId,generation:s.generation,facts:{...(input.narrativeState?{narrativeState:input.narrativeState}:{}),recorder:input.recorder,personalBaselines:input.personalBaselines,referenceContext:input.referenceContext,scene:input.scene},style:input.referenceContext.sharedSources.find(x=>x.resourceRef==='style:memory'),...(s.craftContract?{verificationNotes:input.verificationNotes,craftContract:input.writingContract}:{}),requirements:s.taskConstraints,...(s.plotRequirements?{plotRequirements:s.plotRequirements}:{}),directions:s.userDirections||[],instructions:s.instructionVersion,...(input.perspectiveNotice?{authorPerspective:require('./roleplayAuthorInput').unboundLimitedVersion}:{}),inputVersion:3});
 return {input,binding};
}
function readRecorder(s,snap,request){
 if(request.binding!==snap.binding||snapshot(s,snap.input.cast).binding!==snap.binding)fail('资料快照或身份已变化');
 if(!Number.isSafeInteger(request.cursor)||request.cursor<0||!Number.isSafeInteger(request.round)||request.round<0)fail('无效分页或轮次');
 if(request.kind==='sources'){
  if(!snap.input.narrativeState||request.eventIds.length||!request.sourceRefs?.length||request.sourceRefs.length>3)fail('原文补读范围无效');
  const sources=require('./narrativeRuntime').contextSources(snap.input.referenceContext);
  if(request.sourceRefs.some(ref=>!sources.some(source=>source.resourceRef===ref&&typeof source.content==='string')))fail('来源不存在或不在作者可读范围');
  return {binding:snap.binding,sources:request.sourceRefs.map(ref=>{const source=sources.find(x=>x.resourceRef===ref),end=Math.min(source.content.length,request.cursor+8000);return {resourceRef:ref,hash:source.hash,kind:source.kind,mode:'content',offset:Buffer.byteLength(source.content.slice(0,request.cursor),'utf8'),content:source.content.slice(request.cursor,end),nextCursor:end<source.content.length?end:null};})};
 }
 if(request.sourceRefs?.length)fail('记录补读不能混入原始来源请求');
 if(request.characterRef&&!s.participants.some(p=>p.characterRef===request.characterRef))fail('人物不属于本场');
 if(['choices','perceptions'].includes(request.kind)){
  if(request.eventIds.length)fail('选择或独立见闻查询不能携事件ID');
  const values=request.kind==='choices'?snap.input.recorder.choices:snap.input.recorder.unlinkedPerceptions;
  const selected=values.filter(v=>!request.round||(v.round??v.number)===request.round).filter(v=>!request.characterRef||(request.kind==='choices'?Object.hasOwn(v.proposals,request.characterRef):v.recipient===request.characterRef));
  return {binding:snap.binding,records:[],[request.kind==='choices'?'choices':'unlinkedPerceptions']:selected.slice(request.cursor,request.cursor+20),total:selected.length,nextCursor:request.cursor+20<selected.length?request.cursor+20:null};
 }
 const records=Object.values(snap.input.recorder.records).flatMap(Object.values);
 const ids=new Set(records.map(e=>e.id));
 if(!Array.isArray(request.eventIds)||request.eventIds.some(id=>!ids.has(id)))fail('事件不存在或不在可读范围');
 const selected=records.filter(e=>(!request.eventIds.length||request.eventIds.includes(e.id))&&(!request.round||e.round===request.round)&&(request.kind==='all'||request.kind===recordKind(e))&&(!request.characterRef||e.actorRef===request.characterRef||e.perceptions.some(p=>p.recipient===request.characterRef))).sort((a,b)=>a.sequence-b.sequence);
 const page=selected.slice(request.cursor,request.cursor+20);
 const pageIds=new Set(page.map(e=>e.id));
 return {binding:snap.binding,records:page,total:selected.length,nextCursor:request.cursor+20<selected.length?request.cursor+20:null,
  choices:snap.input.recorder.choices.filter(r=>page.some(e=>e.round===r.number)),unlinkedPerceptions:snap.input.recorder.unlinkedPerceptions.filter(p=>!request.round||p.round===request.round),chronology:snap.input.recorder.chronology.filter(id=>pageIds.has(id))};
}
function packet(snap){
 const input=copy(snap.input);const records=Object.values(input.recorder.records).flatMap(Object.values);
 if(input.narrativeState){input.sourceDirectory=require('./narrativeRuntime').sourceDirectory(input.referenceContext);input.referenceContext=require('./narrativeRuntime').compactContext(input.referenceContext);}
 if(JSON.stringify(input.recorder).length>24000)input.recorder={directory:records.map(e=>({id:e.id,round:e.round,kind:recordKind(e),sequence:e.sequence,description:e.description.slice(0,180)})),chronology:input.recorder.chronology,total:records.length,choiceRounds:input.recorder.choices.map(r=>r.number),unlinkedPerceptionIds:input.recorder.unlinkedPerceptions.map(p=>p.id)};
 return {...input,inputVersion:3,binding:snap.binding};
}
function factIds(snap){return [...snap.input.recorder.chronology,...(snap.input.personalBaselines||[]).flatMap(p=>[...(p.selfFacts||[]),...(p.subjectiveBaseline||[])].map(f=>f.id))].filter(Boolean);}
function compositionSchemaFor(snap){const schema=copy(compositionSchema);schema.properties.factIds=require('./roleplayProtocol').refs(factIds(snap));schema.properties.styleClaimIds=require('./roleplayProtocol').refs(snap.input.referenceContext.sharedSources.flatMap(s=>s.styleProfile?.claims||[]).map(c=>c.id));return schema;}
function writerSchemaFor(snap){const schema=copy(writerSchema);schema.properties.readRequest.properties.binding={type:'string',enum:[snap.binding]};schema.properties.readRequest.properties.eventIds=require('./roleplayProtocol').refs(snap.input.recorder.chronology);schema.properties.readRequest.properties.characterRef={type:'string',enum:['',...snap.input.cast.map(p=>p.characterRef)]};if(snap.input.narrativeState){schema.properties.readRequest.properties.kind.enum.push('sources');schema.properties.readRequest.properties.sourceRefs=require('./roleplayProtocol').refs(require('./narrativeRuntime').sourceDirectory(snap.input.referenceContext).map(x=>x.resourceRef));schema.properties.readRequest.required.push('sourceRefs');}return schema;}
function validateComposition(value,snap){
 if([value.intent,value.readerExperience,value.revelationStrategy].some(t=>!t.trim()||t.length>1200))throw contractError('构思缺少简短表达目标','roleplay_composition_invalid');
 const facts=new Set(factIds(snap)),claims=new Set(snap.input.referenceContext.sharedSources.flatMap(s=>s.styleProfile?.claims||[]).map(c=>c.id));
 if(value.factIds.some(id=>!facts.has(id))||value.styleClaimIds.some(id=>!claims.has(id))||facts.size&&!value.factIds.length)throw contractError('构思引用不存在或越权','roleplay_composition_invalid');
}
function invalidatedKey(key){return /^(composition|author|writer-dialogue):/u.test(key);}
module.exports={digest,compositionSchema,compositionSchemaFor,writerSchema,writerSchemaFor,visibleInput,snapshot,readRecorder,packet,validateComposition,invalidatedKey};
