'use strict';
// A manual draft carries its original snapshot. The live collection is never a
// deletion baseline. All validation and writes share the domain transaction.
const path = require('node:path');
const fs = require('node:fs/promises');
const data = require('./novelData');
const transactions = require('./projectTransactions');
const { jsonDigest } = require('../jsonDigest');
const { assertContainedFile } = require('./entityIdentity');
const { isDeepStrictEqual: equal } = require('node:util');
const conflict = () => Object.assign(new Error('资料在编辑后已变化；草稿已保留，请核对最新版本后重试'), { code: 'stale_manual_draft' });
function entities(items, dataType) {
  if (!Array.isArray(items)) throw new Error('集合必须是数组');
  const result = new Map();
  for (const item of items) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('集合实体必须有唯一的非空 ID');
    const validId = dataType === 'timeline'
      ? (typeof item.id === 'string' && item.id.trim()) || (typeof item.id === 'number' && Number.isFinite(item.id))
      : typeof item.id === 'string' && item.id.trim();
    if (!validId) throw new Error('集合实体必须有唯一的非空 ID');
    const key = dataType === 'timeline' ? data.timelineEventIdKey(item.id) : item.id;
    if (result.has(key)) throw new Error('集合实体必须有唯一的非空 ID');
    result.set(key, item);
  }
  return result;
}
async function commitManualDraft(root, request) {
  const { dataType, baseline, value, draftId, revision, resourcePath } = request;
  if (!draftId || !Number.isInteger(revision) || !Object.hasOwn(request, 'baseline')) throw new Error('缺少草稿身份或原始版本');
  return transactions.transaction(root, async () => {
    let current;
    const collections = {
      characters: [data.listCharacters, data.writeCharacter, data.deleteCharacter],
      assets: [data.listAssets, data.upsertAsset, data.deleteAsset],
      timeline: [data.readTimelineStrict],
    };
    if (collections[dataType]) {
      const [list, write, remove] = collections[dataType];
      current = await list(root);
      const keyOf = item => dataType === 'timeline' ? data.timelineEventIdKey(item.id) : item.id;
      const before = entities(baseline, dataType), after = entities(value, dataType), live = entities(current, dataType);
      if (dataType === 'timeline') {
        for (const [key, item] of after) {
          const original = live.get(key) ?? before.get(key);
          if (original && original.id !== item.id) after.set(key, { ...item, id: original.id });
        }
      }
      const changed = [...new Set([...before.keys(), ...after.keys()])].filter(id => !equal(before.get(id), after.get(id)));
      const changedKeys = new Set(changed);
      for (const id of changed) if (!equal(before.get(id), live.get(id))) throw conflict();
      if (dataType === 'timeline') {
        let merged = current.filter(item => !changedKeys.has(keyOf(item)) || after.has(keyOf(item))).map(item => changedKeys.has(keyOf(item)) ? after.get(keyOf(item)) : item);
        for (const id of changed) if (!live.has(id) && after.has(id)) merged.push(after.get(id));
        const surviving = baseline.filter(item => after.has(keyOf(item))).map(keyOf);
        const appended = value.filter(item => !before.has(keyOf(item))).map(keyOf);
        const desired = value.map(keyOf);
        if (!equal(desired, [...surviving, ...appended])) {
          // Ordering is a separate explicit operation. Keep unseen neighbors in
          // their existing slots and take unchanged entity values from live data.
          if (!equal(current.filter(item => before.has(keyOf(item)) && after.has(keyOf(item))).map(keyOf), surviving)) throw conflict();
          const values = new Map(merged.map(item => [keyOf(item), item]));
          const ordered = []; let cursor = 0;
          for (const item of current) {
            if (!before.has(keyOf(item))) { ordered.push(item); continue; }
            if (!after.has(keyOf(item))) continue;
            while (cursor < desired.length && !before.has(desired[cursor])) ordered.push(values.get(desired[cursor++]));
            ordered.push(values.get(desired[cursor++]));
          }
          while (cursor < desired.length) ordered.push(values.get(desired[cursor++]));
          merged = ordered;
        }
        // Preserve untouched neighbors byte-for-field, including legacy schema.
        const file = require('./paths').novelPaths(root).timelineEvents;
        const normalized = merged.map(item => changedKeys.has(keyOf(item)) ? data.normalizeTimelineEvent(item) : item);
        await transactions.writeFile(file, normalized.map(item => JSON.stringify(item)).join('\n') + (normalized.length ? '\n' : ''));
      } else {
        for (const id of changed) { if (after.has(id)) await write(root, after.get(id)); else await remove(root, id); }
      }
    } else if (dataType === 'world' || dataType === 'style') {
      current = await (dataType === 'world' ? data.readWorld(root) : data.readStyleMemory(root));
      if (!equal(current, baseline)) throw conflict();
      if (!equal(value, baseline)) await (dataType === 'world' ? data.writeWorld(root, value) : data.writeStyleMemory(root, value));
    } else if (dataType === 'outline') {
      if (typeof resourcePath !== 'string') throw new Error('缺少大纲资源身份');
      const file = path.resolve(resourcePath), relative = path.relative(path.join(root, 'outlines'), file);
      if (!relative || relative.startsWith('..') || path.isAbsolute(relative) || !file.endsWith('.md')) throw new Error('大纲资源范围不合法');
      await assertContainedFile(root, file);
      if (['main.md', 'outline.md'].includes(relative) && file !== path.resolve(await data.resolveOutlineMasterPath(root))) throw conflict();
      current = await fs.readFile(file, 'utf8').catch(e => { if (e.code === 'ENOENT') return ''; throw e; });
      if (!equal(current, baseline)) throw conflict();
      await transactions.writeFile(file, value);
    } else throw new Error('不支持的草稿资源');
    const snapshot = collections[dataType] ? await collections[dataType][0](root) : dataType === 'world' ? await data.readWorld(root) : value;
    return { draftId, revision, dataType, committed: true, snapshot };
  }, { id: `manual-draft:${draftId}:${revision}`, fingerprint: jsonDigest(request) });
}
module.exports = { commitManualDraft };
