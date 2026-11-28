'use strict';

const { readResource } = require('../mcp/novelResources');
const { contractError } = require('./contracts');
const narrative = require('./narrativeState');

function sourceDependencies(s) {
 const deferred=new Set(s.context?.deferredChapterRefs||[]);
 const consumed=new Set(s.consumedSources||[]);
 return (s.sources||[]).filter(source=>!deferred.has(source.resourceRef)||consumed.has(source.resourceRef)||source.resourceRef===s.chapterResourceRef);
}
async function matchesSource(source,entry) {
 const actual=await readResource(entry,source.resourceRef).catch(error=>{if(error.code==='ENOENT'||error.details?.reason==='resource_not_found')return null;throw error;});
 return (actual?.sourceHash||null)===(source.hash||null);
}
function* retainedSourceDependencies(s){
 const pending=[s];
 while(pending.length){
  const session=pending.pop();
  yield* sourceDependencies(session);
  for(const theatre of session.theatres||[])if(theatre.session)pending.push(theatre.session);
 }
}
async function currentSources(s,entry){
 const expected=new Map();
 for(const source of retainedSourceDependencies(s)){
  const prev=expected.get(source.resourceRef);
  if(prev&&prev.hash!==source.hash)return false;
  expected.set(source.resourceRef,source);
 }
 for(const source of expected.values())if(!await matchesSource(source,entry))return false;
 return true;
}
async function consumeSources(s,entry,documents) {
 const deferred=new Set(s.context?.deferredChapterRefs||[]);
 const refs=new Set(documents.filter(doc=>deferred.has(doc.resourceRef)).map(doc=>doc.resourceRef));
 if(!refs.size)return;
 for(const ref of refs){
  const frozen=s.sources.find(source=>source.resourceRef===ref);
  if(!frozen||!await matchesSource(frozen,entry))throw contractError('补读原文已偏离会话冻结版本：'+ref, 'roleplay_sources_changed');
 }
 s.consumedSources=[...new Set([...(s.consumedSources||[]),...refs])];
}
function sourceBoundary(s){
 return {
  sources:s.sources.map(({resourceRef,hash})=>({resourceRef,hash})),
  consumedSources:[...(s.consumedSources||[])],
  deliveryIds:(s.sourceDeliveries||[]).map(receipt=>receipt.id),
  actorRefs:s.context.actors.map(actor=>actor.characterRef),
  sharedSourceRefs:s.context.sharedSources.map(source=>source.resourceRef),
 };
}
function restoreReplaySourceBoundary(s,item,child){
 if(!narrative.enabled(s))return;
 const boundary=item.sourceBoundary;
 let retainedIds;
 if(boundary){
  const retainedDependencies=new Set([...boundary.consumedSources,...(child.consumedSources||[])]);
  const refreshRefs=new Set((s.consumedSources||[]).filter(ref=>!retainedDependencies.has(ref)));
  for(const session of [s,child]){
   const shared=new Set(session===s?boundary.sharedSourceRefs:session.context.sharedSources.map(source=>source.resourceRef));
   session.replayRefreshSourceRefs=(session.context.deferredChapterRefs||[]).filter(ref=>refreshRefs.has(ref)&&shared.has(ref)&&ref!==session.chapterResourceRef);
  }
  s.sources=structuredClone(boundary.sources);
  s.consumedSources=[...boundary.consumedSources];
  retainedIds=new Set(boundary.deliveryIds);
  const actors=new Set(boundary.actorRefs),shared=new Set(boundary.sharedSourceRefs);
  s.context={...s.context,actors:s.context.actors.filter(actor=>actors.has(actor.characterRef)),sharedSources:s.context.sharedSources.filter(source=>shared.has(source.resourceRef))};
 }else{
  // Older checkpoints cannot attribute parent writer reads to a specific side
  // of this boundary. Keep frozen dependencies but only retain provable receipts.
  retainedIds=new Set(s.theatres.slice(0,s.theatres.indexOf(item)).flatMap(previous=>(previous.session.sourceDeliveries||[]).map(receipt=>receipt.id)));
 }
 const acceptedReviews=new Set(child.narrativeState.journal.map(entry=>'state-review:'+entry.hash));
 const droppedExecutions=new Set(child.calls.filter(call=>call.invalidated||call.key?.startsWith('state-review:')&&!acceptedReviews.has(call.key)).map(call=>call.runId).filter(Boolean));
 const childReceipts=child.sourceDeliveries||[];
 const parentReceipts=s.sourceDeliveries||[];
 child.sourceDeliveries=childReceipts.filter(receipt=>!droppedExecutions.has(receipt.executionRunId));
 s.sourceDeliveries=parentReceipts.filter(receipt=>retainedIds.has(receipt.id));
 const childRetainedIds=new Set(child.sourceDeliveries.map(receipt=>receipt.id));
 s.retiredSourceDeliveryIds=[...new Set([...(s.retiredSourceDeliveryIds||[]),
  ...parentReceipts.filter(receipt=>!retainedIds.has(receipt.id)&&!childRetainedIds.has(receipt.id)).map(receipt=>receipt.id),
  ...childReceipts.filter(receipt=>!childRetainedIds.has(receipt.id)).map(receipt=>receipt.id),
 ])];
}
async function refreshReplaySources(s,entry){
 if(!s.replayRefreshSourceRefs?.length)return;
 const updated=new Map();
 for(const resourceRef of s.replayRefreshSourceRefs){
  const actual=await readResource(entry,resourceRef).catch(error=>{
   if(error.code==='ENOENT'||error.details?.reason==='resource_not_found')return null;
   throw error;
  });
  updated.set(resourceRef,actual?{...actual,hash:actual.sourceHash,mode:'content',offset:0}:{resourceRef,kind:'chapter',mode:'content',exists:false,hash:null,content:null});
 }
 s.sources=s.sources.map(source=>updated.has(source.resourceRef)?{resourceRef:source.resourceRef,hash:updated.get(source.resourceRef).hash}:source);
 s.context.sharedSources=s.context.sharedSources.map(source=>updated.get(source.resourceRef)||source);
 if(s.theatres){
  for(const item of s.theatres)if(item.status==='running'&&item.sourceBoundary){
   const retained=new Set(s.sources.map(source=>source.resourceRef));
   item.sourceBoundary.sources=item.sourceBoundary.sources.map(source=>retained.has(source.resourceRef)&&updated.has(source.resourceRef)?{resourceRef:source.resourceRef,hash:updated.get(source.resourceRef).hash}:source);
  }
 }
 s.replayRefreshSourceRefs=[];
}

module.exports = { sourceDependencies, retainedSourceDependencies, currentSources, consumeSources, sourceBoundary, restoreReplaySourceBoundary, refreshReplaySources };
