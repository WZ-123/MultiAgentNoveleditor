'use strict';
// Test-harness orchestration only. A reviewed chapter can have an open story
// situation; prose completion must never rewrite the accepted enactment state.
const assert=require('node:assert/strict');
const {classify}=require('../src/main/codex-runtime/inferencePolicy');
const complete=output=>output?.chapterComplete===true&&output.reviewPassed===true&&typeof output.content==='string'&&output.content.trim().length>0;
const nativeComplete=s=>s.status==='ready'&&Boolean(s.postwrite?.content||s.candidate?.contents?.[s.chapterResourceRef]);
async function continueWithProse({session:s,executeBatch,draft,checkpoint,now=Date.now,enactmentDeadline,totalDeadline,isCancelled=()=>false,maxBatches=4,maxIntermediateChecks=2}){
 assert(Number.isFinite(enactmentDeadline)&&Number.isFinite(totalDeadline)&&enactmentDeadline<=totalDeadline);
 assert(Number.isInteger(maxIntermediateChecks)&&maxIntermediateChecks>=0&&maxIntermediateChecks<=2);
 let output=null,enactmentError=null,intermediateChecks=0,lastDraftedRevision=null,quotaExhausted=false;const checks=[];
 const runDraft=async phase=>{
  if(now()>=totalDeadline||isCancelled())return;
  const before={round:s.round,revision:s.narrativeState?.revision};
  const row={phase,acceptedRounds:before.round,stateRevision:before.revision,deadlineAt:totalDeadline};checks.push(row);
  try{output=await draft({phase,deadlineAt:totalDeadline});lastDraftedRevision=before.revision;row.chapterComplete=complete(output);row.needsEnactment=output?.needsEnactment||null;
   // Writer feedback concerns missing future actions, never permission to
   // replace the existing prefix or pretend its preferred ending is mandatory.
   if(output?.needsEnactment){s.feedback||=[];s.feedback.push('作者依据当前已接受'+s.round+'轮指出的材料缺口（可调整创作意见，不是已发生事实或强制人物终点）：'+output.needsEnactment);s.forcePrepareOnNextRound=true;}
  }catch(error){row.error={message:error.message,code:error.code};quotaExhausted=classify(error)==='quota';}
  assert.equal(s.round,before.round,'prose assessment must not alter accepted rounds');assert.equal(s.narrativeState?.revision,before.revision,'prose assessment must not publish story state');
  await checkpoint();
 };
 for(let batch=0;batch<maxBatches&&now()<enactmentDeadline&&!isCancelled()&&!quotaExhausted;batch++){
  try{await executeBatch();}catch(error){enactmentError={message:error.message,code:error.code};if(now()<enactmentDeadline&&!isCancelled())throw error;}
  await checkpoint();
  if(classify({code:s.errorCode,message:s.error||''})==='quota'){quotaExhausted=true;break;}
  if(enactmentError||s.ended||nativeComplete(s)||isCancelled())break;
  if(s.status!=='paused'||!['round_budget','chapter_length'].includes(s.pauseReason))break;
  if(s.pauseReason==='round_budget'&&intermediateChecks<maxIntermediateChecks&&now()<enactmentDeadline){intermediateChecks++;await runDraft('intermediate');if(complete(output))break;}
 }
 // Reserve is real authoring time, including after the acting controller was
 // cancelled at its own earlier deadline. Never reset the total deadline.
 if(!quotaExhausted&&!nativeComplete(s)&&!complete(output)&&now()<totalDeadline&&!isCancelled()&&lastDraftedRevision!==s.narrativeState?.revision)await runDraft('final');
 return {output,checks,intermediateChecks,enactmentError,quotaExhausted,chapterComplete:complete(output)||nativeComplete(s),enactmentEnded:s.ended===true,cancelled:isCancelled(),totalDeadline};
}
module.exports={continueWithProse,complete,nativeComplete};
