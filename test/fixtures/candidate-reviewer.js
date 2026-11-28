'use strict';
// Explicit transport fixture for native storage/approval tests, never a quality
// evaluation. Real candidate feedback is verified separately with a provider.
module.exports = function installCandidateReviewer(service) {
  const original=service.runOneShot.bind(service);
  service.runOneShot=async args=>{
    const result=require('./fake-responses-server').candidateReviewFixture({text:{format:{schema:args.outputSchema}},input:args.text});
    return result ? {...result,modelId:'structural-review-fixture'} : original(args);
  };
};

module.exports.withHost = async function withCandidateHost(snapshot, entry, workspace, operation) {
  const parent={...snapshot,entry,workspace,taskConstraints:require('../../src/main/codex-runtime/taskLedger').normalizeTaskConstraints(snapshot.taskConstraints)};
  const host={activeRuns:new Map([[snapshot.runId,parent]]),preparationControllers:new Map(),_syncDeclaredRequirements:async()=>{},_checkpointRun:async()=>{},_emitEvent:()=>{},runOneShot:async options=>({...require('./fake-responses-server').candidateReviewFixture({text:{format:{schema:options.outputSchema}},input:options.text}),modelId:'structural-fixture'})};
  const stop=require('../../src/main/codex-runtime/narrativeReviewJobs').attachJobHost(host);
  try{return await operation(host);}finally{await stop();}
};
