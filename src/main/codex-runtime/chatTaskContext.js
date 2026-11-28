'use strict';
const chatRuns = require('../store/chatRuns');
const chatHistory = require('../store/chatHistory');
const tree = require('../store/chatTree');
const { contractError } = require('./contracts');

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

function taskContext(novelId, request = {}, defaultMode = 'ordinary') {
  const editor = request.editorContext || {};
  if (editor.novelId && editor.novelId !== novelId) throw new Error('命令属于其他小说，请返回原项目');
  const scope = request.editScope || { mode: 'unrestricted' };
  if (editor.resourceRef && editor.chapterFileName && editor.resourceRef !== 'chapter:' + editor.chapterFileName) {
    throw contractError('编辑请求包含不同的目标章节，请重新选择', 'selection_stale');
  }
  const resourceRef = editor.resourceRef || (editor.chapterFileName && 'chapter:' + editor.chapterFileName) || scope.resourceRef;
  if (scope.mode !== 'unrestricted' && resourceRef !== scope.resourceRef) {
    throw contractError('编辑目标与选区不一致，请重新选择', 'selection_stale');
  }
  // Retain the address and version-bound range. The host reads current resource bytes at execution.
  const editorContext = { novelId: novelId || null };
  if (editor.chapterFileName) editorContext.chapterFileName = editor.chapterFileName;
  if (editor.resourceRef || (!editor.chapterFileName && resourceRef)) editorContext.resourceRef = resourceRef;
  return { editorContext, editScope: scope, executionMode: request.executionMode || defaultMode, skillName: request.skillName };
}

function contextFromRun(source, checkpoint = source) {
  const request = source.retryRequest || checkpoint.retryRequest || {};
  return taskContext(source.novelId, {
    editorContext: request.editorContext || { resourceRef: source.selectionState?.resourceRef || checkpoint.selectionState?.resourceRef },
    editScope: source.editScope || request.editScope || checkpoint.editScope,
    executionMode: source.executionMode || request.executionMode || checkpoint.executionMode,
    skillName: source.selectedSkillName || request.skillName || checkpoint.selectedSkillName,
  });
}

async function resolveChatContext(payload) {
  const history = await chatHistory.getThread(payload.conversationId);
  if (!history || (history.novelId || null) !== (payload.novelId || null)) throw contractError('对话不属于目标小说，请重新选择对话', 'conversation_project_mismatch');
  const branch = chatHistory.getBranch(history);
  if (payload.retryFromRunId) {
    const source = await chatRuns.get(payload.retryFromRunId);
    if (!source || source.conversationId !== payload.conversationId || (source.novelId || null) !== (payload.novelId || null)
      || !['failed', 'interrupted'].includes(source.status) || source.userMessageId !== payload.userMessageId
      || (source.requestText != null && source.requestText.trim() !== String(payload.text).trim())
      || (source.messageStored && !branch.some(message => message.runtimeTaskRunId === source.runId) && history.selectedRunId !== source.runId)) {
      throw contractError('原运行已完成、已不在当前分支或请求已变化，请从当前消息重新生成', 'retry_source_changed');
    }
    if (payload.continueFromRunId && payload.continueFromRunId !== source.continuedFromRunId
      && !(source.continuedFromRunId && payload.continueFromRunId === source.runId)) {
      throw contractError('重试与原任务的继续来源不一致', 'retry_source_changed');
    }
    return contextFromRun(source);
  }
  if (payload.historyAction) {
    const action = payload.historyAction;
    const user = tree.assertVisible(history, action.messageId);
    if (user.role !== 'user') throw new Error('生成必须从用户消息开始');
    const reply = branch.find(item => item.parentId === user.id && item.runtimeTaskRunId);
    const sourceId = reply?.runtimeTaskRunId || user.requestRunId || history.messages.find(item => item.parentId === user.id && item.runtimeTaskRunId)?.runtimeTaskRunId;
    if (!sourceId) return taskContext(payload.novelId, {}, user.executionMode || 'ordinary');
    const source = await chatRuns.get(sourceId);
    if (!source || source.conversationId !== history.id || source.userMessageId !== user.id || (source.novelId || null) !== (history.novelId || null)) {
      throw new Error('无法核对原消息的编辑目标，请从编辑器重新发送');
    }
    return contextFromRun(source);
  }
  if (payload.continueFromRunId) {
    const source = await chatRuns.get(payload.continueFromRunId);
    if (!source || source.conversationId !== history.id || (source.novelId || null) !== (history.novelId || null)
      || !branch.some(item => item.runtimeTaskRunId === source.runId)) throw contractError('未找到当前分支可继续的任务', 'continuation_mismatch');
    return contextFromRun(source, await executionCheckpoint(source, branch));
  }
  return taskContext(payload.novelId, payload, history.executionMode);
}

module.exports = { resolveChatContext, contextFromRun, executionCheckpoint, logicalTaskId, requestEdited };
