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
  if (!(await continuationCandidates(payload)).some(candidate => candidate.runId === source.runId)) throw contractError('该任务已有更新尝试或已完成，请刷新任务状态后继续', 'continuation_unavailable');
  if (source.editScope?.mode && source.editScope.mode !== 'unrestricted') throw contractError('限定范围任务需要重新选择当前选区后发送', 'continuation_scope_required');
  const constraints = normalizeTaskConstraints(source.taskResult.constraints || source.taskConstraints);
  const requested = normalizeTaskConstraints(payload.taskConstraints);
  if (requested.minBodyCjk != null || requested.maxBodyCjk != null) {
    constraints.minBodyCjk = requested.minBodyCjk;
    constraints.maxBodyCjk = requested.maxBodyCjk;
  }
  const saved = [...(source.taskResult.reusedSavedResources || []), ...(source.savedResources || [])];
  return { ...payload, taskId: logicalTaskId(source), skillName:payload.skillName||source.selectedSkillName||undefined, executionMode:source.executionMode||payload.executionMode, taskConstraints: constraints,
    continuation: { sourceRunId: source.runId, savedResources: [...new Map(saved.map(resource => [resource.resourceRef, resource])).values()],
      memoryBaselines: source.memoryBaselines || {},
      memoryBaselinesAvailable: hasMemoryBaselineSnapshot(source),
      taskRequestText:source.taskRequestText || source.requestText || branch.find(message=>message.id===source.userMessageId)?.text || '',
      reviewFindings: source.reviewFindings || [],
      unmet: source.taskResult.objective?.unmet || [], checks: source.taskResult.checks || {} } };
}

async function continuationCandidates(payload) {
  const history=await chatHistory.getThread(String(payload.conversationId||''));
  if(!history||String(history.novelId||'')!==String(payload.novelId||''))return [];
  const ids=[...new Set(chatHistory.getBranch(history).map(message=>message.runtimeTaskRunId).filter(id=>id&&id!==payload.runId))].reverse();
  const sources=await Promise.all(ids.map(id=>chatRuns.get(id)));
  const branch = chatHistory.getBranch(history);
  const seenTasks=new Set(),candidates=[];
  for(const source of sources) {
    if(!source||source.conversationId!==payload.conversationId||String(source.novelId||'')!==String(payload.novelId||''))continue;
    if(requestEdited(branch, source))continue;
    await require('./taskCompletion').refreshPersistedEnding(source);
    const taskId=logicalTaskId(source);
    if(seenTasks.has(taskId))continue;
    // A failed parse/start has no execution verdict and must not hide the last
    // verifiable attempt. A completed goal or active attempt still closes it.
    if(!['completed','failed','interrupted'].includes(source.status)||source.taskResult?.goalVerified){seenTasks.add(taskId);continue;}
    if(!source.taskResult||source.taskResult.goalStatus==='unverified')continue;
    seenTasks.add(taskId);
    candidates.push({runId:source.runId,selectedSkillName:source.selectedSkillName||null,request:source.taskRequestText||source.requestText||'',constraints:source.taskResult.constraints||source.taskConstraints,unmet:source.taskResult.objective?.unmet||[]});
  }
  return payload.continueFromRunId ? candidates.filter(source=>source.runId===payload.continueFromRunId) : candidates;
}
async function continuationCandidate(payload) {return (await continuationCandidates(payload))[0]||null;}
module.exports = { prepareTaskContinuation, continuationCandidate, continuationCandidates, requestEdited };
