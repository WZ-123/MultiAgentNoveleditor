'use strict';

const { cloneJson: clone } = require('../../domain/json.mjs');

const { createSerialQueue } = require('../store/serialQueue');
const {MAX_PATCH_RESOURCES}=require('../codex-runtime/limits');

const path = require('node:path');
const crypto = require('node:crypto');
const novelData = require('../store/novelData');
const { readJson, writeJson } = require('../store/jsonStore');
const storage = require('../store/projectTransactions');
const { paths, novelPaths } = require('../store/paths');
const { hash } = require('../codex-runtime/contracts');
const { parseCandidateJson, parseResourceRef, readResource, writeResource, deleteResource, stableJson, assertTimelineRepresentation } = require('./novelResources');
const { ResourceLockService } = require('../store/resourceLockService');

const locks = new ResourceLockService();
const walQueue = createSerialQueue();
const mutationQueue = createSerialQueue();

async function current(entry, resourceRef) {
  try { return { exists: true, ...(await readResource(entry, resourceRef)) }; }
  catch (error) {
    if (error?.code === 'context_incomplete' || error?.code === 'ENOENT') return { exists: false, resourceRef, content: '', sourceHash: hash(null), bytes: 0 };
    throw error;
  }
}
// Only rollback can remove a nodes document it just created.
async function undoCreation(entry, resourceRef, afterHash) {
  if (resourceRef !== 'outline:nodes') return deleteResource(entry, resourceRef);
  return storage.transaction(entry.dir, async () => {
    const snapshot = await current(entry, resourceRef);
    if (!snapshot.exists) return;
    if (snapshot.sourceHash !== afterHash) throw new Error('outline:nodes 已出现事务外修改');
    await storage.writeFile(novelPaths(entry.dir).outlineNodes, null);
  });
}

function candidateFor(change, snapshot) {
  const mode = String(change.mode || '');
  if (mode === 'delete') return null;
  if (mode === 'create' || mode === 'replace') return typeof change.content === 'string' ? change.content : stableJson(change.content);
  throw new Error(`不支持的变更模式：${mode}`);
}
function canonicalCandidate(resourceRef, content, snapshot) {
  resourceRef = String(resourceRef);
  if (resourceRef === 'outline:hierarchy') throw new Error('outline:hierarchy 是只读目录索引');
  if (resourceRef === 'outline:nodes') {
    if (content == null) throw Object.assign(new Error('该资源不允许删除：outline:nodes'), { code: 'unsupported_resource_deletion' });
    return stableJson(novelData.validateOutlineNodes(parseCandidateJson(resourceRef, content)));
  }
  if (content == null) return null;
  if (resourceRef === 'novel:meta' || resourceRef === 'world:places') {
    return stableJson(parseCandidateJson(resourceRef, content, snapshot?.novelId));
  }
  const parsed = parseResourceRef(resourceRef);
  if (parsed.kind === 'asset') {
    const asset = parseCandidateJson(resourceRef, content);
    const previous = snapshot?.content ? parseCandidateJson(resourceRef, snapshot.content) : null;
    return stableJson(novelData.normalizeAsset({ ...previous, ...asset }));
  }
  if (parsed.kind === 'character') {
    const value = novelData.normalizeCharacter(parseCandidateJson(resourceRef, content), { migrateLegacy: false });
    if (!value?.id || value.id !== parsed.key) throw new Error(`${resourceRef} 的 character.id 必须与 resourceRef 一致`);
    return stableJson({ schemaVersion: 1, ...value });
  }
  if (parsed.kind === 'character-memory') {
    const value = novelData.normalizeCharacterMemory(parseCandidateJson(resourceRef, content), parsed.key);
    if (value.characterId !== parsed.key) throw new Error(`${resourceRef} 的 characterId 必须与 resourceRef 一致`);
    return stableJson(value);
  }
  if (parsed.kind === 'timeline') {
    const values = parseCandidateJson(resourceRef, content);
    if (!Array.isArray(values)) throw new Error(`${resourceRef} 必须是 JSON 数组`);
    return stableJson(values.map((event) => novelData.normalizeTimelineEvent(event)));
  }
  if (parsed.kind === 'timeline-event') {
    const event = parseCandidateJson(resourceRef, content);
    if (novelData.timelineEventIdKey(event?.id) !== parsed.key) throw new Error(`${resourceRef} 的 timeline.id 必须与 resourceRef 一致`);
    const id = snapshot?.exists ? parseCandidateJson(resourceRef, snapshot.content).id : event.id;
    return stableJson(novelData.normalizeTimelineEvent({ ...event, id }));
  }
  return content;
}
async function prepareChanges(entry, request) {
  const changes = Array.isArray(request?.changes) ? request.changes : [];
  if (!String(request?.reason || '').trim()) throw new Error('小说变更事务需要 reason');
  if (!changes.length || changes.length > MAX_PATCH_RESOURCES) throw new Error('单次变更资源数必须为 1–64');
  const refs = changes.map((change) => String(change?.resourceRef || ''));
  if (refs.some((ref) => !ref) || new Set(refs).size !== refs.length) throw new Error('resourceRef 不能为空或重复');
  assertTimelineRepresentation(refs);
  const prepared = [];
  for (const change of changes) {
    const snapshot = await current(entry, change.resourceRef);
    const createMode = change.mode === 'create';
    const parsed = parseResourceRef(change.resourceRef);
    // The editor materializes a zero-byte chapter as soon as a new tab is
    // opened.  From the model's point of view this is still the first write,
    // so allow create to adopt that placeholder while keeping create strict
    // for every non-empty resource and every other resource kind.
    const adoptEmptyChapter = createMode
      && snapshot.exists
      && (parsed.kind === 'chapter' || (parsed.kind === 'outline' && parsed.key === 'chapter'))
      && snapshot.content === '';
    if (!createMode && String(change.baseHash || '') !== snapshot.sourceHash) {
      const error = new Error(`资源版本已变化：${change.resourceRef}`);
      error.code = 'stale_hash';
      throw error;
    }
    if (createMode && snapshot.exists && !adoptEmptyChapter) throw new Error(`资源已存在，不能 create：${change.resourceRef}`);
    if (!createMode && !snapshot.exists) throw new Error(`资源不存在：${change.resourceRef}`);
    const candidate = canonicalCandidate(change.resourceRef, candidateFor(change, snapshot), snapshot);
    prepared.push({ change: clone(change), existedBefore: snapshot.exists, before: snapshot.content, beforeHash: snapshot.sourceHash, after: candidate, afterHash: hash(candidate) });
  }
  return {
    reason: String(request.reason).trim(),
    resources: prepared,
    preview: prepared.map((item) => ({ resourceRef: item.change.resourceRef, mode: item.change.mode, beforeHash: item.beforeHash, afterHash: item.afterHash, before: item.before, after: item.after })),
  };
}
async function appendWal(record) {
  const file = path.join(paths().root, 'mutation-service', 'wal.json');
  return walQueue.run(async () => {
    const wal = await readJson(file, { schemaVersion: 1, blocked: false, transactions: [] });
    if (wal.blocked) { const error = new Error('存在未恢复事务，后续写入已阻止'); error.code = 'recovery_required'; throw error; }
    const index = wal.transactions.findIndex((item) => item.transactionId === record.transactionId);
    if (index >= 0) wal.transactions[index] = record; else wal.transactions.push(record);
    if (record.status === 'recovery_required') wal.blocked = true;
    await writeJson(file, wal, { mode: 0o600 });
  });
}
async function recoverIncompleteTransactions() {
  return walQueue.run(async () => {
    const file = path.join(paths().root, 'mutation-service', 'wal.json');
    const wal = await readJson(file, { schemaVersion: 1, blocked: false, transactions: [] });
    if (wal.blocked) { const error = new Error('存在未恢复事务，后续写入已阻止'); error.code = 'recovery_required'; throw error; }
    for (const transaction of wal.transactions.filter((item) => item.status === 'prepared')) {
      const entry = { id: transaction.novelId, dir: transaction.novelDir };
      const refs = transaction.resources.map((item) => item.resourceRef);
      await locks.withLocks(refs, async () => {
        const failures = [];
        for (const item of [...transaction.resources].reverse()) {
          try {
            const snapshot = await current(entry, item.resourceRef);
            if (snapshot.sourceHash === item.beforeHash) continue;
            if (snapshot.sourceHash !== item.afterHash) throw new Error('资源已出现事务外修改');
            if (item.existed) await writeResource(entry, item.resourceRef, item.before);
            else if (snapshot.exists) await undoCreation(entry, item.resourceRef, item.afterHash);
            if ((await current(entry, item.resourceRef)).sourceHash !== item.beforeHash) throw new Error('恢复后读回校验失败');
          } catch (error) { failures.push(`${item.resourceRef}: ${error.message}`); }
        }
        transaction.status = failures.length ? 'recovery_required' : 'rolled_back';
        transaction.recoveredAt = new Date().toISOString();
        transaction.rollbackErrors = failures;
        if (failures.length) wal.blocked = true;
      });
    }
    await writeJson(file, wal, { mode: 0o600 });
    if (wal.blocked) { const error = new Error('崩溃事务无法安全恢复，后续写入已阻止'); error.code = 'recovery_required'; throw error; }
  });
}
async function applyPreparedTransaction(entry, prepared, { assertCurrent } = {}) {
  const refs = [...new Set([...prepared.resources.map((item) => item.change.resourceRef),...(prepared.dependencies||[]).map(item=>item.resourceRef)])];
  return locks.withLocks(refs, async () => {
    assertCurrent?.();
    for(const dependency of prepared.dependencies || []) {
      const snapshot=await current(entry,dependency.resourceRef);
      if(snapshot.sourceHash!==(dependency.hash || hash(null)))throw Object.assign(new Error('候选依据资料已变化：'+dependency.resourceRef),{code:'preparation_dependency_changed'});
    }
    for (const item of prepared.resources) {
      const snapshot = await current(entry, item.change.resourceRef);
      if (snapshot.sourceHash !== item.beforeHash) { const error = new Error(`确认后资源再次变化：${item.change.resourceRef}`); error.code = 'stale_hash'; throw error; }
    }
    const transaction = { transactionId: `mutation-${crypto.randomUUID()}`, novelId: entry.id, novelDir: entry.dir, reason: prepared.reason, status: 'prepared', verifiedResources:prepared.verifiedResources||[], resources: prepared.resources.map((item) => ({ resourceRef: item.change.resourceRef, before: item.before, beforeHash: item.beforeHash, afterHash: item.afterHash, existed: item.existedBefore })), createdAt: new Date().toISOString() };
    await appendWal(transaction);
    const written = [];
    try {
      // Cancellation while waiting for locks or WAL cannot authorize a late write.
      // Once writing begins, finish this approved atomic transaction and retain its receipt.
      assertCurrent?.();
      for (const item of prepared.resources) {
        if (item.change.mode === 'delete') await deleteResource(entry, item.change.resourceRef);
        else await writeResource(entry, item.change.resourceRef, item.after);
        written.push(item);
      }
      for (const item of prepared.resources) {
        const after = await current(entry, item.change.resourceRef);
        if (after.sourceHash !== item.afterHash) throw new Error(`写后读回校验失败：${item.change.resourceRef}`);
      }
      transaction.status = 'committed';
      transaction.committedAt = new Date().toISOString();
      await appendWal(transaction);
      return { transactionId: transaction.transactionId, status: 'committed', verifiedResources:prepared.verifiedResources||[], resources: prepared.resources.map((item) => ({ resourceRef: item.change.resourceRef, beforeHash: item.beforeHash, afterHash: item.afterHash })) };
    } catch (error) {
      const rollbackErrors = [];
      for (const item of written.reverse()) {
        try {
          if (!item.existedBefore) await undoCreation(entry, item.change.resourceRef, item.afterHash);
          else await writeResource(entry, item.change.resourceRef, item.before);
        } catch (rollbackError) { rollbackErrors.push(`${item.change.resourceRef}: ${rollbackError.message}`); }
      }
      transaction.status = rollbackErrors.length ? 'recovery_required' : 'rolled_back';
      transaction.error = error.message;
      transaction.rollbackErrors = rollbackErrors;
      await appendWal(transaction);
      if (rollbackErrors.length) error.code = 'recovery_required';
      throw error;
    }
  });
}

async function applyPrepared(entry, prepared, options = {}) {
  return mutationQueue.run(async () => {
    await recoverIncompleteTransactions();
    return storage.transaction(entry.dir,()=>applyPreparedTransaction(entry, prepared, options));
  });
}

module.exports = { applyPrepared, candidateFor, canonicalCandidate, prepareChanges, recoverIncompleteTransactions };
