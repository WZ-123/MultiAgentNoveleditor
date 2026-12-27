'use strict';
const { contextResources } = require('./readEvidence');

// A small handoff adapter for the existing run, one-shot executor and patch
// preparation tool. No candidate store, scheduler, approval or writer lives here.
const { requiresRoleplayCandidate } = require('./writingScope');
const { contractError, hash } = require('./contracts');
const runs = require('../store/chatRuns');
const { readResource } = require('../mcp/novelResources');

async function prepareStage(service, run, { text, outputSchema, reviewCandidate=false, allowRevision=false, existingCandidate=null, abortSignal=null }) {
  text = require('../import/characterFactPolicy').CHAT_CHARACTER_FACT_POLICY + '\n' + text + '\nwritingContract（仅用于创作及内部两遍复检，不输出检查过程）：'+JSON.stringify(require('./fictionCraft').contract);
  if (run.turnId&&!existingCandidate || run.preparationStage) throw contractError('候选阶段只能在原生提交开始前执行一次', 'preparation_stage_started');
  const stage = run.preparationStage = { craftVersion:require('./fictionCraft').version, version: allowRevision||reviewCandidate?2:1, revision: 1, phase: 'preparing', execution: null, candidate: null };
  const controller = new AbortController();
  const cancel=()=>controller.abort();
  if(abortSignal?.aborted)cancel();else abortSignal?.addEventListener('abort',cancel,{once:true});
  let expectedRevision=1;
  service.preparationControllers.set(run.runId, controller);
  const assertCurrent = () => {
    if (controller.signal.aborted || run.interruptionRequested || run.userRejection || run.finalizing || service.activeRuns&&service.activeRuns.get(run.runId)!==run) throw contractError('候选阶段已停止', 'turn_interrupted');
    if (run.preparationStage !== stage || stage.revision !== expectedRevision) throw contractError('候选阶段结果已过期', 'preparation_stage_stale');
  };
  const transition=async phase=>{
    assertCurrent();stage.phase=phase;expectedRevision=++stage.revision;
    await service._checkpointRun(run.runId);assertCurrent();
    service._emitEvent({type:'writing_stage_changed',runId:run.runId,conversationId:run.conversationId});
  };
  try {
    await service._checkpointRun(run.runId);
    service._emitEvent({type:'writing_preparation_started',runId:run.runId,conversationId:run.conversationId});
    assertCurrent();
    const context=await require('./writingContext').buildWritingContext(run.entry,run,{includeDefaults:true});
    assertCurrent();
    if(typeof outputSchema==='function')outputSchema=outputSchema(context);
    stage.dependencies=contextResources(context).map(source=>({resourceRef:source.resourceRef,hash:source.exists===false?null:source.hash}));
    const result = existingCandidate?{text:JSON.stringify({participantCharacterRefs:existingCandidate.participantCharacterRefs,narrativePerspective:existingCandidate.narrativePerspective,changes:existingCandidate.expectedResources.map(r=>({resourceRef:r.resourceRef,content:existingCandidate.contents[r.resourceRef]}))})}:await service.runOneShot({ text:text+'\n'+JSON.stringify(context), outputSchema, readOnly: true, purpose: 'writing_preparation', parentRunId: run.runId, route: run.route, abortSignal: controller.signal,
      onStarted: async execution => {
        assertCurrent();
        stage.execution = execution;
        run.items.push(...contextResources(context).filter(source=>source.exists!==false).map(source=>({type:'writingSourceDelivery',origin:'host',purpose:'writing_preparation',executionRunId:execution.runId,id:execution.runId+':'+source.resourceRef,status:'completed',result:{structuredContent:source}})));
        await service._checkpointRun(run.runId);
        assertCurrent();
      } });
    assertCurrent();
    let authored = JSON.parse(result.text);
    const normalizeParticipants=value=>{
      if(Array.isArray(value.participantCharacterRefs)&&!value.participantCharacterRefs.length&&!run.taskConstraints.participantScopeFixed&&!run.taskConstraints.memoryUpdateRequired)delete value.participantCharacterRefs;
      return value;
    };
    normalizeParticipants(authored);
    const sources=contextResources(context);
    if(Array.isArray(authored.changes))authored.changes=authored.changes.map(change=>{
      const source=sources.find(source=>source.resourceRef===change.resourceRef&&source.exists!==false);
      return {...change,...(source?.hash?{baseHash:source.hash}:{})};
    });
    // The same implementation assembles, canonicalizes, binds versions and
    // persists candidates whether called from MCP or from a host stage.
    let candidate = await require('../mcp/writingTools').prepareNovelPatch(existingCandidate?{preparationId:existingCandidate.id,expectedRevision:existingCandidate.revision}:authored, { expectedRunId: run.runId, novel: run.entry, novelDir: run.entry.dir });
    assertCurrent();
    run.taskConstraints=await require('./writingScope').bindCandidateScope(run.entry,run.taskConstraints,{participantCharacterRefs:authored.participantCharacterRefs,resourceRefs:authored.changes.map(change=>change.resourceRef)});
    if(candidate.taskScope?.narrativePerspective)run.taskConstraints.narrativePerspective=candidate.taskScope.narrativePerspective;
    stage.candidate = { preparationId: candidate.preparationId, revision: candidate.preparationRevision };
    let candidateFindings=run.reviewFindings||[];
    const examine=async()=>{
      await assertDependencies(run);assertCurrent();
      if(!reviewCandidate)return null;
      await transition('reviewing');
      const reviewed=await require('./narrativeReviewJobs').reviewCandidate(service,run,await materialFor(run),{signal:controller.signal,assertCurrent,priorFindings:candidateFindings,onStarted:async execution=>{
        assertCurrent();stage.executions=[...(stage.executions||[]),execution];await service._checkpointRun(run.runId);assertCurrent();
      }});
      await assertDependencies(run);assertCurrent();
      candidateFindings=reviewed.findings;
      run.reviewFindings=candidateFindings;
      run.items.push({type:'writingCandidateReview',origin:'host',id:'candidate-review:'+candidate.preparationId+':'+candidate.preparationRevision,status:'completed',result:{structuredContent:{preparationId:candidate.preparationId,revision:candidate.preparationRevision,report:reviewed.report,wordCount:candidate.candidateChecks.wordCount}}});
      return reviewed;
    };
    const prose=authored.changes.some(change=>change.resourceRef.startsWith('chapter:'));
    if(prose){reviewCandidate=true;allowRevision=true;}
    let reviewed;
    const revise=async()=> {
      await transition('revising');
      const material=await materialFor(run);
      const revision=await service.runOneShot({text:require('./postwrite').instructions+'\n针对完整候选执行写后修订（writing_revision），不执行工具、不写文件。输出与原候选相同 schema 的完整 changes，保留资源及任务范围。记忆仅按本人见闻及原任务修正，未授权条目不改变。\n'+text+'\n'+JSON.stringify({context,previousCandidate:{participantCharacterRefs:material.participantCharacterRefs,narrativePerspective:material.narrativePerspective,changes:material.expectedResources.map(resource=>({resourceRef:resource.resourceRef,content:material.contents[resource.resourceRef]}))},feedback:{missingResourceRefs:candidate.missingResourceRefs||[],report:reviewed?.report||null}}),outputSchema,readOnly:true,purpose:'writing_revision',parentRunId:run.runId,route:run.route,abortSignal:controller.signal,onStarted:async execution=>{
        assertCurrent();stage.executions=[...(stage.executions||[]),execution];
        run.items.push(...sources.filter(source=>source.exists!==false).map(source=>({type:'writingSourceDelivery',origin:'host',purpose:'writing_revision',executionRunId:execution.runId,id:execution.runId+':'+source.resourceRef,status:'completed',result:{structuredContent:source}})));
        await service._checkpointRun(run.runId);assertCurrent();
      }});
      assertCurrent();await assertDependencies(run);assertCurrent();
      authored=JSON.parse(revision.text);
      normalizeParticipants(authored);
      if(Array.isArray(authored.changes))authored.changes=authored.changes.map(change=>{
        const source=sources.find(source=>source.resourceRef===change.resourceRef&&source.exists!==false);
        return {...change,...(source?.hash?{baseHash:source.hash}:{})};
      });
      const refs=authored.changes?.map(change=>change.resourceRef);
      if(!refs||material.changes.some(change=>!refs.includes(change.resourceRef)))throw contractError('定向修订不能丢弃候选中的资源','preparation_revision_scope_changed');
      const allowed=new Set([...material.changes.map(change=>change.resourceRef),...(candidate.missingResourceRefs||[])]);
      if(refs.some(ref=>!allowed.has(ref)&&!(allowed.has('chapter:new')&&ref.startsWith('chapter:'))))throw contractError('定向修订不能增加无关资源','preparation_revision_scope_changed');
      if(material.participantCharacterRefs?.length&&(!Array.isArray(authored.participantCharacterRefs)||authored.participantCharacterRefs.length!==material.participantCharacterRefs.length||material.participantCharacterRefs.some(ref=>!authored.participantCharacterRefs.includes(ref))))throw contractError('定向修订不能改变候选参与者','preparation_revision_scope_changed');
      candidate=await require('../mcp/writingTools').prepareNovelPatch({...authored,preparationId:material.id,expectedRevision:material.revision},{expectedRunId:run.runId,novel:run.entry,novelDir:run.entry.dir});
      assertCurrent();stage.candidate={preparationId:candidate.preparationId,revision:candidate.preparationRevision};stage.revisionCount=(stage.revisionCount||0)+1;
      const current=await materialFor(run);
      return {preparationId:candidate.preparationId,revision:candidate.preparationRevision,previousContents:material.contents,contents:current.contents,unchanged:JSON.stringify(material.contents)===JSON.stringify(current.contents)};
    };
    if(prose){
      stage.postwrite={...require('./postwrite').create(),initialContents:(await materialFor(run)).contents};
      await require('./postwrite').run({state:stage.postwrite,assertCurrent,checkpoint:()=>service._checkpointRun(run.runId),review:async()=>{reviewed=await examine();if(!reviewed)throw contractError('正文候选缺必需资源，不能跳过审查','preparation_incomplete');return reviewed;},revise});
    }else{
      reviewed=candidate.preparedOnly?await examine():null;
      if(allowRevision&&!candidate.preparedOnly){await revise();reviewed=candidate.preparedOnly?await examine():null;}
    }
    if(reviewed) {
      run.items.push(...reviewed.deliveries);
      run.reviewSubmission={report:reviewed.report,coverageHashes:reviewed.assessed.coverageHashes,origin:'host_readonly_analysis',protocolVersion:4,candidate:{...stage.candidate},itemId:'candidate:'+candidate.preparationId+':'+candidate.preparationRevision};
      run.reviewFindings=candidateFindings;
      run.narrativeReview={status:'completed',readOnly:true,source:'candidate',...reviewed.execution};
    }
    await transition(candidate.preparedOnly ? 'prepared' : 'incomplete');
    service._emitEvent({type:'writing_preparation_completed',runId:run.runId,conversationId:run.conversationId});
    if (!candidate.preparedOnly) throw contractError('候选尚缺必需资源，不能启动原生提交', 'preparation_incomplete');
    return candidate;
  } catch (error) {
    if(controller.signal.aborted||run.interruptionRequested)error=contractError('候选阶段已停止','turn_interrupted');
    stage.phase = error.code==='turn_interrupted' ? 'interrupted' : ['postwrite_revision_limit','postwrite_no_progress'].includes(error.code)?'paused':'failed';
    stage.error = { code: error.code || 'preparation_failed', message: error.message };
    try { await service._checkpointRun(run.runId); }
    catch (checkpointError) { stage.checkpointError = checkpointError.message; }
    throw error;
  } finally {
    abortSignal?.removeEventListener('abort',cancel);
    if (service.preparationControllers.get(run.runId) === controller) service.preparationControllers.delete(run.runId);
  }
}
async function materialFor(run) {
  const ref = run.preparationStage?.candidate;
  const record = await runs.get(run.runId);
  const material = ref && record?.writingPreparations?.[ref.preparationId];
  if (!material || material.revision !== ref.revision) throw contractError('冻结候选已变化', 'preparation_revision_changed');
  return material;
}
async function assertDependencies(run) {
  for(const source of run.preparationStage?.dependencies||[]) {
    const actual=await readResource(run.entry,source.resourceRef).catch(error=>error.code==='ENOENT'||error.details?.reason==='resource_not_found'?null:Promise.reject(error));
    if((actual?.sourceHash||null)!==source.hash)throw contractError('候选依据资料已变化：'+source.resourceRef,'preparation_dependency_changed');
  }
}
async function reviewForCommit(run,{preparationId,revision,evidence,preview}={}){
 const stage=run.preparationStage,submission=run.reviewSubmission;
 if(stage?.phase!=='native_commit'||stage.postwrite?.phase!=='completed'||submission?.origin!=='host_readonly_analysis'||!submission.candidate||submission.candidate.preparationId!==stage.candidate?.preparationId||submission.candidate.revision!==stage.candidate.revision)return null;
 if(preparationId!=null&&(preparationId!==stage.candidate.preparationId||revision!==stage.candidate.revision))return null;
 if(require('./postwrite').blocked({report:submission.report})||run.reviewRejectedItems?.size||run.candidateReview?.decision==='revise')return null;
 const material=await materialFor(run);await assertDependencies(run);
 if(evidence)await assertCommitCandidate(run,evidence,preview);
 return {key:'postwrite:'+material.id+':'+material.revision,status:'completed',decision:'ready',source:'frozen_postwrite',summary:submission.report.readingAssessment?.rationale||'完整写后修订及独立复审已完成；复用同一冻结版本的真实审查结果。',report:structuredClone(submission.report),dependencies:structuredClone(stage.dependencies||[]),readOnly:true,preparationId:material.id,revision:material.revision};
}
function resetFinishedStage(service, run) {
 if(!run.preparationStage)return true;
 if(service.preparationControllers.has(run.runId)||!['readback_complete','failed','incomplete'].includes(run.preparationStage.phase))return false;
 run.preparationHistory=[...(run.preparationHistory||[]),run.preparationStage];
 run.preparationStage=null;
 return true;
}
async function commitInput(service, run) {
  const stage = run.preparationStage;
  if (stage?.phase !== 'prepared') throw contractError('没有准备完成的候选', 'preparation_incomplete');
  let revision = stage.revision;
  let phase = 'prepared';
  const assertCurrent = () => {
    if (run.interruptionRequested) throw contractError('候选任务已停止', 'turn_interrupted');
    if (run.preparationStage !== stage || stage.revision !== revision || stage.phase !== phase) throw contractError('候选阶段结果已过期', 'preparation_stage_stale');
  };
  assertCurrent();
  const material = await materialFor(run);
  await assertDependencies(run);
  // Retrieve through the same preparation checks. This validates formal and
  // mirror baselines without refreshing any frozen version.
  await require('../mcp/writingTools').prepareNovelPatch({ preparationId: material.id, expectedRevision: material.revision }, { expectedRunId: run.runId, novel: run.entry, novelDir: run.entry.dir });
  assertCurrent();
  stage.phase = phase = 'native_commit';
  revision = ++stage.revision;
  await service._checkpointRun(run.runId);
  assertCurrent();
  service._emitEvent({type:'writing_commit_started',runId:run.runId,conversationId:run.conversationId});
  return [{ type: 'text', text: '提交本任务已冻结的候选，不重新创作。调用 novel_tools.prepare_novel_patch，参数 ' + JSON.stringify({ preparationId: material.id, expectedRevision: material.revision }) + '，把返回的 structuredContent.patch 原样交给原生 apply_patch；沿用正常批准流程。完成后读回正式资源。'+(run.taskConstraints.reviewRequired?'调用 novel_tools.check_writing_task 核对正式版本与独立候选审查的一致性；同一版本沿用已有审查，不重新分析。':'')+'拒绝、冲突、停止或没有正式保存时如实说明；最终草稿仍有缺项须报告，不额外改写冻结候选。\n原始用户任务仅作本对话上下文，当前写入仍限上述冻结版本：'+JSON.stringify({request:run.requestText,originalRequest:run.taskRequestText}) }];
}
async function assertCommitCandidate(run, evidence, preview) {
  if (!run.preparationStage) {
    const refs=evidence.map(e=>e.resourceRef);
    if(typeof run.requestText==='string'&&evidence.some(e=>e.resourceRef.startsWith('chapter:')&&typeof e.afterContent==='string'&&e.afterContent.trim())&&!requiresRoleplayCandidate(run,refs))throw contractError('正文必须先调用 prepare_novel_patch 完成全文审查、完整旧稿修订和复审；使用工具返回的最终 patch，不能直接写入初稿。','postwrite_preparation_required');
    return;
  }
  if (run.interruptionRequested || run.preparationStage.phase !== 'native_commit') throw contractError('当前阶段不允许提交', 'preparation_commit_not_active');
  const material = await materialFor(run);
  await assertDependencies(run);
  if (evidence.length !== material.expectedResources.length || evidence.some(actual => !material.expectedResources.some(expected => expected.resourceRef === actual.resourceRef && expected.mirrorHash === actual.afterHash))) throw contractError('原生补丁与冻结候选内容不同', 'preparation_content_mismatch');
  // Bind original formal baselines as well as output bytes. Re-read immediately
  // before approval and again before the host transaction; no approval transfer.
  for (const change of material.changes) {
    const actual = await readResource(run.entry, change.resourceRef).catch(error => error.code === 'ENOENT' || error.details?.reason === 'resource_not_found' ? null : Promise.reject(error));
    const expected = change.baseHash === 'absent' ? hash(null) : change.baseHash;
    if ((actual?.sourceHash || hash(null)) !== expected) throw contractError('候选依据版本已变化：' + change.resourceRef, 'preparation_baseline_changed');
    if (!evidence.some(item => item.resourceRef === change.resourceRef && item.beforeHash === expected)) throw contractError('原生补丁原版本与候选不同', 'preparation_baseline_changed');
    if (preview && change.resourceRef.startsWith('asset:')) {
      const { resourceRef } = change;
      const after = require('../mcp/mutationService').canonicalCandidate(resourceRef, material.contents[resourceRef], actual);
      if (hash(after) !== material.expectedResources.find(item => item.resourceRef === resourceRef)?.hash) throw contractError('资产内容与冻结候选不同', 'preparation_content_mismatch');
      preview.push({ resourceRef, mode: actual ? 'replace' : 'create', before: actual?.content ?? null, after });
    }
  }
}
async function settleStage(run, terminal) {
  const stage = run.preparationStage;
  if (!stage || stage.phase==='rejected') return;
  if (terminal !== 'completed') { stage.phase = terminal; return; }
  if(stage.phase==='rejected')return;
  try {
    const material = await materialFor(run);
    for (const expected of material.expectedResources) {
      const actual = await readResource(run.entry, expected.resourceRef);
      if (actual.sourceHash !== expected.hash || !run.committedResources.some(c => c.resourceRef === expected.resourceRef && c.newHash === actual.sourceHash && c.nativeItemId)) throw contractError('没有与候选相符的正式提交及读回', 'preparation_readback_missing');
    }
    stage.phase = 'readback_complete';
  } catch (error) { stage.phase = 'incomplete'; stage.error = { code: error.code || 'preparation_readback_failed', message: error.message }; }
  stage.revision++;
}
function presentReceipt(run, taskResult) {
  if(run.preparationStage?.phase!=='readback_complete')return;
  const current=new Set(taskResult.evidence?.currentSavedResourceRefs||[]);
  const saved=run.committedResources.filter(resource=>current.has(resource.resourceRef));
  if(!saved.length||saved.length!==run.committedResources.length)return;
  if(run.preparationStage.resultOrigin!=='host_commit_receipt')run.activityText=[run.activityText,run.text].filter(Boolean).join('\n\n');
  run.preparationStage.resultOrigin='host_commit_receipt';
  const chapters=saved.filter(resource=>resource.resourceRef.startsWith('chapter:'));
  run.text=`已保存并读回 ${saved.length} 项资源。`+(chapters.length?`正文 ${chapters.reduce((sum,resource)=>sum+resource.bodyChineseCharacterCount,0)} 字。`:'');
}
module.exports = { prepareStage, commitInput, assertCommitCandidate, settleStage, presentReceipt, reviewForCommit, resetFinishedStage };
