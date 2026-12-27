'use strict';

/**
 * Cross-project search engine for MultiAgentNovelAssistant.
 * Searches chapter content, chapter names, character cards, assets, world lore, and timeline events.
 * Uses the existing textMatch.mjs for normalized (NFKC/fullwidth) text matching.
 */

const { buildNormalizedTextIndex, findNormalizedRanges } = require('../../domain/textMatch.mjs');
const novelData = require('../store/novelData');
const storage = require('../store/projectTransactions');

const DEFAULT_MAX_PER_CATEGORY = 10;
const MAX_MATCHES_PER_CHAPTER = 20;
const MAX_TOTAL_RESULTS = 200;
const SNIPPET_CONTEXT_CHARS = 80;
const CONCURRENCY_LIMIT = 4;

/**
 * Return a bounded field snippet centred on its first normalized match.
 * Long card fields used to always expose their first 200 characters, which
 * made a valid match near the end invisible in the result list.
 */
function snippetAroundFieldMatch(value, query, maxLength = 200) {
  const source = String(value || '');
  if (source.length <= maxLength) return source;

  const match = findNormalizedRanges(buildNormalizedTextIndex(source), query)[0];
  if (!match) return source.slice(0, maxLength) + '...';

  const start = Math.max(0, match.start - SNIPPET_CONTEXT_CHARS);
  const end = Math.min(
    source.length,
    Math.max(start + maxLength, match.end + SNIPPET_CONTEXT_CHARS),
  );
  return (start > 0 ? '...' : '') + source.slice(start, end) + (end < source.length ? '...' : '');
}

/**
 * Search the entire novel project.
 * @param {string} novelDir
 * @param {string} query - search string (will be NFKC-normalized)
 * @param {object} [options]
 * @param {string[]} [options.categories] - ['chapters','characters','world','timeline'] or subset
 * @param {number} [options.maxResultsPerCategory] - cap per category
 * @returns {Promise<{status: string, results: SearchResult[], failures: object[]}>}
 */
async function searchNovel(novelDir, query, options = {}) {
  if (!query || !query.trim()) return { status: 'complete', results: [], failures: [] };

  const categories = Array.isArray(options.categories)
    ? options.categories
    : ['chapters', 'characters', 'assets', 'world', 'timeline'];
  const maxPer = options.maxResultsPerCategory || DEFAULT_MAX_PER_CATEGORY;

  const failures = [];
  const tasks = [];
  const addTask = (label, fn) => { tasks.push({ label, fn }); };

  if (categories.includes('chapters')) {
    // Chapter content and chapter names are both in 'chapters' category
    addTask('chapterContent', () => findChapterContent(novelDir, query, maxPer, failures));
    addTask('chapterNames', () => findChapterNames(novelDir, query, maxPer));
  }
  if (categories.includes('characters')) {
    addTask('characters', () => searchCharacters(novelDir, query, maxPer));
  }
  if (categories.includes('assets')) {
    addTask('assets', () => searchAssets(novelDir, query, maxPer));
  }
  if (categories.includes('world')) {
    addTask('world', () => searchWorld(novelDir, query, maxPer));
  }
  if (categories.includes('timeline')) {
    addTask('timeline', () => searchTimeline(novelDir, query, maxPer, failures));
  }

  if (!tasks.length) return { status: 'complete', results: [], failures: [] };

  // All local scopes share recovery and a consistent project view. Failure
  // to acquire the project is reported for each requested scope as before.
  const settled = await storage.exclusive(novelDir, () => Promise.allSettled(tasks.map(t => t.fn())))
    .catch(reason => tasks.map(() => ({ status: 'rejected', reason })));
  settled.forEach((result, i) => {
    if (result.status === 'rejected') failures.push({ scope: tasks[i].label, code: result.reason?.code || 'read_failed', message: result.reason?.message || String(result.reason) });
  });
  const all = settled.filter(r => r.status === 'fulfilled').flatMap(r => r.value).sort((a, b) => b.relevance - a.relevance);
  const status = failures.length ? (settled.every(r => r.status === 'rejected') ? 'failed' : 'partial') : 'complete';
  return { status, results: all.slice(0, MAX_TOTAL_RESULTS), failures };
}

/**
 * @typedef {object} SearchResult
 * @property {string} type - result category: 'chapter_content'|'chapter_name'|'character'|'world_lore'|'world_place'|'timeline_event'
 * @property {number} relevance - sort key (higher = more relevant)
 * @property {string} title - display title
 * @property {string} snippet - context snippet with matched text
 * @property {string} [matchField] - the field that matched (e.g., 'name', 'aliases', 'content')
 * @property {object} target - navigation target
 * @property {string} target.type - 'chapter'|'character'|'world'|'timeline'
 * @property {string} [target.chapterFileName] - for chapter results
 * @property {string} [target.characterId] - for character results
 */

/**
 * Search chapter full-text content.
 * Uses normalized text matching (NFKC, fullwidth/halfwidth) from textMatch.mjs.
 * @param {string} novelDir
 * @param {string} query - NFKC-normalized search string
 * @param {number} maxResults
 * @returns {Promise<SearchResult[]>}
 */
async function searchChapterContent(novelDir, query, maxResults, failures = []) {
  return storage.exclusive(novelDir, () => findChapterContent(novelDir, query, maxResults, failures));
}

async function findChapterContent(novelDir, query, maxResults, failures) {
  const chapters = await novelData.listChapters(novelDir);
  if (!chapters.length) return [];

  const normalizedQuery = query.normalize('NFKC');
  const results = new Array(chapters.length);
  const chapterFailures = [];
  let next = 0;
  async function worker() {
    while (next < chapters.length) {
      const index = next++;
      const chapter = chapters[index];
      try {
        results[index] = await searchSingleChapter(novelDir, chapter, normalizedQuery);
      } catch (err) {
        chapterFailures[index] = { scope: 'chapterContent', resource: chapter.name, code: err?.code || 'read_failed', message: err?.message || String(err) };
      }
    }
  }
  await storage.finishReads(Array.from({ length: Math.min(CONCURRENCY_LIMIT, chapters.length) }, worker));
  const unreadable = chapterFailures.filter(Boolean);
  failures.push(...unreadable);
  if (unreadable.length === chapters.length) {
    throw Object.assign(new Error('所有章节正文均读取失败'), { code: 'search_scope_failed' });
  }

  // Flatten in directory order before the stable relevance sort and cutoff.
  return results.flat().sort((a, b) => b.relevance - a.relevance).slice(0, maxResults);
}

async function searchSingleChapter(novelDir, chapter, query) {
  const content = await novelData.readChapter(novelDir, chapter.name);
  if (!content) return [];

  const index = buildNormalizedTextIndex(content);
  const matches = findNormalizedRanges(index, query);
  if (matches.length === 0) return [];

  // Cap matches per chapter
  const capped = matches.slice(0, MAX_MATCHES_PER_CHAPTER);
  const results = [];

  for (const match of capped) {
    const snippetStart = Math.max(0, match.start - SNIPPET_CONTEXT_CHARS);
    const snippetEnd = Math.min(content.length, match.end + SNIPPET_CONTEXT_CHARS);
    const snippet = content.slice(snippetStart, snippetEnd);

    results.push({
      type: 'chapter_content',
      relevance: 10 + Math.round((match.start < 200 ? 5 : 0) + (query.length >= 4 ? 2 : 0)),
      title: chapter.name,
      snippet,
      matchField: 'content',
      target: {
        type: 'chapter',
        chapterFileName: chapter.name,
        startOffset: match.start,
        endOffset: match.end,
      },
    });
  }

  return results;
}

/**
 * Search chapter display names.
 * @param {string} novelDir
 * @param {string} query
 * @param {number} maxResults
 * @returns {Promise<SearchResult[]>}
 */
async function searchChapterNames(novelDir, query, maxResults) {
  return storage.exclusive(novelDir, () => findChapterNames(novelDir, query, maxResults));
}

async function findChapterNames(novelDir, query, maxResults) {
  const metas = await novelData.listChapterMetas(novelDir);
  if (metas.length === 0) return [];
  const naming = await novelData.readChapterNaming(novelDir).catch(() => null);

  const normalizedQuery = query.normalize('NFKC').toLowerCase();
  const results = [];

  for (let i = 0; i < metas.length; i++) {
    const meta = metas[i];
    // Compute display name like "第1章：开端" for search
    const displayValue = typeof naming?.rule === 'string'
      ? novelData.computeChapterDisplayName(naming.rule, i + 1, naming.separator, meta.title)
      : meta.fileName;

    const fields = [
      { value: meta.title || '', weight: 10, field: 'title' },
      { value: meta.headingTitle || '', weight: 8, field: 'headingTitle' },
      { value: displayValue, weight: 9, field: 'displayName' },
      { value: meta.fileName || '', weight: 3, field: 'fileName' },
    ];

    for (const { value, weight, field } of fields) {
      if (!value) continue;
      const normalizedValue = value.normalize('NFKC').toLowerCase();
      if (normalizedValue.includes(normalizedQuery)) {
        results.push({
          type: 'chapter_name',
          relevance: weight + (normalizedValue.startsWith(normalizedQuery) ? 5 : 0),
          title: displayValue || meta.title || meta.fileName,
          snippet: value,
          matchField: field,
          target: {
            type: 'chapter',
            chapterFileName: meta.fileName,
          },
        });
        break; // One result per chapter (highest-weight match)
      }
    }
  }

  results.sort((a, b) => b.relevance - a.relevance);
  return results.slice(0, maxResults);
}

/**
 * Search character cards.
 * @param {string} novelDir
 * @param {string} query
 * @param {number} maxResults
 * @returns {Promise<SearchResult[]>}
 */
async function searchCharacters(novelDir, query, maxResults) {
  const characters = await novelData.listCharacters(novelDir);
  if (characters.length === 0) return [];

  const normalizedQuery = query.normalize('NFKC').toLowerCase();
  const results = [];

  for (const char of characters) {
    const fields = [
      { value: char.name || '', weight: 20, label: 'name' },
      ...(Array.isArray(char.aliases) ? char.aliases.map((a) => ({ value: a || '', weight: 15, label: 'aliases' })) : []),
      { value: char.originalName || '', weight: 12, label: 'originalName' },
      { value: char.role || '', weight: 5, label: 'role' },
      { value: char.faction || '', weight: 5, label: 'faction' },
      { value: char.personality || '', weight: 3, label: 'personality' },
      { value: char.appearance || '', weight: 3, label: 'appearance' },
      { value: char.background || '', weight: 3, label: 'background' },
      { value: char.moeTraits || '', weight: 2, label: 'moeTraits' },
      { value: char.quotes || '', weight: 2, label: 'quotes' },
    ];

    let bestWeight = 0;
    let bestField = '';
    let bestSnippet = '';

    for (const { value, weight, label } of fields) {
      if (!value) continue;
      const normalizedValue = value.normalize('NFKC').toLowerCase();
      if (normalizedValue.includes(normalizedQuery)) {
        // Calculate weight bonus for prefix match
        const bonus = normalizedValue.startsWith(normalizedQuery) ? 5 : 0;
        const effectiveWeight = weight + bonus;
        if (effectiveWeight > bestWeight) {
          bestWeight = effectiveWeight;
          bestField = label;
          bestSnippet = snippetAroundFieldMatch(value, query);
        }
      }
    }

    if (bestWeight > 0) {
      results.push({
        type: 'character',
        relevance: bestWeight,
        title: char.name || char.id,
        snippet: bestSnippet,
        matchField: bestField,
        target: {
          type: 'character',
          characterId: char.id,
        },
      });
    }
  }

  results.sort((a, b) => b.relevance - a.relevance);
  return results.slice(0, maxResults);
}

/**
 * Search asset cards.
 * @param {string} novelDir
 * @param {string} query
 * @param {number} maxResults
 * @returns {Promise<SearchResult[]>}
 */
async function searchAssets(novelDir, query, maxResults) {
  const assets = await novelData.listAssets(novelDir);
  if (!Array.isArray(assets) || assets.length === 0) return [];

  const normalizedQuery = query.normalize('NFKC').toLowerCase();
  const results = [];

  for (const asset of assets) {
    const grantsText = Array.isArray(asset.grantedTo)
      ? asset.grantedTo.map((entry) => [entry?.charId, entry?.chapterRef, entry?.note].filter(Boolean).join(' ')).join('\n')
      : '';
    const fields = [
      { value: asset.name || '', weight: 20, label: 'name' },
      { value: asset.id || '', weight: 12, label: 'id' },
      ...(Array.isArray(asset.aliases) ? asset.aliases.map((alias) => ({ value: alias || '', weight: 15, label: 'aliases' })) : []),
      { value: asset.description || '', weight: 7, label: 'description' },
      { value: asset.type || '', weight: 6, label: 'type' },
      { value: asset.status || '', weight: 6, label: 'status' },
      { value: asset.location || '', weight: 5, label: 'location' },
      { value: asset.ownerId || '', weight: 4, label: 'ownerId' },
      { value: grantsText, weight: 3, label: 'grantedTo' },
    ];

    let bestWeight = 0;
    let bestField = '';
    let bestSnippet = '';

    for (const { value, weight, label } of fields) {
      if (!value) continue;
      const normalizedValue = String(value).normalize('NFKC').toLowerCase();
      if (normalizedValue.includes(normalizedQuery)) {
        const effectiveWeight = weight + (normalizedValue.startsWith(normalizedQuery) ? 5 : 0);
        if (effectiveWeight > bestWeight) {
          bestWeight = effectiveWeight;
          bestField = label;
          bestSnippet = String(value).length > 220 ? `${String(value).slice(0, 220)}...` : String(value);
        }
      }
    }

    if (bestWeight > 0) {
      results.push({
        type: 'asset',
        relevance: bestWeight,
        title: asset.name || asset.id,
        snippet: bestSnippet,
        matchField: bestField,
        target: {
          type: 'asset',
          assetId: asset.id,
        },
      });
    }
  }

  results.sort((a, b) => b.relevance - a.relevance);
  return results.slice(0, maxResults);
}

/**
 * Search world lore and places.
 * @param {string} novelDir
 * @param {string} query
 * @param {number} maxResults
 * @returns {Promise<SearchResult[]>}
 */
async function searchWorld(novelDir, query, maxResults) {
  const world = await novelData.readWorld(novelDir);
  const results = [];
  const normalizedQuery = query.normalize('NFKC');

  // Search lore as full text
  if (world.lore) {
    const index = buildNormalizedTextIndex(world.lore);
    const matches = findNormalizedRanges(index, normalizedQuery);
    if (matches.length > 0) {
      const firstMatch = matches[0];
      const snippetStart = Math.max(0, firstMatch.start - SNIPPET_CONTEXT_CHARS);
      const snippetEnd = Math.min(world.lore.length, firstMatch.end + SNIPPET_CONTEXT_CHARS);
      results.push({
        type: 'world_lore',
        relevance: 10 + matches.length,
        title: '世界观设定',
        snippet: world.lore.slice(snippetStart, snippetEnd),
        matchField: 'lore',
        target: { type: 'world' },
      });
    }
  }

  // Search places
  if (Array.isArray(world.places)) {
    const nq = normalizedQuery.toLowerCase();
    for (const place of world.places) {
      if (!place) continue;
      const name = String(place.name || '').normalize('NFKC').toLowerCase();
      const desc = String(place.description || '').normalize('NFKC').toLowerCase();
      const tags = Array.isArray(place.tags) ? place.tags.map((t) => String(t || '').normalize('NFKC').toLowerCase()) : [];

      const nameMatch = name.includes(nq);
      const descMatch = desc.includes(nq);
      const tagsMatch = tags.some((t) => t.includes(nq));

      if (nameMatch || descMatch || tagsMatch) {
        const weight = nameMatch ? 7 : tagsMatch ? 5 : 3;
        results.push({
          type: 'world_place',
          relevance: weight,
          title: place.name || '（未命名地点）',
          snippet: place.description || '',
          matchField: nameMatch ? 'name' : tagsMatch ? 'tags' : 'description',
          target: { type: 'world' },
        });
      }
    }
  }

  results.sort((a, b) => b.relevance - a.relevance);
  return results.slice(0, maxResults);
}

/**
 * Search timeline events.
 * @param {string} novelDir
 * @param {string} query
 * @param {number} maxResults
 * @returns {Promise<SearchResult[]>}
 */
async function searchTimeline(novelDir, query, maxResults, failures = []) {
  const timelineFailures = [];
  const events = await novelData.listTimeline(novelDir, { validateRecords: true, onError: failure => timelineFailures.push({ ...failure, scope: 'timeline', resource: 'timeline/events.jsonl' }) });
  failures.push(...timelineFailures);
  if (!events.length && timelineFailures.length) throw Object.assign(new Error('时间线没有可读取的记录'), { code: 'invalid_jsonl' });
  if (!Array.isArray(events) || events.length === 0) return [];

  const normalizedQuery = query.normalize('NFKC').toLowerCase();
  const results = [];

  for (const rawEvent of events) {
    if (!rawEvent) continue;
    const { description, participants } = novelData.timelineSearchFields(rawEvent);
    const fields = [
      { value: rawEvent.title || description || '', weight: 5, label: 'title' },
      { value: description || '', weight: 3, label: 'description' },
      ...(Array.isArray(participants) ? participants.map((p) => ({ value: p || '', weight: 2, label: 'participants' })) : []),
    ];

    let bestWeight = 0;
    let bestField = '';
    let bestSnippet = '';

    for (const { value, weight, label } of fields) {
      if (!value) continue;
      const nv = String(value).normalize('NFKC').toLowerCase();
      if (nv.includes(normalizedQuery)) {
        const effectiveWeight = weight;
        if (effectiveWeight > bestWeight) {
          bestWeight = effectiveWeight;
          bestField = label;
          bestSnippet = String(value).slice(0, 200);
        }
      }
    }

    if (bestWeight > 0) {
      results.push({
        type: 'timeline_event',
        relevance: bestWeight,
        title: rawEvent.title || description?.slice(0, 80) || '（未命名事件）',
        snippet: bestSnippet,
        matchField: bestField,
        target: { type: 'timeline' },
      });
    }
  }

  results.sort((a, b) => b.relevance - a.relevance);
  return results.slice(0, maxResults);
}

module.exports = {
  searchNovel,
  searchChapterContent,
  searchChapterNames,
  searchCharacters,
  searchAssets,
  searchWorld,
  searchTimeline,
};
