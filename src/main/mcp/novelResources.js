'use strict';

const novelData = require('../store/novelData');
const { readNovelMetadata, validateNovelMetadata } = require('../store/novels');
const storage = require('../store/projectTransactions');
const { writeJson } = require('../store/jsonStore');
const { novelPaths } = require('../store/paths');
const { parseFrontmatter } = require('../store/frontmatter');
const { assertEntityId } = require('../store/entityIdentity');
const { assertChapterName } = require('../store/resourceIdentity');
const { hash, contractError } = require('../codex-runtime/contracts');

const RESOURCE_KINDS = Object.freeze([
  'novel', 'chapter', 'chapter-summary', 'character', 'character-memory',
  'world', 'outline', 'timeline', 'asset', 'style',
]);

function stableJson(value) {
  return JSON.stringify(value == null ? null : value, null, 2);
}

function safeId(value, label = 'resource id') {
  const id = String(value || '');
  if (!id || id.includes('..') || /[\\/\0]/u.test(id)) throw contractError(`${label} is invalid`, 'tool_scope_denied');
  return id;
}

function chapterName(value) {
  try { return assertChapterName(safeId(value, 'chapter name')); }
  catch { throw contractError('chapter resourceRef is invalid', 'tool_scope_denied'); }
}

function parseResourceRef(resourceRef) {
  const ref = String(resourceRef || '');
  if (ref === 'novel:meta') return { kind: 'novel', key: 'meta' };
  if (ref === 'world:lore' || ref === 'world:places') return { kind: 'world', key: ref.slice(6) };
  if (ref === 'outline:nodes' || ref === 'outline:hierarchy' || ref === 'outline:master') return { kind: 'outline', key: ref.slice(8) };
  const outlineChapter = ref.match(/^outline:chapter:(\d+):(\d+):(\d+)$/u);
  if (outlineChapter) return { kind: 'outline', key: 'chapter', volumeIndex: Number(outlineChapter[1]), sectionIndex: Number(outlineChapter[2]), chapterIndex: Number(outlineChapter[3]) };
  if (ref === 'timeline:all') return { kind: 'timeline', key: 'all' };
  if (ref === 'style:memory') return { kind: 'style', key: 'memory' };
  const prefixes = [
    ['chapter-summary:', 'chapter-summary'], ['character-memory:', 'character-memory'],
    ['chapter:', 'chapter'], ['character:', 'character'], ['timeline:event:', 'timeline-event'], ['asset:', 'asset'],
  ];
  for (const [prefix, kind] of prefixes) {
    if (!ref.startsWith(prefix)) continue;
    const key = safeId(ref.slice(prefix.length));
    if (kind === 'asset' && key !== key.trim()) throw contractError('asset id is invalid', 'tool_scope_denied');
    if (kind === 'character' || kind === 'character-memory') {
      try { assertEntityId(key); }
      catch { throw contractError(`${kind} id is invalid`, 'tool_scope_denied'); }
    }
    return { kind, key: kind.startsWith('chapter') ? chapterName(key) : key };
  }
  throw contractError('novel resourceRef is invalid', 'tool_scope_denied');
}

function assertTimelineRepresentation(refs) {
  if(refs.includes('timeline:all')&&refs.some(ref=>ref.startsWith('timeline:event:')))throw contractError('同一次补丁应选择时间线整体或单事件表示，不能重叠修改同一集合', 'overlapping_resources');
}

function normalizeSearchText(value) {
  return String(value || '').normalize('NFKC').toLocaleLowerCase('zh-CN')
    .replace(/[，、]/gu, ',')
    .replace(/[。]/gu, '.')
    .replace(/[：]/gu, ':')
    .replace(/[；]/gu, ';')
    .replace(/[！]/gu, '!')
    .replace(/[？]/gu, '?')
    .replace(/[“”]/gu, '"')
    .replace(/[‘’]/gu, "'")
    .replace(/\s+/gu, ' ')
    .trim();
}

function normalizeSearchQuery(value) {
  let query = normalizeSearchText(value);
  const wrappers = [['"', '"'], ["'", "'"], ['「', '」'], ['『', '』'], ['《', '》'], ['【', '】']];
  for (let pass = 0; pass < 2; pass += 1) {
    const pair = wrappers.find(([open, close]) => query.startsWith(open) && query.endsWith(close) && query.length > open.length + close.length);
    if (!pair) break;
    query = query.slice(pair[0].length, -pair[1].length).trim();
  }
  return query;
}

function chineseCharacterCount(value) {
  return (String(value || '').match(/[\u3400-\u9fff]/gu) || []).length;
}

function proseRepetitionEvidence(values) {
  const sources = (Array.isArray(values) ? values : [values]).map((value, sourceIndex) => ({
    resourceRef: value && typeof value === 'object' ? String(value.resourceRef || `source:${sourceIndex + 1}`) : `source:${sourceIndex + 1}`,
    hash: value && typeof value === 'object' ? String(value.hash || value.sourceHash || '') : '',
    content: String(value && typeof value === 'object' ? value.content || '' : value || ''),
  }));
  const sentences = [];
  for (const source of sources) {
    const lines = source.content.split(/\r?\n/u);
    for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
      if (/^\s*#/u.test(lines[lineIndex])) continue;
      const parts = lines[lineIndex].split(/[。！？!?；;]+/u).map((item) => item.trim()).filter((item) => chineseCharacterCount(item) >= 6);
      for (const sentence of parts) sentences.push({ sentence, resourceRef: source.resourceRef, hash: source.hash || null, line: lineIndex + 1 });
    }
  }
  const frequencies = new Map();
  for (const item of sentences) {
    const entry = frequencies.get(item.sentence) || { count: 0, occurrences: [] };
    entry.count += 1;
    entry.occurrences.push({ resourceRef: item.resourceRef, hash: item.hash, line: item.line });
    frequencies.set(item.sentence, entry);
  }
  const repeatedEntries = [...frequencies.entries()].filter(([, entry]) => entry.count > 1).sort((left, right) => right[1].count - left[1].count);
  const repeatedOccurrences = repeatedEntries.reduce((sum, [, entry]) => sum + entry.count, 0);
  return {
    methodology: '正文按中文句末标点和换行分句；忽略 Markdown 标题及少于 6 个汉字的片段；比对完全相同的句子。',
    sentenceCount: sentences.length,
    uniqueSentenceCount: frequencies.size,
    repeatedOccurrences,
    repeatedOccurrenceRatio: sentences.length ? repeatedOccurrences / sentences.length : 0,
    topRepeated: repeatedEntries.slice(0, 10).map(([sentence, entry]) => ({ sentence, count: entry.count, occurrences: entry.occurrences })),
  };
}

function bodyChineseCharacterCount(value) {
  const text = String(value || '');
  const frontmatter = parseFrontmatter(text);
  const headerLines = text.slice(0, text.length - frontmatter.body.length).trim().split(/\r?\n/u).slice(1, -1);
  const structured = frontmatter.metadata && Object.keys(frontmatter.metadata).length > 0
    && headerLines.every(line => !line.trim() || /^\s*[A-Za-z0-9_-]+\s*[:：]/u.test(line));
  const body = (structured ? frontmatter.body : text).split('\n').filter((line) => {
    const trimmed = line.trim();
    if (!trimmed || /^#{1,6}\s/u.test(trimmed)) return false;
    return true;
  }).join('\n');
  return chineseCharacterCount(body);
}

function page(items, cursor, requestedLimit) {
  const offset = Math.max(0, Number.parseInt(String(cursor || '0'), 10) || 0);
  const limit = Math.min(200, Math.max(1, Number(requestedLimit) || 100));
  const data = items.slice(offset, offset + limit);
  const next = offset + data.length;
  return { data, total: items.length, cursor: next < items.length ? String(next) : null, hasMore: next < items.length };
}

function needsStoredListing(options) {
  const kinds = (options.kinds || []).map(String);
  const stored = ['chapter', 'chapter-summary', 'character', 'character-memory', 'asset', 'timeline', 'outline'];
  return !kinds.length || kinds.some(kind => stored.includes(kind));
}

async function listResourceDescriptors(entry, options = {}) {
  const list = () => buildDescriptors(entry, options);
  return needsStoredListing(options) ? storage.exclusive(entry.dir, list) : list();
}

function* timelineEventEntries(timeline) {
  // readTimelineEvent returns the first matching row, even when legacy numeric
  // and string IDs coincide. Keep every descriptor and its own display title.
  const firstEventById = new Map();
  for (const item of timeline) {
    const key = novelData.timelineEventIdKey(item?.id);
    if (key === null) continue;
    const id = safeId(key, 'timeline id');
    const descriptor = { resourceRef: `timeline:event:${id}`, kind: 'timeline', title: item.title || item.summary || id };
    if (!firstEventById.has(key)) firstEventById.set(key, item);
    yield { descriptor, event: firstEventById.get(key) };
  }
}

// A missing projection can remove an existing mirror. Only infer absence from
// a complete timeline, never from the tolerant listing used by search.
async function readTimelineResources(entry) {
  const timeline = await novelData.readTimelineStrict(entry.dir);
  const resources = new Map();
  function add(ref, value) {
    if (!resources.has(ref)) resources.set(ref, serializeResource(entry, ref, parseResourceRef(ref), value));
  }
  add('timeline:all', timeline);
  for (const { descriptor, event } of timelineEventEntries(timeline)) add(descriptor.resourceRef, event);
  return resources;
}

// The normalized records belong to one enumeration only. Keep them separate
// from descriptors so listing and search results cannot expose private fields.
async function buildDescriptors(entry, options, entities) {
  // A scoped query must not load unrelated stores: a corrupt character cannot
  // prevent the model from listing or searching otherwise valid chapters.
  // Unfiltered calls still load every kind and report any canonical read error.
  const kinds = new Set((options.kinds || []).map(String));
  const needs = (...candidates) => !kinds.size || candidates.some(kind => kinds.has(kind));
  const [chapters, characters, assets, timeline, summaryFiles, outlineHierarchy] = await storage.finishReads([
    needs('chapter','chapter-summary') ? novelData.listChapters(entry.dir) : [],
    needs('character','character-memory') ? novelData.listCharacters(entry.dir) : [],
    needs('asset') ? novelData.listAssets(entry.dir) : [],
    needs('timeline') ? novelData.listTimeline(entry.dir) : [],
    needs('chapter-summary') ? novelData.listSummaryFiles(entry.dir) : [],
    needs('outline') ? novelData.listOutlineHierarchy(entry.dir) : {chapters:[]},
  ]);
  const existingSummaryFiles = new Set(summaryFiles);
  const descriptors = [
    { resourceRef: 'novel:meta', kind: 'novel', title: entry.title || entry.name || entry.id },
    { resourceRef: 'world:lore', kind: 'world', title: '世界观设定' },
    { resourceRef: 'world:places', kind: 'world', title: '地点设定' },
    { resourceRef: 'outline:nodes', kind: 'outline', title: '大纲节点' },
    { resourceRef: 'outline:hierarchy', kind: 'outline', title: '分层大纲' },
    { resourceRef: 'outline:master', kind: 'outline', title: '总纲' },
    { resourceRef: 'timeline:all', kind: 'timeline', title: '完整时间线' },
    { resourceRef: 'style:memory', kind: 'style', title: '文风记忆' },
  ];
  for (const item of chapters) {
    descriptors.push({ resourceRef: `chapter:${item.name}`, kind: 'chapter', title: item.title || item.name });
    if (existingSummaryFiles.has(`${item.name}.md`)) {
      descriptors.push({ resourceRef: `chapter-summary:${item.name}`, kind: 'chapter-summary', title: `${item.title || item.name} 摘要` });
    }
  }
  for (const item of characters) {
    const id = safeId(item.id || item.name, 'character id');
    const descriptor = { resourceRef: `character:${id}`, kind: 'character', title: item.name || id };
    descriptors.push(descriptor);
    entities?.set(descriptor, item);
    descriptors.push({ resourceRef: `character-memory:${id}`, kind: 'character-memory', title: `${item.name || id} 记忆` });
  }
  for (const item of assets) {
    const id = safeId(item.id, 'asset id');
    const descriptor = { resourceRef: `asset:${id}`, kind: 'asset', title: item.name || id };
    descriptors.push(descriptor);
    entities?.set(descriptor, item);
  }
  for (const { descriptor, event } of timelineEventEntries(timeline)) {
    descriptors.push(descriptor);
    entities?.set(descriptor, event);
  }
  for (const item of outlineHierarchy.chapters || []) descriptors.push({ resourceRef: `outline:chapter:${item.volIdx}:${item.secIdx}:${item.chIdx}`, kind: 'outline', title: `第${item.chIdx}章详纲` });
  return descriptors.filter(item => !kinds.size || kinds.has(item.kind)).sort((left, right) => left.resourceRef.localeCompare(right.resourceRef, 'zh-CN'));
}

function validatePlaces(value) {
  if (!Array.isArray(value)) throw new Error('world:places 必须是 JSON 数组');
  return value;
}

function parseCandidateJson(resourceRef, content, novelId) {
  let value;
  try { value = JSON.parse(String(content || '')); }
  catch { throw new Error(`${resourceRef} 必须是有效 JSON`); }
  if (resourceRef === 'novel:meta') return validateNovelMetadata(value, { expectedId: novelId });
  if (resourceRef === 'world:places') return validatePlaces(value);
  if (resourceRef.startsWith('asset:')) {
    if (value?.id !== parseResourceRef(resourceRef).key) throw new Error(`${resourceRef} 的 asset.id 必须与 resourceRef 一致`);
    const isText = item => typeof item === 'string' || Number.isFinite(item);
    for (const key of ['name', 'type', 'status', 'description', 'location', 'ownerId', 'firstAppearanceChapter', 'lastKnownChapter', 'plotImportance', 'visibility', 'constraints']) {
      if (Object.hasOwn(value, key) && !isText(value[key])) throw new Error(`${resourceRef} 的 ${key} 格式无效`);
    }
    if (Object.hasOwn(value, 'exclusive') && typeof value.exclusive !== 'boolean') throw new Error(`${resourceRef} 的 exclusive 必须是布尔值`);
    for (const key of ['aliases', 'relatedCharacterIds', 'grantedTo']) {
      const valid = key === 'grantedTo' ? grant => isText(grant?.charId) && String(grant.charId).trim() : isText;
      if (Object.hasOwn(value, key) && !(Array.isArray(value[key]) && value[key].every(valid))) throw new Error(`${resourceRef} 的 ${key} 格式无效`);
    }
  }
  return value;
}

// Check the supplied identity before normalization can trim or infer it.
// Only candidate preparation may complete an omitted field, never WAL replay.
function parseCharacterJson({ kind, key }, content, { allowMissing = false } = {}) {
  const resourceRef = `${kind}:${key}`;
  const field = kind === 'character' ? 'id' : 'characterId';
  const value = parseCandidateJson(resourceRef, content);
  if (allowMissing && value && !Object.hasOwn(value, field)) return value;
  if (value?.[field] !== key) throw new Error(`${resourceRef} 的 ${field} 必须与 resourceRef 一致`);
  return value;
}

async function writeResource(entry, resourceRef, content) {
  const parsed = parseResourceRef(resourceRef);
  const value = typeof content === 'string' ? content : stableJson(content);
  if (parsed.kind === 'chapter') {
    const snapshot = await novelData.readChapterWithMeta(entry.dir, parsed.key);
    await novelData.writeChapterWithMeta(entry.dir, parsed.key, value, snapshot.metadata || {}, {
      baseContent: snapshot.content, expectedExists: snapshot.exists, expectedGeneration: snapshot.generation,
    });
  } else if (parsed.kind === 'character') await novelData.writeCharacter(entry.dir, parseCharacterJson(parsed, value));
  else if (parsed.kind === 'character-memory') await novelData.writeCharacterMemory(entry.dir, parseCharacterJson(parsed, value), parsed.key);
  else if (parsed.kind === 'asset') {
    const asset = parseCandidateJson(resourceRef, value);
    if (stableJson(novelData.normalizeAsset(asset)) !== value) throw new Error(`${resourceRef} 需要完整的资产快照`);
    await novelData.upsertAsset(entry.dir, asset, { snapshot: true });
  }
  else if (parsed.kind === 'timeline') await novelData.replaceTimeline(entry.dir, JSON.parse(value));
  else if (parsed.kind === 'timeline-event') {
    await novelData.replaceTimelineEvent(entry.dir, parsed.key, JSON.parse(value));
  } else if (parsed.kind === 'style') await novelData.writeStyleMemory(entry.dir, value);
  else if (parsed.kind === 'outline' && parsed.key === 'nodes') await novelData.writeOutlineNodesDocument(entry.dir, parseCandidateJson(resourceRef, value));
  else if (parsed.kind === 'outline' && parsed.key === 'master') await novelData.writeOutlineMaster(entry.dir, value);
  else if (parsed.kind === 'outline' && parsed.key === 'chapter') await novelData.writeOutlineChapter(entry.dir, parsed.volumeIndex, parsed.sectionIndex, parsed.chapterIndex, value);
  else if (parsed.kind === 'world') {
    if (parsed.key === 'lore') {
      const { lore } = await novelData.readWorld(entry.dir, { fields: ['lore'] });
      await novelData.writeWorld(entry.dir, { lore: value }, { baseLore: lore, readback: false });
    } else {
      await novelData.writeWorld(entry.dir, { places: parseCandidateJson('world:places', value) }, { readback: false });
    }
  } else if (parsed.kind === 'novel') {
    // Direct writes and crash recovery may bypass candidate preparation.
    const current = await readNovelMetadata(entry.dir, { expectedId: entry.id });
    await writeJson(novelPaths(entry.dir).novelMeta, parseCandidateJson('novel:meta', value, current.id));
  } else if (parsed.kind === 'chapter-summary') await novelData.writeStoredSummary(entry.dir, parsed.key, value);
  else throw new Error(`该资源暂不支持写入：${resourceRef}`);
}
async function deleteResource(entry, resourceRef) {
  const parsed = parseResourceRef(resourceRef);
  // Both callers check the target and authority before asking the store to delete it.
  if (parsed.kind === 'chapter') await novelData.deleteChapter(entry.dir, parsed.key, { confirmed: true });
  else if (parsed.kind === 'character') await novelData.deleteCharacter(entry.dir, parsed.key);
  else if (parsed.kind === 'character-memory') await novelData.deleteCharacterMemory(entry.dir, parsed.key);
  else if (parsed.kind === 'asset') await novelData.deleteAsset(entry.dir, parsed.key);
  else if (parsed.kind === 'timeline-event') await novelData.replaceTimelineEvent(entry.dir, parsed.key, null);
  else if (parsed.kind === 'outline' && parsed.key === 'chapter') await novelData.writeOutlineChapter(entry.dir, parsed.volumeIndex, parsed.sectionIndex, parsed.chapterIndex, null);
  else if (parsed.kind === 'chapter-summary') await novelData.writeStoredSummary(entry.dir, parsed.key, null);
  else throw Object.assign(new Error(`该资源不允许删除：${resourceRef}`), { code: 'unsupported_resource_deletion' });
}

async function readResource(entry, resourceRef) {
  const parsed = parseResourceRef(resourceRef);
  let value;
  if (parsed.kind === 'novel') {
    value = await readNovelMetadata(entry.dir, { expectedId: entry.id });
  } else if (parsed.kind === 'chapter') {
    value = await novelData.readChapter(entry.dir, parsed.key, { required: true });
  }
  else if (parsed.kind === 'chapter-summary') value = await novelData.readStoredSummary(entry.dir, parsed.key);
  else if (parsed.kind === 'character') value = await novelData.readCharacter(entry.dir, parsed.key, { exact: true });
  else if (parsed.kind === 'character-memory') value = await novelData.readStoredCharacterMemory(entry.dir, parsed.key);
  else if (parsed.kind === 'asset') value = await novelData.readAsset(entry.dir, parsed.key);
  else if (parsed.kind === 'timeline') value = await novelData.readTimelineStrict(entry.dir);
  else if (parsed.kind === 'timeline-event') value = await novelData.readTimelineEvent(entry.dir, parsed.key);
  else if (parsed.kind === 'style') value = await novelData.readStyleMemory(entry.dir);
  else if (parsed.kind === 'outline' && parsed.key === 'nodes') value = await novelData.readOutlineNodes(entry.dir);
  else if (parsed.kind === 'outline' && parsed.key === 'hierarchy') value = await novelData.listOutlineHierarchy(entry.dir);
  else if (parsed.kind === 'outline' && parsed.key === 'master') value = await novelData.readOutlineMaster(entry.dir);
  else if (parsed.kind === 'outline' && parsed.key === 'chapter') value = await novelData.readOutlineChapter(entry.dir, parsed.volumeIndex, parsed.sectionIndex, parsed.chapterIndex, { required: true });
  else if (parsed.kind === 'world') {
    const world = await novelData.readWorld(entry.dir, { fields: [parsed.key] });
    value = world[parsed.key];
  }
  return serializeResource(entry, resourceRef, parsed, value);
}

function serializeResource(entry, resourceRef, parsed, value) {
  if (value == null) throw contractError(`小说资源不存在：${resourceRef}`, 'context_incomplete', { reason: 'resource_not_found', resourceRef });
  const content = typeof value === 'string' ? value : stableJson(value);
  return {
    novelId: String(entry.id),
    resourceRef: String(resourceRef),
    kind: parsed.kind === 'timeline-event' ? 'timeline' : parsed.kind,
    sourceHash: hash(content),
    bytes: Buffer.byteLength(content, 'utf8'),
    content,
  };
}

async function readListedResource(entry, descriptor, entities) {
  const { resourceRef } = descriptor;
  if (!entities.has(descriptor)) return readResource(entry, resourceRef);
  return serializeResource(entry, resourceRef, parseResourceRef(resourceRef), entities.get(descriptor));
}

function readWorkspaceResources(entry) {
  // Finish the local snapshot before the caller starts writing mirror files.
  return storage.exclusive(entry.dir, async () => {
    const entities = new Map();
    const descriptors = await buildDescriptors(entry, {}, entities);
    const resources = [];
    for (const descriptor of descriptors) {
      try { resources.push(await readListedResource(entry, descriptor, entities)); }
      catch (error) {
        if (!['context_incomplete', 'ENOENT', 'timeline_corrupt'].includes(error?.code)) throw error;
      }
    }
    return resources;
  });
}

function scopedDescriptors(listed, options) {
  const allowed = new Set((options.allowedResourceRefs || []).map(String));
  return allowed.size ? listed.filter(item => allowed.has(item.resourceRef)) : listed;
}

async function listResources(entry, options = {}) {
  const listed = await listResourceDescriptors(entry, options);
  return page(scopedDescriptors(listed, options), options.cursor, options.limit);
}

async function searchResources(entry, options = {}) {
  const query = normalizeSearchQuery(options.query);
  if (!query) throw contractError('search query is required', 'tool_scope_denied');
  const entities = new Map();
  const list = async () => scopedDescriptors(await buildDescriptors(entry, options, entities), options);
  // Static metadata can resolve an empty scope without touching the project.
  const known = needsStoredListing(options) ? null : await list();
  const { matches, skippedMissing } = known?.length === 0
    ? { matches: [], skippedMissing: 0 }
    : await storage.exclusive(entry.dir, async () => searchListedResources(entry, known || await list(), entities, query));
  return { ...page(matches, options.cursor, options.limit), query, truncated: false, skippedMissing, sourceHash: hash(matches) };
}

async function searchListedResources(entry, descriptors, entities, query) {
  const indexedMatches = [];
  let skippedMissing = 0;
  let nextIndex = 0;
  const worker = async () => {
    while (nextIndex < descriptors.length) {
      const descriptorIndex = nextIndex;
      nextIndex += 1;
      const descriptor = descriptors[descriptorIndex];
      let resource;
      try { resource = await readListedResource(entry, descriptor, entities); }
      catch (error) {
        if (error?.code === 'context_incomplete' || error?.code === 'ENOENT') {
          skippedMissing += 1;
          continue;
        }
        nextIndex = descriptors.length;
        throw error;
      }
      const normalized = normalizeSearchText(`${descriptor.title}\n${resource.content}`);
      const index = normalized.indexOf(query);
      if (index < 0) continue;
      const start = Math.max(0, index - 80);
      const snippet = resource.content.slice(start, start + Math.max(240, query.length + 160));
      indexedMatches.push({ descriptorIndex, value: {
        resourceRef: descriptor.resourceRef,
        kind: descriptor.kind,
        title: descriptor.title,
        sourceHash: resource.sourceHash,
        snippet,
        evidenceAuthority: false,
      } });
    }
  };
  await storage.finishReads(Array.from({ length: Math.min(16, descriptors.length) }, () => worker()));
  const matches = indexedMatches.sort((left, right) => left.descriptorIndex - right.descriptorIndex).map((item) => item.value);
  return { matches, skippedMissing };
}

async function listChapterResourceRefs(entry) {
  const chapters = await listResourceDescriptors(entry, { kinds: ['chapter'] });
  return chapters.map(item => item.resourceRef);
}

module.exports = {
  assertTimelineRepresentation,
  bodyChineseCharacterCount,
  chineseCharacterCount,
  RESOURCE_KINDS,
  chapterName,
  listChapterResourceRefs,
  listResourceDescriptors,
  listResources,
  normalizeSearchQuery,
  normalizeSearchText,
  page,
  parseCandidateJson,
  parseCharacterJson,
  parseResourceRef,
  proseRepetitionEvidence,
  readResource,
  readTimelineResources,
  readWorkspaceResources,
  writeResource,
  deleteResource,
  safeId,
  searchResources,
  stableJson,
};
