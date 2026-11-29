'use strict';
const crypto=require('node:crypto');
const {contractError}=require('./contracts');
const {classify}=require('./inferencePolicy');
function allowed(prior,target,{authorized=false}={}){
 return authorized&&prior.protocolVersion===7&&prior.narrativeState?.version===1&&classify({code:prior.errorCode,message:prior.error})==='quota'&&prior.routeIdentity?.modelId==='k3.1-pro'&&target?.modelId==='gpt-6.1-sol'&&target?.effort==='medium'&&!prior.modelHandoff;
}
function fork(prior,{ownerRunId,userMessageId,target,authorized=false}){
 if(!allowed(prior,target,{authorized}))throw contractError('没有兼容且已授权的额度切换检查点','narrative_handoff_denied');
 const s=structuredClone(prior);s.id=crypto.randomUUID();s.ownerRunId=ownerRunId;s.userMessageId=userMessageId;s.generation=(prior.generation||0)+1;s.revision=0;
 s.routeIdentity=structuredClone(target);s.narrativeState.branchId=s.id;
 s.modelHandoff={from:structuredClone(prior.routeIdentity),to:structuredClone(target),trigger:'quota',sourceSessionId:prior.id,stateRevision:prior.narrativeState.revision,at:new Date().toISOString()};
 s.continuationOf={sessionId:prior.id,round:prior.round,eventCount:prior.events.length};
 s.rounds=s.rounds.filter(r=>r.resolved);s.outputs={};s.outputBindings={};s.pendingNarrative={};s.narrativeReviews={};s.writerDialogue=null;s.pendingReadHistory=[];s.creationBinding=null;s.composition=null;s.candidate=null;s.postwrite=null;s.automaticRevisionCount=0;
 s.initialScene=prior.initialScene||prior.outputs.setup?.scene||'';s.status='running';s.error=null;s.errorCode=null;s.errorKind=null;s.pauseReason=null;
 s.calls=s.calls.map(c=>({...c,historicalModel:c.modelId||prior.routeIdentity.modelId}));
 s.historyNotice='额度耗尽后以新执行身份继续已核验状态；未提交提案、旧输出缓存和批准均不继承。';return s;
}
module.exports={allowed,fork};
