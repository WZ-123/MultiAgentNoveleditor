'use strict';

const path = require('node:path');
const { isUtf8 } = require('node:buffer');
const fs = require('node:fs/promises');
const { contentHashExact, identityError } = require('./resourceIdentity');

function assertEntityId(value) {
  const id = String(value ?? '');
  if (!id || id !== id.trim() || id.includes('..') || /[\\/\u0000-\u001f\u007f]/u.test(id) || id === '.') {
    throw identityError('entity id must not contain path segments or control characters');
  }
  return id;
}

function entityFileName(value) {
  const id = assertEntityId(value);
  // Preserve identity. Hash only the disk representation of nonportable/reserved names.
  if (/[<>:"|?*]/u.test(id) || /[ .]$/u.test(id) || /^(?:index|con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/iu.test(id)
      || id.endsWith('.memory') || id.startsWith('entity-') || Buffer.byteLength(id) > 180) {
    return `entity-${contentHashExact(id)}.json`;
  }
  return `${id}.json`;
}

function isLegacyMemoryName(name) {
  return /\.memory\.json$/iu.test(name);
}

function characterFileName(value) {
  const name = entityFileName(value);
  return isLegacyMemoryName(name) ? 'entity-' + contentHashExact(value) + '.json' : name;
}

// Older writers could create a mixed-case *.MEMORY.json card. On a folding
// volume a lowercase memory lookup can open that same file.
function legacyFileIsCard(name, record) {
  const card = typeof record?.id === 'string' && (record.id + '.json').toLowerCase() === name.toLowerCase();
  const memory = typeof record?.characterId === 'string' && !!record.characterId;
  if (card && !Object.hasOwn(record, 'characterId')) return true;
  if (memory && !card) return false;
  throw identityError('无法区分角色卡和旧角色记忆：' + name, 'ambiguous_entity_identity');
}

async function listCharacterFiles(root) {
  const directory = path.join(root, 'characters');
  if (!await assertContainedFile(root, directory)) return [];
  const files = [];
  for (const name of await fs.readdir(directory)) {
    // The exact lowercase suffix was always reserved. Do not parse unrelated
    // legacy memories when listing cards.
    if (!name.endsWith('.json') || name.endsWith('.memory.json')) continue;
    if (isLegacyMemoryName(name)) {
      const record = JSON.parse(await readProjectText(root, path.join(directory, name)));
      if (!legacyFileIsCard(name, record)) continue;
    }
    files.push(name);
  }
  return files;
}

async function assertContainedFile(root, file) {
  const relative = path.relative(path.resolve(root), path.resolve(file));
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) throw identityError('resource escapes its directory');
  // Refuse symlinks in the root, ancestors below it, and the target itself.
  let current = path.resolve(root);
  let stat;
  for (const part of ['', ...relative.split(path.sep)]) {
    if (part) current = path.join(current, part);
    try { stat = await fs.lstat(current); }
    catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
    if (stat.isSymbolicLink()) throw identityError('symlink resource is not allowed');
  }
  return stat;
}

async function assertProjectFile(root, file) {
  const stat = await assertContainedFile(root, file);
  if (stat && (!stat.isFile() || stat.nlink !== 1)) {
    throw identityError('project resource must be a regular file without hard links');
  }
  return stat;
}

async function readProjectText(root, file) {
  await assertProjectFile(root, file);
  const bytes = await fs.readFile(file);
  if (!isUtf8(bytes)) throw identityError('project resource is not valid UTF-8', 'invalid_utf8');
  return bytes.toString('utf8');
}

async function readOptionalProjectText(root, file) {
  try { return await readProjectText(root, file); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function assignEntityIds(items, prefix = 'entity') {
  const fileName = prefix === 'character' || prefix === 'characters' ? characterFileName : entityFileName;
  const used = new Set();
  return items.map((item, index) => {
    if (!item || typeof item !== 'object' || !String(item.name || '').trim()) throw identityError('entity name is required');
    const base = assertEntityId(item.id || `${prefix}-${contentHashExact(item.name).slice(0, 20)}`);
    let id = base;
    let suffix = 2;
    while (used.has(fileName(id).normalize('NFKC').toLowerCase())) id = `${base}-${suffix++}`;
    used.add(fileName(id).normalize('NFKC').toLowerCase());
    return { ...item, id };
  });
}

module.exports = { assertEntityId, entityFileName, characterFileName, listCharacterFiles, isLegacyMemoryName, legacyFileIsCard, assertContainedFile, assertProjectFile, readProjectText, readOptionalProjectText, assignEntityIds };
