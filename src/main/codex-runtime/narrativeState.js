'use strict';
// The journal is the authority. Projections are disposable, branch-local views;
// neither a statement nor an author's plan establishes its contents as truth.
const crypto=require('node:crypto');
const {contractError}=require('./contracts');
const {jsonDigest:digest}=require('../jsonDigest');
// Bump the affected version when its persisted semantics change. This binding
// covers resumed checkpoints, including pending calls and accepted state.
const compatibility = Object.freeze({
 journal:1,
 actorVisibility:1,
 adjudication:1,
 sceneAndCast:1,
 sourceDependencies:1,
 authorAndMemory:1,
});
const implementationHash=digest(compatibility);
const fail=(message,code='narrative_delta_invalid')=>{throw contractError(message,code);};
const WORLD_DOMAINS=['fact','location','item','body','clock'];
const MIND_DOMAINS=['belief','doubt','intention','emotion','relationship','second_order'];
const enabled=s=>s?.protocolVersion===7;
const identity=p=>p.handle||('人物'+(p.ordinal||1));
function actor(p){return {characterRef:p.characterRef,handle:identity(p),name:p.name,selfFacts:structuredClone(p.selfFacts||[]),subjectiveBaseline:structuredClone(p.subjectiveBaseline||[]),baseline:structuredClone([...(p.selfFacts||[]),...(p.subjectiveBaseline||[])]),perceptions:[],choices:[],mind:Object.fromEntries(MIND_DOMAINS.map(k=>[k,{}]))};}
function create(s,seed){
 if(seed){assertCompatible(seed);const next=structuredClone(seed);next.branchId=s.id;return next;}
 return {version:1,policyVersion:1,implementationHash,branchId:s.id,revision:0,sources:structuredClone(s.sources||[]),world:Object.fromEntries(WORLD_DOMAINS.map(k=>[k,{}])),actors:{},narration:{perspective:structuredClone(s.taskConstraints?.narrativePerspective||{}),passages:[]},journal:[]};
}
function compatible(state){return state?.version===1&&state.policyVersion===1&&state.implementationHash===implementationHash;}
function assertCompatible(state){if(!compatible(state))fail('叙事状态的结构、核验或可见性规则已变化；保留旧检查点，请从正式资料开始新尝试','narrative_version_unavailable');}
function register(state,participants){
 for(const p of participants){if(!state.actors[p.characterRef])state.actors[p.characterRef]=actor(p);else{
  const a=state.actors[p.characterRef];a.handle=identity(p);a.name=p.name;
  a.baseline=[...new Map([...a.baseline,...(p.selfFacts||[]),...(p.subjectiveBaseline||[])].map(f=>[f.id,f])).values()];
 }}return state;
}
function ownEvidence(state,ref){const a=state.actors[ref];return new Set(a?[...a.baseline.map(f=>f.id),...a.perceptions.map(p=>p.id),...a.choices.map(p=>p.proposalId)]:[]);}
function allEvidence(s,state){return new Set([...(s.sources||[]).filter(x=>x.resourceRef!=='style:memory'&&x.hash!=null).map(x=>x.resourceRef),...state.journal.flatMap(j=>[j.id,...j.batch.events.map(e=>e.id),...j.batch.perceptions.map(p=>p.id)]),...Object.values(state.actors).flatMap(a=>[...a.baseline.map(f=>f.id),...a.choices.flatMap(p=>[p.proposalId,...(p.steps||[]).map(x=>x.id)])])]);}
function authorEvidence(s,id,quote){
 return typeof quote==='string'&&quote.trim()&&(s.plotRequirements?.requirements||[]).some(r=>
  (r.id===id||s.plotRequirements.id===id)&&r.authority==='author'&&r.kind==='background'&&['current','established'].includes(r.temporal)&&r.quote===quote);
}
function prepare(s,{key,round=0,batch={events:[],perceptions:[]},changes=[],proposals={},admissions=[],passage=null,metadata={}}){
 const state=s.narrativeState;if(!state||state.version!==1)fail('缺少兼容的叙事状态','narrative_version_unavailable');
 const delta={id:crypto.randomUUID(),key,baseRevision:state.revision,round,batch:structuredClone(batch),changes:structuredClone(changes),proposals:structuredClone(proposals),admissions:structuredClone(admissions),passage:structuredClone(passage),metadata:structuredClone(metadata)};
 const offset=state.journal.reduce((total,j)=>total+j.batch.events.length,0);
 delta.batch.events=delta.batch.events.map((e,i)=>({...e,sequence:offset+i,recordedAtRevision:state.revision+1}));
 delta.batch.perceptions=delta.batch.perceptions.map(p=>({...p,learnedAtRevision:state.revision+1}));
 delta.hash=digest(delta);project(s,delta);return delta;
}
function project(s,delta){
 const state=structuredClone(s.narrativeState);assertCompatible(state);
 if(delta.hash!==digest(Object.fromEntries(Object.entries(delta).filter(([key])=>key!=='hash'))))fail('候选在核验后发生变化','narrative_delta_changed');
 if(state.journal.some(j=>j.id===delta.id))return state;
 if(delta.baseRevision!==state.revision)fail('叙事状态已变化','narrative_state_stale');
 register(state,[...(s.participants||[]),...delta.admissions]);state.sources=structuredClone(s.sources||[]);
 const evidence=allEvidence(s,state),eventIds=new Set(state.journal.flatMap(j=>j.batch.events.map(e=>e.id)));
 for(const event of delta.batch.events){if(eventIds.has(event.id))fail('重复的事件ID');eventIds.add(event.id);evidence.add(event.id);}
 for(const p of delta.batch.perceptions){
  const a=state.actors[p.recipient];if(!a||!eventIds.has(p.eventId)||a.perceptions.some(x=>x.id===p.id))fail('个人感知归属或事件引用无效');
  // Only the delivered excerpt is retained. Never resolve it to the full event.
  a.perceptions.push(structuredClone(p));evidence.add(p.id);
 }
 for(const [ref,proposal]of Object.entries(delta.proposals)){
  const a=state.actors[ref];if(!a)fail('行动人物不在已核验名单');
  if(!a.choices.some(p=>p.proposalId===proposal.proposalId))a.choices.push(structuredClone(proposal));
  evidence.add(proposal.proposalId);for(const step of proposal.steps||[])evidence.add(step.id);
 }
 const writes=new Set();
 for(const change of delta.changes){
  if(![...WORLD_DOMAINS,...MIND_DOMAINS].includes(change.domain)||typeof change.subject!=='string'||!change.subject||typeof change.key!=='string'||!change.key||typeof change.value!=='string'||typeof change.previousValue!=='string')fail('状态变化结构无效');
  const sources=[...(change.sourceIds||[]),...(change.eventIndexes||[]).map(i=>delta.batch.events[i]?.id)];
  if(!sources.length||sources.some(id=>!id||!evidence.has(id)&&!authorEvidence(s,id,change.quote)))fail('状态变化缺少实际依据');
  const mental=MIND_DOMAINS.includes(change.domain),a=state.actors[change.subject];
  if(mental){const own=ownEvidence(state,change.subject);if(!a||sources.some(id=>!own.has(id)))fail('人物认识引用了本人未取得的资料','narrative_identity_denied');}
  if(delta.passage&&(!change.quote||!delta.passage.content.includes(change.quote)))fail('标准片段状态变化缺少正文原句');
  const address=JSON.stringify([change.domain,change.subject,change.key]);if(writes.has(address))fail('同一候选对同一状态有冲突写入');writes.add(address);
  const bucket=mental?a.mind[change.domain]:state.world[change.domain],slot=JSON.stringify([change.subject,change.key]);
  const previous=bucket[slot]?.value??'';
  const initialPersonalRevision=mental&&!Object.hasOwn(bucket,slot)&&change.previousValue&&a.baseline.some(f=>sources.includes(f.id)&&f.text.includes(change.previousValue));
  if(previous!==change.previousValue&&!initialPersonalRevision)fail('状态前值已变化','narrative_state_stale');
  bucket[slot]={id:delta.id+':'+address,subject:change.subject,key:change.key,value:change.value,sourceIds:sources,revision:state.revision+1};
 }
 if(delta.metadata.lifecycle?.scope==='chapter')state.narration.chapterStatus=delta.metadata.lifecycle.chapterEnded?'enacted':'in_progress';
 if(delta.passage)state.narration.passages.push({id:delta.passage.id,hash:digest(delta.passage.content),sourceDeltaId:delta.id});
 state.journal.push(structuredClone(delta));state.revision++;return state;
}
function mentalChanges(ref,proposal,state,agencyVersion){
 const transient=c=>agencyVersion===2&&['emotion','intention'].includes(c.domain)&&c.key==='current';
 const changes=(proposal.mentalChanges||[]).filter(c=>!transient(c)).map(c=>{
  const actor=state?.actors[ref],slot=JSON.stringify([ref,c.key]);
  // The new observation is the reason to revise an old belief. Its prior value
  // may still be in this actor's curated baseline, rather than a structured
  // slot. Bind that exact, already-delivered baseline as prior evidence; do not
  // require the actor to repeat its ID alongside the new observation.
  const previous=actor&&c.previousValue&&!Object.hasOwn(actor.mind[c.domain]||{},slot)?actor.baseline.filter(f=>f.text.includes(c.previousValue)).map(f=>f.id):[];
  return {...c,subject:ref,eventIndexes:[],sourceIds:[...new Set([...c.sourceIds.map(id=>id==='self_choice'?proposal.proposalId:id),...previous])]};
 });
 for(const [domain,value]of agencyVersion===2?[]:[['emotion',proposal.emotion],['intention',proposal.privateIntent]])if(value?.trim()&&!changes.some(c=>c.domain===domain&&c.key==='current')){
  const previous=state?.actors[ref]?.mind[domain]?.[JSON.stringify([ref,'current'])]?.value||'';
  if(value!==previous)changes.push({domain,subject:ref,key:'current',value,previousValue:previous,sourceIds:[proposal.proposalId],eventIndexes:[]});
 }
 return changes;
}
function actorView(s,ref){
 const state=s.narrativeState,a=state?.actors[ref];if(!a)fail('角色不属于个人状态','narrative_identity_denied');
 const personal=f=>({id:f.id,text:f.text,sourceStatus:'historical_personal_baseline'});
 const packet={self:{handle:a.handle,facts:(s.participants.find(p=>p.characterRef===ref)?.selfFacts||a.baseline).map(personal)},subjectiveBaseline:(s.participants.find(p=>p.characterRef===ref)?.subjectiveBaseline||a.baseline).map(personal),currentSituation:{newPerceptionIds:a.perceptions.slice(-12).map(p=>p.id)},currentMentalState:Object.fromEntries(Object.entries(a.mind).map(([domain,slots])=>[domain,Object.fromEntries(Object.values(slots).map(entry=>[entry.key,{key:entry.key,value:entry.value}]))])),perceptions:a.perceptions.slice(-20).map(({id,channel,kind,description,subjectHandle})=>({id,channel,kind,description,subjectHandle})),ownResponsesAndResults:a.choices.slice(-4).map(p=>({proposalId:p.proposalId,steps:p.steps,emotion:p.emotion,privateIntent:p.privateIntent,...(s.agencyVersion===1&&p.decision?{decision:structuredClone(p.decision)}:{})})),viewBinding:digest({branch:s.id,revision:state.revision,ref,actor:a,policy:state.policyVersion}),viewVersion:1};
 // Private indexes contain only already deliverable information. In particular
 // an unknown ID and another actor's real ID have the same denial response.
 if(require('./roleplayAgency').lean(s)){packet.currentMentalState=require('./roleplayAgency').mindForInput(packet.currentMentalState);packet.ownResponsesAndResults=packet.ownResponsesAndResults.map(require('./roleplayAgency').choiceForInput);}
 packet.readable={knownHandles:[...new Set([a.handle,...a.perceptions.map(p=>p.subjectHandle),...a.choices.flatMap(p=>(p.steps||[]).map(step=>step.target))].filter(h=>typeof h==='string'&&/^人物\d+$/u.test(h)))],perceptionCount:a.perceptions.length,perceptions:a.perceptions.slice(-20).map(p=>({id:p.id,channel:p.channel,kind:p.kind,description:p.description.slice(0,160)})),choiceCount:a.choices.length,baselineIds:a.baseline.map(f=>f.id)};
 return packet;
}
function readActor(s,ref,request){
 const packet=actorView(s,ref);if(request.binding!==packet.viewBinding||!Number.isSafeInteger(request.cursor)||request.cursor<0||!['perceptions','choices','baseline'].includes(request.kind))fail('个人资料不存在或不可读','narrative_identity_denied');
 const a=s.narrativeState.actors[ref],values=request.kind==='perceptions'?a.perceptions.map(({id,channel,kind,description,subjectHandle})=>({id,channel,kind,description,subjectHandle})):request.kind==='choices'?a.choices:a.baseline.map(f=>({id:f.id,text:f.text}));
 const page=values.slice(request.cursor,request.cursor+20);return {binding:packet.viewBinding,kind:request.kind,records:structuredClone(require('./roleplayAgency').lean(s)&&request.kind==='choices'?page.map(require('./roleplayAgency').choiceForInput):page),nextCursor:request.cursor+20<values.length?request.cursor+20:null};
}
function directorView(s){const n=s.narrativeState;return {version:n.version,revision:n.revision,world:structuredClone(n.world),cast:Object.values(n.actors).map(a=>({characterRef:a.characterRef,name:a.name,handle:a.handle})),recentEvents:n.journal.slice(-4).flatMap(j=>j.batch.events),recentScheduling:s.rounds.filter(r=>r.resolved).slice(-6).map(r=>({number:r.number,active:r.active,scene:r.sceneAfter,pacing:r.pacingAssessment})),sources:(s.sources||[]).filter(x=>x.hash!=null).map(x=>({resourceRef:x.resourceRef})),narration:structuredClone(n.narration)};}
function replayParticipants(s,journal){
 const refs=new Set((s.initialNarrativeParticipants||s.participants||[]).map(p=>p.characterRef)),seedIds=new Set((s.narrativeSeed?.journal||[]).map(j=>j.id));
 for(const entry of journal)if(!seedIds.has(entry.id))for(const p of entry.admissions)refs.add(p.characterRef);
 return refs;
}
function rebuild(s){
 const saved=s.narrativeState,replay={...s,sources:structuredClone(saved.sources)},initial=s.initialNarrativeParticipants||s.participants||[];
 let n=create(replay,s.narrativeSeed);register(n,initial);const active=new Set(initial.map(p=>p.characterRef)),seedIds=new Set(n.journal.map(j=>j.id));
 for(const j of saved.journal){if(seedIds.has(j.id))continue;const participants=(s.participants||initial).filter(p=>active.has(p.characterRef));n=project({...replay,participants,narrativeState:n},j);for(const p of j.admissions)active.add(p.characterRef);}
 return n;
}
function rewind(s,fromRound){if(!enabled(s))return;const saved=s.narrativeState;s.narrativeState={...saved,journal:saved.journal.filter(j=>j.round<fromRound)};s.narrativeState=rebuild(s);const active=replayParticipants(s,s.narrativeState.journal);s.participants=s.participants.filter(p=>active.has(p.characterRef));s.pendingNarrative={};}
function invalidateUnpublished(s,reason){
 const pending=s.rounds.filter(r=>r.number>s.round);if(!pending.length)return;
 s.invalidations=[...(s.invalidations||[]),{reason,unpublishedRounds:structuredClone(pending),acceptedStateRevision:s.narrativeState.revision}];
 s.rounds=s.rounds.filter(r=>r.number<=s.round);s.pendingNarrative={};s.forcePrepareOnNextRound=true;
 for(const key of Object.keys(s.outputs))if(/^(direct|actor|resolve|resolution-review|personal-input-review|local-routing|actor-repair):/u.test(key)&&Number(key.split(':')[1])>s.round){delete s.outputs[key];if(s.outputBindings)delete s.outputBindings[key];}
 // Already accepted external changes remain facts. Only unaccepted proposals
 // and their cached judgments lose publication authority in the new contract.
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
module.exports={projectNarrativeRecords,WORLD_DOMAINS,MIND_DOMAINS,enabled,identity,create,register,prepare,project,actorView,readActor,directorView,mentalChanges,rebuild,rewind,invalidateUnpublished,digest,compatible,assertCompatible,implementationHash};
