'use strict';

const { safeIpcWithCode: safeIpc } = require('./safeIpc');
const { ipcMain } = require('electron');
const path = require('node:path');
const novelsStore = require('../store/novels');
const novelData = require('../store/novelData');
const storage = require('../store/projectTransactions');
const { resolveChapterNaming, computeChapterDisplayName } = require('../../domain/chapterNaming.mjs');
const appConfig = require('../store/appConfig');
const offlineLog = require('../store/offlineLog');
const networkStatus = require('../store/networkStatus');
const characterUpdates = require('../import/characterUpdates');
const characterEnricher = require('../import/characterEnricher');
const { assertFanworkCharacters } = require('../import/characterEnrichmentEligibility');
const { extractCharacters } = require('../import/analyzer');
const eventBus = require('../events/appEventBus');
const clientEvents = require('../events/clientEvents');
const { resourceRef } = require('../events/importCompletion');

const enrichmentRuns = new Map();

function notifyChapterChanged(name, action, title, novelId) {
  if (!name && action !== 'structure-deleted') return;
  const payload = { name, action, title: title || null, ...(novelId ? { novelId } : {}) };
  clientEvents.emit('mana:chapter:changed', payload);
}

// Resolve the registry entry before taking the project lock. Membership and
// naming must come from the same metadata revision as the sorted chapter list.
function readChapterTree(id) {
  return novelsStore.withRegisteredNovel(id, ({ dir }) => storage.exclusive(dir, async () => {
    const meta = await novelsStore.readNovelMetadata(dir, { expectedId: id });
    const { rule, separator } = resolveChapterNaming(meta.chapterNaming);
    const entries = await novelData.listChapterMetas(dir);
    const chapters = entries.map((chapter, index) => ({
      ...chapter,
      seq: index + 1,
      displayName: computeChapterDisplayName(rule, index + 1, separator, chapter.title || ''),
    }));
    return { chapters, structure: Array.isArray(meta.structure?.volumes) ? meta.structure : null };
  }));
}

async function buildChapterSaveSnapshot(id, novelRoot, fileName, metadata) {
  const chapters = await novelData.listChapters(novelRoot);
  const sorted = chapters.map((chapter) => chapter.name).sort((a, b) => a.localeCompare(b));
  const seq = Math.max(1, sorted.indexOf(fileName) + 1);
  const rule = await novelsStore.getChapterNamingRule(id);
  const title = metadata?.title || '';
  return {
    title,
    volume: metadata?.volume ?? null,
    section: metadata?.section ?? null,
    seq,
    displayName: computeChapterDisplayName(rule.rule, seq, rule.separator, title),
  };
}

function notifyActiveNovelChanged(entry, action) {
  const payload = {
    action: action || 'updated',
    entry: entry || null,
  };
  clientEvents.emit('mana:novel:activeChanged', payload);
}

function publishAtCapturedRoot(id, root, operation, movedError) {
  return novelsStore.withRegisteredNovel(id, target => {
    if (target.dir !== root) throw new Error(movedError);
    return operation();
  });
}

async function maybeLogOffline({ type, action, targetId, targetName, payload, novelId }) {
  if (!networkStatus.isOffline()) return;
  try {
    await offlineLog.appendEntry({
      type,
      action,
      targetId: targetId || '',
      targetName: targetName || '',
      payload: payload || {},
      networkStatus: networkStatus.get(),
      persistence: 'local_committed',
      novelId: novelId || null,
    });
  } catch (err) {
    console.error('[novelIpc] offlineLog append failed', err);
  }
}

function notifyReviewedData(id, receipt) {
  if (!Array.isArray(receipt?.resources)) return;
  const resources = receipt.resources
    .filter(item => typeof item?.path === 'string' && item.changed !== false && item.beforeHash !== item.afterHash)
    .map(item => ({ resourceRef: resourceRef(item.path), mode: item.afterHash === 'missing' ? 'delete' : 'update' }));
  clientEvents.emitCommittedResources(id, resources);
}

function registerNovelIpc() {
  ipcMain.handle('mana:novel:listReview', safeIpc(async (_e, { id, reviewId, decisions, approved }) => {
    const root = (await novelsStore.pathsFor(id)).root;
    return require('../import/reviewStore').list(root);
  }));
  ipcMain.handle('mana:novel:getReview', safeIpc(async (_e, { id, reviewId, decisions, approved }) => {
    const root = (await novelsStore.pathsFor(id)).root;
    return require('../import/reviewStore').get(root, reviewId);
  }));
  ipcMain.handle('mana:novel:decideReview', safeIpc(async (_e, { id, reviewId, decisions, approved }) => {
    return novelsStore.withRegisteredNovel(id, (target) =>
      require('../import/reviewStore').decide(target.dir, reviewId, decisions)
    );
  }));
  ipcMain.handle('mana:novel:finishReview', safeIpc(async (_e, { id, reviewId, decisions, approved }) => {
    const review = await novelsStore.withRegisteredNovel(id, (target) =>
      require('../import/reviewStore').finish(target.dir, reviewId, approved)
    );
    if (review.state === 'committed') notifyReviewedData(id, review.receipt);
    return review;
  }));
  // ---- Network status reporting from renderer ----
  ipcMain.handle('mana:networkStatus:set', safeIpc(async (_e, { status }) => {
    networkStatus.set(status);
    return { ok: true };
  }));
  // ---- Project lifecycle ----
  ipcMain.handle('mana:novel:list', safeIpc(async () => novelsStore.listNovels()));

  ipcMain.handle('mana:novel:create', safeIpc(async (_e, { title, dir }) =>
    novelsStore.createNovel({ title, dir })
  ));

  ipcMain.handle('mana:novel:open', safeIpc(async (_e, { id }) => {
    const r = await novelsStore.openNovel(id);
    await appConfig.save({ lastNovelId: id, lastNovelDir: r.entry.dir });
    notifyActiveNovelChanged(r.entry || null, 'opened');
    return { entry: r.entry, meta: r.meta };
  }));

  ipcMain.handle('mana:novel:close', safeIpc(async () => {
    await appConfig.save({ lastNovelId: null, lastNovelDir: null });
    notifyActiveNovelChanged(null, 'closed');
    return true;
  }));

  ipcMain.handle('mana:novel:active', safeIpc(async () => {
    const id = (await appConfig.load())?.lastNovelId;
    if (!id) return null;
    return novelsStore.getNovelById(id);
  }));

  ipcMain.handle('mana:novel:saveMeta', safeIpc(async (_e, { id, patch }) =>
    novelsStore.saveNovelMeta(id, patch || {})
  ));

  ipcMain.handle('mana:novel:importExisting', safeIpc(async (_e, { dir, createIfMissing = false }) => {
    try {
      return await novelsStore.importExistingNovel(dir);
    } catch (err) {
      if (err?.code !== 'novel_metadata_missing' || createIfMissing !== true) throw err;
      return novelsStore.createNovel({ title: path.basename(dir) || 'Untitled', dir });
    }
  }));

  ipcMain.handle('mana:novel:remove', safeIpc(async (_e, { id }) =>
    novelsStore.removeFromRegistry(id)
  ));

  // ---- Read APIs ----
  ipcMain.handle('mana:novel:listChapters', safeIpc(async (_e, { id }) => {
    const np = await novelsStore.pathsFor(id);
    return novelData.listChapters(np.root);
  }));

  ipcMain.handle('mana:novel:readChapterTree', safeIpc((_e, { id }) => readChapterTree(id)));
  ipcMain.handle('mana:novel:listChapterMetas', safeIpc(async (_e, { id }) => (await readChapterTree(id)).chapters));

  ipcMain.handle('mana:novel:importLegacy', safeIpc(async (_e, request) => {
    const receipt = await require('../store/legacyMigration').importLegacy(request);
    if (receipt.migratedStyleMemoryChars > 0) clientEvents.emitDataChanged(receipt.novelId, ['style']);
    for (let i = 1; i <= receipt.migratedChapters; i++) notifyChapterChanged(`chapter-${String(i).padStart(3, '0')}.md`, 'updated', null, receipt.novelId);
    if ((await appConfig.load())?.lastNovelId === receipt.novelId) notifyActiveNovelChanged(await novelsStore.getNovelById(receipt.novelId), 'legacy-imported');
    return receipt;
  }));

  ipcMain.handle('mana:novel:readChapter', safeIpc(async (_e, { id, name }) => {
    const np = await novelsStore.pathsFor(id);
    return novelData.readChapter(np.root, name);
  }));

  ipcMain.handle('mana:novel:readChapterSnapshot', safeIpc(async (_e, { id, name }) => {
    const np = await novelsStore.pathsFor(id);
    return novelData.readChapterWithMeta(np.root, name);
  }));

  ipcMain.handle('mana:novel:saveChapter', safeIpc(async (_e, { id, name, content, metadata, options }) => {
    const result = await novelsStore.withRegisteredNovel(id, async (target) => {
      const saved = await novelData.saveChapterWithRevision(target.dir, name, content, metadata, options);
      const snapshot = await buildChapterSaveSnapshot(id, target.dir, saved.name || name, saved.metadata);
      return { ...saved, ...snapshot };
    });
    notifyChapterChanged(result.name || name, 'updated', result.metadata?.title || null, id);
    await maybeLogOffline({ type: 'chapter', action: 'update', targetId: name, targetName: name, payload: { name, content, metadata: result.metadata }, novelId: id });
    return result;
  }));

  ipcMain.handle('mana:novel:listChapterRevisions', safeIpc(async (_e, { id, name }) => {
    const np = await novelsStore.pathsFor(id);
    return novelData.listChapterRevisions(np.root, name);
  }));

  ipcMain.handle('mana:novel:readChapterRevision', safeIpc(async (_e, { id, name, revisionId }) => {
    const np = await novelsStore.pathsFor(id);
    return novelData.readChapterRevision(np.root, name, revisionId);
  }));

  ipcMain.handle('mana:novel:restoreChapterRevision', safeIpc(async (_e, { id, name, revisionId, options }) => {
    const result = await novelsStore.withRegisteredNovel(id, async (target) => {
      const restored = await novelData.restoreChapterRevision(target.dir, name, revisionId, options);
      const snapshot = await buildChapterSaveSnapshot(id, target.dir, restored.name || name, restored.metadata || {});
      return { ...restored, ...snapshot };
    });
    notifyChapterChanged(result.name || name, 'updated', result.metadata?.title || null, id);
    await maybeLogOffline({ type: 'chapter', action: 'restore', targetId: name, targetName: name, payload: { name, revisionId }, novelId: id });
    return result;
  }));

  ipcMain.handle('mana:novel:deleteChapter', safeIpc(async (_e, { id, name, options }) => {
    const result = await novelsStore.withRegisteredNovel(id, (target) =>
      novelData.deleteChapter(target.dir, name, options || {})
    );
    if (result.treeChanged) {
      notifyChapterChanged(result.name || name, 'deleted', null, id);
      await maybeLogOffline({ type: 'chapter', action: 'delete', targetId: name, targetName: name, payload: { name, commandId: result.commandId }, novelId: id });
    }
    return result;
  }));

  ipcMain.handle('mana:novel:deleteStructure', safeIpc(async (_e, { id, request }) => {
    let receipt;
    try { receipt = await novelsStore.withRegisteredNovel(id, (target) => novelData.deleteStructure(target.dir, request)); }
    catch (error) {
      if (error?.code === 'recovery_required') {
        throw Object.assign(new Error(`删除未完成，自动恢复遇到外部修改，请保留现场并重新打开项目检查：${error.recoveryError || error.message}`), { code: error.code });
      }
      throw error;
    }
    for (const name of receipt.removedFiles) notifyChapterChanged(name, 'delete', null, id);
    // Also refresh clients for an empty volume/section deletion.
    notifyChapterChanged(null, 'structure-deleted', null, id);
    return { ...receipt, novelId: id };
  }));

  // ── 章节命名规则 ──
  ipcMain.handle('mana:novel:getChapterNaming', safeIpc(async (_e, { id }) => {
    return novelsStore.getChapterNamingRule(id);
  }));

  ipcMain.handle('mana:novel:setChapterNaming', safeIpc(async (_e, { id, rule, separator }) => {
    return novelsStore.setChapterNamingRule(id, rule, separator);
  }));

  ipcMain.handle('mana:novel:nextChapterName', safeIpc(async (_e, { id }) => {
    const np = await novelsStore.pathsFor(id);
    const chapters = await novelData.listChapters(np.root);
    const seq = chapters.length + 1;
    const rule = await novelsStore.getChapterNamingRule(id);
    const displayName = computeChapterDisplayName(rule.rule, seq, rule.separator);
    const fileName = `chapter-${String(seq).padStart(3, '0')}.md`;
    return { seq, fileName, displayName };
  }));

  ipcMain.handle('mana:novel:computeChapterDisplayName', safeIpc(async (_e, { id, seq, title }) => {
    const rule = await novelsStore.getChapterNamingRule(id);
    return computeChapterDisplayName(rule.rule, seq, rule.separator, title || '');
  }));

  ipcMain.handle('mana:novel:readChapterMeta', safeIpc(async (_e, { id, name }) => {
    const np = await novelsStore.pathsFor(id);
    return novelData.readChapterMeta(np.root, name);
  }));

  ipcMain.handle('mana:novel:computeNextInsertName', safeIpc(async (_e, { id, afterFileName }) => {
    const np = await novelsStore.pathsFor(id);
    return novelData.computeNextInsertNameForNovel(np.root, afterFileName);
  }));

  ipcMain.handle('mana:novel:commitManualDraft', safeIpc(async (_e, { id, draft }) => {
    if (draft?.novelId !== id) throw new Error('草稿项目身份不匹配');
    const result = await novelsStore.withRegisteredNovel(id, (target) =>
      require('../store/manualDrafts').commitManualDraft(target.dir, draft)
    );
    if (result.committed) clientEvents.emitDataChanged(id, [result.dataType], result.draftId);
    return { ...result, novelId: id };
  }));

  ipcMain.handle('mana:novel:listCharacters', safeIpc(async (_e, { id }) => {
    const np = await novelsStore.pathsFor(id);
    return novelData.listCharacters(np.root);
  }));

  ipcMain.handle('mana:novel:readCharacter', safeIpc(async (_e, { id, charId }) => {
    const np = await novelsStore.pathsFor(id);
    return novelData.readCharacter(np.root, charId);
  }));

  ipcMain.handle('mana:novel:writeCharacter', safeIpc(async (_e, { id, character, options }) => {
    const result = await novelsStore.withRegisteredNovel(id, (target) =>
      novelData.writeCharacter(target.dir, character, options || {})
    );
    clientEvents.emitDataChanged(id, ['characters']);
    await maybeLogOffline({ type: 'character', action: 'update', targetId: character?.id, targetName: character?.name, payload: character, novelId: id });
    return result;
  }));

  ipcMain.handle('mana:novel:deleteCharacter', safeIpc(async (_e, { id, charId }) => {
    const result = await novelsStore.withRegisteredNovel(id, (target) =>
      novelData.deleteCharacter(target.dir, charId)
    );
    if (result) clientEvents.emitDataChanged(id, ['characters']);
    await maybeLogOffline({ type: 'character', action: 'delete', targetId: charId, targetName: charId, payload: {}, novelId: id });
    return result;
  }));

  ipcMain.handle('mana:novel:listAssets', safeIpc(async (_e, { id }) => {
    const np = await novelsStore.pathsFor(id);
    return novelData.listAssets(np.root);
  }));

  ipcMain.handle('mana:novel:readAsset', safeIpc(async (_e, { id, assetId }) => {
    const np = await novelsStore.pathsFor(id);
    return novelData.readAsset(np.root, assetId);
  }));

  ipcMain.handle('mana:novel:upsertAsset', safeIpc(async (_e, { id, asset }) => {
    const result = await novelsStore.withRegisteredNovel(id, (target) =>
      novelData.upsertAsset(target.dir, asset)
    );
    clientEvents.emitDataChanged(id, ['assets']);
    await maybeLogOffline({ type: 'asset', action: 'update', targetId: asset?.id, targetName: asset?.name, payload: asset, novelId: id });
    return result;
  }));

  ipcMain.handle('mana:novel:deleteAsset', safeIpc(async (_e, { id, assetId }) => {
    const result = await novelsStore.withRegisteredNovel(id, (target) =>
      novelData.deleteAsset(target.dir, assetId)
    );
    clientEvents.emitDataChanged(id, ['assets']);
    await maybeLogOffline({ type: 'asset', action: 'delete', targetId: assetId, targetName: assetId, payload: {}, novelId: id });
    return result;
  }));

  ipcMain.handle('mana:novel:grantAsset', safeIpc(async (_e, { id, payload }) => {
    const result = await novelsStore.withRegisteredNovel(id, (target) =>
      novelData.grantAsset(target.dir, payload || {})
    );
    clientEvents.emitDataChanged(id, ['assets']);
    await maybeLogOffline({ type: 'asset', action: 'grant', targetId: payload?.assetId, targetName: payload?.assetId, payload, novelId: id });
    return result;
  }));

  ipcMain.handle('mana:novel:revokeAsset', safeIpc(async (_e, { id, payload }) => {
    const result = await novelsStore.withRegisteredNovel(id, (target) =>
      novelData.revokeAsset(target.dir, payload || {})
    );
    clientEvents.emitDataChanged(id, ['assets']);
    await maybeLogOffline({ type: 'asset', action: 'revoke', targetId: payload?.assetId, targetName: payload?.assetId, payload, novelId: id });
    return result;
  }));

  ipcMain.handle('mana:novel:applyAssetPatch', safeIpc(async (_e, { id, patch }) => {
    const result = await novelsStore.withRegisteredNovel(id, (target) =>
      novelData.applyAssetPatch(target.dir, patch || {})
    );
    clientEvents.emitDataChanged(id, ['assets']);
    await maybeLogOffline({ type: 'asset', action: 'patch', targetId: 'asset-patch', targetName: '资产批量变更', payload: patch || {}, novelId: id });
    return result;
  }));

  ipcMain.handle('mana:novel:auditAssets', safeIpc(async (_e, { id }) => {
    const np = await novelsStore.pathsFor(id);
    return novelData.auditAssets(np.root);
  }));

  ipcMain.handle('mana:novel:listTimeline', safeIpc(async (_e, { id }) => {
    const np = await novelsStore.pathsFor(id);
    return novelData.listTimeline(np.root);
  }));

  ipcMain.handle('mana:novel:appendTimeline', safeIpc(async (_e, { id, event }) => {
    const result = await novelsStore.withRegisteredNovel(id, (target) =>
      novelData.appendTimelineEvent(target.dir, event)
    );
    clientEvents.emitDataChanged(id, ['timeline']);
    await maybeLogOffline({ type: 'timeline', action: 'create', targetId: event?.id, targetName: event?.title, payload: { event }, novelId: id });
    return result;
  }));

  ipcMain.handle('mana:novel:replaceTimeline', safeIpc(async (_e, { id, events }) => {
    const result = await novelsStore.withRegisteredNovel(id, (target) =>
      novelData.replaceTimeline(target.dir, events)
    );
    clientEvents.emitDataChanged(id, ['timeline']);
    await maybeLogOffline({ type: 'timeline', action: 'replace', targetId: 'timeline', targetName: '时间线', payload: { count: Array.isArray(events) ? events.length : 0 }, novelId: id });
    return result;
  }));

  ipcMain.handle('mana:novel:readOutline', safeIpc((_e, { id, selection }) =>
    novelsStore.withRegisteredNovel(id, target => novelData.readOutline(target.dir, selection))
  ));

  ipcMain.handle('mana:novel:readWorld', safeIpc(async (_e, { id }) => {
    const np = await novelsStore.pathsFor(id);
    return novelData.readWorld(np.root);
  }));

  ipcMain.handle('mana:novel:writeWorld', safeIpc(async (_e, { id, world }) => {
    const result = await novelsStore.withRegisteredNovel(id, (target) =>
      novelData.writeWorld(target.dir, world)
    );
    clientEvents.emitDataChanged(id, ['world']);
    await maybeLogOffline({ type: 'world', action: 'update', targetId: 'world', targetName: '世界观', payload: world, novelId: id });
    return result;
  }));

  ipcMain.handle('mana:novel:styleRegenerationState', safeIpc(async (_e, { id }) => {
    const np = await novelsStore.pathsFor(id);
    return require('../import/styleRegeneration').state(np.root);
  }));
  ipcMain.handle('mana:novel:styleSamplePreview', safeIpc(async (_e, { id, options = {} }) => {
    const np = await novelsStore.pathsFor(id);
    return require('../import/styleRegeneration').preview(np.root, { chapterNames: options.chapterNames, coverage:options.coverage });
  }));
  ipcMain.handle('mana:novel:regenerateStyle', safeIpc(async (_e, { id, options = {} }) => {
    const np = await novelsStore.pathsFor(id);
    const notify = (state) => {
      const payload = { novelId: id, ...state };
      clientEvents.emit('mana:novel:styleRegeneration', payload);
    };
    notify({ state: 'running' });
    try {
      const result = await require('../import/styleRegeneration').prepare(np.root, {
        chapterNames: options.chapterNames, coverage:options.coverage,
        onProgress: notify,
        publishReview: operation => publishAtCapturedRoot(
          id,
          np.root,
          operation,
          '总结期间项目位置已变化，请重新打开后总结'
        ),
      });
      notify({ state: 'review', reviewId: result.reviewId });
      return result;
    } catch (error) {
      if (error?.code !== 'style_regeneration_busy') notify({ state: 'failed', error: error?.message ?? String(error) });
      throw error;
    }
  }));

  ipcMain.handle('mana:novel:readStyleMemory', safeIpc(async (_e, { id }) => {
    const np = await novelsStore.pathsFor(id);
    return novelData.readStyleMemory(np.root);
  }));

  ipcMain.handle('mana:novel:writeStyleMemory', safeIpc(async (_e, { id, text }) => {
    const result = await novelsStore.withRegisteredNovel(id, (target) =>
      novelData.writeStyleMemory(target.dir, text)
    );
    clientEvents.emitDataChanged(id, ['style']);
    await maybeLogOffline({ type: 'style', action: 'update', targetId: 'style', targetName: '文风记忆', payload: { text }, novelId: id });
    return result;
  }));

  // ---- Character enrichment (manual web search) ----
  ipcMain.handle('mana:novel:cancelEnrichment', safeIpc(async (_e, { id, runId }) => {
    const active = enrichmentRuns.get(id);
    if (!active || active.runId !== runId) throw new Error('enrichment run does not belong to this novel');
    active.controller.abort(new DOMException('用户已取消角色补全', 'AbortError'));
    return { cancelled: true, runId };
  }));
  ipcMain.handle('mana:novel:enrichCharacters', safeIpc(async (event, { id, fanworkName, characterIds, runId, progressRequestId }) => {
    const np = await novelsStore.pathsFor(id);
    let characters = await novelData.listCharacters(np.root);
    if (!characters.length) {
      throw new Error('没有角色数据可补全');
    }
    // Filter to selected characters if characterIds provided
    if (Array.isArray(characterIds) && characterIds.length > 0) {
      const idSet = new Set(characterIds);
      characters = characters.filter((c) => idSet.has(c.id));
      if (!characters.length) {
        throw new Error('所选角色不存在');
      }
    }

    assertFanworkCharacters(characters);

    // Try to auto-detect fanwork name from world meta
    let resolvedFanworkName = fanworkName;
    if (!resolvedFanworkName) {
      try {
        const meta = await novelData.readWorldMeta(np.root);
        if (meta?.possibleFanworkOf && meta.possibleFanworkOf !== 'null' && meta.possibleFanworkOf !== '原创作品') {
          resolvedFanworkName = meta.possibleFanworkOf;
        }
      } catch { /* ignore */ }
    }

    const resolvedRunId = eventBus.ensureRunId(runId || `enrich-${id}-${Date.now()}`);
    if (enrichmentRuns.has(id)) throw new Error('该小说已有角色补全任务正在运行');
    const controller = new AbortController();
    enrichmentRuns.set(id, { runId: resolvedRunId, controller });
    try {

    const report = clientEvents.progressReporter(event, progressRequestId);
    const selectedIds = new Set(characters.map(character => character.id));
    const phases = new Set(['searching', 'fetching', 'extracting', 'review', 'success', 'failed', 'skipped']);
    let progressQueue = Promise.resolve();
    const onProgress = (evt) => {
      if (evt.status === 'start') report?.({ status: 'start', total: characters.length });
      else if (selectedIds.has(evt.characterId) && phases.has(evt.status)) {
        report?.({ characterId: evt.characterId, status: evt.status });
      }
      progressQueue = progressQueue.then(() => eventBus.emit({
        runId: resolvedRunId,
        subagentId: 'character-enricher',
        kind: 'progress',
        data: evt.status === 'complete' ? { ...evt, status: 'extracted' } : evt,
      })).catch(() => {});
    };

    const enriched = await characterEnricher.enrichCharacters(
      characters,
      null,
      'zh-CN',
      { fanworkNameOverride: resolvedFanworkName, onProgress, abortSignal: controller.signal }
    );
    await progressQueue;

    const saved = await publishAtCapturedRoot(
      id,
      np.root,
      () => characterUpdates.saveEnrichment(np.root, characters, enriched, { runId: resolvedRunId, abortSignal: controller.signal }),
      '角色补全期间项目位置已变化，请重新打开后补全'
    );
    const written = saved.written;

    await eventBus.emit({
      runId: resolvedRunId,
      subagentId: 'character-enricher',
      kind: 'complete',
      data: { ...saved, charName: '_all', status: 'complete', successCount: written, failCount: saved.failures.length, total: characters.length, message: saved.needReview ? '已生成候选，待逐项审阅后保存' : `正式保存 ${written}/${characters.length} 个角色；字段冲突 ${saved.conflicts.length}，失败 ${saved.failures.length}${saved.cancelled ? '（已取消）' : ''}` },
    });

    return { ...saved, runId: resolvedRunId, written, total: characters.length, fanworkName: resolvedFanworkName };
    } finally { if (enrichmentRuns.get(id)?.runId === resolvedRunId) enrichmentRuns.delete(id); }
  }));

  // ---- Regenerate characters from novel text ----
  ipcMain.handle('mana:novel:regenerateCharacters', safeIpc(async (_e, { id, confirmed, reviewId, approved }) => {
    if (reviewId) {
      const result = await novelsStore.withRegisteredNovel(id, (target) =>
        characterUpdates.commitRegeneration(target.dir, reviewId, approved === true)
      );
      if (!result.cancelled) notifyReviewedData(id, result.receipt);
      return result;
    }
    const np = await novelsStore.pathsFor(id);

    // 1. Read all chapters and compute word count
    const chapters = await novelData.listChapters(np.root);
    let fullText = '';
    for (const ch of chapters) {
      const content = await novelData.readChapter(np.root, ch.name);
      fullText += content + '\n\n';
    }

    // Approximate word count: Chinese chars + English words
    const chineseChars = (fullText.match(/[一-鿿]/g) || []).length;
    const englishWords = fullText.split(/\s+/).filter((w) => /[a-zA-Z]{2,}/.test(w)).length;
    const wordCount = chineseChars + englishWords;
    const wordCountWan = Math.round(wordCount / 10000 * 10) / 10;

    // 2. If not confirmed, return stats for frontend to ask user
    if (!confirmed) {
      return { needConfirm: true, wordCount, wordCountWan, isLong: wordCount > 100000 };
    }

    return { ...await characterUpdates.prepareRegeneration(np.root, extractCharacters, fullText, operation =>
      publishAtCapturedRoot(id, np.root, operation, '角色重建期间项目位置已变化，请重新打开后重建')
    ), wordCount, wordCountWan };
  }));

  // ---- Search across novel project ----
  ipcMain.handle('mana:novel:search', safeIpc(async (_e, { id, query, options }) => {
    if (!id) throw new Error('No novel ID provided');
    if (typeof query !== 'string') throw new Error('Search query must be text');
    const np = await novelsStore.pathsFor(id);
    const searchEngine = require('../search/searchEngine');
    const response = await searchEngine.searchNovel(np.root, query.trim(), options || {});
    return { ...response, novelId: id, results: response.results.map(result => ({ ...result, target: { ...result.target, novelId: id } })) };
  }));
}

module.exports = { registerNovelIpc };
