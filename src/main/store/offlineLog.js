'use strict';

/**
 * Offline Operation Log — records user edits while offline for later sync.
 *
 * Each log entry:
 *   {
 *     id, timestamp, type: 'character'|'world'|'outline'|'chapter'|'asset'|...,
 *     action: 'create'|'update'|'delete',
 *     targetId, targetName,
 *     payload: { ... },
 *     networkStatus: 'offline'|'disconnected',
 *     synced: boolean,
 *     novelId
 *   }
 *
 * Storage: <userData>/offline-logs/<novelId>-<date>.jsonl
 * Also an index: <userData>/offline-logs/index.json
 */

const fs = require('node:fs').promises;
const path = require('node:path');
const { paths, generateId } = require('./paths');
const { contentHashExact } = require('./resourceIdentity');
const { readJson, writeJson } = require('./jsonStore');
const { getQuotaTarget } = require('./storageQuota');

const LOGS_DIR = 'offline-logs';
const INDEX_FILE = 'index.json';

function logsDir() {
  return path.join(paths().root, LOGS_DIR);
}

function logFilePath(novelId, dateStr) {
  if (novelId) require('./entityIdentity').assertEntityId(novelId);
  return path.join(logsDir(), `${novelId || 'global'}-${dateStr}.jsonl`);
}

function indexPath() {
  return path.join(logsDir(), INDEX_FILE);
}

async function _ensureLogsDir() {
  await fs.mkdir(logsDir(), { recursive: true });
}

async function _readIndex() {
  return readJson(indexPath(), { entries: [] });
}

async function _writeIndex(index) {
  await _ensureLogsDir();
  await writeJson(indexPath(), index);
}

function _todayStr() {
  return new Date().toISOString().slice(0, 10);
}

// ---------- network detection ----------

function getNetworkStatus() {
  // In main process we don't have navigator.onLine.
  // We rely on the renderer telling us, or we infer from recent API failures.
  return 'unknown';
}

// ---------- log entry CRUD ----------

async function appendEntry({ type, action, targetId, targetName, payload, networkStatus, novelId, persistence = 'pending', change }) {
  await _ensureLogsDir();
  const entry = {
    id: generateId('offline'),
    schemaVersion: 2, persistence, change,
    timestamp: new Date().toISOString(),
    type: type || 'unknown',
    action: action || 'update',
    targetId: targetId || '',
    targetName: targetName || '',
    payload: payload || {},
    payloadHash: contentHashExact(JSON.stringify(payload || {})),
    networkStatus: networkStatus || 'offline',
    synced: false,
    novelId: novelId || null,
  };
  const date = _todayStr();
  const file = logFilePath(novelId, date);
  const line = JSON.stringify(entry) + '\n';
  await fs.appendFile(file, line, 'utf8');

  // Update index
  const idx = await _readIndex();
  idx.entries = idx.entries || [];
  idx.entries.push({ id: entry.id, novelId, timestamp: entry.timestamp, synced: false, date });
  await _writeIndex(idx);
  return entry;
}

async function _loadSelectedEntries(entries) {
  const groups = new Map();
  for (const entry of entries) {
    const file = logFilePath(entry.novelId, entry.date);
    if (!groups.has(file)) groups.set(file, []);
    groups.get(file).push(entry);
  }

  const loaded = new Map();
  for (const [file, selected] of groups) {
    const remaining = new Set(selected.map((entry) => entry.id));
    const payloads = new Map();
    try {
      const lines = (await fs.readFile(file, 'utf8')).split('\n');
      for (const line of lines) {
        if (!line) continue;
        const obj = JSON.parse(line);
        if (!remaining.has(obj.id)) continue;
        payloads.set(obj.id, obj);
        remaining.delete(obj.id);
        if (remaining.size === 0) break;
      }
    } catch (error) {
      const unresolved = selected.find((entry) => !payloads.has(entry.id)) || selected[0];
      throw new Error(`离线记录无法读取 (${unresolved.id}): ${error.message}`);
    }
    for (const entry of selected) {
      const payload = payloads.get(entry.id);
      if (!payload) throw new Error(`离线记录载荷缺失 (${entry.id})，请保留日志并恢复`);
      loaded.set(entry, { ...payload, synced: entry.synced, receipt: entry.receipt });
    }
  }
  return entries.map((entry) => loaded.get(entry));
}

async function listUnsyncedEntries(novelId) {
  const idx = await _readIndex();
  const entries = (idx.entries || []).filter((e) => !e.synced && (!novelId || e.novelId === novelId));
  return _loadSelectedEntries(entries);
}

async function listUnsyncedByType(novelId) {
  const entries = await listUnsyncedEntries(novelId);
  const byType = {};
  for (const e of entries) {
    byType[e.type] = byType[e.type] || [];
    byType[e.type].push(e);
  }
  return byType;
}

async function markSynced(entryIds, receipts = {}) {
  if (!Array.isArray(entryIds) || entryIds.length === 0) return;
  const idx = await _readIndex();
  const idSet = new Set(entryIds);
  for (const e of idx.entries || []) {
    if (idSet.has(e.id)) {
      const receipt = receipts[e.id] || e.receipt;
      if (!receipt) throw new Error('each offline entry requires a host commit receipt');
      e.synced = true; e.receipt = receipt;
    }
  }
  await _writeIndex(idx);
}

async function discardUnsynced(novelId) {
  const idx = await _readIndex();
  const toRemove = (idx.entries || []).filter((e) => !e.synced && (!novelId || e.novelId === novelId));
  const idSet = new Set(toRemove.map((e) => e.id));
  idx.entries = (idx.entries || []).filter((e) => !idSet.has(e.id));
  await _writeIndex(idx);
  // Also remove from jsonl files is tricky; we just leave orphaned lines.
  return { discarded: toRemove.length };
}

// ---------- storage quota ----------

async function getStorageStats() {
  const dir = logsDir();
  let totalBytes = 0;
  try {
    const files = await fs.readdir(dir);
    for (const f of files) {
      if (!f.endsWith('.jsonl') && f !== INDEX_FILE) continue;
      const stat = await fs.stat(path.join(dir, f));
      totalBytes += stat.size;
    }
  } catch { /* ignore */ }
  return { totalBytes };
}

async function enforceQuota(maxBytes) {
  if (!maxBytes || maxBytes <= 0) return { deleted: 0 };
  let stats = await getStorageStats();
  const targetBytes = getQuotaTarget(maxBytes, stats.totalBytes);
  if (targetBytes === null) return { deleted: 0 };

  let deleted = 0;
  // Get all jsonl files sorted by date (oldest first)
  const dir = logsDir();
  let files = [];
  try {
    files = await fs.readdir(dir);
  } catch { return { deleted: 0 }; }

  const jsonlFiles = [];
  for (const f of files) {
    if (!f.endsWith('.jsonl')) continue;
    try {
      const stat = await fs.stat(path.join(dir, f));
      jsonlFiles.push({ name: f, size: stat.size, mtime: stat.mtime });
    } catch { /* ignore */ }
  }
  jsonlFiles.sort((a, b) => a.mtime - b.mtime);

  const index = await _readIndex();
  const pendingFiles = new Set((index.entries || []).filter((entry) => !entry.synced).map((entry) => path.basename(logFilePath(entry.novelId, entry.date))));
  for (const f of jsonlFiles) {
    if (pendingFiles.has(f.name)) continue;
    if (stats.totalBytes <= targetBytes) break;
    try {
      await fs.unlink(path.join(dir, f.name));
      stats.totalBytes -= f.size;
      deleted += 1;
    } catch { /* ignore */ }
  }
  return { deleted };
}


// Local IPC logs describe operations already committed to this same disk. They
// are acknowledged without executing them a second time. Legacy summaries lack
// that proof and must never become overwrite payloads.
const { ResourceLockService } = require('./resourceLockService');
const syncLocks = new ResourceLockService();
async function _commitPendingEntry(novelId, entryId, entry) {
  const change = entry.change;
  if (!change || !['create', 'replace', 'delete', 'patch'].includes(change.mode) || !change.resourceRef || !change.baseHash) {
    throw new Error(`unsupported or incomplete offline operation: ${entry.type}/${entry.action}`);
  }
  const prefix = { character: 'character:', chapter: 'chapter:', world: 'world:', style: 'style:', timeline: 'timeline:', outline: 'outline:', asset: 'asset:' }[entry.type];
  if (!prefix || !change.resourceRef.startsWith(prefix)) throw new Error('offline operation target/type mismatch');
  const novels = require('./novels');
  const { hash } = require('../codex-runtime/contracts');
  const { prepareChanges } = require('../mcp/mutationService');
  const { readResource, writeResource, deleteResource } = require('../mcp/novelResources');
  return novels.withProjectIdentity(novelId, async () => {
    const target = await novels.getNovelById(novelId);
    if (!target) throw new Error('offline target novel is missing');
    // Logical offline changes use the same domain stores inside the shared
    // project transaction. They do not enter the independent writing queue.
    return require('./projectTransactions').transaction(target.dir, async () => {
      const prepared = await prepareChanges(target, { reason: `offline ${entryId}`, changes: [change] });
      const candidate = prepared.resources[0];
      if (change.mode === 'delete') {
        await deleteResource(target, change.resourceRef).catch(error => {
          if (error.code === 'unsupported_resource_deletion') throw new Error(`unsupported offline deletion: ${change.resourceRef}`);
          throw error;
        });
      } else {
        await writeResource(target, change.resourceRef, candidate.after);
      }
      const current = await readResource(target, change.resourceRef).catch((error) => {
        if (change.mode === 'delete' && ['ENOENT', 'context_incomplete'].includes(error.code)) return { sourceHash: hash(null) };
        throw error;
      });
      if (current.sourceHash !== candidate.afterHash) throw new Error('offline storage readback mismatch');
      return { entryId, novelId, status: 'committed', resourceRef: change.resourceRef, afterHash: candidate.afterHash };
    }, { id: `offline-${entryId}`, fingerprint: hash(change) });
  });
}
async function syncEntry(novelId, entryId) {
  if (!novelId) throw new Error('offline sync requires a bound novel');
  return syncLocks.withLocks(['offline-index'], async () => {
    const index = await _readIndex();
    const indexed = (index.entries || []).find((entry) => entry.id === entryId);
    if (!indexed || indexed.novelId !== novelId) throw new Error('offline entry belongs to another novel');
    if (indexed.synced) return indexed.receipt;
    const [entry] = await _loadSelectedEntries([indexed]);
    if (!entry || entry.schemaVersion !== 2) throw new Error('旧离线记录缺少完整数据或保存凭证，请审阅，禁止自动覆盖');
    let receipt;
    if (entry.persistence === 'local_committed') {
      receipt = { entryId, novelId, status: 'already_saved_locally', payloadHash: entry.payloadHash, acknowledgedAt: new Date().toISOString() };
    } else {
      receipt = await _commitPendingEntry(novelId, entryId, entry);
    }
    await markSynced([entryId], { [entryId]: receipt });
    return receipt;
  });
}

module.exports = {
  syncEntry,
  appendEntry: (entry) => syncLocks.withLocks(['offline-index'], () => appendEntry(entry)),
  listUnsyncedEntries,
  listUnsyncedByType,
  markSynced: (ids) => syncLocks.withLocks(['offline-index'], () => markSynced(ids)),
  discardUnsynced: (id) => syncLocks.withLocks(['offline-index'], () => discardUnsynced(id)),
  getStorageStats,
  enforceQuota: (quota) => syncLocks.withLocks(['offline-index'], () => enforceQuota(quota)),
};
