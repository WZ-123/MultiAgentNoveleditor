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
const { assertEntityId, assertContainedFile } = require('./entityIdentity');
const { readJson, writeJson } = require('./jsonStore');
const { getQuotaTarget } = require('../../domain/storageQuota.mjs');

const LOGS_DIR = 'offline-logs';
const INDEX_FILE = 'index.json';

function logsDir() {
  return path.join(paths().root, LOGS_DIR);
}

function logFilePath(novelId, dateStr) {
  if (novelId && assertEntityId(novelId) !== novelId) throw new Error('invalid offline novel id');
  if (typeof dateStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(dateStr)
      || new Date(dateStr).toJSON()?.slice(0, 10) !== dateStr) {
    throw new Error('invalid offline log date');
  }
  return path.join(logsDir(), `${novelId || 'global'}-${dateStr}.jsonl`);
}

function indexPath() {
  return path.join(logsDir(), INDEX_FILE);
}

async function _ensureLogsDir() {
  await fs.mkdir(logsDir(), { recursive: true });
}

async function _readIndex() {
  await assertContainedFile(logsDir(), indexPath());
  return readJson(indexPath(), { entries: [] });
}

async function _writeIndex(index) {
  await _ensureLogsDir();
  await assertContainedFile(logsDir(), indexPath());
  await writeJson(indexPath(), index);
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
  const date = entry.timestamp.slice(0, 10);
  const file = logFilePath(novelId, date);
  const idx = await _readIndex();
  await assertContainedFile(logsDir(), file);
  const line = JSON.stringify(entry) + '\n';
  await fs.appendFile(file, line, 'utf8');

  // Update index
  idx.entries = idx.entries || [];
  idx.entries.push({ id: entry.id, novelId, timestamp: entry.timestamp, synced: false, date });
  await _writeIndex(idx);
  return entry;
}

function assertReceipt(entry, receipt) {
  if (!receipt || !entry.novelId || receipt.entryId !== entry.id || receipt.novelId !== entry.novelId) {
    throw new Error('offline receipt does not match entry');
  }
}

// Only the selected IDs must be unambiguous, including across projects and
// already confirmed rows. A damaged unrelated log must not block a retry.
function selectEntries(index, matches) {
  const all = index.entries || [];
  const selected = all.filter(matches);
  const ids = new Set(selected.map(entry => entry.id));
  const seen = new Set();
  for (const entry of all) {
    if (!ids.has(entry.id)) continue;
    if (typeof entry.id !== 'string' || !entry.id.trim() || seen.has(entry.id)) {
      throw new Error('invalid or duplicate offline entry id');
    }
    seen.add(entry.id);
    if (entry.receipt && typeof entry.receipt === 'object') assertReceipt(entry, entry.receipt);
  }
  return selected;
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
      await assertContainedFile(logsDir(), file);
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
      // Older summaries may omit the project. They remain readable but can
      // never authorize a write. Version 2 always persists the bound project.
      if ((payload.schemaVersion === 2 || payload.novelId != null) && (payload.novelId || null) !== (entry.novelId || null)) {
        throw new Error('offline payload belongs to another novel');
      }
      loaded.set(entry, { ...payload, synced: entry.synced, receipt: entry.receipt });
    }
  }
  return entries.map((entry) => loaded.get(entry));
}

async function listUnsyncedEntries(novelId) {
  const idx = await _readIndex();
  const entries = selectEntries(idx, (e) => !e.synced && (!novelId || e.novelId === novelId));
  return _loadSelectedEntries(entries);
}

async function listUnsyncedByType(novelId) {
  const entries = await listUnsyncedEntries(novelId);
  return Object.groupBy(entries, entry => entry.type);
}

async function markSynced(entryIds, hostReceipt) {
  if (!Array.isArray(entryIds) || entryIds.length === 0) return;
  const idx = await _readIndex();
  const idSet = new Set(entryIds);
  const pending = selectEntries(idx, entry => idSet.has(entry.id) && !entry.synced);
  if (!pending.length) return;
  for (const entry of pending) {
    const receipt = hostReceipt ?? entry.receipt;
    if (!receipt) throw new Error('each offline entry requires a host commit receipt');
    assertReceipt(entry, receipt);
    entry.synced = true;
    entry.receipt = receipt;
  }
  // The standalone IPC can only confirm an existing receipt. The host already
  // read its selected payload under this lock before obtaining a new one.
  if (!hostReceipt) await _loadSelectedEntries(pending);
  await _writeIndex(idx);
}

async function discardUnsynced(novelId) {
  const idx = await _readIndex();
  const entries = idx.entries || [];
  idx.entries = entries.filter(entry => entry.synced || (novelId && entry.novelId !== novelId));
  await _writeIndex(idx);
  // Also remove from jsonl files is tricky; we just leave orphaned lines.
  return { discarded: entries.length - idx.entries.length };
}

// ---------- storage quota ----------

async function scanLogs() {
  const dir = logsDir();
  const jsonlFiles = [];
  let totalBytes = 0;
  try {
    if (!(await fs.lstat(dir)).isDirectory()) return { totalBytes, jsonlFiles };
    for (const name of await fs.readdir(dir)) {
      if (!name.endsWith('.jsonl') && name !== INDEX_FILE) continue;
      const stat = await fs.lstat(path.join(dir, name)).catch(() => null);
      if (!stat?.isFile()) continue;
      totalBytes += stat.size;
      if (name !== INDEX_FILE) jsonlFiles.push({ name, size: stat.size, mtime: stat.mtime });
    }
  } catch { /* missing or unreadable log directory */ }
  return { totalBytes, jsonlFiles };
}

async function getStorageStats() {
  const { totalBytes } = await scanLogs();
  return { totalBytes };
}

async function enforceQuota(maxBytes) {
  if (!maxBytes || maxBytes <= 0) return { deleted: 0 };
  const stats = await scanLogs();
  const targetBytes = getQuotaTarget(maxBytes, stats.totalBytes);
  if (targetBytes === null) return { deleted: 0 };

  let deleted = 0;
  const dir = logsDir();
  const { jsonlFiles } = stats;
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

// Keep index mutations serialized until the host has produced a receipt.
// A failed commit or index write leaves the entry available for retry.
const { ResourceLockService } = require('./resourceLockService');
const syncLocks = new ResourceLockService();
async function confirmEntry(novelId, entryId, getReceipt) {
  if (!novelId) throw new Error('offline sync requires a bound novel');
  return syncLocks.withLocks(['offline-index'], async () => {
    const index = await _readIndex();
    const [indexed] = selectEntries(index, entry => entry.id === entryId);
    if (!indexed || indexed.novelId !== novelId) throw new Error('offline entry belongs to another novel');
    // An opaque historical label may be displayed, but cannot prove a commit.
    if (indexed.receipt != null) assertReceipt(indexed, indexed.receipt);
    if (indexed.synced) return indexed.receipt;
    const [entry] = await _loadSelectedEntries([indexed]);
    if (!entry || entry.schemaVersion !== 2) throw new Error('旧离线记录缺少完整数据或保存凭证，请审阅，禁止自动覆盖');
    const receipt = await getReceipt(entry);
    assertReceipt(indexed, receipt);
    await markSynced([entryId], receipt);
    return receipt;
  });
}

module.exports = {
  confirmEntry,
  appendEntry: (entry) => syncLocks.withLocks(['offline-index'], () => appendEntry(entry)),
  listUnsyncedEntries,
  listUnsyncedByType,
  markSynced: (ids) => syncLocks.withLocks(['offline-index'], () => markSynced(ids)),
  discardUnsynced: (id) => syncLocks.withLocks(['offline-index'], () => discardUnsynced(id)),
  getStorageStats,
  enforceQuota: (quota) => syncLocks.withLocks(['offline-index'], () => enforceQuota(quota)),
};
