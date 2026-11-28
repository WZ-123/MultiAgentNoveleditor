'use strict';

/**
 * Character Enricher — for fanworks, searches the web to auto-complete
 * character info using cultural-sphere-aware multi-source search.
 *
 * ╔═══════════════════════════════════════════════════════════════╗
 * ║  搜索路由策略的单一真相源：knowledge-base/search-routing.md   ║
 * ║  搜索路由参考：项目内 search-routing skill                 ║
 * ║  搜索引擎实现：searchEngine.js                                 ║
 * ║  修改本文件中的搜索逻辑时须同步更新上述文件，反之亦然。          ║
 * ╚═══════════════════════════════════════════════════════════════╝
 *
 * The application supplies cultural direction. Native Codex chooses queries,
 * reads sources, understands facts and reviews evidence. Saving remains explicit.
 */

const { sourcePriority } = require('./searchEngine');
const { detectSphere, searchLanguage } = require('./culturalSphere');
const appConfig = require('../store/appConfig');
const { runLimited: _runWithConcurrency, assertNotAborted } = require('./asyncTasks');

function _getFanworkName(output) {
  const world = typeof output === 'string' ? _parseJson(output) : output;
  if (!world || world.isFanwork !== true) return '';
  const works = Array.isArray(world.referencedWorks) ? world.referencedWorks.filter((work) => typeof work === 'string' && work.trim()) : [];
  if (works.length === 1) return works[0];
  return works.length === 0 && typeof world.possibleFanworkOf === 'string' ? world.possibleFanworkOf : '';
}

function _parseJson(raw) {
  let cleaned = raw.replace(/```(?:json)?\s*/gi, '').replace(/```\s*$/g, '').trim();
  const brace = cleaned.indexOf('{');
  if (brace > 0) cleaned = cleaned.slice(brace);
  try { return JSON.parse(cleaned); } catch { /* fallback */ }
  const e = cleaned.lastIndexOf('}');
  if (e > 0) try { return JSON.parse(cleaned.slice(0, e + 1)); } catch { /* ignore */ }
  return null;
}

/**
 * Enrich characters with web-searched info for fanworks.
 * Uses cultural sphere detection + multi-source search.
 * Characters are processed concurrently with a configurable limit.
 *
 * @param {Array} characters
 * @param {string} worldOutput - raw world analysis output (or null)
 * @param {string} userLang - user's language (e.g. 'zh-CN')
 * @param {Object} options
 * @param {string} [options.fanworkNameOverride] - override auto-detected fanwork name
 * @param {Function} [options.onProgress] - ({ charName, status, message }) => void
 */
async function enrichCharacters(characters, worldOutput, userLang = 'zh-CN', options = {}) {
  const { fanworkNameOverride, onProgress, abortSignal } = options;
  assertNotAborted(abortSignal);
  let fanworkName = fanworkNameOverride || _getFanworkName(worldOutput) || (new Set(characters.map((ch) => ch.sourceWork).filter(Boolean)).size === 1 ? characters.find((ch) => ch.sourceWork)?.sourceWork : '');

  if (!fanworkName) {
    console.error('[enricher] no fanwork detected, skipping');
    onProgress?.({ charName: '_all', status: 'skipped', message: '未检测到同人作品，跳过补全' });
    return characters;
  }

  onProgress?.({ charName: '_all', status: 'start', message: `开始补全 ${characters.length} 个角色`, total: characters.length });

  // 1. Detect cultural sphere
  const { sphere, source, label } = await detectSphere(fanworkName, { abortSignal });
  assertNotAborted(abortSignal);
  console.error(`[enricher] fanwork="${fanworkName}" sphere="${sphere}" (${label}, ${source})`);
  onProgress?.({ charName: '_all', status: 'searching', message: `检测文化圈: ${sphere} (${label})` });

  // 2. Get user search preferences. Model opinions select evidence candidates;
  // user review remains the authority for identity and formal facts.
  let preferredEngine = 'auto';
  let concurrency = 3;
  try {
    const cfg = await appConfig.load();
    preferredEngine = cfg?.searchEngine || 'auto';
    concurrency = cfg?.enrichmentConcurrency ?? 3;
  } catch { /* use default */ }

  // 3. Determine search language for this sphere+user combination
  const srchLang = searchLanguage(userLang, sphere);

  concurrency = Math.max(1, Math.min(6, Number(concurrency) || 3));
  console.error(`[enricher] processing ${characters.length} characters with concurrency=${concurrency}`);

  const route = await require('../modelConfig').activeRoute();
  const routing = { work: fanworkName, sphere, searchLanguage: srchLang, outputLanguage: userLang, preferredSources: sourcePriority(sphere, srchLang), preferredEngine };
  const tasks = characters.map((ch) => async () => {
    assertNotAborted(abortSignal);
    if (ch.isOriginal !== false) {
      onProgress?.({ characterId: ch.id, charName: ch.name || ch.id || '?', status: 'skipped', message: '原创角色，跳过补全' });
      return { ch, merged: null, status: 'skipped' };
    }
    if (!ch.name) return { ch, merged: null, status: 'no-name' };
    const report = (event) => onProgress?.({ ...event, characterId: ch.id });
    try { return await require('./nativeCharacterResearch').researchCharacter(ch, routing, { route, abortSignal, onProgress: report }); }
    catch (error) { assertNotAborted(abortSignal); report({ charName: ch.name, status: 'failed', message: error.message }); return { ch: { ...ch, _enrichmentError: error.message }, merged: null, status: 'failed' }; }
  });
  const results = await _runWithConcurrency(tasks, concurrency, abortSignal);

  // 5. Build enriched array preserving order
  const enriched = [];
  let successCount = 0;
  for (const res of results) {
    if (['success', 'partial'].includes(res.status) && res.merged) {
      enriched.push(res.merged);
      successCount++;

    } else {
      const ch = { ...res.ch };
      ch._enrichmentStatus = res.status;
      enriched.push(ch);
    }
  }

  const summaryMsg = `${characters.length} 个角色 → ${successCount} 形成候选/保留已有结果, ${characters.length - successCount} 失败/跳过`;
  console.error(`[enricher] ${summaryMsg}`);
  onProgress?.({ charName: '_all', status: 'complete', message: summaryMsg, successCount, failCount: characters.length - successCount });
  return enriched;
}

module.exports = { enrichCharacters, _getFanworkName };
