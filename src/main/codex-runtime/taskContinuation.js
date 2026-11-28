'use strict';
const chatRuns = require('../store/chatRuns');
const chatHistory = require('../store/chatHistory');
const { normalizeTaskConstraints } = require('./taskLedger');
const { contractError } = require('./contracts');
const { hasMemoryBaselineSnapshot } = require('./memoryBaseline');
const logicalTaskId = source => source.taskId || source.userMessageId || source.runId;
function requestEdited(branch, source) {
  const user = branch.find(message => message.id === source?.userMessageId && message.role === 'user');
  return !!user?.edited && (!source.requestText || String(user.text || '').trim() !== String(source.requestText).trim());
}

// A client can stop after recording a continuation but before opening a model
// turn. Such a startup record must not replace the actual execution snapshot.
async function executionCheckpoint(source, branch, {canSkip = run => !run.turnId && !run.roleplay, skipped} = {}) {
  const seen = new Set();
  let current = source;
  while (current?.continuedFromRunId && canSkip(current) && !requestEdited(branch,current) && !seen.has(current.runId)) {
    seen.add(current.runId);
    const prior = await chatRuns.get(current.continuedFromRunId);
    if (!prior || prior.novelId !== source.novelId || prior.conversationId !== source.conversationId
      || logicalTaskId(prior) !== logicalTaskId(source) || requestEdited(branch, prior)
      || !branch.some(message => message.runtimeTaskRunId === prior.runId)) break;
    if (seen.has(prior.runId)) break;
    skipped?.push(current);
    current = prior;
  }
  return current;
}

async function prepareTaskContinuation(payload) {
  if (!payload.continueFromRunId) return { ...payload, continuation: null };
  const history = await chatHistory.getThread(String(payload.conversationId || ''));
  if (!history || String(history.novelId || '') !== String(payload.novelId || '')) throw contractError('继续任务必须属于当前小说和对话', 'continuation_mismatch');
  const branch = chatHistory.getBranch(history);
  const sourceId = payload.continueFromRunId;
  const source = sourceId ? await chatRuns.get(String(sourceId)) : null;
  if (requestEdited(branch, source)) throw contractError('原请求已编辑，请重新发送修改后的要求', 'continuation_request_edited');
  if (!source || source.conversationId !== payload.conversationId || String(source.novelId || '') !== String(payload.novelId || '')
    || !branch.some(message => message.runtimeTaskRunId === source.runId)
    || !['completed', 'failed', 'interrupted'].includes(source.status)) throw contractError('未找到当前分支可继续的任务', 'continuation_mismatch');
  await require('./taskCompletion').refreshPersistedEnding(source);
  if (!source.taskResult || source.taskResult.goalVerified || source.taskResult.goalStatus === 'unverified') throw contractError('该任务没有可继续的未完成目标', 'continuation_unavailable');
  // Reading the ending's sources can take time. Check for a new attempt or an
  // edited request on the current branch before reusing this verified record.
  const currentHistory=await chatHistory.getThread(payload.conversationId);
  const currentBranch=currentHistory&&String(currentHistory.novelId||'')===String(payload.novelId||'')?chatHistory.getBranch(currentHistory):[];
  const [eligible] = await eligibleSources(payload, currentBranch, source);
  if (!eligible) throw contractError('该任务已有更新尝试或已完成，请刷新任务状态后继续', 'continuation_unavailable');
  const constraints = normalizeTaskConstraints(source.taskResult.constraints || source.taskConstraints);
  const requested = normalizeTaskConstraints(payload.taskConstraints);
  if (requested.minBodyCjk != null || requested.maxBodyCjk != null) {
    constraints.minBodyCjk = requested.minBodyCjk;
    constraints.maxBodyCjk = requested.maxBodyCjk;
  }
  const saved = [...(source.taskResult.reusedSavedResources || []), ...(source.savedResources || [])];
  const checkpoint = await executionCheckpoint(source, currentBranch);
  const context = require('./chatTaskContext').contextFromRun(source, checkpoint);
  if (context.editScope.mode !== 'unrestricted') throw contractError('限定范围任务需要重新选择当前选区后发送', 'continuation_scope_required');
  return { ...payload, ...context, taskId: logicalTaskId(source), taskConstraints: constraints,
    continuation: { sourceRunId: source.runId, savedResources: [...new Map(saved.map(resource => [resource.resourceRef, resource])).values()],
      memoryBaselines: (hasMemoryBaselineSnapshot(source) ? source : checkpoint).memoryBaselines || {},
      memoryBaselinesAvailable: hasMemoryBaselineSnapshot(source) || hasMemoryBaselineSnapshot(checkpoint),
      taskRequestText:source.taskRequestText || source.requestText || branch.find(message=>message.id===source.userMessageId)?.text || '',
      reviewFindings: source.reviewFindings || [],
      unmet: source.taskResult.objective?.unmet || [], checks: source.taskResult.checks || {} } };
}

async function continuationCandidates(payload) {
  const history=await chatHistory.getThread(String(payload.conversationId||''));
  if(!history||String(history.novelId||'')!==String(payload.novelId||''))return [];
  const sources=await eligibleSources(payload,chatHistory.getBranch(history));
  return sources.map(source=>({runId:source.runId,selectedSkillName:source.selectedSkillName||null,request:source.taskRequestText||source.requestText||'',constraints:source.taskResult.constraints||source.taskConstraints,unmet:source.taskResult.objective?.unmet||[]}));
}

async function eligibleSources(payload, branch, verifiedSource) {
  let selected=verifiedSource;
  const ids=[...new Set(branch.map(message=>message.runtimeTaskRunId).filter(id=>id&&id!==payload.runId))].reverse();
  const seenTasks=new Set(), candidates=[];
  const target=payload.continueFromRunId;
  if(target){
    if(!ids.includes(target))return [];
    selected??=await chatRuns.get(target);
    if(!selected||selected.conversationId!==payload.conversationId||String(selected.novelId||'')!==String(payload.novelId||''))return [];
  }
  const selectedTask=selected&&logicalTaskId(selected);
  for(const id of ids){
    const source=selected?.runId===id?selected:await chatRuns.get(id);
    if(!source||source.conversationId!==payload.conversationId||String(source.novelId||'')!==String(payload.novelId||''))continue;
    const taskId=logicalTaskId(source);
    if(selected&&taskId!==selectedTask)continue;
    if(!seenTasks.has(taskId)&&!requestEdited(branch,source)){
      if(source!==verifiedSource)await require('./taskCompletion').refreshPersistedEnding(source);
      // A startup failure without a verdict does not hide an earlier actionable attempt.
      if(!['completed','failed','interrupted'].includes(source.status)||source.taskResult?.goalVerified)seenTasks.add(taskId);
      else if(source.taskResult&&source.taskResult.goalStatus!=='unverified'){
        seenTasks.add(taskId);
        if(!target||id===target)candidates.push(source);
      }
    }
    if(target===id||selected&&seenTasks.has(selectedTask))break;
  }
  return candidates;
}
async function continuationCandidate(payload) {return (await continuationCandidates(payload))[0]||null;}
module.exports = { prepareTaskContinuation, continuationCandidate, continuationCandidates, requestEdited, executionCheckpoint };
