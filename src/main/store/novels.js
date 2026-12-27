'use strict';

/**
 * Novels store — manages the registry of novel projects (one-novel-one-directory).
 *
 * <userData>/novels.json holds the registry: { novels: [{ id, title, dir, addedAt, lastOpenedAt }, ...] }
 * Each novel directory holds its own novel.json (metadata).
 */

const path = require('node:path');
const fs = require('node:fs').promises;
const { paths, novelPaths, ensureNovelLayout, generateId } = require('./paths');
const { createChapterNaming, resolveChapterNaming } = require('../../domain/chapterNaming.mjs');
const { readJson, writeJson } = require('./jsonStore');
const { readOptionalProjectText } = require('./entityIdentity');
const { canonicalRoot } = require('./projectTransactions');

const SCHEMA_VERSION = 1;

function novelMetadataError(code, message) {
  const error = Object.assign(new Error(message), { code });
  if (code === 'recovery_required') error.retryable = true;
  return error;
}

// An alias to the project directory is valid. Never resolve a link at the
// file itself. Older directory-only naming and structure files can lack an ID.
async function readNovelMetadataFile(dir) {
  const root = canonicalRoot(dir);
  const text = await readOptionalProjectText(root, path.join(root, 'novel.json'));
  return text === null ? undefined : JSON.parse(text);
}

async function readNovelMetadata(dir, { expectedId = null, allowMissing = false, missingCode = 'recovery_required' } = {}) {
  const file = path.join(dir, 'novel.json');
  const meta = await readNovelMetadataFile(dir);
  if (meta === undefined) {
    if (allowMissing) return null;
    throw novelMetadataError(missingCode, `novel.json missing in ${dir}`);
  }
  return validateNovelMetadata(meta, { expectedId, file });
}

function validateNovelMetadata(meta, { expectedId, file } = {}) {
  const code = file ? 'recovery_required' : 'invalid_novel_metadata';
  if (!meta || typeof meta !== 'object' || Array.isArray(meta) || typeof meta.id !== 'string' || !meta.id) {
    throw novelMetadataError(code, `Invalid novel metadata at ${file || 'novel:meta'}: expected a non-empty string id`);
  }
  if (expectedId && meta.id !== expectedId) {
    throw novelMetadataError(code, `项目身份不一致：登记为 ${expectedId}，${file ? '磁盘' : '候选'}为 ${meta.id}`);
  }
  return meta;
}

function sameProjectPath(left, right) {
  if (path.resolve(left) === path.resolve(right)) return true;
  const storage = require('./projectTransactions');
  const canonicalRight = storage.canonicalRoot(right);
  return storage.canonicalRoot(left) === canonicalRight;
}

function registeredAtPath(list, dir) {
  const storage = require('./projectTransactions');
  const resolvedDir = path.resolve(dir);
  const canonicalDir = storage.canonicalRoot(dir);
  for (const entry of list) {
    if (path.resolve(entry.dir) === resolvedDir) return entry;
    try {
      if (storage.canonicalRoot(entry.dir) === canonicalDir) return entry;
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP'].includes(error.code)) throw error;
    }
  }
  return null;
}

async function loadRegistry() {
  const registryPath = paths().novelsRegistry;
  const reg = await readJson(registryPath, { novels: [] });
  if (!reg || typeof reg !== 'object' || Array.isArray(reg) || !Array.isArray(reg.novels)) {
    throw new Error(`Invalid novels registry at ${registryPath}: expected an object with a novels array`);
  }
  return reg;
}

async function saveRegistry(reg) {
  await writeJson(paths().novelsRegistry, reg);
}

function novelMetaTemplate({ id, title }) {
  return {
    id,
    title: title || 'Untitled',
    schemaVersion: SCHEMA_VERSION,
    activeDagId: null,
    structure: { volumes: [] },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

async function resolveRegisteredNovel(reg, id) {
  const entry = reg.novels.find((n) => n.id === id);
  if (!entry) return null;
  const meta = await readNovelMetadata(entry.dir, { expectedId: id });
  return { entry, meta };
}

async function listNovels() {
  const reg = await loadRegistry();
  return reg.novels;
}

async function getNovelById(id) {
  const reg = await loadRegistry();
  const resolved = await resolveRegisteredNovel(reg, id);
  return resolved?.entry || null;
}

async function createNovel(input, observedMeta) {
  const { title, dir } = input || {};
  if (!dir || typeof dir !== 'string') throw new Error('dir is required');
  const reg = await loadRegistry();
  const existing = await readNovelMetadata(dir, { allowMissing: true });
  if ((observedMeta?.id || null) !== (existing?.id || null)) {
    throw novelMetadataError('recovery_required', '项目身份在等待创建锁期间改变，请核对后重试');
  }

  const atDir = registeredAtPath(reg.novels, dir);
  const withId = existing ? reg.novels.find((n) => n.id === existing.id) : null;
  if (atDir && atDir.id !== existing?.id) {
    throw novelMetadataError('resource_name_conflict', 'project directory is registered to another identity');
  }
  if (withId && atDir?.id !== existing.id) {
    throw novelMetadataError('recovery_required', '项目身份已登记到其他目录，请使用显式导入搬迁');
  }
  if (existing && atDir) return { id: existing.id, title: existing.title, dir };

  const id = existing?.id || generateId('novel');
  const meta = existing || novelMetaTemplate({ id, title });
  if (title && !existing) meta.title = title;
  meta.updatedAt = new Date().toISOString();
  const np = ensureNovelLayout(dir);
  try {
    await writeJson(np.novelMeta, meta);
  } catch (err) {
    throw new Error(`无法写入 novel.json: ${err.message}。检查目录权限和磁盘空间。`);
  }

  // Write .mana-project marker
  try {
    const markerPath = path.join(dir, '.mana-project');
    await fs.writeFile(markerPath, JSON.stringify({
      type: 'novel', version: 1, id, title: meta.title, createdAt: new Date().toISOString(),
    }, null, 2), 'utf8');
  } catch (err) {
    console.error('[createNovel] .mana-project write failed:', err.message);
  }

  if (!reg.novels.find((n) => n.id === id)) {
    reg.novels.push({ id, title: meta.title, dir, addedAt: new Date().toISOString(), lastOpenedAt: null });
    await saveRegistry(reg);
  }
  return { id, title: meta.title, dir };
}

async function openNovel(id) {
  const reg = await loadRegistry();
  const resolved = await resolveRegisteredNovel(reg, id);
  if (!resolved) throw new Error(`novel not found: ${id}`);
  const { entry, meta } = resolved;
  const np = ensureNovelLayout(entry.dir);
  // touch lastOpenedAt
  const list = reg.novels.map((n) =>
    n.id === id ? { ...n, lastOpenedAt: new Date().toISOString() } : n
  );
  await saveRegistry({ ...reg, novels: list });
  return { entry, meta, paths: np };
}

async function saveNovelMeta(id, patch) {
  const reg = await loadRegistry();
  const resolved = await resolveRegisteredNovel(reg, id);
  if (!resolved) throw new Error(`novel not found: ${id}`);
  const { entry } = resolved;
  return require('./projectTransactions').exclusive(entry.dir, async () => {
    const meta = await readNovelMetadata(entry.dir, { expectedId: id });
    const np = novelPaths(entry.dir);
    const next = { ...meta, ...patch, id, updatedAt: new Date().toISOString() };
    await writeJson(np.novelMeta, next);
    // mirror title to registry
    if (patch?.title) {
      const list = reg.novels.map((n) => (n.id === id ? { ...n, title: patch.title } : n));
      await saveRegistry({ ...reg, novels: list });
    }
    return next;
  });
}

async function removeFromRegistry(id) {
  const reg = await loadRegistry();
  const list = reg.novels.filter((n) => n.id !== id);
  await saveRegistry({ ...reg, novels: list });
}

/**
 * Recover registry entry from a directory containing a novel.json (e.g. user picks a folder again).
 */
async function importExistingNovel(dir, { allowMove = true, promotionReceipt = null, expectedIdentity = null } = {}) {
  const meta = await readNovelMetadata(dir, {
    expectedId: expectedIdentity,
    missingCode: expectedIdentity ? 'recovery_required' : 'novel_metadata_missing',
  });
  if (promotionReceipt && (promotionReceipt.projectId !== meta.id || !sameProjectPath(promotionReceipt.targetDir, dir))) {
    throw new Error('promotion receipt target mismatch');
  }
  const receiptFields = promotionReceipt ? { importPromotionReceipt: promotionReceipt } : {};
  const reg = await loadRegistry();
  const list = reg.novels;
  const atDir = registeredAtPath(list, dir);
  if (atDir && atDir.id !== meta.id) {
    throw novelMetadataError('resource_name_conflict', 'project directory is registered to another identity');
  }
  const registered = list.find((n) => n.id === meta.id);
  if (!allowMove && registered && !sameProjectPath(registered.dir, dir)) {
    throw novelMetadataError('recovery_required', '项目身份已登记到其他目录，请核对后恢复');
  }
  if (!registered) {
    list.push({
      id: meta.id,
      title: meta.title || 'Untitled',
      dir,
      addedAt: new Date().toISOString(),
      lastOpenedAt: null,
      ...receiptFields,
    });
    await saveRegistry({ ...reg, novels: list });
  } else {
    // update dir if path moved
    const next = list.map((n) => (n.id === meta.id ? { ...n, dir, ...receiptFields } : n));
    await saveRegistry({ ...reg, novels: next });
  }
  return { id: meta.id, title: meta.title, dir };
}

async function pathsFor(id) {
  const entry = await getNovelById(id);
  if (!entry) throw new Error(`novel not found: ${id}`);
  return novelPaths(entry.dir);
}

/**
 * @param {string} id
 * @returns {Promise<{rule: string, separator: string}>}
 */
async function getChapterNamingRule(id) {
  const reg = await loadRegistry();
  const resolved = await resolveRegisteredNovel(reg, id);
  if (!resolved) throw new Error(`novel not found: ${id}`);
  return resolveChapterNaming(resolved.meta.chapterNaming);
}

/**
 * @param {string} id
 * @param {string} rule - 命名规则模板
 * @param {string} [separator]
 * @returns {Promise<{rule: string, separator: string}>}
 */
async function setChapterNamingRule(id, rule, separator) {
  const cfg = createChapterNaming(rule, separator);
  await saveNovelMeta(id, { chapterNaming: cfg });
  return cfg;
}

module.exports = {
  SCHEMA_VERSION,
  readNovelMetadataFile,
  readNovelMetadata,
  validateNovelMetadata,
  listNovels,
  getNovelById,
  createNovel,
  openNovel,
  saveNovelMeta,
  removeFromRegistry,
  importExistingNovel,
  pathsFor,
  getChapterNamingRule,
  setChapterNamingRule,
};

// Registry read/modify/write shares the storage lease across processes. Project
// promotion releases its source-project lock before acquiring this registry lease.
for (const name of ['listNovels', 'getNovelById', 'pathsFor', 'getChapterNamingRule', 'openNovel', 'saveNovelMeta', 'setChapterNamingRule']) {
  const operation = module.exports[name];
  module.exports[name] = (...args) => require('./projectTransactions').exclusive(paths().root, () => operation(...args));
}
function withProjectIdentity(id, fn) {
  const storage = require('./projectTransactions');
  return storage.exclusive(path.join(paths().root, 'novel-identity-leases', storage.hash(String(id))), fn);
}
module.exports.withProjectIdentity = withProjectIdentity;
module.exports.withRegisteredNovel = (id, operation, missingMessage = `novel not found: ${id}`) => withProjectIdentity(id, async () => {
  const target = await module.exports.getNovelById(id);
  if (!target) throw new Error(missingMessage);
  return operation(target);
});
module.exports.importExistingNovel = async (dir, options = {}) => {
  let meta = await readNovelMetadata(dir, { allowMissing: true });
  if (!meta) {
    meta = await require('./projectTransactions').exclusive(paths().root, async () => {
      const current = await readNovelMetadata(dir, { allowMissing: true });
      if (current) return current;
      const reg = await loadRegistry();
      const registered = registeredAtPath(reg.novels, dir);
      throw novelMetadataError(registered ? 'recovery_required' : 'novel_metadata_missing', `novel.json missing in ${dir}`);
    });
  }
  return withProjectIdentity(meta.id, () => require('./projectTransactions').exclusive(paths().root, () => importExistingNovel(dir, { ...options, expectedIdentity: meta.id })));
};
module.exports.removeFromRegistry = (id) => withProjectIdentity(id, () => require('./projectTransactions').exclusive(paths().root, () => removeFromRegistry(id)));
module.exports.createNovel = async (input) => {
  const observed = input?.dir && typeof input.dir === 'string' ? await readNovelMetadata(input.dir, { allowMissing: true }) : null;
  const create = () => require('./projectTransactions').exclusive(paths().root, () => createNovel(input, observed));
  return observed ? withProjectIdentity(observed.id, create) : create();
};
