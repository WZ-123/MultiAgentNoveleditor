'use strict';

const { cloneJson: clone } = require('../../domain/json.mjs');

const { MAX_PATCH_RESOURCES } = require('../codex-runtime/limits');

const path = require('node:path');
const crypto = require('node:crypto');
const novelData = require('../store/novelData');
const { rawAtomicWriteFile } = require('../store/atomicFile');
const { assertProjectFile, readProjectText, readOptionalProjectText } = require('../store/entityIdentity');
const { validateNovelMetadata } = require('../store/novels');
const storage = require('../store/projectTransactions');
const { paths, novelPaths } = require('../store/paths');
const { hash } = require('../codex-runtime/contracts');
const { parseCandidateJson, parseCharacterJson, parseResourceRef, readResource, writeResource, deleteResource, stableJson, assertTimelineRepresentation } = require('./novelResources');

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
  if (parsed.kind === 'character' || parsed.kind === 'character-memory') {
    const input = parseCharacterJson(parsed, content, { allowMissing: true });
    if (parsed.kind === 'character-memory') return stableJson(novelData.normalizeCharacterMemory(input, parsed.key));
    const value = novelData.normalizeCharacter(input, { migrateLegacy: false });
    // Keep the existing eligibility check for cards submitted without an ID.
    if (value?.id !== parsed.key) throw new Error(`${resourceRef} 的 character.id 必须与 resourceRef 一致`);
    return stableJson({ schemaVersion: 1, ...value });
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
async function withNovelLock(entry, operation) {
  if (typeof entry.id !== 'string' || !entry.id.trim() || !path.isAbsolute(entry.dir)) throw new Error('小说事务身份缺失');
  const file = path.join(entry.dir, 'novel.json');
  // Do not create a project lock directory in place of a moved novel.
  if (!await assertProjectFile(entry.dir, file)) throw new Error('未找到小说元数据');
  return storage.exclusive(entry.dir, async () => {
    validateNovelMetadata(JSON.parse(await readProjectText(entry.dir, file)), { expectedId: entry.id, file });
    return operation();
  });
}

function atBaseline(snapshot, item) {
  return snapshot.exists === item.existed && snapshot.sourceHash === item.beforeHash;
}

function atCandidate(snapshot, item) {
  // Legacy deletions and literal text "null" share a hash. Never overwrite
  // present text on that ambiguous evidence alone.
  const exists = item.afterExists === undefined ? item.afterHash !== hash(null) : item.afterExists;
  return snapshot.exists === exists && snapshot.sourceHash === item.afterHash;
}

async function recoverTransaction(transaction) {
  const entry = { id: transaction.novelId, dir: transaction.novelDir };
  const { resources } = transaction;
  const refs = resources.map(item => item.resourceRef);
  if (!refs.length || new Set(refs).size !== refs.length) throw new Error('恢复资源为空或重复');
  assertTimelineRepresentation(refs);
  return withNovelLock(entry, () => storage.transaction(entry.dir, async () => {
    const pending = [];
    for (const item of resources) {
      if (typeof item.existed !== 'boolean' || typeof item.before !== 'string'
          || (!item.existed && item.before !== '') || hash(item.existed ? item.before : null) !== item.beforeHash) {
        throw new Error(`${item.resourceRef}: 恢复前的原文校验失败`);
      }
      const snapshot = await current(entry, item.resourceRef);
      if (atBaseline(snapshot, item)) continue;
      if (!atCandidate(snapshot, item)) throw new Error(`${item.resourceRef}: 资源已出现事务外修改`);
      pending.push(item);
    }
    for (const item of pending.reverse()) {
      if (item.existed) await writeResource(entry, item.resourceRef, item.before);
      else await undoCreation(entry, item.resourceRef, item.afterHash);
    }
    for (const item of resources) {
      if (!atBaseline(await current(entry, item.resourceRef), item)) throw new Error(`${item.resourceRef}: 恢复后读回校验失败`);
    }
  }));
}

// Always acquire the shared WAL lease before a novel transaction. In particular,
// no other process can see a live writer's prepared record as a crashed writer.
async function withRecoveredWal(action) {
  const dir = path.join(paths().root, 'mutation-service');
  return storage.exclusive(dir, async () => {
    const file = path.join(dir, 'wal.json');
    const text = await readOptionalProjectText(dir, file);
    const wal = text === null ? { schemaVersion: 1, blocked: false, transactions: [] } : JSON.parse(text);
    if (wal.blocked || wal.schemaVersion !== 1 || !Array.isArray(wal.transactions)) {
      throw Object.assign(new Error('存在未恢复事务，后续写入已阻止'), { code: 'recovery_required' });
    }
    const save = () => rawAtomicWriteFile(file, JSON.stringify(wal, null, 2), { mode: 0o600 });
    for (const transaction of wal.transactions) {
      if (transaction.status !== 'prepared') continue;
      try {
        await recoverTransaction(transaction);
        transaction.status = 'rolled_back';
        transaction.rollbackErrors = [];
      } catch (error) {
        transaction.status = 'recovery_required';
        transaction.rollbackErrors = [error.message];
        wal.blocked = true;
      }
      transaction.recoveredAt = new Date().toISOString();
      await save();
    }
    if (wal.blocked) throw Object.assign(new Error('崩溃事务无法安全恢复，后续写入已阻止'), { code: 'recovery_required' });
    return action?.(wal, save);
  });
}

async function recoverIncompleteTransactions() {
  return withRecoveredWal();
}

async function applyPrepared(entry, prepared, { assertCurrent } = {}) {
  return withRecoveredWal((wal, save) => withNovelLock(entry, async () => {
    let transaction;
    try {
      return await storage.transaction(entry.dir, async () => {
        assertCurrent?.();
        for (const dependency of prepared.dependencies || []) {
          const snapshot = await current(entry, dependency.resourceRef);
          if (snapshot.sourceHash !== (dependency.hash || hash(null))) throw Object.assign(new Error('候选依据资料已变化：' + dependency.resourceRef), { code: 'preparation_dependency_changed' });
        }
        const resources = prepared.resources.map(item => ({
          resourceRef: item.change.resourceRef, before: item.before, beforeHash: item.beforeHash,
          afterHash: item.afterHash, existed: item.existedBefore, afterExists: item.change.mode !== 'delete',
        }));
        for (const item of resources) {
          const snapshot = await current(entry, item.resourceRef);
          if (!atBaseline(snapshot, item) || snapshot.content !== item.before) throw Object.assign(new Error(`确认后资源再次变化：${item.resourceRef}`), { code: 'stale_hash' });
        }
        transaction = {
          transactionId: `mutation-${crypto.randomUUID()}`, novelId: entry.id, novelDir: entry.dir,
          reason: prepared.reason, status: 'prepared', verifiedResources: prepared.verifiedResources || [],
          resources, createdAt: new Date().toISOString(),
        };
        wal.transactions.push(transaction);
        await save();
        // Cancellation while waiting for locks or WAL cannot authorize a late write.
        // Once writing begins, finish this approved atomic transaction and retain its receipt.
        assertCurrent?.();
        for (const item of prepared.resources) {
          if (item.change.mode === 'delete') await deleteResource(entry, item.change.resourceRef);
          else await writeResource(entry, item.change.resourceRef, item.after);
        }
        for (const item of resources) {
          if (!atCandidate(await current(entry, item.resourceRef), item)) throw new Error(`写后读回校验失败：${item.resourceRef}`);
        }
        transaction.status = 'committed';
        transaction.committedAt = new Date().toISOString();
        await save();
        return {
          transactionId: transaction.transactionId, status: 'committed', verifiedResources: transaction.verifiedResources,
          resources: resources.map(({ resourceRef, beforeHash, afterHash }) => ({ resourceRef, beforeHash, afterHash })),
        };
      });
    } catch (error) {
      // Only the project transaction knows whether all physical writes were undone.
      if (transaction) {
        delete transaction.committedAt;
        transaction.error = error.message;
        transaction.rollbackErrors = error.recoveryError ? [error.recoveryError] : [];
        transaction.status = error.recoveryError ? 'recovery_required' : 'rolled_back';
        if (error.recoveryError) wal.blocked = true;
        await save();
      }
      throw error;
    }
  }));
}

module.exports = { applyPrepared, candidateFor, canonicalCandidate, prepareChanges, recoverIncompleteTransactions };
