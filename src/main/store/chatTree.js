'use strict';

// The stored parent graph is immutable when a reply is hidden. Visible paths
// skip tombstones, while execution records retain their original provenance.
function rawBranch(thread, leaf = thread?.currentNodeId) {
  const messages = thread?.messages || [];
  const byId = new Map(messages.map(message => [message.id, message]));
  let current = leaf === undefined ? messages.at(-1) : byId.get(leaf);
  const result = [], seen = new Set();
  while (current) {
    if (seen.has(current.id)) throw new Error('对话历史包含循环，请恢复历史备份');
    seen.add(current.id);
    result.unshift(current);
    current = byId.get(current.parentId);
  }
  return result;
}

function getBranch(thread) {
  return rawBranch(thread).filter(message => !message.deletedBy);
}

function rememberPath(thread) {
  thread.selectedChildren ||= {};
  const branch = rawBranch(thread);
  for (const message of branch) thread.selectedChildren[message.parentId || '$root'] = message.id;
  // A selected endpoint can be a user message even when old replies exist.
  // Missing selection means "choose a default"; null means "stop here".
  if (branch.length) thread.selectedChildren[branch.at(-1).id] = null;
}

function descendants(thread, messageId) {
  const children = new Map();
  for (const message of thread.messages || []) {
    if (!children.has(message.parentId)) children.set(message.parentId, []);
    children.get(message.parentId).push(message.id);
  }
  const ids = new Set(), pending = [messageId];
  while (pending.length) {
    const id = pending.pop();
    if (ids.has(id)) continue;
    ids.add(id);
    pending.push(...(children.get(id) || []));
  }
  return ids;
}

function selectVersion(thread, messageId) {
  rememberPath(thread);
  let current = thread.messages.find(message => message.id === messageId);
  const seen = new Set();
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    const children = thread.messages.filter(message => message.parentId === current.id && (!message.deletedBy || message.deletedScope === 'message'));
    const preferred = thread.selectedChildren?.[current.id];
    if (preferred === null) break;
    const next = children.find(message => message.id === preferred) || children.at(-1);
    if (!next) break;
    current = next;
  }
  thread.currentNodeId = current?.id || null;
  rememberPath(thread);
}

function view(thread) {
  if (!thread) return null;
  const all = thread.messages || [];
  const visibleIds = new Set(getBranch(thread).map(message => message.id));
  let editedAncestorAt = 0;
  const branch = getBranch(thread).map(message => {
    const versions = all.filter(item => (item.parentId || null) === (message.parentId || null) && item.role === message.role && !item.deletedBy).map(item => item.id);
    const sourceUser = message.role === 'assistant' ? all.find(item => item.id === message.parentId && item.role === 'user') : null;
    const result = { ...message, generatedBeforeEdit: message.role === 'assistant' && editedAncestorAt > Number(message.timestamp || 0),
      tree: { versions, index: versions.indexOf(message.id), sourceUserId: sourceUser?.id || null,
        availableReplies: message.role === 'user' && !all.some(item => item.parentId === message.id && item.role === 'assistant' && visibleIds.has(item.id))
          ? all.filter(item => item.parentId === message.id && item.role === 'assistant' && !item.deletedBy).map(item => item.id) : [],
        deleteCount: [...descendants(thread, message.id)].filter(id => !all.find(item => item.id === id)?.deletedBy).length } };
    if (message.edited) editedAncestorAt = Math.max(editedAncestorAt, Date.parse(message.editedAt) || 0);
    return result;
  });
  return { ...thread, revision: Number(thread.revision || 0), branch,
    undoDeletes: (thread.deletions || []).filter(item => !item.undone).map(({ id, scope, count }) => ({ id, scope, count })) };
}

function validate(thread, options = {}) {
  if (!thread) throw new Error('对话不存在');
  if (Object.hasOwn(options, 'novelId') && String(options.novelId || '') !== String(thread.novelId || '')) throw new Error('对话不属于目标小说');
  if (options.expectedRevision != null && Number(options.expectedRevision) !== Number(thread.revision || 0)) throw new Error('对话历史已变化，请刷新后重试；编辑内容已保留');
}

function assertVisible(thread, messageId) {
  const message = getBranch(thread).find(item => item.id === messageId);
  if (!message) throw new Error('目标消息不在当前分支，请刷新对话');
  return message;
}

function changed(thread) {
  thread.revision = Number(thread.revision || 0) + 1;
  thread.updatedAt = new Date().toISOString();
  thread.codexBinding = null;
  thread.selectedRunId = null;
  thread.pendingRoleplayWorkflow = null;
  thread.pendingChapterTransaction = null;
  rememberPath(thread);
}

module.exports = { rawBranch, getBranch, rememberPath, descendants, selectVersion, view, validate, assertVisible, changed };
