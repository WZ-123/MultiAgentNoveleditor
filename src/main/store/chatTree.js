'use strict';

// The stored parent graph is immutable when a reply is hidden. Visible paths
// skip tombstones, while execution records retain their original provenance.
function messagesById(thread) {
  return new Map((thread?.messages || []).map(message => [message.id, message]));
}

function rawBranch(thread, leaf = thread?.currentNodeId, byId = messagesById(thread)) {
  let current = leaf === undefined ? thread?.messages?.at(-1) : byId.get(leaf);
  const result = [], seen = new Set();
  while (current) {
    if (seen.has(current.id)) throw new Error('对话历史包含循环，请恢复历史备份');
    seen.add(current.id);
    result.push(current);
    current = byId.get(current.parentId);
  }
  return result.reverse();
}

function getBranch(thread) {
  return rawBranch(thread).filter(message => !message.deletedBy);
}

function rememberPath(thread, byId = messagesById(thread)) {
  thread.selectedChildren ||= {};
  const branch = rawBranch(thread, thread.currentNodeId, byId);
  for (const message of branch) thread.selectedChildren[message.parentId || '$root'] = message.id;
  // A selected endpoint can be a user message even when old replies exist.
  // Missing selection means "choose a default"; null means "stop here".
  if (branch.length) thread.selectedChildren[branch.at(-1).id] = null;
}

function groupChildren(messages) {
  const children = new Map();
  for (const message of messages) {
    if (!children.has(message.parentId)) children.set(message.parentId, []);
    children.get(message.parentId).push(message);
  }
  return children;
}

function addSubtree(children, messageId, ids, deletedIds) {
  let count = 0;
  const pending = [messageId];
  while (pending.length) {
    const id = pending.pop();
    if (ids.has(id)) continue;
    ids.add(id);
    if (!deletedIds?.has(id)) count++;
    for (const child of children.get(id) || []) pending.push(child.id);
  }
  return count;
}

function descendants(thread, messageId) {
  const ids = new Set();
  addSubtree(groupChildren(thread.messages || []), messageId, ids);
  return ids;
}

function selectVersion(thread, messageId) {
  const byId = messagesById(thread);
  const children = groupChildren(thread.messages);
  rememberPath(thread, byId);
  let current = thread.messages.find(message => message.id === messageId);
  const seen = new Set();
  while (current && !seen.has(current.id)) {
    seen.add(current.id);

    const preferred = thread.selectedChildren?.[current.id];
    if (preferred === null) break;
    const choices = (children.get(current.id) || []).filter(message => !message.deletedBy || message.deletedScope === 'message');
    const next = choices.find(message => message.id === preferred) || choices.at(-1);
    if (!next) break;
    current = next;
  }
  thread.currentNodeId = current?.id || null;
  rememberPath(thread, byId);
}

function view(thread) {
  if (!thread) return null;
  const all = thread.messages || [];
  const visible = getBranch(thread);
  const children = groupChildren(all);
  const roots = [];
  const visibleIds = new Set(visible.map(message => message.id));
  const replied = new Set();
  const users = new Set();
  const deletedIds = new Set();
  for (const item of all) {
    if (!item.parentId) roots.push(item);
    if (item.role === 'user') users.add(item.id);
    if (item.role === 'assistant' && visibleIds.has(item.id)) replied.add(item.parentId);
  }

  // Legacy counts used the first record if an id was repeated.
  for (let i = all.length - 1; i >= 0; i--) {
    const item = all[i];
    if (item.deletedBy) deletedIds.add(item.id);
    else deletedIds.delete(item.id);
  }

  // Each ancestor contains the previous subtree. Cross tombstones to reach
  // visible descendants, but count each live id only once across the path.
  const visited = new Set();
  const counts = new Array(visible.length);
  let count = 0;
  for (let i = visible.length - 1; i >= 0; i--) {
    const { id } = visible[i];
    count += addSubtree(children, id, visited, deletedIds);
    counts[i] = count;
  }

  let editedAncestorAt = 0;
  const branch = visible.map((message, i) => {
    const siblings = message.parentId ? children.get(message.parentId) : roots;
    const versions = siblings.filter(item => item.role === message.role && !item.deletedBy).map(item => item.id);
    const assistant = message.role === 'assistant';
    const tree = {
      versions,
      index: versions.indexOf(message.id),
      sourceUserId: assistant && users.has(message.parentId) ? message.parentId || null : null,
      availableReplies: message.role === 'user' && !replied.has(message.id)
        ? (children.get(message.id) || []).filter(item => item.role === 'assistant' && !item.deletedBy).map(item => item.id) : [],
      deleteCount: counts[i],
    };
    const result = { ...message, generatedBeforeEdit: assistant && editedAncestorAt > Number(message.timestamp || 0), tree };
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
