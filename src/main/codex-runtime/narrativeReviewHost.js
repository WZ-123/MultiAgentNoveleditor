'use strict';

const crypto = require('node:crypto');
const { narrativeReviewInstructions } = require('./executionPrinciples');
const { requiresRoleplayCandidate } = require('./writingScope');
const { makeReviewSchema, pendingReviewJobs, readReviewSource, resolveReview, reviewInput, reviewScope } = require('./narrativeReviewJobs');
const { jsonDigest: digest } = require('../jsonDigest');

async function sourcesCurrent(bundle,entry) {
  return (await Promise.all(bundle.sources.map(async source=>{
    const actual=await readReviewSource(entry,source.resourceRef);
    return actual?.sourceHash===source.hash&&(actual.kind==='style'?require('../import/styleProfile').contextProfile(actual.content).content:actual.content)===source.content;
  }))).every(Boolean);
}
function attachJobHost(service) {
  const running=new Map();let scanning=false,stopped=false;
  const timer=setInterval(async()=>{
    for(const {controller,parent} of running.values())if(service.activeRuns.get(parent.runId)!==parent||parent.interruptionRequested||parent.finalizing)controller.abort();
    if(stopped||scanning||!service.activeRuns.size)return;scanning=true;
    try {
      for await (const { key, job, publish, discard } of pendingReviewJobs(running)) {
        const parent=service.activeRuns.get(job.runId);
        if(!parent?.entry||parent.interruptionRequested||parent.finalizing)continue;
        if(job.kind==='candidate') {
          if(digest({runId:job.runId,preparationId:job.preparationId,revision:job.revision})!==key)continue;
          const controller=new AbortController();
          const execution={controller,parent,operation:null};running.set(key,execution);
          execution.operation=(async()=>{
            const live=()=>!stopped&&!controller.signal.aborted&&service.activeRuns.get(parent.runId)===parent&&!parent.interruptionRequested&&!parent.finalizing;
            try {
              const stored=await require('../store/chatRuns').get(parent.runId);
              const material=stored?.writingPreparations?.[job.preparationId];
              if(!material||material.revision!==job.revision||material.novelId!==parent.entry.id)throw new Error('候选版本已变化');
              await service._syncDeclaredRequirements(parent);
              parent.taskConstraints=await require('./writingScope').bindCandidateScope(parent.entry,parent.taskConstraints,{participantCharacterRefs:material.participantCharacterRefs,resourceRefs:material.expectedResources.map(item=>item.resourceRef)});
              if(material.narrativePerspective)parent.taskConstraints.narrativePerspective=material.narrativePerspective;
              const frozenReview=await require('./writingPreparationStage').reviewForCommit(parent,{preparationId:job.preparationId,revision:job.revision});
              if(frozenReview){if(live())await publish({ok:true,key,review:frozenReview});return;}
              if(material.expectedResources.some(r=>r.resourceRef.startsWith('chapter:'))&&!requiresRoleplayCandidate(parent,material.expectedResources.map(r=>r.resourceRef))&&require('./writingPreparationStage').resetFinishedStage(service,parent)){
                const stage=require('./writingPreparationStage');
                const brief = parent.ordinaryBrief;
                const input = require('./ordinaryWriting').preparationInput(
                  {text: parent.requestText, editorContext: brief?.editor, continuation: brief?.continuation},
                  parent, brief?.conversation || [], brief?.writingGuidance || [],
                );
                const prepared=await stage.prepareStage(service,parent,{...input,existingCandidate:material,abortSignal:controller.signal});
                if(!live())return;
                // The tool returns the final frozen patch, never the pre-pass
                // bytes. It joins the normal native approval/readback path.
                await stage.commitInput(service,parent);
                const report=parent.reviewSubmission.report;
                const review={status:'completed',decision:'ready',summary:report.readingAssessment?.rationale||'全文修订及复审已完成，交用户审阅。',report,dependencies:parent.preparationStage.dependencies,preparedCandidate:prepared};
                if(live())await publish({ok:true,key,review});
                return;
              }
              const {canonicalCandidate}=require('../mcp/mutationService');
              const {hash}=require('./contracts');
              const evidence=material.expectedResources.map(expected=>{
                const before=parent.workspace.snapshots.get(expected.resourceRef);
                const after=canonicalCandidate(expected.resourceRef,material.contents[expected.resourceRef]);
                return {resourceRef:expected.resourceRef,mode:before?'replace':'create',beforeHash:before?.sourceHash||hash(null),afterHash:hash(after),beforeContent:before?.content||'',afterContent:after};
              });
              const review=await require('./candidateDelivery').reviewNativeCandidate(service,parent,evidence,{controller});
              if(live())await publish({ok:true,key,review});
            }catch(error){if(live())await publish({ok:false,key,error:error.message});}
            finally{running.delete(key);if(!live())await discard();}
          })().catch(()=>{});
          continue;
        }
        if(digest({runId:job.runId,bundle:job.bundle})!==key)continue;
        if(job.bundle.taskConstraints?.intentBinding?.version===4&&job.bundle.taskConstraints.intentBinding.status==='declared')await service._syncDeclaredRequirements(parent);
        const parentIsLive=()=>!stopped&&service.activeRuns.get(parent.runId)===parent&&!parent.interruptionRequested&&!parent.finalizing;
        if(!parentIsLive())continue;
        const {refs}=reviewScope({...parent,savedResources:parent.committedResources});
        // Freeze the request, not the growing notification transcript. A late
        // successful read may add context; it cannot invalidate unchanged input.
        const metadataMismatch=job.bundle.sources.some(source=>!refs.includes(source.resourceRef))
          ||digest(job.bundle.taskConstraints)!==digest(parent.taskConstraints)
          ||digest(job.bundle.priorMemories)!==digest(parent.memoryBaselines||{});
        let rejectionCode=metadataMismatch?'review_sources_changed':null;
        if(!metadataMismatch) {
          try {
            const sourcesAreCurrent=await sourcesCurrent(job.bundle,parent.entry);
            if(!sourcesAreCurrent) {
              rejectionCode='review_sources_changed';
            }
          } catch(error) {
            if(error.code==='review_required_source_missing'||error.code==='review_source_read_failed') {
              rejectionCode=error.code;
            } else {
              throw error;
            }
          }
        }
        if(!parentIsLive())continue;
        if(rejectionCode!==null) {
          await publish({ok:false,key,error:rejectionCode});
          continue;
        }
        const actual=job.bundle;
        const controller=new AbortController();
        const isLive=()=>!controller.signal.aborted&&parentIsLive();
        const assertLive=()=>{if(!isLive())throw Object.assign(new Error('语义审查已取消'),{code:'narrative_review_cancelled'});};
        const execution={controller,parent,operation:null};running.set(key,execution);
        parent.narrativeReview={status:'running',key,readOnly:true};service._emitEvent({type:'narrative_review_started',runId:parent.runId,conversationId:parent.conversationId});
        // Do not await from the serial notification queue: the separate read-only
        // response must be able to receive its own native notifications.
        execution.operation=(async()=>{
          try {
            const reviewBundle={...actual,ordinaryBrief:parent.ordinaryBrief,priorFindings:(parent.reviewFindings||[]).map(({sourceSnapshots,...finding})=>finding)};
            const response=await service.runOneShot({text:reviewInput(reviewBundle),identityInstructions:narrativeReviewInstructions,outputSchema:makeReviewSchema(reviewBundle),abortSignal:controller.signal,readOnly:true,purpose:'narrative_review',parentRunId:parent.runId,route:parent.route});
            assertLive();
            const report=resolveReview(JSON.parse(response.text),actual);report.coveredResourceRefs=actual.targets;
            for(const finding of report.issues||[]) {
              finding.issueId='content:review:'+crypto.randomUUID();
              delete finding.sourceKey;
              finding.status='open';finding.resolution=null;
            }
            const assessedIds=new Set();
            for(const resolution of report.resolutions||[]) {
              const previous=(parent.reviewFindings||[]).find(issue=>issue.issueId===resolution.issueId);
              if(!previous)throw new Error('review_resolution_unknown');
              if(assessedIds.has(previous.issueId))throw new Error('review_issue_disposition_conflict');
              assessedIds.add(previous.issueId);
              report.issues.push({...previous,severity:previous.requestedSeverity,status:resolution.kind==='unresolved'?'open':'closed',evidence:resolution.evidence,resolution:resolution.kind==='unresolved'?null:{kind:resolution.kind,explanation:resolution.explanation,changes:resolution.changes}});
            }
            if(!await sourcesCurrent(actual,parent.entry))throw new Error('review_sources_changed');
            assertLive();
            const deliveries=actual.sources.map(source=>({type:'reviewSourceDelivery',origin:'host',id:key+':'+source.resourceRef,status:'completed',result:{structuredContent:{resourceRef:source.resourceRef,hash:source.hash,mode:'content',offset:0,content:source.content}}}));
            const assessed=await require('./reviewLedger').assessReview(parent.entry,{...parent,items:[...parent.items,...deliveries],text:'```json\n'+JSON.stringify(report)+'\n```',resolutionAuthority:'independent_review'});
            if(!await sourcesCurrent(actual,parent.entry))throw new Error('review_sources_changed');
            assertLive();
            parent.items.push(...deliveries);
            parent.reviewFindings=require('./reviewLedger').mergeReviewFindings(parent.reviewFindings,assessed);
            parent.reviewSubmission={report,coverageHashes:assessed.coverageHashes,itemId:key,origin:'host_readonly_analysis',protocolVersion:4};
            parent.narrativeReview={status:'completed',key,readOnly:true,protocolVersion:actual.protocolVersion,threadId:response.threadId,turnId:response.turnId,modelId:response.modelId};
            await service._checkpointRun(parent.runId);
            assertLive();
            await publish({ok:true,key,report,sourceDeliveryItems:deliveries,coverageHashes:assessed.coverageHashes,threadId:response.threadId,turnId:response.turnId,modelId:response.modelId});
          }catch(error){if(isLive()){parent.narrativeReview={status:'failed',key,readOnly:true,error:error.message};await publish({ok:false,key,error:error.message});}}
          finally {
            running.delete(key);
            if(isLive())service._emitEvent({type:'narrative_review_completed',runId:parent.runId,conversationId:parent.conversationId});
            else await discard();
          }
        })().catch(()=>{});
      }
    }catch(error){if(!stopped&&error.code!=='ENOENT')service.emit('narrativeReviewError',error)}finally{scanning=false;}
  },100);timer.unref?.();
  return ()=>{stopped=true;clearInterval(timer);for(const {controller} of running.values())controller.abort();return Promise.allSettled([...running.values()].map(execution=>execution.operation));};
}

module.exports = { attachJobHost };
