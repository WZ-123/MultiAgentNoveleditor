'use strict';

const { strictCloneJson } = require('../../domain/json.mjs');

/**
 * Chat History Store — persistent conversation records for the AI chat panel.
 *
 * Each conversation is a "thread" with:
 *   id, title, createdAt, updatedAt, messages[], currentNodeId
 *
 * Messages are stored as a DAG (directed acyclic graph) to support branching
 * from any point (revert from a node):
 *   Each message has: id, parentId, role, text, timestamp, edited?, toolCalls?
 *
 * The "current branch" is the path from root to currentNodeId.
 *
 * Storage layout:
 *   <userData>/chat-threads/<threadId>.json
 *   <userData>/chat-threads/index.json — list of all threads with metadata
 */

const fs = require('node:fs').promises;
const path = require('node:path');
const { assertContainedFile } = require('./entityIdentity');
const { identityError } = require('./resourceIdentity');
const { paths, generateId } = require('./paths');
const { readJson, writeJson } = require('./jsonStore');
const clientEvents = require('../events/clientEvents');
const tree = require('./chatTree');
const lockfile = require('proper-lockfile');
const { getQuotaTarget } = require('../../domain/storageQuota.mjs');

const THREADS_DIR = 'chat-threads';
const INDEX_FILE = 'index.json';
const changeListeners = new Set();
const threadMutationQueues = new Map();
const branchMutationPendingCounts = new Map();
let branchMutationGuard = null;

async function enqueueThreadMutation(threadId, mutation, kind) {
  if (threadId == null || threadId === '') return null;
  const file = threadPath(threadId);
  return enqueueMutation(threadId, async () => {
    // The guard may wait for work in another process. Do not hold its file lock.
    if (kind && branchMutationGuard) await branchMutationGuard({ threadId, kind });
    return withFileLock(file, mutation);
  });
}

function enqueueMutation(key, mutation) {
  const previous = threadMutationQueues.get(key) || Promise.resolve();
  const current = previous.catch(() => {}).then(mutation);
  threadMutationQueues.set(key, current);
  current.finally(() => {
    if (threadMutationQueues.get(key) === current) threadMutationQueues.delete(key);
  }).catch(() => {});
  return current;
}

function setBranchMutationGuard(guard) {
  branchMutationGuard = typeof guard === 'function' ? guard : null;
}

function isBranchMutationPending(threadId) {
  return (branchMutationPendingCounts.get(threadId) || 0) > 0;
}

function enqueueBranchMutation(threadId, kind, mutation) {
  if (threadId == null || threadId === '') return Promise.resolve(null);
  branchMutationPendingCounts.set(threadId, (branchMutationPendingCounts.get(threadId) || 0) + 1);
  const pending = enqueueThreadMutation(threadId, mutation, kind);
  return pending.finally(() => {
    const next = Math.max(0, (branchMutationPendingCounts.get(threadId) || 1) - 1);
    if (next) branchMutationPendingCounts.set(threadId, next);
    else branchMutationPendingCounts.delete(threadId);
  });
}

function threadsDir() {
  return path.join(paths().root, THREADS_DIR);
}

function validThreadId(id) {
  return typeof id === 'string' && id.trim() !== '' && id !== '.' && id !== '..'
    && id.toLowerCase() !== 'index' && !/[\\/\u0000-\u001f\u007f]/u.test(id)
    && (process.platform !== 'win32' || !/[<>:"|?*]|^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/iu.test(id));
}

function assertThreadId(id) {
  if (!validThreadId(id)) throw identityError('无效的对话编号');
}

function threadPath(threadId) {
  assertThreadId(threadId);
  return path.join(threadsDir(), `${threadId}.json`);
}

function indexPath() {
  return path.join(threadsDir(), INDEX_FILE);
}

async function checkedFile(file) {
  await assertContainedFile(threadsDir(), file);
  try {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.nlink !== 1) throw identityError('对话存储需要独立的普通文件');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return file;
}

async function _ensureThreadsDir() {
  await assertContainedFile(threadsDir(), indexPath());
  await fs.mkdir(threadsDir(), { recursive: true });
}

async function _readIndex() {
  const index = await readJson(await checkedFile(indexPath()), { threads: [] });
  if (!Array.isArray(index?.threads)) throw identityError('对话索引格式无效');
  return index;
}

async function _writeIndex(index) {
  await writeJson(await checkedFile(indexPath()), index);
}

function withFileLock(file, action) {
  return enqueueMutation(file, async () => {
    await _ensureThreadsDir();
    const release = await lockfile.lock(file, {realpath:false, retries:{retries:80,minTimeout:20,maxTimeout:150}});
    try { return await action(); }
    finally { await release(); }
  });
}

// Thread files have separate queues, but all threads share one index.
function withIndexLock(action) {
  return withFileLock(indexPath(), async () => action(await _readIndex()));
}

function indexEntry(thread) {
  const { id, title, novelId, createdAt, updatedAt } = thread;
  return { id, title, novelId, createdAt, updatedAt };
}

// The caller holds this conversation's lock from read through commit.
// Only the metadata update needs to serialize with other conversations.
async function writeThread(threadId, thread) {
  await checkedFile(indexPath());
  await writeJson(await checkedFile(threadPath(threadId)), thread);
  try {
    await withIndexLock(async index => {
      const entry = index.threads.find(item => item?.id === threadId);
      if (entry) Object.assign(entry, indexEntry(thread));
      else index.threads.push(indexEntry(thread));
      await _writeIndex(index);
    });
  } catch (error) {
    // Retrying an already committed append or create could duplicate it.
    console.warn('[chatHistory] 对话已保存，列表更新时间更新失败:', error?.code || error?.message);
  }
}

function _emitChange(event) {
  const payload = {
    type: event.type,
    threadId: event.threadId || event.thread?.id || null,
    novelId: event.thread?.novelId ?? event.novelId ?? null,
    messageId: event.messageId || event.message?.id || null,
    title: event.thread?.title || event.title || null,
    updatedAt: event.thread?.updatedAt || event.updatedAt || new Date().toISOString(),
  };
  clientEvents.emit('chatHistory:changed', payload);
  for (const listener of changeListeners) {
    try {
      listener(event);
    } catch {
      // ignore listener failures
    }
  }
}

function subscribe(listener) {
  if (typeof listener !== 'function') return () => {};
  changeListeners.add(listener);
  return () => changeListeners.delete(listener);
}

// ---------- thread CRUD ----------

function listIndexEntries() {
  return withIndexLock(async index => {
    const files = new Set((await fs.readdir(threadsDir(), { withFileTypes: true }))
      .filter(file => file.isFile() && file.name.endsWith('.json'))
      .map(file => file.name.slice(0, -5)).filter(validThreadId));
    const entries = [];
    for (const entry of index.threads) {
      if (files.delete(entry?.id)) entries.push(entry);
    }
    let changed = entries.length !== index.threads.length;
    for (const id of files) {
      const thread = await readCandidate(id);
      if (thread) {
        entries.push(indexEntry(thread));
        changed = true;
      }
    }
    if (changed) await _writeIndex({ ...index, threads:entries });
    return entries;
  });
}

function newestFirst(a, b) {
  return new Date(b.updatedAt) - new Date(a.updatedAt);
}

async function listThreads(novelId) {
  let threads = await listIndexEntries();
  if (novelId !== undefined) {
    threads = threads.filter((t) => t.novelId === novelId || (!t.novelId && !novelId));
  }
  return threads.sort(newestFirst);
}

async function createThread({ title, novelId, maxBytes } = {}) {
  await _ensureThreadsDir();
  // Enforce quota before creating if a maxBytes is provided
  if (maxBytes && maxBytes > 0) {
    await enforceQuota(maxBytes);
  }
  const threadId = generateId('thread');
  const now = new Date().toISOString();
  const thread = {
    id: threadId,
    title: title || '新对话',
    novelId: novelId || null,
    createdAt: now,
    updatedAt: now,
    messages: [],
    currentNodeId: null,
    codexBinding: null,
  };
  await _readIndex(); // Refuse to create in an already malformed index.
  await enqueueThreadMutation(threadId, () => writeThread(threadId, thread));
  _emitChange({ type: 'create', threadId, thread });
  return thread;
}

async function getThread(threadId) {
  if (threadId == null || threadId === '') return null;
  const missing = Symbol();
  const thread = await readJson(await checkedFile(threadPath(threadId)), missing);
  if (thread === missing) return null;
  if (thread?.id !== threadId || !Array.isArray(thread.messages)) throw identityError('对话记录与文件不匹配');
  return thread;
}

// Broken rows cannot be used as evidence for recovery or deletion.
async function readCandidate(id) {
  try { return await getThread(id); }
  catch (error) {
    if (!(error instanceof SyntaxError) && error.code !== 'invalid_resource_name') throw error;
    return null;
  }
}

async function deleteThread(threadId, beforeDelete) {
  if (threadId == null || threadId === '') return;
  return enqueueBranchMutation(threadId, 'delete', async () => {
    if (beforeDelete) {
      await _readIndex();
      const thread = await getThread(threadId);
      if (!thread) return;
      await beforeDelete(thread);
    }
    await deleteThreadFile(threadId);
  });
}

async function deleteThreadFile(threadId, chooseDelete) {
  const result = await withIndexLock(async index => {
    // Recheck after any asynchronous archive callback or quota guard.
    const thread = await getThread(threadId);
    if (!thread) return { decision: 'skip' };
    const decision = chooseDelete ? await chooseDelete(thread) : 'delete';
    if (decision !== 'delete') return { decision };
    try { await fs.unlink(threadPath(threadId)); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    index.threads = index.threads.filter(item => item?.id !== threadId);
    await _writeIndex(index);
    return { decision, novelId: thread.novelId };
  });
  if (result.decision === 'delete') {
    _emitChange({ type: 'delete', threadId, novelId: result.novelId });
  }
  return result.decision;
}

async function renameThread(threadId, title) {
  return enqueueThreadMutation(threadId, async () => {
    const thread = await getThread(threadId);
    if (!thread) return null;
    thread.title = title || thread.title;
    thread.updatedAt = new Date().toISOString();
    await writeThread(threadId, thread);
    _emitChange({ type: 'rename', threadId, thread });
    return thread;
  });
}

async function setExecutionMode(threadId, novelId, executionMode) {
  if(!['ordinary','roleplay','auto_roleplay'].includes(executionMode))throw new Error('未知写作模式');
  return enqueueThreadMutation(threadId,async()=>{
    const thread=await getThread(threadId);tree.validate(thread,{novelId});
    thread.executionMode=executionMode;await writeThread(threadId, thread);
    _emitChange({type:'mode',threadId,novelId,thread});return thread;
  });
}

// ---------- message operations (DAG) ----------

function createMessage({ role, text, parentId, toolCalls, codexTurnId }) {
  return {
    id: generateId('msg'),
    parentId: parentId || null,
    role,
    text: text || '',
    timestamp: Date.now(),
    edited: false,
    toolCalls: toolCalls || null,
    codexTurnId: codexTurnId || null,
  };
}

async function appendMessage(threadId, message) {
  return enqueueThreadMutation(threadId, async () => {
    const thread = await getThread(threadId);
    if (!thread) return null;
    thread.messages = thread.messages || [];
    // Auto-link to previous message so getBranch() can reconstruct full chain
    if (message.parentId === undefined && thread.messages.length > 0) {
      message.parentId = thread.currentNodeId === undefined ? thread.messages.at(-1)?.id || null : thread.currentNodeId;
    }
    thread.messages.push(message);
    thread.currentNodeId = message.id;
    thread.revision = Number(thread.revision || 0) + 1;
    tree.rememberPath(thread);
    thread.updatedAt = new Date().toISOString();
    await writeThread(threadId, thread);
    _emitChange({ type: 'append', threadId, message, thread });
    return thread;
  });
}

async function ensureRuntimeMessage(threadId, message, parentId) {
  return enqueueThreadMutation(threadId, async () => {
    const thread = await getThread(threadId);
    if (!thread) return null;
    thread.messages = thread.messages || [];
    const id = String(message?.id || '');
    if (!id) throw new Error('runtime chat message requires a deterministic id');
    const existing = thread.messages.find((item) => item.id === id);
    if (existing) {
      if (String(existing.runtimeTaskRunId || '') !== String(message.runtimeTaskRunId || '') || String(existing.text || '') !== String(message.text || '')) {
        throw new Error(`runtime chat message identity collision: ${id}`);
      }
      return thread;
    }
    const parent = String(parentId || message.parentId || '');
    if (parent && !thread.messages.some((item) => item.id === parent)) {
      throw new Error(`runtime chat message parent is missing: ${parent}`);
    }
    const stored = { ...strictCloneJson(message), parentId: parent || null };
    thread.messages.push(stored);
    thread.currentNodeId = stored.id;
    thread.revision = Number(thread.revision || 0) + 1;
    tree.rememberPath(thread);
    thread.updatedAt = new Date().toISOString();
    await writeThread(threadId, thread);
    _emitChange({ type: 'append', threadId, message: stored, thread });
    return thread;
  });
}

// Host-owned, idempotent chat submission. The UI must not append first.
async function ensureUserMessage(threadId, novelId, message, options = {}) {
  return enqueueThreadMutation(threadId, async () => {
    const thread = await getThread(threadId);
    if (!thread || String(thread.novelId || '') !== String(novelId || '')) {
      const error = new Error('对话不属于目标小说，请重新选择对话');
      error.code = 'conversation_project_mismatch';
      throw error;
    }
    tree.validate(thread, options);
    if (options.executionMode) {
      if (!options.preserveThreadMode) thread.executionMode = options.executionMode;
      message = { ...message, executionMode: options.executionMode };
    }
    if (options.runId) thread.selectedRunId = options.runId;
    else delete thread.selectedRunId; // Legacy callers start a new request without a run owner.
    const existing = thread.messages.find(item => item.id === message.id);
    if (existing) {
      if (existing.role !== 'user' || String(existing.text).trim() !== String(message.text).trim() || !getBranch(thread).some(item => item.id === message.id)) {
        const error = new Error('用户消息身份或分支不一致');
        error.code = 'message_identity_conflict';
        throw error;
      }
      if (existing.deletedBy) throw new Error('用户消息已变化，请重新发送');
      if(options.executionMode)existing.executionMode=options.executionMode;
      if (options.runId && !existing.requestRunId) existing.requestRunId = options.runId;
      if (thread.currentNodeId !== existing.id) {
        thread.codexBinding = null;
        thread.revision = Number(thread.revision || 0) + 1;
      }
      tree.rememberPath(thread);
      thread.currentNodeId = existing.id;
      await writeThread(threadId, thread);
      return thread;
    }
    const stored = { ...message, ...(options.runId ? { requestRunId: options.runId } : {}), parentId: thread.currentNodeId || null, role: 'user', timestamp: Date.now() };
    thread.messages.push(stored);
    thread.currentNodeId = stored.id;
    thread.revision = Number(thread.revision || 0) + 1;
    tree.rememberPath(thread);
    thread.updatedAt = new Date().toISOString();
    await writeThread(threadId, thread);
    _emitChange({ type: 'append', threadId, message: stored, thread });
    return thread;
  });
}

async function saveRunMessage(threadId, message) {
  return enqueueThreadMutation(threadId, async () => {
    const thread = await getThread(threadId);
    if (!thread) throw new Error('运行所属对话不存在');
    if (!thread.messages.some(item => item.id === message.parentId && item.role === 'user')) throw new Error('运行所属用户消息不存在');
    const existing = thread.messages.find(item => item.id === message.id);
    if (existing && existing.runtimeTaskRunId !== message.runtimeTaskRunId) throw new Error('运行消息身份冲突');
    if (existing && Number(existing.execution?.version || 0) > Number(message.execution?.version || 0)) return thread;
    if (existing) {
      const incoming = strictCloneJson(message);
      // A recovered or late terminal checkpoint must never overwrite a manual
      // text revision. Tombstones and provenance remain on the existing node.
      if (existing.edited) delete incoming.text;
      Object.assign(existing, incoming);
    }
    else {
      thread.messages.push(strictCloneJson(message));
      if (thread.currentNodeId === message.parentId && (!Object.hasOwn(thread, 'selectedRunId') || thread.selectedRunId === message.runtimeTaskRunId)) thread.currentNodeId = message.id;
      thread.revision = Number(thread.revision || 0) + 1;
      tree.rememberPath(thread);
    }
    thread.updatedAt = new Date().toISOString();
    await writeThread(threadId, thread);
    _emitChange({ type: 'runtime-checkpoint', threadId, message, thread });
    return thread;
  });
}


async function editMessage(threadId, messageId, newText, options = {}) {
  return enqueueBranchMutation(threadId, 'edit', async () => {
    const thread = await getThread(threadId);
    tree.validate(thread, options);
    const msg = tree.assertVisible(thread, messageId);
    if (msg.execution?.resultOrigin === 'host_commit_receipt') throw new Error('保存回执不能编辑');
    if (!String(newText || '').trim()) throw new Error('消息不能为空');
    if (msg.text === newText) return thread;
    msg.editHistory ||= [];
    msg.editHistory.push({ text: msg.text, editedAt: msg.editedAt || null });
    msg.text = newText;
    msg.edited = true;
    msg.editedAt = new Date().toISOString();
    // Native turns are immutable. Re-import the edited branch on the next send,
    // rather than resuming a native thread that still contains the old reply.
    tree.changed(thread);
    await writeThread(threadId, thread);
    _emitChange({ type: 'edit', threadId, messageId, thread });
    return thread;
  });
}

/**
 * Revert to just before a message node: the target message and all of its
 * descendants are removed. The thread's currentNodeId is set to the target's
 * parent, or null when reverting before the root message.
 */
async function revertToNode(threadId, messageId) {
  return enqueueBranchMutation(threadId, 'revert', async () => {
    const thread = await getThread(threadId);
    if (!thread) return null;
    const messages = thread.messages || [];
    const target = messages.find((m) => m.id === messageId);
    if (!target) return null;

    // Build set of ancestor IDs from root to the target's parent.
    const keepIds = new Set();
    let cur = target.parentId ? messages.find((m) => m.id === target.parentId) : null;
    while (cur) {
      keepIds.add(cur.id);
      cur = cur.parentId ? messages.find((m) => m.id === cur.parentId) : null;
    }

    thread.messages = messages.filter((m) => keepIds.has(m.id));
    thread.currentNodeId = target.parentId || null;
    tree.changed(thread);
    await writeThread(threadId, thread);
    _emitChange({ type: 'revert', threadId, messageId, thread });
    return thread;
  });
}

/**
 * Get the current branch: messages from root to currentNodeId.
 */
function getBranch(thread) {
  return tree.getBranch(thread);
}

async function mutateTree(threadId, kind, options, mutation) {
  return enqueueBranchMutation(threadId, kind, async () => {
    const thread = await getThread(threadId);
    tree.validate(thread, options);
    mutation(thread);
    tree.changed(thread);
    await writeThread(threadId, thread);
    _emitChange({ type: kind, threadId, thread });
    return tree.view(thread);
  });
}

async function selectBranch(threadId, messageId, options = {}) {
  return mutateTree(threadId, 'select-branch', options, thread => {
    const message = thread.messages.find(item => item.id === messageId && !item.deletedBy);
    if (!message) throw new Error('目标版本不存在');
    // Only a sibling of a visible position may be selected. A descendant of a
    // deleted subtree cannot be reached by guessing an old node id.
    const positions = getBranch(thread);
    if (!positions.some(item => item.role === message.role && (item.parentId || null) === (message.parentId || null))
      && !(message.role === 'assistant' && positions.some(item => item.id === message.parentId && item.role === 'user'))) throw new Error('目标版本不属于当前分叉');
    tree.selectVersion(thread, messageId);
  });
}

async function deleteReply(threadId, messageId, scope, options = {}) {
  return mutateTree(threadId, 'delete-reply', options, thread => {
    if (!['message', 'branch'].includes(scope)) throw new Error('请选择删除范围');
    const target = tree.assertVisible(thread, messageId);
    if (target.role !== 'assistant') throw new Error('只能删除模型回复');
    tree.rememberPath(thread);
    const affected = scope === 'message' ? new Set([messageId]) : tree.descendants(thread, messageId);
    const operation = { id: generateId('delete'), messageId, scope, previousNodeId: thread.currentNodeId, ids: [], createdAt: new Date().toISOString() };
    for (const message of thread.messages) {
      if (affected.has(message.id) && !message.deletedBy) {
        message.deletedBy = operation.id;
        message.deletedScope = scope;
        operation.ids.push(message.id);
      }
    }
    operation.count = operation.ids.length;
    thread.deletions ||= [];
    thread.deletions.push(operation);
    if (scope === 'branch' || thread.currentNodeId === messageId) {
      const siblings = thread.messages.filter(item => item.parentId === target.parentId && item.role === target.role && !item.deletedBy);
      const before = siblings.filter(item => thread.messages.indexOf(item) < thread.messages.indexOf(target));
      const replacement = before.at(-1) || siblings[0];
      if (replacement) tree.selectVersion(thread, replacement.id);
      else thread.currentNodeId = target.parentId || null;
    }
    operation.afterNodeId = thread.currentNodeId;
  });
}

async function undoDelete(threadId, operationId, options = {}) {
  return mutateTree(threadId, 'undo-delete', options, thread => {
    const operation = thread.deletions?.find(item => item.id === operationId && !item.undone);
    if (!operation) throw new Error('该删除已撤销或不存在');
    for (const message of thread.messages) if (message.deletedBy === operation.id) { delete message.deletedBy; delete message.deletedScope; }
    operation.undone = true;
    // Do not discard conversations created since deletion.
    if (thread.currentNodeId === operation.afterNodeId && thread.messages.some(item => item.id === operation.previousNodeId)
      && tree.rawBranch(thread, operation.previousNodeId).every(item => !item.deletedBy || item.deletedScope === 'message')) thread.currentNodeId = operation.previousNodeId;
  });
}

// Runtime-only: startTurn already owns the conversation reservation. UI callers
// cannot bypass its active-turn guard by invoking this through IPC.
async function prepareGeneration(threadId, payload) {
  return enqueueThreadMutation(threadId, async () => {
    const thread = await getThread(threadId);
    const action = payload.historyAction;
    tree.validate(thread, { novelId: payload.novelId });
    const requestKey = payload.runId || payload.userMessageId;
    const signature = JSON.stringify({ kind: action.kind, messageId: action.messageId, userMessageId: payload.userMessageId, text: String(payload.text || '').trim() });
    const prepared = thread.generationRequests?.[requestKey];
    if (prepared) {
      if (prepared.signature !== signature) throw new Error('相同生成请求的内容不同');
      if (prepared.revision !== Number(thread.revision || 0)) throw new Error('已保存的生成请求之后历史发生变化，请从当前消息重新生成');
      return tree.assertVisible(thread, prepared.userMessageId);
    }
    tree.validate(thread, { expectedRevision: action.expectedRevision });
    if (!['regenerate', 'edit-send'].includes(action.kind)) throw new Error('不支持的历史生成操作');
    const source = tree.assertVisible(thread, action.messageId);
    if (source.role !== 'user') throw new Error('生成必须从用户消息开始');
    if (payload.continueFromRunId) throw new Error('历史重新生成不能沿用旧任务批准或继续身份');
    const text = String(payload.text || '').trim();
    if (!text) throw new Error('消息不能为空');
    tree.rememberPath(thread);
    let user = source;
    if (action.kind === 'edit-send' && text !== source.text.trim()) {
      if (thread.messages.some(item => item.id === payload.userMessageId)) throw new Error('新消息身份已存在');
      user = { id: payload.userMessageId, parentId: source.parentId || null, role: 'user', text, timestamp: Date.now(), editedFrom: source.id };
      thread.messages.push(user);
    } else if (text !== source.text.trim()) throw new Error('用户消息已变化，请刷新后重新生成');
    thread.currentNodeId = user.id;
    tree.changed(thread);
    thread.selectedRunId = payload.runId;
    thread.generationRequests ||= {};
    thread.generationRequests[requestKey] = { signature, userMessageId: user.id, revision: thread.revision };
    await writeThread(threadId, thread);
    _emitChange({ type: 'prepare-generation', threadId, thread });
    return user;
  });
}

async function updateThreadNovelId(threadId, novelId) {
  return enqueueBranchMutation(threadId, 'move', async () => {
  const thread = await getThread(threadId);
  if (!thread) return null;
  thread.novelId = novelId || null;
  thread.updatedAt = new Date().toISOString();
  await writeThread(threadId, thread);
  _emitChange({ type: 'move', threadId, novelId: thread.novelId, thread });
  return thread;
  });
}

async function updateCodexBinding(threadId, binding) {
  return enqueueThreadMutation(threadId, async () => {
    const thread = await getThread(threadId);
    if (!thread) return null;
    thread.codexBinding = binding ? strictCloneJson(binding) : null;
    thread.updatedAt = new Date().toISOString();
    await writeThread(threadId, thread);
    _emitChange({ type: 'codex-binding', threadId, codexBinding: thread.codexBinding, thread });
    return thread;
  });
}

// ---------- storage quota management ----------

async function _getStorageTotalBytes(verified) {
  const dir = threadsDir();
  await assertContainedFile(dir, indexPath());
  let totalBytes = 0;
  for (const name of await fs.readdir(dir)) {
    if (!name.endsWith('.json')) continue;
    const id = name.slice(0, -5);
    if (name !== INDEX_FILE && !validThreadId(id)) continue;
    let stat;
    try { stat = await fs.lstat(path.join(dir, name)); }
    catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    if (!stat.isFile() || stat.nlink !== 1) continue;
    if (verified && name !== INDEX_FILE && verified.get(id)?.ctimeMs !== stat.ctimeMs) {
      const thread = await readCandidate(id);
      if (!thread) { verified.delete(id); continue; }
      verified.set(id, { id, updatedAt: thread.updatedAt, ctimeMs: stat.ctimeMs });
    }
    totalBytes += stat.size;
  }
  return totalBytes;
}

async function getStorageStats() {
  const threads = await listThreads();
  return { totalBytes: await _getStorageTotalBytes(), threadCount: threads.length };
}

async function enforceQuota(maxBytes) {
  if (!maxBytes || maxBytes <= 0) return { deleted: 0 };
  return withFileLock(path.join(threadsDir(), 'quota'), async () => {
    // Reconcile the index before measuring: reconstruction can change its size.
    const threads = await listIndexEntries();
    // Keep normal list and under-limit checks cheap. Only a real overflow
    // requires validating bodies, once per unchanged file in this cleanup.
    if (getQuotaTarget(maxBytes, await _getStorageTotalBytes()) === null) return { deleted: 0 };
    const verified = new Map();
    const targetBytes = getQuotaTarget(maxBytes, await _getStorageTotalBytes(verified));
    if (targetBytes === null) return { deleted: 0 };

    let deleted = 0;
    // Use body timestamps, retaining reverse index order for equal times.
    const candidates = threads.map(t => verified.get(t.id)).filter(Boolean).sort(newestFirst).reverse();
    for (const t of candidates) {
      let mutationStarted = false;
      const continueDeleting = await enqueueBranchMutation(t.id, 'quota', async () => {
        mutationStarted = true;
        const p = threadPath(t.id);
        let decision;
        try {
          decision = await deleteThreadFile(t.id, async thread => {
            const total = await _getStorageTotalBytes(verified);
            if (total <= targetBytes) return 'stop';
            // A new commit while the guard was running is not this candidate.
            if (verified.get(t.id) !== t || thread.updatedAt !== t.updatedAt) return 'skip';
            return 'delete';
          });
        } catch (error) {
          try {
            await fs.lstat(p);
          } catch (statError) {
            if (statError.code !== 'ENOENT') throw statError;
            // The unlink committed even though the index write failed. Count it
            // once, repair the public index, and stop.
            deleted += 1;
            await listThreads();
            return false;
          }
          // The unlink failed and the thread still exists, so skip it.
          return true;
        }
        if (decision === 'delete') deleted += 1;
        return decision !== 'stop';
      }).catch((error) => {
        if (mutationStarted) throw error;
        // Guard rejections skip this candidate without stopping quota cleanup.
        return true;
      });
      if (!continueDeleting) break;
    }
    return { deleted };
  });
}

module.exports = {
  setExecutionMode,
  ensureUserMessage,
  saveRunMessage,
  listThreads,
  createThread,
  getThread,
  deleteThread,
  renameThread,
  appendMessage,
  ensureRuntimeMessage,
  editMessage,
  selectBranch,
  deleteReply,
  undoDelete,
  prepareGeneration,
  getThreadView: tree.view,
  revertToNode,
  getBranch,
  updateThreadNovelId,
  updateCodexBinding,
  createMessage,
  getStorageStats,
  enforceQuota,
  subscribe,
  isBranchMutationPending,
  setBranchMutationGuard,
};
