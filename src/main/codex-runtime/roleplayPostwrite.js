'use strict';
const postwrite=require('./postwrite');
const jobs=require('./narrativeReviewJobs');
const {hash,contractError}=require('./contracts');
// Review and revision consume the writer's permission-filtered snapshot. Raw
// cards, other actors' private knowledge and composition never become memory.
async function run({service,run,s,snap,controller,live,checkpoint,setPhase,write}){
 const current=async()=>{live();if(require('./roleplayCreation').snapshot(s,snap.input.cast).binding!==snap.binding)throw contractError('写后处理依据已变化','roleplay_sources_changed');};
 const state=s.postwrite;
 const persist=async()=>{s.automaticRevisionCount=(state.budgetBase||0)+state.revisionCount;await checkpoint();};
 await postwrite.run({state,assertCurrent:live,checkpoint:persist,requireRevision:s.protocolVersion!==7,maxRevisions:Math.max(0,2-(state.budgetBase||0)),
  review:async()=>{
   await current();await setPhase('reviewing');
   const sources=[{resourceRef:s.chapterResourceRef,kind:'chapter',hash:hash(state.content),content:state.content},...snap.input.referenceContext.sharedSources.filter(x=>x.resourceRef==='style:memory')];
   const bundle={protocolVersion:5,craftVersion:require('./fictionCraft').version,targets:[s.chapterResourceRef],sources,citations:jobs.citationCatalogue(sources),taskConstraints:s.taskConstraints,requestText:s.requestText,taskRequestText:s.requestText,priorFindings:[],roleplay:{writerView:s.protocolVersion===7?require('./roleplayCreation').packet(snap):snap.input},previousDrafts:s.craftContract?.version>=3&&state.revisions?.length?[{contents:{[s.chapterResourceRef]:state.revisions.at(-1).previousContent||state.initialContent||state.content}}]:[],previousPostwriteReview:state.reviews.at(-1)?.report||null};
   const key='postwrite-review:'+require('./roleplayCreation').digest({binding:snap.binding,content:state.content,previous:bundle.previousPostwriteReview,previousDrafts:bundle.previousDrafts,craftVersion:bundle.craftVersion});
   let report=s.outputs[key];
   if(!report){const response=await service.runOneShot({text:jobs.reviewInput(bundle)+'\n上一版写后审查（仅核对本版实际效果，不提高标准）：'+JSON.stringify(bundle.previousPostwriteReview),identityInstructions:require('./executionPrinciples').narrativeReviewInstructions,outputSchema:jobs.makeReviewSchema(bundle),readOnly:true,isolatedIdentity:true,purpose:'writing_candidate_review',parentRunId:run.runId,route:run.route,abortSignal:controller.signal,onStarted:async execution=>{live();s.calls.push({key,...execution});await checkpoint();}});await current();report=jobs.resolveReview(JSON.parse(response.text),bundle);s.outputs[key]=report;await checkpoint();}
   return {report,bodyHash:hash(state.content)};
  },
  revise:async reviewed=>{
   await current();await setPhase('revising');
   const old=state.content,key='postwrite-writer:'+require('./roleplayCreation').digest({binding:snap.binding,content:old,review:reviewed,round:state.revisionCount});
   const value=await write(snap,key,{previousProse:old,postwrite:{instructions:postwrite.instructions,review:reviewed.report}});await current();
   if(value.needsReplay){s.needsReplay=true;s.replayFromRound=value.fromRound||null;throw contractError(value.feedback||'写后修订需要重演，保留旧稿等待反馈','postwrite_replay_required');}
   if(!value.content?.trim())throw contractError('写后修订没有返回完整正文','roleplay_empty_author');
   state.content=value.content;
   return {content:value.content,previousContent:old,bodyHash:hash(value.content),unchanged:value.content.trim()===old.trim()};
  }});
 // Necessary revisions share the existing two-revision automatic budget.
 s.automaticRevisionCount=(state.budgetBase||0)+state.revisionCount;
}
module.exports={run};
