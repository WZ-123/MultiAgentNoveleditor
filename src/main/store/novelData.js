'use strict';

/**
 * Per-novel domain stores: characters, assets, timeline, summaries, styleMemory,
 * chapters, outlines, world/lore. All operate on a novelDir path.
 */

const path = require('node:path');
const fs = require('node:fs').promises;
const { assertEntityId, entityFileName, characterFileName, listCharacterFiles, legacyFileIsCard, assertContainedFile, assertProjectFile, readProjectText, readOptionalProjectText } = require('./entityIdentity');
const fastGlob = require('fast-glob');
const { novelPaths, ensureNovelLayout, generateId, outlineVolumePath, outlineSectionPath, outlineChapterPath, outlineVolumeDir, outlineSectionDir } = require('./paths');
const { computeChapterDisplayName, resolveDirectoryChapterNaming, toChineseNum } = require('../../domain/chapterNaming.mjs');
const { CHARACTER_MEMORY_CATEGORIES, emptyCharacterMemory } = require('../../domain/characterMemory.mjs');
const { parseFrontmatter, serializeFrontmatter, computeNextInsertName } = require('./frontmatter');
const { writeJson, deleteFile, appendJsonl, parseJsonl } = require('./jsonStore');
const storage = require('./projectTransactions');
const {
  chapterIdentityKey: fileIdentityKey,
  identityError,
  assertChapterName,
  assertWritableChapterName,
  chapterPath,
  contentHashExact,
} = require('./resourceIdentity');
const { resolveAnchoredTextMatches } = require('../../domain/textMatch.mjs');

const { ResourceLockService } = require('./resourceLockService');
const fileLocks = new ResourceLockService();

function chapterContentHash(value) {
  return contentHashExact(String(value ?? '')).slice(0, 16);
}
function _hasOwn(obj, key) {
  return !!obj && Object.prototype.hasOwnProperty.call(obj, key);
}

function _isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function _cloneStructuredValue(value) {
  if (Array.isArray(value)) return value.map((item) => _cloneStructuredValue(item));
  if (_isPlainObject(value)) {
    const out = {};
    for (const [key, item] of Object.entries(value)) Object.defineProperty(out, key, { value: _cloneStructuredValue(item), enumerable: true, writable: true, configurable: true });
    return out;
  }
  return value;
}

function _cleanStr(value) {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'bigint') return String(value);
  return '';
}

function _isGeneratedCharacterId(value) {
  return /^char(?:-[a-z0-9]+)+$/i.test(_cleanStr(value));
}

function _slugifyCharacterId(value) {
  return _cleanStr(value)
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function _parseRawCharacter(value) {
  if (!value) return null;
  if (typeof value === 'object' && !Array.isArray(value)) return value;
  if (typeof value !== 'string') return null;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    let depth = 0;
    let start = -1;
    for (let index = 0; index < value.length; index += 1) {
      const ch = value[index];
      if (ch === '{') {
        if (depth === 0) start = index;
        depth += 1;
      } else if (ch === '}') {
        depth -= 1;
        if (depth === 0 && start >= 0) {
          try {
            const parsed = JSON.parse(value.slice(start, index + 1));
            return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
          } catch {
            start = -1;
          }
        }
      }
    }
    return null;
  }
}

function _deepMergePatch(baseValue, patchValue) {
  if (Array.isArray(patchValue)) return patchValue.map((item) => _cloneStructuredValue(item));
  if (!_isPlainObject(patchValue)) return _cloneStructuredValue(patchValue);

  const next = _isPlainObject(baseValue) ? { ...baseValue } : {};
  const deleteKeys = Array.isArray(patchValue.__delete)
    ? patchValue.__delete.map((key) => _cleanStr(key)).filter(Boolean)
    : [];
  for (const key of deleteKeys) delete next[key];

  for (const [key, value] of Object.entries(patchValue)) {
    if (key === '__delete') continue;
    if (_isPlainObject(value)) {
      Object.defineProperty(next, key, { value: _deepMergePatch(_hasOwn(next, key) ? next[key] : undefined, value), enumerable: true, writable: true, configurable: true });
      continue;
    }
    Object.defineProperty(next, key, { value: _cloneStructuredValue(value), enumerable: true, writable: true, configurable: true });
  }

  return next;
}

// __raw is an immutable source artifact. Only a legacy card without the
// normalization marker may project missing fields once; explicit empty values
// are authoritative. Attribute prose never supplies another semantic field.
function normalizeCharacter(character, options = {}) {
  if (!_isPlainObject(character)) return null;
  const raw = options.migrateLegacy === false || character.normalizationVersion === 2 ? null : _parseRawCharacter(character.__raw);
  const next = { ...(raw || {}), ...character };
  const label = _cleanStr(next.name) || _cleanStr(next.originalName);
  const name = label || (!_isGeneratedCharacterId(next.id) ? _cleanStr(next.id) : '') || '未命名角色';
  // Only new cards may invent an ID. A stored legacy name must resolve the same way on every read.
  const id = _cleanStr(next.id) || _slugifyCharacterId(options.stored ? label : name);
  if (!id && options.stored) throw identityError('已存角色卡无法确定稳定编号');
  next.id = assertEntityId(id || generateId('char'));
  next.name = _hasOwn(next, 'name') ? _cleanStr(next.name) : name;
  for (const key of ['role', 'faction', 'gender', 'age', 'sourceWork', 'originalName', 'bio', 'appearance', 'personality', 'background', 'quotes']) {
    next[key] = typeof next[key] === 'string' ? next[key] : _cleanStr(next[key]);
  }
  next.aliases = _hasOwn(next, 'aliases') ? _cloneStructuredValue(next.aliases) : [];
  if (!Array.isArray(next.aliases) || next.aliases.some(value => typeof value !== 'string')) throw new Error('character.aliases must be an array of strings');
  next.attributes = _hasOwn(next, 'attributes') ? _cloneStructuredValue(next.attributes) : {};
  if (!_isPlainObject(next.attributes)) throw new Error('character.attributes must be an object');
  next.normalizationVersion = 2;
  return next;
}

// ---------------- Characters ----------------

function _characterIndexSummary(character) {
  const parts = [
    character?.personality,
    character?.background,
    character?.bio,
    character?.appearance,
  ].map(_cleanStr).filter(Boolean);
  const text = parts.join('；').replace(/\s+/g, ' ').trim();
  return text.length > 240 ? `${text.slice(0, 240)}...` : text;
}

function _characterIndexEntry({ stat, character }) {
  return {
    id: character.id,
    name: character.name,
    aliases: character.aliases,
    role: character.role,
    faction: character.faction,
    sourceWork: character.sourceWork,
    originalName: character.originalName,
    updatedAt: Math.floor(stat.mtimeMs),
    summary: _characterIndexSummary(character),
  };
}

async function characterSources(np, withStats = false) {
  const sources = [];
  for (const name of await listCharacterFiles(np.root)) {
    const file = path.join(np.characters, name);
    const source = { file };
    if (withStats) {
      source.stat = await assertProjectFile(np.root, file);
      if (!source.stat) throw identityError('character disappeared during indexing', 'stale_character');
    }
    sources.push(source);
  }
  return sources;
}

function ambiguousCharacter(id) {
  return identityError(`角色身份对应多个文件，需先审阅：${id}`, 'ambiguous_entity_identity');
}

async function loadCharacterCards(np, sources, { capture = false } = {}) {
  const cards = new Map();
  for (const source of sources) {
    const before = await readProjectText(np.root, source.file);
    const character = normalizeCharacter(JSON.parse(before), { stored: true });
    if (!character) throw identityError(`角色卡必须是对象：${path.basename(source.file)}`);
    if (cards.has(character.id)) throw ambiguousCharacter(character.id);
    if (capture) source.baseline = { relative: 'characters/' + path.basename(source.file), before, beforeHash: contentHashExact(before) };
    source.character = character;
    cards.set(character.id, source);
  }
  return cards;
}

// An old or stale index can be derived again. A damaged file must not be
// silently replaced by a read, by a card edit or by an unrelated import.
async function storedCharacterIndex(np) {
  const text = await readOptionalProjectText(np.root, np.charactersIndex);
  if (text === null) return null;
  const index = JSON.parse(text);
  const ids = new Set();
  if (!Array.isArray(index?.characters)) throw identityError('角色索引缺少 characters 数组');
  for (const row of index.characters) {
    if (typeof row?.id !== 'string') throw identityError('角色索引缺少角色编号');
    const id = assertEntityId(row.id);
    if (ids.has(id)) throw ambiguousCharacter(id);
    ids.add(id);
  }
  return index;
}

// Include the directory membership and the actual summary rows. Neither a
// count nor a global generation time can identify a replaced or edited card.
function characterIndexFingerprint(sources, characters) {
  const files = sources.map(({ file, stat }) => [
    path.basename(file), stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs,
  ]).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  return contentHashExact(JSON.stringify([files, characters]));
}

async function saveCharacterIndex(np, sources, { persist = true, sortByName = false } = {}) {
  const characters = sources.map(_characterIndexEntry);
  if (sortByName) characters.sort((a, b) => (a.name || a.id).localeCompare(b.name || b.id, 'zh-Hans-CN'));
  const sourceFingerprint = characterIndexFingerprint(sources, characters);
  const index = { schemaVersion: 1, generatedAt: Date.now(), characters, sourceFingerprint };
  if (persist) await writeJson(np.charactersIndex, index);
  return index;
}

async function characterIndex(novelDir, { persist = true, force = false } = {}) {
  const np = novelPaths(novelDir);
  const index = await storedCharacterIndex(np);
  const sources = await characterSources(np, true);
  if (!force && index && index.characters.length === sources.length &&
      index.sourceFingerprint === characterIndexFingerprint(sources, index.characters)) return index;
  sources.sort((a, b) => a.file < b.file ? -1 : a.file > b.file ? 1 : 0);
  await loadCharacterCards(np, sources);
  return saveCharacterIndex(np, sources, { persist });
}

async function rebuildCharacterIndex(novelDir) {
  return characterIndex(novelDir, { force: true });
}

async function readCharacterIndex(novelDir, options = {}) {
  return characterIndex(novelDir, { persist: options.persistRebuild !== false });
}

async function listCharacterIndex(novelDir, options = {}) {
  return (await readCharacterIndex(novelDir, options)).characters;
}

// Review targets and their byte baselines must describe the same read.
async function listCharacterSources(novelDir) {
  const np = novelPaths(novelDir);
  return loadCharacterCards(np, await characterSources(np), { capture: true });
}

async function listCharacters(novelDir) {
  const np = novelPaths(novelDir);
  const cards = await loadCharacterCards(np, await characterSources(np));
  return Array.from(cards.values(), row => row.character);
}

function resolveCharacter(cards, id, { exact = false } = {}) {
  const key = assertEntityId(id);
  if (cards.has(key) || exact) return cards.get(key) || null;
  const lower = key.toLowerCase();
  const aliases = [...cards.values()].filter(({ file, character }) =>
    [path.basename(file, '.json'), character.name, character.originalName, ...character.aliases]
      .some(value => value.toLowerCase() === lower));
  if (aliases.length > 1) throw ambiguousCharacter(key);
  return aliases[0] || null;
}

async function readCharacter(novelDir, id, options = {}) {
  const np = novelPaths(novelDir);
  const cards = await loadCharacterCards(np, await characterSources(np));
  return resolveCharacter(cards, id, options)?.character || null;
}

async function changeCharacter(novelDir, change) {
  const np = ensureNovelLayout(novelDir);
  return fileLocks.withLocks([np.characters], async () => {
    await storedCharacterIndex(np);
    const cards = await loadCharacterCards(np, await characterSources(np, true));
    const result = await change(np, cards);
    if (result) await saveCharacterIndex(np, [...cards.values()], { sortByName: true });
    return result;
  });
}

async function saveCharacterCard(np, cards, character, options = {}) {
  const normalized = normalizeCharacter(character);
  if (!normalized?.id) throw new Error('character.id required');
  const existing = cards.get(normalized.id);
  const file = path.join(np.characters, characterFileName(normalized.id));
  const wanted = path.basename(file).normalize('NFKC').toLowerCase();
  for (const item of cards.values()) {
    if (item.file === file && item === existing) continue;
    if (path.basename(item.file).normalize('NFKC').toLowerCase() === wanted) {
      throw identityError('character identity collides with an existing file', 'resource_name_conflict');
    }
  }
  // Case-insensitive volumes can also resolve a file outside the JSON listing.
  if (existing?.file !== file && await assertProjectFile(np.root, file)) {
    throw identityError('character file belongs to a different identity', 'resource_name_conflict');
  }
  if (options.expectedCharacter && JSON.stringify(existing?.character || null) !== JSON.stringify(options.expectedCharacter)) {
    throw identityError('character changed during update', 'stale_character');
  }
  await writeJson(file, { schemaVersion: 1, ...normalized });
  if (existing && existing.file !== file) await deleteFile(existing.file);
  cards.set(normalized.id, { file, character: normalized, stat: await assertProjectFile(np.root, file) });
  return normalized;
}

async function writeCharacter(novelDir, character, options = {}) {
  return changeCharacter(novelDir, (np, cards) => saveCharacterCard(np, cards, character, options));
}

async function patchCharacter(novelDir, id, patch) {
  return changeCharacter(novelDir, (np, cards) => {
    const resolved = resolveCharacter(cards, id);
    if (!resolved) throw new Error(`character not found: ${id}`);
    const next = _deepMergePatch(resolved.character, _isPlainObject(patch) ? patch : {});
    // Names and aliases are valid lookup keys, but never new identities.
    next.id = resolved.character.id;
    return saveCharacterCard(np, cards, next);
  });
}

async function deleteCharacter(novelDir, id) {
  return changeCharacter(novelDir, async (_np, cards) => {
    const resolved = resolveCharacter(cards, id, { exact: true });
    if (!resolved) return null;
    await deleteFile(resolved.file);
    cards.delete(resolved.character.id);
    return resolved.character;
  });
}

async function resolveCharacterMemory(novelDir, characterId, { deleting = false } = {}) {
  const id = assertEntityId(typeof characterId === 'string' ? characterId : _cleanStr(characterId));
  const { characters } = novelPaths(novelDir);
  const file = path.join(characters, '.memories', contentHashExact(id) + '.json');
  const legacy = path.join(characters, id.replace(/[^\w.\-\u4e00-\u9fff]/gu, '_') + '.memory.json');
  const files = [];
  let memory = null;
  for (const target of [file, legacy]) {
    let value;
    try {
      await assertContainedFile(novelDir, path.dirname(target));
      const info = await fs.lstat(target);
      if (!info.isFile() || info.nlink > 1) throw identityError('character memory must be a regular file without links');
      const bytes = await fs.readFile(target);
      value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      // The hashed filename supports IDs too long for the old on-disk format.
      if (target === legacy && error.code === 'ENAMETOOLONG') continue;
      throw error;
    }
    if (target === legacy && legacyFileIsCard(path.basename(target), value)) continue;
    if (!_isPlainObject(value) || typeof value.characterId !== 'string' || !value.characterId) throw new Error('characterMemory.characterId required');
    // Multiple IDs can map to the same legacy filename. Only its exact owner may use it.
    if (target === legacy && value.characterId !== id) continue;
    const normalized = normalizeCharacterMemory(value, id);
    memory ??= normalized;
    files.push(target);
    if (!deleting) break;
  }
  return { id, file, memory, files };
}

function normalizeCharacterMemory(memory, characterId) {
  const base = emptyCharacterMemory(_cleanStr(characterId || memory?.characterId || ''));
  if (!_isPlainObject(memory)) throw new Error('characterMemory must be an object');
  if (characterId && _hasOwn(memory, 'characterId') && memory.characterId !== characterId) throw new Error('characterMemory.characterId mismatch');
  const next = { ...base, ...memory };
  next.schemaVersion = 1;
  next.characterId = _cleanStr(next.characterId) || base.characterId;
  for (const key of CHARACTER_MEMORY_CATEGORIES) {
    if (!Array.isArray(next[key]) || next[key].some(item => !_isPlainObject(item))) throw new Error(`characterMemory.${key} must be an array of objects`);
  }
  next.lastUpdatedChapterRef = _cleanStr(next.lastUpdatedChapterRef);
  return next;
}

async function readStoredCharacterMemory(novelDir, characterId) {
  return (await resolveCharacterMemory(novelDir, characterId)).memory;
}

async function readCharacterMemory(novelDir, characterId) {
  return await readStoredCharacterMemory(novelDir, characterId) ?? emptyCharacterMemory(_cleanStr(characterId));
}

async function characterMemoryExists(novelDir, characterId) {
  return !!(await readStoredCharacterMemory(novelDir, characterId));
}

async function deleteCharacterMemory(novelDir, characterId) {
  const { files } = await resolveCharacterMemory(novelDir, characterId, { deleting: true });
  for (const file of files) await deleteFile(file);
}

function mergeMemoryArray(existing, incoming, keyPrefix) {
  const out = Array.isArray(existing) ? [...existing] : [];
  const seen = new Set(out.map((item) => _cleanStr(item?.id) || JSON.stringify(item)));
  for (const item of Array.isArray(incoming) ? incoming : []) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const id = _cleanStr(item.id) || `${keyPrefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const next = { ...item, id };
    const sig = id || JSON.stringify(next);
    if (seen.has(sig)) continue;
    seen.add(sig);
    out.push(next);
  }
  return out;
}

async function saveCharacterMemory({ id, file }, memory) {
  const normalized = normalizeCharacterMemory(memory, id);
  await writeJson(file, normalized);
  return normalized;
}

async function writeCharacterMemory(novelDir, memory, characterId = memory?.characterId) {
  if (!memory?.characterId) throw new Error('characterMemory.characterId required');
  return saveCharacterMemory(await resolveCharacterMemory(novelDir, characterId), memory);
}

async function patchCharacterMemory(novelDir, characterId, patch = {}) {
  normalizeCharacterMemory(patch, characterId);
  const resolved = await resolveCharacterMemory(novelDir, characterId);
  const current = resolved.memory ?? emptyCharacterMemory(resolved.id);
  const next = { ...current, ...patch };
  for (const key of CHARACTER_MEMORY_CATEGORIES) {
    next[key] = mergeMemoryArray(current[key], patch[key], key);
  }
  return saveCharacterMemory(resolved, next);
}

// ---------------- Assets ----------------

const ASSET_SCHEMA_VERSION = 2;

function _activeAssetGrantEntries(asset) {
  return (Array.isArray(asset?.grantedTo) ? asset.grantedTo : [])
    .filter((entry) => entry && entry.revoked !== true && _cleanStr(entry.charId));
}

function normalizeAsset(asset = {}, { stored = false } = {}) {
  if (!_isPlainObject(asset)) return null;
  const id = _cleanStr(asset.id) || generateId('asset');
  // Legacy records used null for absent fields. A new explicit null must
  // never turn an invalid edit into permission to clear grant history.
  const raw = _cloneStructuredValue(asset);
  const present = key => _hasOwn(raw, key) && !(stored && raw[key] === null);
  const isText = value => typeof value === 'string' || Number.isFinite(value);
  const text = key => {
    if (present(key) && !isText(raw[key])) throw new Error(`asset:${id} 的 ${key} 格式无效`);
    return _cleanStr(raw[key]);
  };
  const list = (key, valid) => {
    if (!present(key)) return [];
    if (!Array.isArray(raw[key]) || !raw[key].every(valid)) throw new Error(`asset:${id} 的 ${key} 格式无效`);
    return raw[key];
  };
  if (present('exclusive') && typeof asset.exclusive !== 'boolean') throw new Error(`asset:${id} 的 exclusive 必须是布尔值`);
  return {
    ...raw,
    schemaVersion: ASSET_SCHEMA_VERSION,
    id,
    name: text('name') || id,
    type: text('type'),
    status: text('status') || 'active',
    aliases: list('aliases', isText).map(_cleanStr).filter(Boolean),
    description: text('description'),
    location: text('location'),
    ownerId: text('ownerId'),
    relatedCharacterIds: list('relatedCharacterIds', isText).map(_cleanStr).filter(Boolean),
    firstAppearanceChapter: text('firstAppearanceChapter'),
    lastKnownChapter: text('lastKnownChapter'),
    plotImportance: text('plotImportance'),
    visibility: text('visibility'),
    constraints: text('constraints'),
    exclusive: asset.exclusive === true,
    grantedTo: list('grantedTo', grant => _cleanStr(grant?.charId)),
  };
}

function _assetSummary(asset) {
  const activeHolders = _activeAssetGrantEntries(asset).map((entry) => entry.charId);
  return {
    schemaVersion: ASSET_SCHEMA_VERSION,
    id: asset.id,
    name: asset.name || asset.id,
    type: asset.type || '',
    status: asset.status || 'active',
    location: asset.location || '',
    ownerId: asset.ownerId || '',
    activeHolders,
    updatedAt: asset.updatedAt || null,
  };
}

// Item IDs, not their sometimes lossy legacy filenames, own the grants.
function _newAssetPath(np, id, names) {
  const encoded = () => 'entity-' + contentHashExact(id) + '.json';
  let name;
  try { name = entityFileName(id); }
  catch (error) {
    if (error.code !== 'invalid_resource_name') throw error;
    // Old indexes accepted punctuation and path separators as data.
    name = encoded();
  }
  if (names.has(fileIdentityKey(name))) name = encoded();
  if (names.has(fileIdentityKey(name))) throw identityError('资产文件名已被占用：' + id, 'resource_name_conflict');
  names.add(fileIdentityKey(name));
  return path.join(np.assetItems, name);
}

function _sortedAssets(items) {
  return [...items.values()].map(item => item.asset).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

async function _writeAssetsIndex(np, items, previous) {
  const assets = _sortedAssets(items).map(_assetSummary);
  if (previous?.schemaVersion === ASSET_SCHEMA_VERSION && previous.storage === 'items'
      && JSON.stringify(previous.assets) === JSON.stringify(assets)) return;
  await writeJson(np.assetsMain, {
    schemaVersion: ASSET_SCHEMA_VERSION, storage: 'items', assets, updatedAt: new Date().toISOString(),
  });
}

async function _loadAssetStore(np, { writing = false, lookup } = {}) {
  const directory = await assertContainedFile(np.root, np.assetItems);
  if (directory && !directory.isDirectory()) throw identityError('资产目录不是文件夹');
  const files = directory ? await fs.readdir(np.assetItems) : [];
  const names = new Set(files.map(fileIdentityKey));
  const itemFiles = files.filter(name => name.endsWith('.json'));
  const items = new Map();
  // Exact reads still check all item IDs for duplicates, but an unrelated
  // malformed index or item cannot prevent reading a uniquely identified asset.
  const directRead = lookup && itemFiles.length > 0;
  const text = directRead ? null : await readOptionalProjectText(np.root, np.assetsMain);
  const index = text === null ? { assets: [] } : JSON.parse(text);
  const entries = index?.assets;
  if (!Array.isArray(entries)) throw identityError('资产索引缺少 assets 数组', 'ambiguous_entity_identity');
  const legacy = index.storage !== 'items';
  // A summary cannot restore the details or grant history of a missing item.
  // Never overwrite a full legacy catalog alongside independently stored items.
  let issue;
  if (legacy && itemFiles.length && entries.length) {
    issue = identityError('资产索引与单项文件不一致，需先核对', 'ambiguous_entity_identity');
  }
  const migrating = !itemFiles.length && legacy && entries.length > 0;
  for (const entry of migrating ? entries : itemFiles) {
    let id;
    try {
      const file = migrating ? null : path.join(np.assetItems, entry);
      const raw = migrating ? entry : JSON.parse(await readProjectText(np.root, file));
      id = _cleanStr(raw?.id);
      if (directRead && id && id !== lookup) continue;
      if (!id || items.has(id)) throw identityError(id ? '资产身份重复：' + id : '资产缺少 ID', 'ambiguous_entity_identity');
      const asset = normalizeAsset(raw, { stored: true });
      if (migrating) asset.migratedAt ||= new Date().toISOString();
      items.set(id, { asset, file: migrating ? _newAssetPath(np, id, names) : file });
    } catch (error) {
      if (!lookup || id === lookup) throw error;
      issue = error;
    }
  }
  if (!legacy && entries.some(entry => !items.has(_cleanStr(entry?.id)))) {
    issue = identityError('资产索引缺少对应单项文件，需先核对', 'ambiguous_entity_identity');
  }
  if (issue) {
    if (writing || (lookup && !items.has(lookup))) throw issue;
    return { items, names };
  }
  if (migrating) {
    for (const { file, asset } of items.values()) await writeJson(file, asset);
  }
  if (!writing && !directRead) await _writeAssetsIndex(np, items, index);
  return { items, names };
}

async function listAssets(novelDir) {
  const { items } = await _loadAssetStore(novelPaths(novelDir));
  return _sortedAssets(items);
}

async function readAsset(novelDir, id) {
  const assetId = _cleanStr(id);
  if (!assetId) return null;
  const { items } = await _loadAssetStore(novelPaths(novelDir), { lookup: assetId });
  return items.get(assetId)?.asset || null;
}

async function upsertAsset(novelDir, asset, { snapshot = false } = {}) {
  const id = _cleanStr(asset?.id);
  if (!id) throw new Error('asset.id required');
  const np = novelPaths(novelDir);
  return fileLocks.withLocks([np.assetsMain], async () => {
    const { items, names } = await _loadAssetStore(np, { writing: true });
    const current = items.get(id);
    // Approved snapshots and recovery images already include all fields.
    // Merging again could restore an extension removed by rollback.
    const next = normalizeAsset(snapshot ? asset : { ...current?.asset, ...asset, updatedAt: new Date().toISOString() });
    const file = current?.file || _newAssetPath(np, id, names);
    await writeJson(file, next);
    items.set(id, { file, asset: next });
    await _writeAssetsIndex(np, items);
    return next;
  });
}

async function deleteAsset(novelDir, id) {
  const assetId = _cleanStr(id);
  if (!assetId) throw new Error('asset id required');
  const np = novelPaths(novelDir);
  return fileLocks.withLocks([np.assetsMain], async () => {
    const { items } = await _loadAssetStore(np, { writing: true });
    const current = items.get(assetId);
    if (current) {
      await deleteFile(current.file);
      items.delete(assetId);
    }
    await _writeAssetsIndex(np, items);
    return { id: assetId, deleted: true };
  });
}

function _coerceAssetPatchOperation(input, assetId, index) {
  if (!_isPlainObject(input)) {
    throw new Error(`asset patch operation ${index + 1} for ${assetId} must be an object`);
  }
  const action = _cleanStr(input.action).toLowerCase();
  if (action !== 'grant' && action !== 'revoke') {
    throw new Error(`asset patch operation ${index + 1} for ${assetId} requires action "grant" or "revoke"`);
  }
  const charId = _cleanStr(input.charId);
  if (!charId) {
    throw new Error(`asset patch operation ${index + 1} for ${assetId} requires charId`);
  }
  const at = _cleanStr(input.at) || new Date().toISOString();
  return {
    action,
    charId,
    chapterRef: _cleanStr(input.chapterRef) || null,
    note: _cleanStr(input.note),
    at,
  };
}

function _coerceAssetPatchEdit(edit, index) {
  if (!_isPlainObject(edit)) {
    throw new Error(`asset patch edit ${index + 1} must be an object`);
  }
  const assetId = _cleanStr(edit.assetId || edit.id);
  if (!assetId) {
    throw new Error(`asset patch edit ${index + 1} requires assetId`);
  }
  if (_hasOwn(edit, 'baseGrantedTo') && !Array.isArray(edit.baseGrantedTo)) {
    throw new Error(`asset patch edit ${index + 1} requires baseGrantedTo to be an array when provided`);
  }
  const operations = Array.isArray(edit.operations)
    ? edit.operations.map((operation, opIndex) => _coerceAssetPatchOperation(operation, assetId, opIndex))
    : [];
  if (!operations.length) {
    throw new Error(`asset patch edit ${index + 1} requires a non-empty operations array`);
  }
  return {
    assetId,
    operations,
    ...(_hasOwn(edit, 'baseGrantedTo') ? { baseGrantedTo: _cloneStructuredValue(edit.baseGrantedTo) } : {}),
  };
}

function _assertAssetGrantSnapshot(currentAsset, baseGrantedTo, assetId) {
  const currentGrantedTo = Array.isArray(currentAsset?.grantedTo) ? currentAsset.grantedTo : [];
  const expectedGrantedTo = Array.isArray(baseGrantedTo) ? baseGrantedTo : [];
  if (stableSerialize(currentGrantedTo) !== stableSerialize(expectedGrantedTo)) {
    throw new Error(`asset grant snapshot mismatch for ${assetId}: the asset authorization state changed after it was read. Read it again before applying this change.`);
  }
}

function _applyAssetPatchEdit(asset, edit) {
  const nextAsset = _cloneStructuredValue(asset);
  let nextGrantedTo = Array.isArray(nextAsset.grantedTo)
    ? nextAsset.grantedTo.map((entry) => _cloneStructuredValue(entry))
    : [];

  for (const operation of edit.operations) {
    if (operation.action === 'grant') {
      nextGrantedTo.push({
        charId: operation.charId,
        chapterRef: operation.chapterRef || null,
        at: operation.at,
        note: operation.note || '',
      });
      continue;
    }

    const filtered = nextGrantedTo.filter((entry) => _cleanStr(entry?.charId) !== operation.charId);
    filtered.push({
      charId: operation.charId,
      chapterRef: operation.chapterRef || null,
      at: operation.at,
      note: `(revoked) ${operation.note || ''}`,
      revoked: true,
    });
    nextGrantedTo = filtered;
  }

  nextAsset.grantedTo = nextGrantedTo;
  return nextAsset;
}

async function applyAssetPatch(novelDir, patch = {}) {
  const np = novelPaths(novelDir);
  return fileLocks.withLocks([np.assetsMain], async () => {
    const rawEdits = Array.isArray(patch.edits) ? patch.edits : [];
    const edits = rawEdits.map((edit, index) => _coerceAssetPatchEdit(edit, index));
    if (!edits.length) throw new Error('applyAssetPatch requires a non-empty edits array');

    const seenAssetIds = new Set();
    for (const edit of edits) {
      if (seenAssetIds.has(edit.assetId)) {
        throw new Error(`applyAssetPatch received duplicate assetId: ${edit.assetId}. Merge operations for the same asset into one edit.`);
      }
      seenAssetIds.add(edit.assetId);
    }

    const { items } = await _loadAssetStore(np, { writing: true });
    const updatedAssets = [];
    let operationCount = 0;

    for (const edit of edits) {
      const current = items.get(edit.assetId);
      if (!current) throw new Error('asset not found: ' + edit.assetId);
      const currentAsset = current.asset;
      if (_hasOwn(edit, 'baseGrantedTo')) {
        _assertAssetGrantSnapshot(currentAsset, edit.baseGrantedTo, edit.assetId);
      }

      const nextAsset = normalizeAsset({
        ..._applyAssetPatchEdit(currentAsset, edit),
        updatedAt: new Date().toISOString(),
      });
      current.asset = nextAsset;
      updatedAssets.push(nextAsset);
      operationCount += edit.operations.length;
    }

    for (const asset of updatedAssets) {
      await writeJson(items.get(asset.id).file, asset);
    }
    await _writeAssetsIndex(np, items);

    return {
      assetCount: updatedAssets.length,
      operationCount,
      assetIds: updatedAssets.map((asset) => asset.id),
      assets: updatedAssets,
    };
  });
}

async function grantAsset(novelDir, { assetId, charId, chapterRef, note }) {
  const payload = arguments[1] && typeof arguments[1] === 'object' ? arguments[1] : { assetId, charId, chapterRef, note };
  if (_hasOwn(payload, 'baseGrantedTo') && !Array.isArray(payload.baseGrantedTo)) {
    throw new Error('grantAsset requires baseGrantedTo to be an array when provided');
  }
  const result = await applyAssetPatch(novelDir, {
    edits: [{
      assetId: payload.assetId,
      ...(_hasOwn(payload, 'baseGrantedTo') ? { baseGrantedTo: payload.baseGrantedTo } : {}),
      operations: [{
        action: 'grant',
        charId: payload.charId,
        chapterRef: payload.chapterRef,
        note: payload.note,
        at: payload.at,
      }],
    }],
  });
  return result.assets[0] || null;
}

async function revokeAsset(novelDir, { assetId, charId, chapterRef, note }) {
  const payload = arguments[1] && typeof arguments[1] === 'object' ? arguments[1] : { assetId, charId, chapterRef, note };
  if (_hasOwn(payload, 'baseGrantedTo') && !Array.isArray(payload.baseGrantedTo)) {
    throw new Error('revokeAsset requires baseGrantedTo to be an array when provided');
  }
  const result = await applyAssetPatch(novelDir, {
    edits: [{
      assetId: payload.assetId,
      ...(_hasOwn(payload, 'baseGrantedTo') ? { baseGrantedTo: payload.baseGrantedTo } : {}),
      operations: [{
        action: 'revoke',
        charId: payload.charId,
        chapterRef: payload.chapterRef,
        note: payload.note,
        at: payload.at,
      }],
    }],
  });
  return result.assets[0] || null;
}

async function auditAssets(novelDir) {
  const [assets, characters, chapters] = await storage.finishReads([
    listAssets(novelDir),
    listCharacters(novelDir).catch(() => []),
    listChapters(novelDir).catch(() => []),
  ]);
  const characterIds = new Set((characters || []).map((ch) => _cleanStr(ch.id)).filter(Boolean));
  const chapterNames = new Set((chapters || []).map((chapter) => _cleanStr(chapter.name)).filter(Boolean));
  const issues = [];

  for (const asset of assets) {
    const activeGrants = _activeAssetGrantEntries(asset);
    const addIssue = (severity, code, message, extra = {}) => {
      issues.push({ severity, code, assetId: asset.id, assetName: asset.name || asset.id, message, ...extra });
    };

    if (asset.exclusive && activeGrants.length > 1) {
      addIssue('error', 'exclusive_multi_holder', `独占资产当前有 ${activeGrants.length} 个活跃持有人`, { holders: activeGrants.map((entry) => entry.charId) });
    }

    if (['destroyed', 'consumed', 'lost'].includes(_cleanStr(asset.status).toLowerCase()) && activeGrants.length > 0) {
      addIssue('warning', 'inactive_asset_held', `资产状态为 ${asset.status}，但仍有活跃持有人`, { holders: activeGrants.map((entry) => entry.charId) });
    }

    for (const charId of [
      asset.ownerId,
      ...(Array.isArray(asset.relatedCharacterIds) ? asset.relatedCharacterIds : []),
      ...activeGrants.map((entry) => entry.charId),
    ].map(_cleanStr).filter(Boolean)) {
      if (!characterIds.has(charId)) addIssue('warning', 'unknown_character', `引用了不存在的角色：${charId}`, { charId });
    }

    for (const chapterRef of [
      asset.firstAppearanceChapter,
      asset.lastKnownChapter,
      ...(Array.isArray(asset.grantedTo) ? asset.grantedTo.map((entry) => entry.chapterRef) : []),
    ].map(_cleanStr).filter(Boolean)) {
      if (/^chapter-.*\.md$/i.test(chapterRef) && !chapterNames.has(chapterRef)) {
        addIssue('warning', 'unknown_chapter', `引用了不存在的章节：${chapterRef}`, { chapterRef });
      }
    }

    const grants = Array.isArray(asset.grantedTo) ? asset.grantedTo : [];
    for (let index = 1; index < grants.length; index += 1) {
      const previousAt = Date.parse(grants[index - 1]?.at || '');
      const currentAt = Date.parse(grants[index]?.at || '');
      if (Number.isFinite(previousAt) && Number.isFinite(currentAt) && currentAt < previousAt) {
        addIssue('info', 'grant_time_order', '授权记录时间不是递增顺序', { index });
        break;
      }
    }
  }

  return {
    issueCount: issues.length,
    issues,
  };
}

// ---------------- Timeline ----------------

function timelineEventIdKey(id) {
  // Resource references encode legacy numeric IDs as text. Empty IDs are unassigned.
  return id || id === 0 ? String(id) : null;
}

function timelineSearchFields(event) {
  return {
    description: _hasOwn(event, 'description') ? event.description : (event.event ?? event.title ?? ''),
    participants: _hasOwn(event, 'participants') ? event.participants : (event.involvedCharacters ?? []),
  };
}

function normalizeTimelineEvent(event, fallback = {}) {
  if (!_isPlainObject(event) || !_isPlainObject(fallback)) throw new Error('timeline event must be an object');
  if (event.schemaVersion != null && ![1, 2].includes(event.schemaVersion)) throw new Error('unsupported timeline schema version');
  const source = { ...fallback, ...event };
  const own = (key, legacy) => _hasOwn(source, key) ? source[key] : legacy;
  const { participants, description } = timelineSearchFields(source);
  if (!Array.isArray(participants)) throw new Error('timeline participants must be an array');
  if (typeof description !== 'string') throw new Error('timeline description must be text');
  return {
    ...source,
    schemaVersion: 2,
    id: timelineEventIdKey(source.id) === null ? generateId('evt') : source.id,
    chapterRef: own('chapterRef', source.chapter ?? null),
    when: own('when', source.timestamp ?? ([source.date, source.time].filter(Boolean).join(' ') || null)),
    where: own('where', null),
    participants,
    description,
    physical: own('physical', null),
    communication: own('communication', null),
    ts: source.ts || new Date().toISOString(),
  };
}

function stableSerialize(value) {
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableSerialize(item)).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableSerialize(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

function timelineSemanticKey(event) {
  const normalized = normalizeTimelineEvent(event, event || {});
  return stableSerialize({
    chapterRef: normalized.chapterRef || null,
    when: normalized.when || null,
    where: normalized.where || null,
    participants: Array.isArray(normalized.participants)
      ? normalized.participants.map((item) => String(item || '').trim()).filter(Boolean).sort()
      : [],
    description: String(normalized.description || '').trim(),
    physical: normalized.physical ?? null,
    communication: normalized.communication ?? null,
  });
}

// Search must retain physical-line diagnostics without rewriting legacy events.
function timelineSearchRecordError(event) {
  if (!_isPlainObject(event)) return '时间线记录必须是对象';
  for (const field of ['id', 'title', 'description', 'event']) {
    if (field === 'id' && Number.isFinite(event.id)) continue;
    if (['title', 'event'].includes(field) && event[field] == null) continue;
    if (_hasOwn(event, field) && typeof event[field] !== 'string') return `时间线 ${field} 必须是文本`;
  }
  if (!Number.isFinite(event.id) && !['id', 'title', 'description', 'event'].some(field => typeof event[field] === 'string' && event[field].trim())) return '时间线记录缺少身份或事件文本';
  if (_hasOwn(event, 'participants') && (!Array.isArray(event.participants) || event.participants.some(value => typeof value !== 'string'))) return '时间线 participants 必须是文本数组';
  return null;
}

// Timeline readers need the original bytes: strict reads diagnose a physical
// line, while append must preserve even undecodable rows.
async function readTimelineBytes(np) {
  if (!await assertProjectFile(np.root, np.timelineEvents)) return Buffer.alloc(0);
  return fs.readFile(np.timelineEvents);
}

async function writeTimelineBytes(np, bytes) {
  await assertProjectFile(np.root, np.timelineEvents);
  ensureNovelLayout(np.root);
  await storage.writeFile(np.timelineEvents, bytes);
}

function writeTimelineRows(np, rows) {
  const content = rows.map(row => JSON.stringify(row)).join('\n');
  return writeTimelineBytes(np, content ? content + '\n' : '');
}

async function listTimeline(novelDir, options = {}) {
  const np = novelPaths(novelDir);
  const { validateRecords = false, ...readOptions } = options;
  return parseJsonl(await readTimelineBytes(np), { ...readOptions, ...(validateRecords ? { validate: timelineSearchRecordError } : {}) });
}

// Mutations that derive a new timeline from existing rows use this read.
// Every existing line must decode to an object; legacy fields are allowed.
async function readTimelineStrict(novelDir) {
  return listTimeline(novelDir, {
    validateUtf8: true,
    validate: (event) => _isPlainObject(event) ? null : '时间线记录必须是对象',
    onError: (diagnostic) => {
      throw Object.assign(new Error(`时间线存储已损坏：${diagnostic.message}`), {
        code: 'timeline_corrupt',
        line: diagnostic.line,
        recordCode: diagnostic.code,
      });
    },
  });
}

function timelineEventHasId(event, id) {
  const key = timelineEventIdKey(id);
  return key !== null && timelineEventIdKey(event?.id) === key;
}

async function readTimelineEvent(novelDir, id) {
  return (await listTimeline(novelDir)).find(event => timelineEventHasId(event, id)) || null;
}

async function appendTimelineEvent(novelDir, event) {
  const np = novelPaths(novelDir);
  const ev = normalizeTimelineEvent(event);
  return fileLocks.withLocks([np.timelineEvents], async () => {
    const previous = await readTimelineBytes(np);
    if (timelineEventIdKey(event.id) !== null) {
      const existing = parseJsonl(previous);
      if (existing.some((item) => timelineEventHasId(item, ev.id))) {
        throw new Error(`timeline event already exists: ${ev.id}; use update_timeline`);
      }
    }
    // Append only: preserve every existing byte, including damaged lines, and
    // add exactly the separator needed to keep the new JSON value independent.
    const separator = previous.length && previous[previous.length - 1] !== 0x0a ? '\n' : '';
    const appended = Buffer.from(separator + JSON.stringify(ev) + '\n', 'utf8');
    await writeTimelineBytes(np, Buffer.concat([previous, appended]));
    return ev;
  });
}

async function updateTimelineEvent(novelDir, id, patch) {
  const np = novelPaths(novelDir);
  if (timelineEventIdKey(id) === null) throw new Error('timeline id required');
  return fileLocks.withLocks([np.timelineEvents], async () => {
    const events = await readTimelineStrict(novelDir);
    const index = events.findIndex((event) => timelineEventHasId(event, id));
    if (index < 0) throw new Error(`timeline event not found: ${id}`);
    const current = events[index];
    const next = normalizeTimelineEvent({ ...(patch || {}), id: current.id }, current);
    events[index] = next;
    await writeTimelineRows(np, events);
    return next;
  });
}

async function replaceTimelineEvent(novelDir, id, value) {
  const np = novelPaths(novelDir);
  const events = await readTimelineStrict(novelDir);
  if (value !== null && !timelineEventHasId(value, id)) throw new Error('timeline identity mismatch');
  const index = events.findIndex(event => timelineEventHasId(event, id));
  if (value === null) { if (index >= 0) events.splice(index, 1); }
  else if (index >= 0) events[index] = normalizeTimelineEvent({ ...value, id: events[index].id });
  else events.push(normalizeTimelineEvent(value));
  await writeTimelineRows(np, events);
}

async function replaceTimeline(novelDir, events) {
  const np = novelPaths(novelDir);
  if (!Array.isArray(events)) throw new Error('timeline must be an array');
  const normalized = events.map((event) => normalizeTimelineEvent(event));

  return fileLocks.withLocks([np.timelineEvents], async () => {
    await writeTimelineRows(np, normalized);
    return normalized;
  });
}

async function dedupeTimeline(novelDir, options = {}) {
  const np = novelPaths(novelDir);
  const keep = options?.keep === 'first' ? 'first' : 'last';
  return fileLocks.withLocks([np.timelineEvents], async () => {
    const existing = await readTimelineStrict(novelDir);
    const source = keep === 'last' ? [...existing].reverse() : [...existing];
    const kept = [];
    const removed = [];
    const seenIds = new Set();
    const seenSemanticKeys = new Set();

    for (const rawEvent of source) {
      const event = normalizeTimelineEvent(rawEvent, rawEvent || {});
      const idKey = timelineEventIdKey(event.id);
      if (seenIds.has(idKey)) {
        removed.push({ reason: 'id', event });
        continue;
      }
      const semanticKey = timelineSemanticKey(event);
      if (seenSemanticKeys.has(semanticKey)) {
        removed.push({ reason: 'semantic', event });
        continue;
      }
      seenIds.add(idKey);
      seenSemanticKeys.add(semanticKey);
      kept.push(event);
    }

    const deduped = keep === 'last' ? kept.reverse() : kept;
    await writeTimelineRows(np, deduped);
    return {
      before: existing.length,
      after: deduped.length,
      removed: removed.length,
      removedIds: removed.map((entry) => entry.event.id),
      deduped,
    };
  });
}

async function queryTimeline(novelDir, { participant, chapterRef, since, until } = {}) {
  const all = await listTimeline(novelDir);
  return all.filter((e) => {
    if (participant && !(e.participants || []).includes(participant)) return false;
    if (chapterRef && e.chapterRef !== chapterRef) return false;
    if (since && new Date(e.when) < new Date(since)) return false;
    if (until && new Date(e.when) > new Date(until)) return false;
    return true;
  });
}

function chapterOrderKey(chapterRef) {
  const text = String(chapterRef || '');
  const match = text.match(/chapter-(\d+)([a-z]*)\.md$/i);
  if (!match) return Number.MAX_SAFE_INTEGER;
  const base = Number(match[1]) || 0;
  const suffix = String(match[2] || '').toLowerCase();
  let suffixOffset = 0;
  for (let i = 0; i < suffix.length; i++) {
    suffixOffset += (suffix.charCodeAt(i) - 96) / Math.pow(100, i + 1);
  }
  return base + suffixOffset;
}

function dedupeTimelineEvents(events) {
  const byKey = new Map();
  for (const event of events || []) {
    const normalized = normalizeTimelineEvent(event, event || {});
    byKey.set(timelineSemanticKey(normalized), normalized);
  }
  return Array.from(byKey.values());
}

async function validateTimelineCoverage(novelDir, events) {
  const chapters = (await listChapters(novelDir)).map((chapter) => chapter.name).sort();
  const chapterSet = new Set(chapters);
  const refs = Array.from(new Set((events || []).map((event) => event?.chapterRef).filter(Boolean)));
  const validRefs = refs.filter((ref) => chapterSet.has(ref));
  const orphanChapterRefs = refs.filter((ref) => !chapterSet.has(ref)).sort();
  const missingChapterRefs = [];

  if (validRefs.length >= 2) {
    const refIndexes = validRefs.map((ref) => chapters.indexOf(ref)).filter((index) => index >= 0);
    const min = Math.min(...refIndexes);
    const max = Math.max(...refIndexes);
    const refSet = new Set(validRefs);
    for (let i = min; i <= max; i++) {
      const chapterName = chapters[i];
      if (chapterName && !refSet.has(chapterName)) missingChapterRefs.push(chapterName);
    }
  }

  return { missingChapterRefs, orphanChapterRefs };
}

async function syncTimelineEventsForChapter(novelDir, chapterRef, events) {
  if (!chapterRef) throw new Error('syncTimelineEventsForChapter requires chapterRef');
  const np = novelPaths(novelDir);
  const incoming = dedupeTimelineEvents((Array.isArray(events) ? events : []).map((event) => ({
    ...(event || {}),
    chapterRef,
  })));

  return fileLocks.withLocks([np.timelineEvents], async () => {
    const beforeEvents = await readTimelineStrict(novelDir);
    const kept = beforeEvents.filter((event) => event?.chapterRef !== chapterRef);
    const withOrder = [...kept, ...incoming].map((event, index) => ({
      event: normalizeTimelineEvent(event, event || {}),
      index,
    }));
    withOrder.sort((a, b) => {
      const byChapter = chapterOrderKey(a.event.chapterRef) - chapterOrderKey(b.event.chapterRef);
      return byChapter || (a.index - b.index);
    });
    const nextEvents = withOrder.map((entry) => entry.event);
    await writeTimelineRows(np, nextEvents);
    const validation = await validateTimelineCoverage(novelDir, nextEvents);
    return {
      before: beforeEvents.length,
      after: nextEvents.length,
      replacedChapterRef: chapterRef,
      synced: incoming.length,
      validation,
    };
  });
}

async function readTextOrEmpty(novelDir, file) {
  return (await readOptionalProjectText(novelDir, file)) ?? '';
}

async function replaceProjectText(novelDir, file, text) {
  // Refuse to replace or delete an unreadable original, including invalid UTF-8.
  await readOptionalProjectText(novelDir, file);
  await storage.writeFile(file, text);
}

// ---------------- Summaries ----------------

async function listSummaryFiles(novelDir) {
  const { summaries } = novelPaths(novelDir);
  if (!await assertContainedFile(novelDir, summaries)) return [];
  return fs.readdir(summaries);
}

// Old summary keys were sanitized. MCP uses the exact chapter filename;
// a Unicode name and its underscore substitution can be different files.
function legacySummaryPath(novelDir, chapterRef) {
  const safe = String(chapterRef).replace(/[^\w.-]/g, '_');
  return path.join(novelPaths(novelDir).summaries, safe + '.md');
}

function storedSummaryPath(novelDir, name) {
  return path.join(novelPaths(novelDir).summaries, assertChapterName(name) + '.md');
}

async function readStoredSummary(novelDir, name) {
  return readProjectText(novelDir, storedSummaryPath(novelDir, name));
}

async function writeStoredSummary(novelDir, name, text) {
  return replaceProjectText(novelDir, storedSummaryPath(novelDir, name), text);
}

async function appendSummary(novelDir, { chapterRef, summary, supplementMarkdown }) {
  const file = legacySummaryPath(novelDir, chapterRef || 'unknown');
  const block = [
    `# ${chapterRef || 'Chapter'} Summary`,
    '',
    summary || '',
    '',
    supplementMarkdown ? `## Supplement\n\n${supplementMarkdown}` : '',
  ]
    .filter(Boolean)
    .join('\n');
  await replaceProjectText(novelDir, file, block);
  return { file, chapterRef };
}

async function readSummary(novelDir, chapterRef) {
  return readTextOrEmpty(novelDir, legacySummaryPath(novelDir, chapterRef));
}

// ---------------- Style memory ----------------

async function readStyleMemory(novelDir) {
  return readTextOrEmpty(novelDir, novelPaths(novelDir).styleMemory);
}

async function appendStyleMemory(novelDir, { delta }) {
  const np = novelPaths(novelDir);
  return fileLocks.withLocks([np.styleMemory], async () => {
    const prev = await readStyleMemory(novelDir);
    const stamp = new Date().toISOString();
    const next = `${prev}${prev && !prev.endsWith('\n') ? '\n' : ''}\n<!-- ${stamp} -->\n${delta || ''}\n`;
    await storage.writeFile(np.styleMemory, next, 'utf8');
    return { length: next.length };
  });
}

async function writeStyleMemory(novelDir, text) {
  const np = novelPaths(novelDir);
  return fileLocks.withLocks([np.styleMemory], async () => {
    await replaceProjectText(novelDir, np.styleMemory, String(text || ''));
    return { length: (text || '').length };
  });
}

// ---------------- Outlines (structured nodes) ----------------

function validateOutlineNodes(document) {
  if (!_isPlainObject(document) || (_hasOwn(document, 'schemaVersion') && document.schemaVersion !== 1) || !Array.isArray(document.nodes)) {
    throw identityError('outline:nodes 必须是包含 nodes 数组的版本 1 文档');
  }
  for (const [index, node] of document.nodes.entries()) {
    const label = `outline:nodes 第 ${index + 1} 项`;
    if (!_isPlainObject(node)) throw identityError(`${label} 必须是对象`);
    for (const key of ['id', 'title', 'summary', 'outfit', 'setting', 'pov', 'location']) {
      if (_hasOwn(node, key) && typeof node[key] !== 'string') throw identityError(`${label} 的 ${key} 必须是文本`);
    }
    for (const key of ['level', 'volumeIndex', 'sectionIndex', 'chapterIndex']) {
      if (_hasOwn(node, key) && !Number.isSafeInteger(node[key])) throw identityError(`${label} 的 ${key} 必须是整数`);
    }
    if (_hasOwn(node, 'characters') && (!Array.isArray(node.characters) || node.characters.some(value => typeof value !== 'string'))) {
      throw identityError(`${label} 的 characters 必须是文本数组`);
    }
    if (_hasOwn(node, 'needBackground') && typeof node.needBackground !== 'boolean') throw identityError(`${label} 的 needBackground 必须是布尔值`);
  }
  return document;
}

async function readOutlineNodes(novelDir) {
  const text = await readOptionalProjectText(novelDir, novelPaths(novelDir).outlineNodes);
  return text === null ? null : validateOutlineNodes(JSON.parse(text));
}

// A single-resource edit must never regenerate the independently authored master.
async function writeOutlineNodesDocument(novelDir, document) {
  validateOutlineNodes(document);
  await readOutlineNodes(novelDir); // Refuse to overwrite a damaged or linked document.
  await writeJson(novelPaths(novelDir).outlineNodes, document);
}

function _headingLevel(level) {
  // level 1=卷 → #, 2=节 → ##, 3=章 → ###, default=章
  if (level === 1) return '#';
  if (level === 2) return '##';
  return '###';
}

async function writeOutlineNodes(novelDir, nodes) {
  ensureNovelLayout(novelDir);
  // Write structured JSON (for MCP tools like read_outline_nodes)
  await writeOutlineNodesDocument(novelDir, { schemaVersion: 1, nodes });

  // The readable master uses the same physical file as the editor and MCP.
  // Nodes with level field: 1=卷, 2=节, 3=章 (default). Generates hierarchical
  // headings so the outline is browsable in the sidebar and DataTabContent.
  let mdLines = [];
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    const heading = _headingLevel(n.level);
    const title = n.title || `节点 ${i + 1}`;
    const chars = Array.isArray(n.characters) && n.characters.length ? `  \n- 角色：${n.characters.join('、')}` : '';
    const setting = n.setting ? `\n- 场景：${n.setting}` : '';
    const location = n.location ? `\n- 地点：${n.location}` : '';
    const pov = n.pov ? `\n- 视角：${n.pov}` : '';
    const summary = n.summary ? `\n\n${n.summary}` : '';
    mdLines.push(`${heading} ${title}${chars}${setting}${location}${pov}${summary}`);
  }
  const mdContent = `# 总大纲\n\n${mdLines.join('\n\n')}\n`;
  await writeOutlineMaster(novelDir, mdContent);
  return { ok: true };
}

/**
 * 将带有 volumeIndex/sectionIndex/chapterIndex 路由字段的扁平节点列表
 * 转为 HierarchicalOutline 结构，再调用 writeHierarchicalOutline 写入层级文件。
 * 若节点无路由字段，与 writeOutlineNodes 行为一致（平坦写入）。
 * @param {string} novelDir
 * @param {object[]} nodes - OutlineNode[]
 */
async function writeOutlineNodesToHierarchy(novelDir, nodes) {
  const nodeList = Array.isArray(nodes) ? nodes : [];

  // 检查是否有路由字段
  const hasRouting = nodeList.some(n => n.volumeIndex != null);
  if (!hasRouting) {
    // Fall back to flat write
    return writeOutlineNodes(novelDir, nodes);
  }

  // Group nodes by (volumeIndex, sectionIndex, chapterIndex)
  const chapters = {};
  const sectionMeta = {};
  const volumeMeta = {};

  for (const n of nodeList) {
    const v = n.volumeIndex;
    const s = n.sectionIndex;
    const c = n.chapterIndex;

    if (c != null && s != null && v != null) {
      const key = `${v}-${s}-${c}`;
      if (!chapters[key]) {
        chapters[key] = {
          chapterIndex: c,
          title: n.chapterTitle || `第${c}章`,
          scenes: [],
          writingNotes: n.writingNotes || '',
        };
      }
      chapters[key].scenes.push(n);
    } else if (s != null && v != null && c == null) {
      const key = `${v}-${s}`;
      if (!sectionMeta[key]) {
        sectionMeta[key] = { ...n, volumeIndex: v, sectionIndex: s };
      }
    } else if (v != null && s == null) {
      if (!volumeMeta[v]) {
        volumeMeta[v] = { ...n, volumeIndex: v };
      }
    }
  }

  // Build master items from volumeMeta (preserve all fields)
  const master = Object.values(volumeMeta).map(vm => ({ ...vm }));

  // Build volumes from grouped chapters and section metadata
  const volumeMap = {};
  for (const [key, ch] of Object.entries(chapters)) {
    const [v, s] = key.split('-').map(Number);
    if (!volumeMap[v]) volumeMap[v] = { volumeIndex: v, metadata: null, sections: {} };
    if (!volumeMap[v].sections[s]) {
      const smKey = `${v}-${s}`;
      const sm = sectionMeta[smKey];
      volumeMap[v].sections[s] = {
        sectionIndex: s,
        metadata: sm ? { ...sm, volumeIndex: v, sectionIndex: s } : { id: `sec-${v}-${s}`, title: `第${s}节`, summary: '', volumeIndex: v, sectionIndex: s },
        chapterOutlines: [],
      };
    }
    const existing = volumeMap[v].sections[s].chapterOutlines.find(x => x.chapterIndex === ch.chapterIndex);
    if (!existing) {
      volumeMap[v].sections[s].chapterOutlines.push(ch);
    }
  }

  // Merge section-only entries
  for (const [key, sm] of Object.entries(sectionMeta)) {
    const [v, s] = key.split('-').map(Number);
    if (!volumeMap[v]) volumeMap[v] = { volumeIndex: v, metadata: null, sections: {} };
    if (!volumeMap[v].sections[s]) {
      volumeMap[v].sections[s] = {
        sectionIndex: s,
        metadata: { ...sm, volumeIndex: v, sectionIndex: s },
        chapterOutlines: [],
      };
    }
  }

  // Attach volume metadata (preserve all fields)
  for (const vm of Object.values(volumeMeta)) {
    if (volumeMap[vm.volumeIndex]) {
      volumeMap[vm.volumeIndex].metadata = { ...vm, volumeIndex: vm.volumeIndex };
    }
  }

  // Convert to arrays
  const volumes = Object.values(volumeMap)
    .sort((a, b) => a.volumeIndex - b.volumeIndex)
    .map(v => ({
      ...v,
      metadata: v.metadata || { id: `vol-${v.volumeIndex}`, title: `第${v.volumeIndex}卷`, summary: '', volumeIndex: v.volumeIndex },
      sections: Object.values(v.sections)
        .sort((a, b) => a.sectionIndex - b.sectionIndex)
        .map(s => ({
          ...s,
          chapterOutlines: (s.chapterOutlines || []).sort((a, b) => a.chapterIndex - b.chapterIndex),
        })),
    }));

  return writeHierarchicalOutline(novelDir, {
    id: 'hier-' + Date.now().toString(36),
    version: 1,
    master,
    volumes,
  });
}

// ---------------- Hierarchical Outlines (多文件层级大纲) ----------------

function _sceneNodeToMd(node, i) {
  const title = node.title || `场景 ${i + 1}`;
  const lines = [`## ${title}`];
  const meta = [];
  if (Array.isArray(node.characters) && node.characters.length) {
    meta.push(`- 角色：${node.characters.join('、')}`);
  }
  if (node.setting) meta.push(`- 场景：${node.setting}`);
  if (node.location) meta.push(`- 地点：${node.location}`);
  if (node.pov) meta.push(`- 视角：${node.pov}`);
  if (node.outfit) meta.push(`- 着装：${node.outfit}`);
  if (node.needBackground) meta.push(`- 需背景`); // terse: no extra space
  if (meta.length) lines.push(...meta);
  if (node.summary) lines.push('', node.summary);
  if (node.actualSummary) {
    lines.push('', '### 写后进展', '', String(node.actualSummary));
  }
  if (Array.isArray(node.actualBeats) && node.actualBeats.length) {
    lines.push('', '### 关键落点');
    for (const beat of node.actualBeats) {
      const text = _cleanStr(beat);
      if (text) lines.push(`- ${text}`);
    }
  }
  return lines.join('\n');
}

function _chapterOutlineToMd(chapter, chIdx) {
  const lines = [`# 第${chIdx}章：${chapter.title || ''}`];
  if (chapter.writingNotes) {
    lines.push('', '## 写作指导', '', chapter.writingNotes);
  }
  lines.push('');
  if (Array.isArray(chapter.scenes)) {
    for (let i = 0; i < chapter.scenes.length; i++) {
      lines.push(_sceneNodeToMd(chapter.scenes[i], i));
      lines.push('');
    }
  }
  return lines.join('\n');
}

function _sectionOutlineToMd(section, secIdx) {
  const m = section.metadata || {};
  const lines = [`# 第${secIdx}节：${m.title || ''}`];
  const meta = [];
  if (Array.isArray(m.characters) && m.characters.length) meta.push(`- 角色：${m.characters.join('、')}`);
  if (m.setting) meta.push(`- 场景：${m.setting}`);
  if (m.location) meta.push(`- 地点：${m.location}`);
  if (m.pov) meta.push(`- 视角：${m.pov}`);
  if (meta.length) lines.push(...meta);
  if (m.summary) lines.push('', m.summary);
  lines.push('');
  if (Array.isArray(section.chapterOutlines)) {
    for (const ch of section.chapterOutlines) {
      const ci = ch.chapterIndex;
      lines.push(`## 第${ci}章：${ch.title || ''}`);
      if (ch.writingNotes) lines.push('', ch.writingNotes);
      if (Array.isArray(ch.scenes)) {
        lines.push(`\n- 场景数：${ch.scenes.length}`);
      }
      lines.push('');
    }
  }
  return lines.join('\n');
}

function _volumeOutlineToMd(volume, volIdx) {
  const m = volume.metadata || {};
  const lines = [`# 第${volIdx}卷：${m.title || ''}`];
  const meta = [];
  if (Array.isArray(m.characters) && m.characters.length) meta.push(`- 角色：${m.characters.join('、')}`);
  if (m.setting) meta.push(`- 场景：${m.setting}`);
  if (m.location) meta.push(`- 地点：${m.location}`);
  if (m.pov) meta.push(`- 视角：${m.pov}`);
  if (meta.length) lines.push(...meta);
  if (m.summary) lines.push('', m.summary);
  lines.push('');
  if (Array.isArray(volume.sections)) {
    for (const sec of volume.sections) {
      const si = sec.sectionIndex;
      lines.push(`## 第${si}节：${sec.metadata?.title || ''}`);
      if (sec.metadata?.summary) lines.push('', sec.metadata.summary);
      if (Array.isArray(sec.chapterOutlines)) {
        for (const ch of sec.chapterOutlines) {
          lines.push(`### 第${ch.chapterIndex}章：${ch.title || ''}`);
        }
      }
      lines.push('');
    }
  }
  return lines.join('\n');
}

function _masterToMd(masterItems) {
  const lines = ['# 总大纲'];
  if (Array.isArray(masterItems)) {
    for (const item of masterItems) {
      lines.push(`## 第${item.volumeIndex}卷：${item.title || ''}`);
      const meta = [];
      if (Array.isArray(item.characters) && item.characters.length) meta.push(`- 角色：${item.characters.join('、')}`);
      if (item.setting) meta.push(`- 场景：${item.setting}`);
      if (item.location) meta.push(`- 地点：${item.location}`);
      if (item.pov) meta.push(`- 视角：${item.pov}`);
      if (meta.length) lines.push(...meta);
      if (item.summary) lines.push('', item.summary);
      lines.push('');
    }
  }
  return lines.join('\n');
}

function _pad(n) {
  return String(n).padStart(3, '0');
}

/**
 * 将 HierarchicalOutline 按层级拆分写入多文件：
 * - outlines/outline.md — 总大纲（卷级摘要）
 * - outlines/volume-XXX/outline.md — 卷大纲
 * - outlines/volume-XXX/section-YYY/outline.md — 节大纲
 * - outlines/volume-XXX/section-YYY/chapter-ZZZ.md — 章大纲（最详细，含场景级 nodes + writingNotes）
 * 同时写回 nodes.json 作为聚合缓存（供 MCP read_outline_nodes 使用）
 * @param {string} novelDir
 * @param {object} hierarchy - HierarchicalOutline
 */
async function writeHierarchicalOutline(novelDir, hierarchy) {
  ensureNovelLayout(novelDir);
  const allNodes = [];

  if (!hierarchy || !Array.isArray(hierarchy.volumes)) {
    // Write empty master outline
    await writeOutlineMaster(novelDir, '# 总大纲\n');
    await writeOutlineNodesDocument(novelDir, { schemaVersion: 1, nodes: [] });
    return { ok: true, nodeCount: 0 };
  }

  for (const vol of hierarchy.volumes) {
    const volIdx = vol.volumeIndex;
    const volDir = outlineVolumeDir(novelDir, volIdx);
    await fs.mkdir(volDir, { recursive: true });

    await storage.writeFile(
      outlineVolumePath(novelDir, volIdx),
      _volumeOutlineToMd(vol, volIdx),
      'utf8'
    );

    // Add volume node to flat nodes.json (preserve all fields)
    if (vol.metadata) {
      allNodes.push({ ...vol.metadata, level: 1 });
    }

    if (!Array.isArray(vol.sections)) continue;
    for (const sec of vol.sections) {
      const secIdx = sec.sectionIndex;
      const secDir = outlineSectionDir(novelDir, volIdx, secIdx);
      await fs.mkdir(secDir, { recursive: true });

      await storage.writeFile(
        outlineSectionPath(novelDir, volIdx, secIdx),
        _sectionOutlineToMd(sec, secIdx),
        'utf8'
      );

      // Add section node to flat nodes.json (preserve all fields)
      if (sec.metadata) {
        allNodes.push({ ...sec.metadata, level: 2 });
      }

      if (!Array.isArray(sec.chapterOutlines)) continue;
      for (const ch of sec.chapterOutlines) {
        const chIdx = ch.chapterIndex;

        await storage.writeFile(
          outlineChapterPath(novelDir, volIdx, secIdx, chIdx),
          _chapterOutlineToMd(ch, chIdx),
          'utf8'
        );

        if (Array.isArray(ch.scenes)) {
          for (const scene of ch.scenes) {
            allNodes.push({
              ...scene,
              volumeIndex: volIdx,
              sectionIndex: secIdx,
              chapterIndex: chIdx,
            });
          }
        }
      }
    }
  }

  // Write master outline
  const masterMd = _masterToMd(hierarchy.master || []);
  await writeOutlineMaster(novelDir, masterMd);

  // Write aggregated nodes.json (MCP backward compat)
  await writeOutlineNodesDocument(novelDir, { schemaVersion: 1, nodes: allNodes });

  return { ok: true, nodeCount: allNodes.length };
}

/**
 * 读取总大纲 Markdown
 * @param {string} novelDir
 * @returns {Promise<string>}
 */
async function resolveOutlineMasterPath(novelDir) {
  const np = novelPaths(novelDir);
  for (const file of [np.outlineMaster, np.outlineMain]) {
    if (await assertProjectFile(novelDir, file)) return file;
  }
  return np.outlineMaster;
}
async function writeOutlineMaster(novelDir, text) {
  await replaceProjectText(novelDir, await resolveOutlineMasterPath(novelDir), text);
}

async function readOutlineMaster(novelDir) {
  return readTextOrEmpty(novelDir, await resolveOutlineMasterPath(novelDir));
}

function outlineFile(novelDir, file, ...indices) {
  for (const index of indices) {
    if (typeof index === 'string' && /^\d+$/u.test(index)) continue;
    if (!Number.isSafeInteger(index) || index < 0) throw identityError('大纲编号不合法');
  }
  return file(novelDir, ...indices);
}

async function readOutlineVolume(novelDir, volIdx) {
  return readTextOrEmpty(novelDir, outlineFile(novelDir, outlineVolumePath, volIdx));
}

async function readOutlineSection(novelDir, volIdx, secIdx) {
  return readTextOrEmpty(novelDir, outlineFile(novelDir, outlineSectionPath, volIdx, secIdx));
}

async function readOutlineChapter(novelDir, volIdx, secIdx, chIdx, { required = false } = {}) {
  const file = outlineFile(novelDir, outlineChapterPath, volIdx, secIdx, chIdx);
  return required ? readProjectText(novelDir, file) : readTextOrEmpty(novelDir, file);
}

async function writeOutlineChapter(novelDir, volIdx, secIdx, chIdx, text) {
  await replaceProjectText(novelDir, outlineFile(novelDir, outlineChapterPath, volIdx, secIdx, chIdx), text);
}

/**
 * 在 outlines/ 下列出已存在的层级目录和文件（供 UI 使用）
 * @param {string} novelDir
 * @returns {Promise<{volumes: number[], sections: {volIdx:number, secIdx:number}[], chapters: {volIdx:number, secIdx:number, chIdx:number}[]}>}
 */
async function listOutlineHierarchy(novelDir) {
  const outlinesDir = novelPaths(novelDir).outlines;
  await assertContainedFile(novelDir, outlinesDir);
  const result = { volumes: [], sections: [], chapters: [] };

  try {
    const volDirs = await fs.readdir(outlinesDir, { withFileTypes: true });
    for (const d of volDirs) {
      if (!d.isDirectory()) continue;
      const match = d.name.match(/^volume-(\d+)$/);
      if (!match) continue;
      const volIdx = parseInt(match[1], 10);
      result.volumes.push(volIdx);

      const secDirs = await fs.readdir(path.join(outlinesDir, d.name), { withFileTypes: true });
      for (const sd of secDirs) {
        if (!sd.isDirectory()) continue;
        const secMatch = sd.name.match(/^section-(\d+)$/);
        if (!secMatch) continue;
        const secIdx = parseInt(secMatch[1], 10);
        result.sections.push({ volIdx, secIdx });

        const chFiles = await fs.readdir(path.join(outlinesDir, d.name, sd.name), { withFileTypes: true });
        for (const cf of chFiles) {
          if (!cf.isFile()) continue;
          const chMatch = cf.name.match(/^chapter-(\d+)\.md$/);
          if (!chMatch) continue;
          result.chapters.push({ volIdx, secIdx, chIdx: parseInt(chMatch[1], 10) });
        }
      }
    }
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }

  return result;
}

const outlineLevels = {
  master: { keys: [], file: resolveOutlineMasterPath },
  volume: { keys: ['volIdx'], file: outlineVolumePath, unit: '卷' },
  section: { keys: ['volIdx', 'secIdx'], file: outlineSectionPath, unit: '节' },
  chapter: { keys: ['volIdx', 'secIdx', 'chIdx'], file: outlineChapterPath, unit: '章' },
};

function outlineLabel(text, index, unit) {
  return text.match(/^#\s+(.+)/m)?.[1].trim() || `第${index}${unit}`;
}

// Titles are optional previews. A broken child must not prevent opening the
// master or a sibling. Opening that child still reports its actual read error.
async function outlineTree(novelDir) {
  const { volumes, sections, chapters } = await listOutlineHierarchy(novelDir);
  const byVolume = new Map(), bySection = new Map();
  async function node(level, indices) {
    const { file, unit } = outlineLevels[level];
    const index = indices.at(-1);
    const text = await readTextOrEmpty(novelDir, file(novelDir, ...indices)).catch(() => '');
    return { index, title: outlineLabel(text, index, unit) };
  }
  for (const v of volumes.sort((a, b) => a - b)) {
    if (Number.isSafeInteger(v)) byVolume.set(v, { ...await node('volume', [v]), sections: [] });
  }
  for (const { volIdx: v, secIdx: s } of sections.sort((a, b) => a.secIdx - b.secIdx)) {
    if (!byVolume.has(v) || !Number.isSafeInteger(s)) continue;
    const section = { ...await node('section', [v, s]), chapters: [] };
    bySection.set(`${v}:${s}`, section);
    byVolume.get(v).sections.push(section);
  }
  for (const { volIdx: v, secIdx: s, chIdx: c } of chapters.sort((a, b) => a.chIdx - b.chIdx)) {
    const section = bySection.get(`${v}:${s}`);
    if (section && Number.isSafeInteger(c)) section.chapters.push(await node('chapter', [v, s, c]));
  }
  return { volumes: [...byVolume.values()] };
}

async function readOutline(novelDir, selection = {}) {
  if (!_isPlainObject(selection)) throw identityError('大纲层级不合法');
  const initial = !Object.keys(selection).length;
  const level = initial ? 'master' : selection.level;
  if (typeof level !== 'string' || !Object.hasOwn(outlineLevels, level)) throw identityError('大纲层级不合法');
  const { keys, file, unit } = outlineLevels[level];
  if (Object.keys(selection).some(key => key !== 'level' && !keys.includes(key))
    || keys.some(key => !Number.isSafeInteger(selection[key]) || selection[key] < 0)) {
    throw identityError('大纲编号不合法');
  }
  const indices = keys.map(key => selection[key]);
  const target = await file(novelDir, ...indices);
  const text = await readTextOrEmpty(novelDir, target);
  const label = level === 'master'
    ? (target === novelPaths(novelDir).outlineMain ? '大纲' : '总大纲')
    : outlineLabel(text, indices.at(-1), unit);
  const result = { path: target, level, label, text };
  if (initial) result.hierarchy = await outlineTree(novelDir);
  return result;
}

// ---------------- Chapters (Markdown) ----------------

async function listChapters(novelDir) {
  const np = ensureNovelLayout(novelDir);
  await assertContainedFile(novelDir, np.chapters);
  // Enumerate names without dereferencing links. Each reader validates its own
  // file, so full-text search can still return hits from unaffected chapters.
  const files = await fastGlob('chapter-*.md', { cwd: np.chapters, onlyFiles: false, followSymbolicLinks: false });
  files.sort();
  return files.map((name) => ({
    name,
    path: path.join(np.chapters, name),
  }));
}

// Editor drafts may be absent. MCP requires the original ENOENT.
async function readChapter(novelDir, name, { required = false } = {}) {
  const file = chapterPath(novelDir, name);
  const raw = required ? await readProjectText(novelDir, file) : await readTextOrEmpty(novelDir, file);
  return parseFrontmatter(raw).body;
}

async function readChapterRaw(novelDir, name) {
  return readTextOrEmpty(novelDir, chapterPath(novelDir, name));
}

function invalidDeleteLedger() {
  return identityError('删除回执损坏或命令与目标不一致', 'invalid_delete_ledger');
}

const validCommandId = id => typeof id === 'string' && id.length > 0 && id === id.trim();
const validReceiptVersion = value => !_hasOwn(value, 'schemaVersion') || value.schemaVersion === 1;
const validDeleteHash = hash => typeof hash === 'string' && /^[a-f0-9]{64}$/u.test(hash);
const validDeleteName = name => typeof name === 'string' && assertChapterName(name) === name;

async function readDeleteLedger(novelDir, kind) {
  const file = path.join(novelPaths(novelDir).mana, kind + '-delete-receipts.json');
  const raw = await readOptionalProjectText(novelDir, file);
  let ledger = kind === 'chapter' ? { schemaVersion: 1, receipts: [] } : { receipts: [] };
  if (raw !== null) {
    try { ledger = JSON.parse(raw); }
    catch { throw invalidDeleteLedger(); }
  }
  if (!_isPlainObject(ledger) || !validReceiptVersion(ledger) || !Array.isArray(ledger.receipts)) throw invalidDeleteLedger();
  const commands = new Map();
  for (const row of ledger.receipts) {
    if (!_isPlainObject(row) || !validReceiptVersion(row) || !validCommandId(row.commandId) || commands.has(row.commandId)) throw invalidDeleteLedger();
    commands.set(row.commandId, row);
  }
  return { file, ledger, commands };
}

// Old ledgers only have receipts. Only successful deletes advance the generation.
// A retained generation reserves its command even after the 500-row history rolls over.
async function readChapterDeleteLedger(novelDir) {
  const log = await readDeleteLedger(novelDir, 'chapter');
  const { ledger, commands } = log;
  const latest = {};
  for (const row of ledger.receipts) {
    if (!validDeleteName(row.name) || typeof row.deleted !== 'boolean'
        || (_hasOwn(row, 'treeChanged') && row.treeChanged !== row.deleted)
        || (_hasOwn(row, 'reason') && row.reason !== (row.deleted ? 'deleted' : 'not_found'))
        || (_hasOwn(row, 'beforeHash') && !validDeleteHash(row.beforeHash))) throw invalidDeleteLedger();
    if (row.deleted) latest[row.name] = 'deleted:' + row.commandId;
  }
  if (!_hasOwn(ledger, 'generations')) ledger.generations = latest;
  if (!_isPlainObject(ledger.generations)) throw invalidDeleteLedger();
  for (const [name, generation] of Object.entries(latest)) {
    if (ledger.generations[name] !== generation) throw invalidDeleteLedger();
  }
  for (const [name, generation] of Object.entries(ledger.generations)) {
    if (!validDeleteName(name) || typeof generation !== 'string' || !generation.startsWith('deleted:')) throw invalidDeleteLedger();
    const id = generation.slice('deleted:'.length);
    if (!validCommandId(id)) throw invalidDeleteLedger();
    if (!commands.has(id)) commands.set(id, null);
    else if (!commands.get(id)?.deleted || commands.get(id).name !== name) throw invalidDeleteLedger();
  }
  return log;
}

async function readChapterGeneration(novelDir, name) {
  const { ledger } = await readChapterDeleteLedger(novelDir);
  return ledger.generations[name] || 'initial';
}

/**
 * Read chapter and return both content (body without frontmatter) and metadata.
 * @returns {{ content: string, metadata: object|null, exists: boolean }}
 */
async function readChapterWithMeta(novelDir, name) {
  const safeName = assertChapterName(name);
  const raw = await readOptionalProjectText(novelDir, chapterPath(novelDir, safeName));
  const { metadata, body } = parseFrontmatter(raw ?? '');
  return { content: body, metadata, exists: raw !== null, generation: await readChapterGeneration(novelDir, safeName) };
}

async function _readChapterHead(novelDir, file) {
  const stat = await assertProjectFile(novelDir, file);
  if (!stat) return null;
  const fd = await fs.open(file, 'r');
  try {
    const buffer = Buffer.alloc(4096);
    const { bytesRead } = await fd.read(buffer, 0, buffer.length, 0);
    // An incomplete character at the preview boundary is not a corrupt EOF.
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
    try { return decoder.decode(buffer.subarray(0, bytesRead), { stream: bytesRead < stat.size }); }
    catch { throw identityError('project resource is not valid UTF-8', 'invalid_utf8'); }
  } finally {
    await fd.close();
  }
}

function _extractHeadingTitle(text) {
  const match = String(text || '').replace(/^\uFEFF/, '').match(/^\s*#\s+(.+?)\s*$/m);
  return match ? match[1].trim() : '';
}

function resolveChapterTitle({ metadataTitle, content, fallbackTitle } = {}) {
  const explicitTitle = _cleanStr(metadataTitle);
  if (explicitTitle) return explicitTitle;
  const headingTitle = _extractHeadingTitle(content || '');
  if (headingTitle) return headingTitle;
  return _cleanStr(fallbackTitle);
}

function _extractChapterMetaFromHead(head, name) {
  if (head == null) return null;
  const { metadata } = parseFrontmatter(head);
  const normalizedMeta = metadata || null;
  const headingTitle = _extractHeadingTitle(head);
  const title = resolveChapterTitle({ metadataTitle: normalizedMeta?.title, content: head, fallbackTitle: '' });
  return {
    metadata: normalizedMeta,
    fileName: name,
    headingTitle,
    title,
    volume: normalizedMeta?.volume ?? null,
    section: normalizedMeta?.section ?? null,
  };
}

/**
 * Read only frontmatter of a chapter file (reads first 4KB).
 * Also returns a lightweight heading fallback for legacy files without frontmatter.
 * @returns {{ metadata: object|null, fileName: string, headingTitle: string }|null}
 */
async function readChapterMeta(novelDir, name) {
  const np = novelPaths(novelDir);
  const safeName = assertChapterName(name);
  const filePath = path.join(np.chapters, safeName);
  const head = await _readChapterHead(novelDir, filePath);
  return _extractChapterMetaFromHead(head, safeName);
}

async function listChapterMetas(novelDir) {
  const { ledger } = await readChapterDeleteLedger(novelDir);
  return chapterMetasWithGenerations(novelDir, ledger.generations);
}

async function chapterMetasWithGenerations(novelDir, generations) {
  const chapters = await listChapters(novelDir);
  const entries = await storage.finishReads(chapters.map(async (chapter) => {
    const head = await _readChapterHead(novelDir, chapter.path);
    const meta = _extractChapterMetaFromHead(head, chapter.name);
    return meta && { ...meta, generation: generations[chapter.name] || 'initial' };
  }));
  return entries.filter(Boolean).sort((a, b) => a.fileName.localeCompare(b.fileName));
}

function sanitizeChapterContent(content) {
  return String(content ?? '');
}

async function prepareChapterWrite(novelDir, name) {
  const np = ensureNovelLayout(novelDir);
  await assertContainedFile(novelDir, np.chapters);
  const safe = await assertWritableChapterName(novelDir, name);
  const file = path.join(np.chapters, safe);
  const existingRaw = await readOptionalProjectText(novelDir, file);
  return { safe, file, existingRaw };
}

async function writeChapter(novelDir, name, content) {
  const { safe, file } = await prepareChapterWrite(novelDir, name);
  const receipt = await storage.writeFile(file, sanitizeChapterContent(content));
  return { name: safe, path: file, contentHash: receipt.contentHash, bytes: receipt.bytes };
}

/**
 * Write chapter with frontmatter metadata. Content should NOT include frontmatter;
 * it will be wrapped with frontmatter automatically.
 * @param {string} novelDir
 * @param {string} name - filename like "chapter-001.md"
 * @param {string} content - markdown body (without frontmatter)
 * @param {object} [metadata] - frontmatter fields like { title, volume, section }
 */
async function writeChapterWithMeta(novelDir, name, content, metadata) {
  const { safe, file, existingRaw } = await prepareChapterWrite(novelDir, name);
  const sanitizedContent = sanitizeChapterContent(content);
  const existingParsed = parseFrontmatter(existingRaw ?? '');
  const generation = await readChapterGeneration(novelDir, safe);
  if (arguments.length >= 5) {
    const options = arguments[4] || {};
    if (_hasOwn(options, 'expectedGeneration') && options.expectedGeneration !== generation) {
      throw Object.assign(new Error('chapter snapshot mismatch: 原章节已被删除并重建，请核对新资源后重新确认'), { code: 'chapter_generation_conflict' });
    }
    if (typeof options.expectedExists === 'boolean' && (existingRaw !== null) !== options.expectedExists) {
      throw Object.assign(new Error('chapter snapshot mismatch: 章节已删除或已被其他操作创建，请重新确认'), { code: 'chapter_existence_conflict' });
    }
    if (_hasOwn(options, 'verifiedContentHash') && chapterContentHash(sanitizedContent) !== options.verifiedContentHash) {
      throw new Error('chapter verification hash mismatch: content changed after the verified preview was created');
    }
    if (_hasOwn(options, 'baseContent')) {
      const expectedBaseContent = typeof options.baseContent === 'string' ? options.baseContent : '';
      if (existingParsed.body !== expectedBaseContent) {
        throw new Error('chapter snapshot mismatch: the chapter changed after it was read. Read the latest chapter again before overwriting it.');
      }
    }
  }
  let output;
  // Metadata updates are partial; unmentioned extension fields remain owned by the file.
  if (existingParsed.metadata) metadata = { ...existingParsed.metadata, ...(metadata || {}) };
  const sameMetadata = existingParsed.metadata && JSON.stringify(existingParsed.metadata) === JSON.stringify(metadata || {});
  if (sameMetadata) {
    const bodyStart = existingRaw.length - existingParsed.body.length;
    output = `${existingRaw.slice(0, bodyStart)}${sanitizedContent}`;
  } else {
    output = serializeFrontmatter(metadata || {}, sanitizedContent);
  }
  const receipt = await storage.writeFile(file, output);
  return { name: safe, path: file, contentHash: receipt.contentHash, bytes: receipt.bytes, generation };
}

async function saveChapterWithRevision(novelDir, name, content, metadata, options) {
  let finalMeta = metadata || {};
  const existing = await readChapterMeta(novelDir, name);
  if (existing?.metadata) {
    finalMeta = { ...existing.metadata, ...finalMeta };
    if (finalMeta.volume == null && existing.metadata.volume != null) finalMeta.volume = existing.metadata.volume;
    if (finalMeta.section == null && existing.metadata.section != null) finalMeta.section = existing.metadata.section;
  }
  const resolvedTitle = resolveChapterTitle({
    metadataTitle: finalMeta.title,
    content,
    fallbackTitle: existing?.metadata?.title || existing?.headingTitle || '',
  });
  if (resolvedTitle) {
    finalMeta.title = resolvedTitle;
  } else if ('title' in finalMeta) {
    delete finalMeta.title;
  }
  const writeOptions = {};
  if (typeof options?.expectedExists === 'boolean') writeOptions.expectedExists = options.expectedExists;
  if (typeof options?.expectedGeneration === 'string') writeOptions.expectedGeneration = options.expectedGeneration;
  if (options && _hasOwn(options, 'baseContent')) {
    writeOptions.baseContent = typeof options.baseContent === 'string' ? options.baseContent : '';
  }
  if (options && typeof options.verifiedContentHash === 'string' && options.verifiedContentHash) {
    writeOptions.verifiedContentHash = options.verifiedContentHash;
  }
  const result = await writeChapterWithMeta(novelDir, name, content, finalMeta, writeOptions);
  const revision = options && options.createRevision !== false
    ? await createChapterRevision(novelDir, result.name || name, content, finalMeta, {
      source: options?.source || 'manual',
      revisionLabel: options?.revisionLabel,
      createRevision: options?.createRevision,
    })
    : null;
  return { ...result, metadata: finalMeta, revision };
}

// Validate the entire index before consuming or appending to it. Only a
// selected snapshot needs a file read; older rows may lack a stored hash.
async function readRevisionIndex(novelDir, safeName) {
  const root = novelPaths(novelDir).chapterRevisions;
  const index = path.join(root, safeName + '.jsonl');
  const snapshots = path.join(root, safeName);
  const raw = await readOptionalProjectText(novelDir, index);
  const entries = new Map();
  for (const line of (raw || '').split('\n')) {
    if (!line.trim()) continue;
    let entry;
    try { entry = JSON.parse(line); }
    catch { throw identityError('章节修订索引格式错误', 'invalid_revision_index'); }
    if (typeof entry?.id !== 'string' || /[<>:"|?*]/u.test(assertEntityId(entry.id))
        || entry.snapshotFile !== entry.id + '.md'
        || (_hasOwn(entry, 'chapterName') && entry.chapterName !== safeName)
        || (_hasOwn(entry, 'snapshotHash') && (typeof entry.snapshotHash !== 'string' || !/^[a-f0-9]{64}$/u.test(entry.snapshotHash)))
        || entries.has(fileIdentityKey(entry.id))) {
      throw identityError('章节修订索引包含错误或重复的快照标识', 'invalid_revision_index');
    }
    entries.set(fileIdentityKey(entry.id), entry);
  }
  return { index, snapshots, entries, needsNewline: !!raw && !raw.endsWith('\n') };
}

async function createChapterRevision(novelDir, name, content, metadata = null, options = {}) {
  if (options?.createRevision === false) return null;
  const safeName = assertChapterName(name);

  const source = _cleanStr(options.source) || 'manual';
  const now = new Date();
  const paths = await readRevisionIndex(novelDir, safeName);

  // Revision IDs identify immutable preview bytes, including autosaves.
  const revisionId = `${now.getTime().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const snapshotFile = `${revisionId}.md`;
  const file = path.join(paths.snapshots, snapshotFile);
  if (paths.entries.has(fileIdentityKey(revisionId)) || await assertProjectFile(novelDir, file)) {
    throw identityError('章节修订快照已存在', 'resource_name_conflict');
  }
  const raw = serializeFrontmatter(metadata || {}, String(content ?? ''));
  const entry = {
    id: revisionId,
    chapterName: safeName,
    source,
    label: _cleanStr(options.revisionLabel) || (source === 'autosave' ? '自动保存' : '保存'),
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    contentLength: String(content || '').length,
    snapshotFile,
    snapshotHash: contentHashExact(raw),
    metadata: metadata || null,
  };
  await storage.writeFile(file, raw);
  if (paths.needsNewline) await storage.appendFile(paths.index, '\n');
  await appendJsonl(paths.index, entry);
  return entry;
}

async function listChapterRevisions(novelDir, name) {
  const safeName = assertChapterName(name);
  const { entries } = await readRevisionIndex(novelDir, safeName);
  return [...entries.values()].sort((a, b) => String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || '')));
}

async function readChapterRevision(novelDir, name, revisionId) {
  const safeName = assertChapterName(name);
  const safeRevisionId = _cleanStr(revisionId);
  if (!safeName || !safeRevisionId) throw new Error('chapter name and revisionId are required');
  const { entries, snapshots } = await readRevisionIndex(novelDir, safeName);
  const entry = entries.get(fileIdentityKey(safeRevisionId));
  if (entry?.id !== safeRevisionId) throw new Error(`chapter revision not found: ${safeRevisionId}`);
  const raw = await readProjectText(novelDir, path.join(snapshots, entry.snapshotFile));
  const previewHash = contentHashExact(raw);
  if (entry.snapshotHash && entry.snapshotHash !== previewHash) {
    throw identityError('历史预览版本已变化，快照与修订索引不符', 'revision_snapshot_mismatch');
  }
  const { metadata, body } = parseFrontmatter(raw);
  return {
    entry,
    previewHash,
    targetGeneration: await readChapterGeneration(novelDir, safeName),
    targetHash: storage.hash(await readOptionalProjectText(novelDir, chapterPath(novelDir, safeName))),
    content: metadata ? body : raw,
    metadata: metadata || entry.metadata || null,
  };
}

async function restoreChapterRevision(novelDir, name, revisionId, options = {}) {
  const safeName = assertChapterName(name);
  const revision = await readChapterRevision(novelDir, safeName, revisionId);
  if (!options.previewHash || revision.previewHash !== options.previewHash || typeof options.baseContent !== 'string') throw new Error('历史预览版本已变化或缺少正文基线，请重新选择');
  if (!options.targetHash || options.targetHash !== revision.targetHash) throw new Error('chapter snapshot mismatch: 正文或元数据在历史预览后已变化，请重新选择');
  const result = await writeChapterWithMeta(novelDir, safeName, revision.content || '', revision.metadata || null, {
    baseContent: options.baseContent, expectedExists: true,
    ...(typeof options.targetGeneration === 'string' ? { expectedGeneration: options.targetGeneration } : {}),
  });
  const restoredRevision = await createChapterRevision(novelDir, safeName, revision.content || '', revision.metadata || null, {
    source: 'restore',
    revisionLabel: `恢复 ${revision.entry?.label || revision.entry?.id || ''}`.trim(),
  });
  return {
    ...result,
    content: revision.content || '',
    metadata: revision.metadata || null,
    revision: restoredRevision,
  };
}

function commandConflict() {
  return new Error('删除命令 commandId 已用于其他目标或已过期');
}

// Concurrent deletes may inherit the same project transaction.
function withChapterDeleteLedger(novelDir, operation) {
  return fileLocks.withLocks([novelPaths(novelDir).mana], async () => operation(await readChapterDeleteLedger(novelDir)));
}

async function deleteChapter(novelDir, name, options = {}) {
  const safeName = assertChapterName(name);
  const commandId = _cleanStr(options.commandId) || generateId('delete-chapter');
  return withChapterDeleteLedger(novelDir, async log => {
    if (log.commands.has(commandId)) {
      const previous = log.commands.get(commandId);
      if (previous?.name !== safeName) throw commandConflict();
      return previous;
    }
    const receipt = await deleteChapterFile(novelDir, safeName, commandId, options.confirmed);
    await appendDeleteReceipts(log, [receipt]);
    return receipt;
  });
}

async function appendDeleteReceipts({ file, ledger }, receipts) {
  for (const receipt of receipts) {
    if (receipt.deleted) ledger.generations[receipt.name] = 'deleted:' + receipt.commandId;
  }
  ledger.receipts = [...ledger.receipts, ...receipts].slice(-500);
  await writeJson(file, ledger, { mode: 0o600 });
}

async function deleteChapterFile(novelDir, safeName, commandId, confirmed) {
  const file = chapterPath(novelDir, safeName);
  const raw = await readOptionalProjectText(novelDir, file);
  if (raw === null) {
    return {
      schemaVersion: 1, commandId, name: safeName, deleted: false,
      reason: 'not_found', treeChanged: false, deletedAt: new Date().toISOString(),
    };
  }

  if (confirmed !== true) {
    const error = new Error('deleting an existing chapter requires explicit confirmation');
    error.code = 'confirmation_required';
    throw error;
  }
  const parsed = parseFrontmatter(raw);
  const revision = await createChapterRevision(
    novelDir,
    safeName,
    parsed.metadata ? parsed.body : raw,
    parsed.metadata || null,
    { source: 'delete', revisionLabel: '删除前快照' },
  );
  const beforeHash = contentHashExact(raw);
  await deleteFile(file);
  try {
    await fs.access(file);
    const error = new Error('chapter still exists after deletion');
    error.code = 'storage_readback_mismatch';
    throw error;
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  return {
    schemaVersion: 1, commandId, name: safeName, deleted: true,
    reason: 'deleted', treeChanged: true, revisionId: revision?.id || null,
    beforeHash, deletedAt: new Date().toISOString(),
  };
}

async function readStructureDeleteLedger(novelDir) {
  const log = await readDeleteLedger(novelDir, 'structure');
  for (const row of log.ledger.receipts) {
    if (!validDeleteHash(row.fingerprint) || !validCommandId(row.volumeId)
        || (row.sectionId !== null && !validCommandId(row.sectionId))
        || !Array.isArray(row.removedFiles) || !row.removedFiles.every(validDeleteName)
        || new Set(row.removedFiles).size !== row.removedFiles.length
        || JSON.stringify(row.deletedFiles) !== JSON.stringify(row.removedFiles)
        || row.structure?.version !== 2 || !Array.isArray(row.structure.volumes)) throw invalidDeleteLedger();
  }
  return log;
}

// Called inside the same project transaction as single-chapter deletion.
// The confirmed tree and file set are prerequisites, never positional guesses.
async function deleteStructure(novelDir, request = {}) {
  return withChapterDeleteLedger(novelDir, chapters => deleteStructureWithLedger(novelDir, request, chapters));
}

async function deleteStructureWithLedger(novelDir, request, chapters) {
  const { volumeId, sectionId, baseStructure, chapterFiles, commandId } = request;
  if (request.confirmed !== true || !validCommandId(commandId) || !validCommandId(volumeId)
      || (sectionId && !validCommandId(sectionId)) || !Array.isArray(chapterFiles)) {
    throw new Error('删除卷/节需要确认、稳定身份和章节集合');
  }
  const { file: receiptFile, ledger, commands } = await readStructureDeleteLedger(novelDir);
  const fingerprint = contentHashExact(JSON.stringify({ volumeId, sectionId, baseStructure, chapterFiles }));
  const previous = commands.get(commandId);
  if (previous && previous.fingerprint !== fingerprint) throw commandConflict();
  if (baseStructure?.version !== 2 || !Array.isArray(baseStructure.volumes)) throw new Error('卷节结构已变化，请重新打开项目后确认删除');
  const metaFile = novelPaths(novelDir).novelMeta;
  let meta, currentStructure = baseStructure;
  if (!previous) {
    meta = await require('./novels').readNovelMetadataFile(novelDir);
    // Compare the same recovered membership the user saw, for old and v2 projects.
    // Raw duplicate claims remain an error; recovery must not grant deletion ownership.
    const rawFiles = (meta?.structure?.volumes || []).flatMap(v => (v.sections || []).flatMap(s => s.chapterFiles || []));
    if (new Set(rawFiles).size !== rawFiles.length) throw new Error('章节归属冲突，不能删除');
    const { serializeNovelStructure, restoreNovelStructure } = await import('../../domain/novelStructure.mjs');
    const chapterMetas = await chapterMetasWithGenerations(novelDir, chapters.ledger.generations);
    currentStructure = meta ? serializeNovelStructure({ volumes: restoreNovelStructure(meta.structure, chapterMetas) }) : null;
    if (!meta || JSON.stringify(currentStructure) !== JSON.stringify(baseStructure)) {
      throw new Error('卷节结构已变化，请重新打开项目后确认删除');
    }
  }
  const volumes = currentStructure.volumes;
  const volume = volumes.find(v => v.id === volumeId);
  const section = sectionId ? volume?.sections.find(s => s.id === sectionId) : null;
  if (!volume || (sectionId && !section)) throw new Error('删除目标已不存在');
  const targetSections = sectionId ? [section] : volume.sections;
  const files = targetSections.flatMap(s => s.chapterFiles || []);
  if (new Set(files).size !== files.length || JSON.stringify([...files].sort()) !== JSON.stringify([...chapterFiles].sort())) {
    throw new Error('删除章节集合已变化，请重新确认');
  }
  const elsewhere = volumes.flatMap(v => v.sections.filter(s => !targetSections.includes(s)).flatMap(s => s.chapterFiles || []));
  if (files.some(f => elsewhere.includes(f))) throw new Error('章节归属冲突，不能删除');
  const structure = { ...currentStructure, volumes: sectionId
    ? volumes.map(v => v.id === volumeId ? { ...v, sections: v.sections.filter(s => s.id !== sectionId) } : v)
    : volumes.filter(v => v.id !== volumeId) };
  if (previous) {
    if (previous.volumeId !== volumeId || previous.sectionId !== (sectionId || null)
        || JSON.stringify(previous.removedFiles) !== JSON.stringify(files)
        || stableSerialize(previous.structure) !== stableSerialize(structure)) throw invalidDeleteLedger();
    for (const file of files) {
      const child = chapters.commands.get(`${commandId}:${file}`);
      if (!chapters.ledger.generations[file] || (child && (!child.deleted || child.name !== file))) throw invalidDeleteLedger();
    }
    return previous;
  }
  // Only a parent receipt authorizes replay. Preflight the entire batch before
  // pruning any child receipts, even when a volume has more than 500 chapters.
  for (const file of files) {
    if (chapters.commands.has(`${commandId}:${file}`)) throw commandConflict();
  }
  const children = [];
  for (const file of files) {
    const child = await deleteChapterFile(novelDir, assertChapterName(file), `${commandId}:${file}`, true);
    if (!child.deleted) throw new Error('删除章节集合已变化，请重新确认');
    children.push(child);
  }
  if (children.length) await appendDeleteReceipts(chapters, children);
  await writeJson(metaFile, { ...meta, structure, updatedAt: new Date().toISOString() });
  const receipt = { commandId, fingerprint, volumeId, sectionId: sectionId || null, structure, deletedFiles: files, removedFiles: files, committedAt: new Date().toISOString() };
  await writeJson(receiptFile, { ...ledger, receipts: [...ledger.receipts, receipt].slice(-500) });
  return receipt;
}

function _applyRangesToText(current, matches, replacement) {
  if (!matches.length) return current;
  const sorted = [...matches].sort((left, right) => left.start - right.start);
  let cursor = 0;
  let nextContent = '';

  for (const match of sorted) {
    if (match.start < cursor) {
      throw new Error('replaceChapterText received overlapping match ranges');
    }
    nextContent += current.slice(cursor, match.start);
    nextContent += replacement;
    cursor = match.end;
  }
  nextContent += current.slice(cursor);
  return nextContent;
}

function _applyResolvedEditRanges(current, resolvedRanges) {
  if (!resolvedRanges.length) return current;
  const sorted = [...resolvedRanges].sort((left, right) => left.start - right.start || left.editIndex - right.editIndex);
  let cursor = 0;
  let nextContent = '';

  for (const range of sorted) {
    if (range.start < cursor) {
      throw new Error('chapter patch contains overlapping ranges');
    }
    nextContent += current.slice(cursor, range.start);
    nextContent += range.replacement;
    cursor = range.end;
  }

  nextContent += current.slice(cursor);
  return nextContent;
}

function _resolveAnchoredTextPatchEdit(current, edit, index, label) {
  const targetText = typeof edit?.targetText === 'string' ? edit.targetText : '';
  const replacement = typeof edit?.replacement === 'string' ? edit.replacement : '';
  if (!targetText) {
    throw new Error(`${label} ${index + 1} is missing targetText`);
  }

  const resolved = resolveAnchoredTextMatches(current, targetText, {
    expectedMatchCount: Number.isInteger(edit?.expectedMatchCount) ? edit.expectedMatchCount : 1,
    beforeContext: typeof edit?.beforeContext === 'string' ? edit.beforeContext : '',
    afterContext: typeof edit?.afterContext === 'string' ? edit.afterContext : '',
  });
  const matchCount = resolved.matches.length;

  if (matchCount === 0) {
    throw new Error(`${label} ${index + 1} targetText not found; re-read the latest text and include beforeContext/afterContext`);
  }
  if (matchCount !== resolved.expectedMatchCount) {
    throw new Error(`${label} ${index + 1} matched ${matchCount} times; expected ${resolved.expectedMatchCount}. Add tighter beforeContext/afterContext, or split it into a more targeted edit.`);
  }

  return {
    editIndex: index,
    targetText,
    replacement,
    beforeContext: typeof edit?.beforeContext === 'string' ? edit.beforeContext : '',
    afterContext: typeof edit?.afterContext === 'string' ? edit.afterContext : '',
    expectedMatchCount: resolved.expectedMatchCount,
    matchCount,
    matchStrategy: resolved.strategy,
    ranges: resolved.matches.map((match, matchIndex) => ({
      start: match.start,
      end: match.end,
      editIndex: index,
      matchIndex,
      replacement,
    })),
  };
}

function _resolveChapterPatchEdit(current, edit, index) {
  return _resolveAnchoredTextPatchEdit(current, edit, index, 'chapter patch edit');
}

function _assertNonOverlappingPatchRanges(resolvedEdits, label = 'text patch edits') {
  const ranges = resolvedEdits
    .flatMap((edit) => edit.ranges.map((range) => ({ ...range, editNumber: edit.editIndex + 1 })))
    .sort((left, right) => left.start - right.start || left.editIndex - right.editIndex);

  for (let index = 1; index < ranges.length; index += 1) {
    const previous = ranges[index - 1];
    const current = ranges[index];
    if (current.start < previous.end) {
      throw new Error(`${label} ${previous.editNumber} and ${current.editNumber} overlap. Merge them into one consolidated replacement, or use a full rewrite instead.`);
    }
  }

  return ranges;
}

async function replaceChapterText(novelDir, name, targetText, replacementText, options = {}) {
  const safeName = assertChapterName(name);
  const search = typeof targetText === 'string' ? targetText : '';
  if (!safeName) throw new Error('chapter name is required');
  if (!search) throw new Error('targetText is required');

  const { content, metadata } = await readChapterWithMeta(novelDir, safeName);
  const current = content || '';
  if (typeof options.baseContent === 'string' && options.baseContent && options.baseContent !== current) {
    throw new Error('chapter snapshot mismatch: the chapter changed after it was read. Read the latest chapter again before applying this replacement.');
  }
  const replacement = typeof replacementText === 'string' ? replacementText : '';
  const resolved = resolveAnchoredTextMatches(current, search, options);
  const matchCount = resolved.matches.length;

  if (matchCount === 0) {
    throw new Error('targetText not found in chapter content, even after normalized/context matching. Read the latest chapter text again and include beforeContext/afterContext, or use replace_text_near_cursor.');
  }
  if (matchCount !== resolved.expectedMatchCount) {
    const contextualHint = options.beforeContext || options.afterContext
      ? ' The provided context still matched multiple locations; switch to replace_text_near_cursor or narrow it further.'
      : ' Use replace_text_near_cursor after placing the cursor next to the intended occurrence, ask the user to select the exact text, or include tighter beforeContext/afterContext from surrounding sentences.';
    throw new Error(`targetText matched ${matchCount} times; expected ${resolved.expectedMatchCount}.${contextualHint}`);
  }

  const nextContent = _applyRangesToText(current, resolved.matches, replacement);
  if (options.verifiedContentHash && chapterContentHash(nextContent) !== options.verifiedContentHash) {
    throw new Error('chapter verification hash mismatch: preview content changed after the verified preview was created');
  }
  if (options.previewOnly !== true) {
    await writeChapterWithMeta(novelDir, safeName, nextContent, metadata || null);
  }
  return {
    name: safeName,
    matchCount,
    replacedCount: matchCount,
    matchStrategy: resolved.strategy,
    content: nextContent,
    metadata: metadata || null,
    baseContent: current,
    previewOnly: options.previewOnly === true,
  };
}

async function applyChapterPatch(novelDir, name, edits, options = {}) {
  const safeName = assertChapterName(name);
  const patchEdits = Array.isArray(edits) ? edits : [];
  if (!safeName) throw new Error('chapter name is required');
  if (!patchEdits.length) throw new Error('edits must be a non-empty array');

  const { content, metadata } = await readChapterWithMeta(novelDir, safeName);
  const current = content || '';
  const baseContent = typeof options.baseContent === 'string' ? options.baseContent : '';
  if (baseContent && baseContent !== current) {
    throw new Error('chapter snapshot mismatch: the chapter changed after it was read. Read the latest chapter again before applying this patch.');
  }

  const resolvedEdits = patchEdits.map((edit, index) => _resolveChapterPatchEdit(current, edit, index));
  const resolvedRanges = _assertNonOverlappingPatchRanges(resolvedEdits, 'chapter patch edits');
  const nextContent = _applyResolvedEditRanges(current, resolvedRanges);

  if (options.verifiedContentHash && chapterContentHash(nextContent) !== options.verifiedContentHash) {
    throw new Error('chapter verification hash mismatch: preview content changed after the verified preview was created');
  }

  if (options.previewOnly !== true) {
    await writeChapterWithMeta(novelDir, safeName, nextContent, metadata || null, { baseContent: current });
  }
  return {
    name: safeName,
    editCount: resolvedEdits.length,
    replacedCount: resolvedRanges.length,
    content: nextContent,
    metadata: metadata || null,
    baseContent: current,
    previewOnly: options.previewOnly === true,
    edits: resolvedEdits.map((edit) => ({
      index: edit.editIndex,
      matchCount: edit.matchCount,
      expectedMatchCount: edit.expectedMatchCount,
      matchStrategy: edit.matchStrategy,
      beforeContext: edit.beforeContext,
      afterContext: edit.afterContext,
    })),
  };
}

/**
 * Compute the next available insertion filename between two chapters.
 * @param {string} novelDir
 * @param {string} afterFileName - insert after this filename
 * @returns {string}
 */
async function computeNextInsertNameForNovel(novelDir, afterFileName) {
  const chapters = await listChapters(novelDir);
  const files = chapters.map((c) => c.name);
  const idx = files.indexOf(afterFileName);
  if (idx < 0) {
    // Append to end
    const seq = files.length + 1;
    return `chapter-${String(seq).padStart(3, '0')}.md`;
  }
  return computeNextInsertName(files, idx);
}

// ---------------- World / lore ----------------

function parsePlacesDocument(text) {
  if (text === null) return { schemaVersion: 1, places: [] };
  const document = JSON.parse(text);
  // Older analysis reviews serialized an absent list as a v1 envelope.
  if (document?.schemaVersion === 1 && Object.keys(document).every(key => key === 'schemaVersion'
    || (key === '_factReviewId' && typeof document[key] === 'string' && /^review-[a-f0-9-]+$/u.test(document[key])))) {
    return { ...document, places: [] };
  }
  if (!_isPlainObject(document) || !Array.isArray(document.places)) {
    throw new Error('world/places.json 必须是包含 places 数组的对象');
  }
  return document;
}

async function readPlacesDocument(np) {
  return parsePlacesDocument(await readOptionalProjectText(np.root, np.worldPlaces));
}

async function readWorld(novelDir, { fields = ['lore', 'places'] } = {}) {
  const np = novelPaths(novelDir);
  if (!Array.isArray(fields) || fields.some(field => !['lore','places'].includes(field))) throw new TypeError('Unknown world field');
  const result = {};
  if (fields.includes('lore')) result.lore = await readOptionalProjectText(np.root, np.worldLore) ?? '';
  if (fields.includes('places')) result.places = (await readPlacesDocument(np)).places;
  return result;
}

async function readWorldMeta(novelDir) {
  const np = novelPaths(novelDir);
  const text = await readOptionalProjectText(np.root, np.worldMeta);
  return text === null ? {} : JSON.parse(text) || {};
}

async function writeWorld(novelDir, { lore, places }, options = {}) {
  if (lore !== undefined && typeof lore !== 'string') throw new TypeError('world:lore 必须是文本');
  if (places !== undefined && !Array.isArray(places)) throw new TypeError('world:places 必须是数组');
  const np = novelPaths(novelDir);
  const checkLore = _hasOwn(options, 'baseLore');
  const checkPlaces = _hasOwn(options, 'basePlaces');
  if (lore !== undefined || checkLore) {
    const current = await readOptionalProjectText(np.root, np.worldLore) ?? '';
    if (checkLore && current !== (typeof options.baseLore === 'string' ? options.baseLore : '')) {
      throw new Error('world lore snapshot mismatch: the world changed after it was read. Read it again before overwriting.');
    }
  }
  const document = places !== undefined || checkPlaces ? await readPlacesDocument(np) : null;
  if (checkPlaces && stableSerialize(document.places) !== stableSerialize(Array.isArray(options.basePlaces) ? options.basePlaces : [])) {
    throw new Error('world places snapshot mismatch: the world changed after it was read. Read it again before overwriting.');
  }
  if (lore !== undefined) await storage.writeFile(np.worldLore, lore, 'utf8');
  if (places !== undefined) await writeJson(np.worldPlaces, { ...document, places });
  // Single-resource callers verify the affected resource in their own transaction.
  if (options.readback !== false) return readWorld(novelDir);
}

function _normalizePlaceKey(value) {
  return _cleanStr(value).toLowerCase();
}

function _coercePlaceDeleteNames(placeDeletes) {
  if (!Array.isArray(placeDeletes)) return [];
  return placeDeletes
    .map((item) => (typeof item === 'string' ? item : item?.name))
    .map((item) => _cleanStr(item))
    .filter(Boolean);
}

function _coercePlaceUpsert(place, index) {
  if (!_isPlainObject(place)) {
    throw new Error(`world place upsert ${index + 1} must be an object`);
  }
  const patch = _cloneStructuredValue(place);
  const matchName = _cleanStr(patch.matchName);
  delete patch.matchName;
  if (!_cleanStr(patch.name) && !matchName) {
    throw new Error(`world place upsert ${index + 1} requires name or matchName`);
  }
  return { matchName, patch };
}

async function applyWorldPatch(novelDir, patch = {}) {
  const current = await readWorld(novelDir);
  const baseLore = _hasOwn(patch, 'baseLore') ? (typeof patch.baseLore === 'string' ? patch.baseLore : '') : undefined;
  const basePlaces = _hasOwn(patch, 'basePlaces') ? (Array.isArray(patch.basePlaces) ? patch.basePlaces : []) : undefined;
  if (baseLore != null && (current?.lore || '') !== baseLore) {
    throw new Error('world lore snapshot mismatch: the world changed after it was read. Read it again before applying this patch.');
  }
  if (basePlaces != null && stableSerialize(current?.places || []) !== stableSerialize(basePlaces)) {
    throw new Error('world places snapshot mismatch: the world changed after it was read. Read it again before applying this patch.');
  }

  const loreEdits = Array.isArray(patch.loreEdits) ? patch.loreEdits : [];
  const hasLoreReplacement = _hasOwn(patch, 'loreReplacement');
  if (hasLoreReplacement && loreEdits.length) {
    throw new Error('applyWorldPatch accepts either loreReplacement or loreEdits, not both');
  }

  let nextLore = current?.lore || '';
  let loreEditResults = [];
  if (hasLoreReplacement) {
    nextLore = typeof patch.loreReplacement === 'string' ? patch.loreReplacement : '';
  } else if (loreEdits.length) {
    const resolvedLoreEdits = loreEdits.map((edit, index) => _resolveAnchoredTextPatchEdit(nextLore, edit, index, 'world lore patch edit'));
    const resolvedLoreRanges = _assertNonOverlappingPatchRanges(resolvedLoreEdits, 'world lore patch edits');
    nextLore = _applyResolvedEditRanges(nextLore, resolvedLoreRanges);
    loreEditResults = resolvedLoreEdits.map((edit) => ({
      index: edit.editIndex,
      matchCount: edit.matchCount,
      expectedMatchCount: edit.expectedMatchCount,
      matchStrategy: edit.matchStrategy,
      beforeContext: edit.beforeContext,
      afterContext: edit.afterContext,
    }));
  }

  let nextPlaces = Array.isArray(current?.places) ? current.places.map((place) => _cloneStructuredValue(place)) : [];
  const deletedPlaceNames = [];
  const deleteNames = _coercePlaceDeleteNames(patch.placeDeletes);
  if (deleteNames.length) {
    const deleteKeys = new Set(deleteNames.map((item) => _normalizePlaceKey(item)));
    nextPlaces = nextPlaces.filter((place) => {
      const keep = !deleteKeys.has(_normalizePlaceKey(place?.name));
      if (!keep && _cleanStr(place?.name)) deletedPlaceNames.push(_cleanStr(place.name));
      return keep;
    });
  }

  const upsertedPlaceNames = [];
  const placeUpserts = Array.isArray(patch.placeUpserts) ? patch.placeUpserts : [];
  for (let index = 0; index < placeUpserts.length; index += 1) {
    const { matchName, patch: placePatch } = _coercePlaceUpsert(placeUpserts[index], index);
    const lookupKey = _normalizePlaceKey(matchName || placePatch.name);
    const existingIndex = nextPlaces.findIndex((place) => _normalizePlaceKey(place?.name) === lookupKey);
    if (existingIndex >= 0) {
      const merged = _deepMergePatch(nextPlaces[existingIndex], placePatch);
      if (!_cleanStr(merged.name)) merged.name = nextPlaces[existingIndex]?.name || matchName;
      if (!_cleanStr(merged.name)) {
        throw new Error(`world place upsert ${index + 1} produced an empty name`);
      }
      nextPlaces[existingIndex] = merged;
      upsertedPlaceNames.push(_cleanStr(merged.name));
      continue;
    }
    const created = _deepMergePatch({}, placePatch);
    if (!_cleanStr(created.name)) {
      throw new Error(`world place upsert ${index + 1} requires name when creating a new place`);
    }
    nextPlaces.push(created);
    upsertedPlaceNames.push(_cleanStr(created.name));
  }

  const seenPlaceKeys = new Set();
  for (const place of nextPlaces) {
    const key = _normalizePlaceKey(place?.name);
    if (!key) throw new Error('world places cannot contain an empty name');
    if (seenPlaceKeys.has(key)) throw new Error(`world places contain duplicate name: ${place.name}`);
    seenPlaceKeys.add(key);
  }

  const written = await writeWorld(novelDir, { lore: nextLore, places: nextPlaces }, {
    baseLore: current?.lore || '',
    basePlaces: current?.places || [],
  });

  return {
    loreChanged: nextLore !== (current?.lore || ''),
    loreEditCount: loreEditResults.length,
    loreEdits: loreEditResults,
    placeCount: nextPlaces.length,
    upsertedPlaceNames,
    deletedPlaceNames,
    world: written,
  };
}

// ---------------- 章节命名规则 ----------------

async function readChapterNaming(novelDir) {
  const meta = await require('./novels').readNovelMetadataFile(novelDir);
  return resolveDirectoryChapterNaming(meta?.chapterNaming);
}

async function computeDisplayNameForNovel(novelDir, seq, title) {
  const { rule, separator } = await readChapterNaming(novelDir);
  return computeChapterDisplayName(rule, seq, separator, title);
}

/**
 * 扩展 listChapters，为每章计算 displayName。
 * @param {string} novelDir
 * @returns {Promise<Array<{name: string, path: string, displayName: string}>>}
 */
async function listChaptersWithDisplay(novelDir) {
  const chapters = await listChapters(novelDir);
  if (chapters.length === 0) return chapters;
  const { rule, separator } = await readChapterNaming(novelDir);

  // Legacy display names use the first H1 anywhere. Keep at most one full
  // chapter in memory at a time, independently of the 4 KiB tree previews.
  for (const [idx, chapter] of chapters.entries()) {
    const content = await readChapterRaw(novelDir, chapter.name);
    const title = content.match(/^#\s+(.+)/m)?.[1].trim() || '';
    chapter.displayName = computeChapterDisplayName(rule, idx + 1, separator, title);
  }
  return chapters;
}

module.exports = {
  // characters
  normalizeCharacter,
  listCharacters, listCharacterSources, readCharacter, writeCharacter, patchCharacter, deleteCharacter,
  rebuildCharacterIndex, readCharacterIndex, listCharacterIndex,
  readStoredCharacterMemory, readCharacterMemory, writeCharacterMemory, patchCharacterMemory, normalizeCharacterMemory,
  characterMemoryExists, deleteCharacterMemory,
  // assets
  normalizeAsset, listAssets, readAsset, upsertAsset, deleteAsset, grantAsset, revokeAsset, applyAssetPatch, auditAssets,
  // timeline
  timelineEventIdKey, timelineSearchFields, normalizeTimelineEvent, listTimeline, readTimelineStrict, readTimelineEvent, appendTimelineEvent, updateTimelineEvent, replaceTimelineEvent, replaceTimeline, dedupeTimeline, queryTimeline, syncTimelineEventsForChapter,
  // summaries
  appendSummary, readSummary, listSummaryFiles, readStoredSummary, writeStoredSummary,
  // style
  readStyleMemory, appendStyleMemory, writeStyleMemory,
  // chapters
  listChapters, listChapterMetas, readChapter, readChapterRaw, readChapterWithMeta, readChapterMeta, resolveChapterTitle,
  writeChapter, writeChapterWithMeta, saveChapterWithRevision, replaceChapterText, applyChapterPatch, computeNextInsertNameForNovel,
  createChapterRevision, listChapterRevisions, readChapterRevision, restoreChapterRevision, deleteChapter, deleteStructure,
  // outlines
  validateOutlineNodes, readOutlineNodes, writeOutlineNodesDocument, writeOutlineNodes, writeOutlineNodesToHierarchy,
  writeHierarchicalOutline,
  resolveOutlineMasterPath, writeOutlineMaster, readOutlineMaster, readOutlineVolume, readOutlineSection, readOutlineChapter, writeOutlineChapter,
  listOutlineHierarchy, readOutline,
  // chapter naming
  computeChapterDisplayName, computeDisplayNameForNovel, readChapterNaming, toChineseNum,
  listChaptersWithDisplay,
  // world
  parsePlacesDocument, readWorld, writeWorld, applyWorldPatch, readWorldMeta,
};

// One storage boundary for manual saves, imports, and callers such as MCP/LAN.
// Internal calls inherit this context, so read/modify/write and identity migration
// are indivisible with respect to the other cooperative project writers.
for (const [name, operation] of Object.entries(module.exports)) {
  if (operation.constructor.name !== 'AsyncFunction') continue;
  module.exports[name] = async function (novelDir, ...args) {
    return storage.transaction(novelDir, () => operation(novelDir, ...args));
  };
}
