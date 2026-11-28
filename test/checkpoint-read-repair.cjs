'use strict';
// Explicit, audited continuation for the two read-directory repairs. Not an
// automatic upgrade policy. The old artifact is never modified.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {acceptedSnapshot}=require('./checkpoint-prose.cjs');
function fork(prior,{authorized,sourceDirectory,ownerRunId,repairManifest}){
 assert.equal(authorized,true);acceptedSnapshot(prior);
 const old=require(path.join(sourceDirectory,'narrativeState.js')),current=require('../src/main/codex-runtime/narrativeState');
 old.assertCompatible(prior.narrativeState);assert.equal(old.implementationHash,repairManifest.from);assert.equal(current.implementationHash,repairManifest.to);
 for(const [name,pair]of Object.entries(repairManifest.files)){
  const hash=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  if(pair.before===null)assert(!fs.existsSync(path.join(sourceDirectory,name)));else assert.equal(hash(path.join(sourceDirectory,name)),pair.before);assert.equal(hash(path.join(__dirname,'../src/main/codex-runtime',name)),pair.after);
 }
 const replayView=structuredClone(prior);replayView.narrativeState.implementationHash=current.implementationHash;if(replayView.narrativeSeed){old.assertCompatible(prior.narrativeSeed);replayView.narrativeSeed.implementationHash=current.implementationHash;}const before=old.rebuild(prior),after=current.rebuild(replayView);before.implementationHash=after.implementationHash;assert.deepEqual(before,after);
 // Earlier setup froze perspective before later chat binding. Both engines
 // replay that metadata identically; retain the actual stored value verbatim.
 before.implementationHash=prior.narrativeState.implementationHash;before.narration.perspective=structuredClone(prior.narrativeState.narration.perspective);assert.deepEqual(before,prior.narrativeState);
 const s=structuredClone(prior);s.id=crypto.randomUUID();s.ownerRunId=ownerRunId;s.generation++;s.revision=0;
 s.narrativeState.implementationHash=current.implementationHash;if(s.narrativeSeed)s.narrativeSeed.implementationHash=current.implementationHash;s.narrativeState.branchId=s.id;
 s.continuationOf={sessionId:prior.id,round:prior.round,eventCount:prior.events.length};
 s.checkpointRepair={kind:'explicit-user-continuation-after-read-directory-repair',sourceSessionId:prior.id,from:repairManifest.from,to:repairManifest.to,acceptedRounds:prior.round,stateRevision:prior.narrativeState.revision,acceptedStateHash:old.digest(prior.narrativeState),replayEquivalent:true,preservedHistoricalPerspective:structuredClone(prior.narrativeState.narration.perspective),at:new Date().toISOString()};
 const acceptedPreparation=prior.narrativeState.journal.some(j=>j.key==='prepare:'+(prior.round+1)&&j.round===prior.round+1)?prior.rounds.find(r=>r.number===prior.round+1&&r.prepared):null;s.rounds=s.rounds.filter(r=>r.resolved);if(acceptedPreparation)s.rounds.push({number:acceptedPreparation.number,prepared:true,active:structuredClone(acceptedPreparation.active),directions:structuredClone(acceptedPreparation.directions||[]),directorDecision:acceptedPreparation.directorDecision,proposals:{}});s.outputs={};s.outputBindings={};s.pendingNarrative={};s.narrativeReviews={};s.writerDialogue=null;s.pendingReadHistory=[];s.creationBinding=null;s.composition=null;s.candidate=null;s.postwrite=null;s.automaticRevisionCount=0;s.forcePrepareOnNextRound=true;
 s.status='running';s.error=null;s.errorCode=null;s.errorKind=null;s.pauseReason=null;
 if(repairManifest.agencyVersion!=null){assert([1,require('../src/main/codex-runtime/roleplayAgency').version].includes(repairManifest.agencyVersion));assert.equal(repairManifest.actionBeatsVersion,1,'agency continuation must explicitly renew the action protocol');s.agencyVersion=repairManifest.agencyVersion;s.checkpointRepair.previousAgencyVersion=prior.agencyVersion||null;s.checkpointRepair.agencyVersion=s.agencyVersion;}
 if(repairManifest.actionBeatsVersion===1){s.actionBeatsVersion=1;s.checkpointRepair.previousInstructionVersion=s.instructionVersion;Object.assign(s,require('../src/main/codex-runtime/roleplayInstructions').instructionSnapshot(s,7));s.checkpointRepair.instructionVersion=s.instructionVersion;s.checkpointRepair.kind=repairManifest.agencyVersion?'explicit-user-agency-repair':'explicit-user-action-beat-repair';if(repairManifest.previousDraft){const content=fs.readFileSync(repairManifest.previousDraft.path,'utf8');assert.equal(crypto.createHash('sha256').update(content).digest('hex'),repairManifest.previousDraft.hash);s.partialDraft={content,stateRevision:s.narrativeState.revision};s.chapterCompletion={status:'incomplete',actual:require('../src/main/mcp/novelResources').bodyChineseCharacterCount(content),minimum:s.taskConstraints.minBodyCjk,maximum:s.taskConstraints.maxBodyCjk};}s.feedback.push('本次用户要求修复人物行动与普通动作过细的问题，从已接受'+prior.round+'轮续写完整第81回。原有'+prior.round+'轮事实与见闻完整保留；不重演。不以当前两个局部节点完成代替整回完成。普通背景服务按actionPolicy一并核验落实，关键决定由本人生成。遵守既有4100至6200汉字目标并形成整回结构，不能以千字短稿、流水账或重复描写交差。旧Kimi提案可调整，不能当既成事实或强加人物选择。');}
 if(repairManifest.writerFeedback)s.feedback.push(repairManifest.writerFeedback);
 if(repairManifest.visibilityRepair){const bytes=fs.readFileSync(repairManifest.visibilityRepair.path);assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'),repairManifest.visibilityRepair.hash);const repair=JSON.parse(bytes);assert.equal(repair.published,false);assert.deepEqual(s.events.find(e=>e.id===repair.eventId),repair.evidence);s.pendingVisibilityRepair=repair;}
 const recipients=require('../src/main/codex-runtime/narrativeRuntime').responseContinuation(s);if(recipients.length){s.rounds.at(-1).responseGrace={recipients};s.rounds.at(-1).nextActiveCharacterRefs=recipients;s.forcePrepareOnNextRound=false;s.checkpointRepair.recipientReaction=recipients;}
 s.feedback.push('本次用户明确要求从已核验'+prior.round+'轮继续，先产出正文。前'+prior.round+'轮与已发生事实保留，不重建不重演。送信者过去的身份、来处不明，不能由导演代答或捏造旧事；不要继续围绕同一未知消息空转盘问。通过当前合法机会与人物自主行动落实后果，允许有实际作用的跨场景安排。场景结束与整章完成分开判断，不以微动作和等待填充。');
 return s;
}
module.exports={fork};
