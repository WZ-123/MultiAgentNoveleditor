'use strict';

// The LAN bridge embeds only this function. Keep it independent of the preload
// environment so both transports use the same public methods and result format.
function createManaApi({ request, onChannel, prompt, localOnly }) {
  function invoke(channel, payload, onProgress) {
    return request(channel, payload, onProgress).then((res) => {
      if (!res || typeof res !== 'object' || !('ok' in res)) return res;
      if (res.ok) return res.value;
      const err = new Error(res.error || 'IPC error');
      if (res.errorCode || res.code) err.code = res.errorCode || res.code;
      if (res.details) err.details = res.details;
      throw err;
    });
  }

  const fs = {
    readFile: (filePath, encoding) => invoke('mana:fs:readFile', { filePath, encoding }),
    writeFile: (filePath, content, encoding) => invoke('mana:fs:writeFile', { filePath, content, encoding }),
    readJson: (filePath, fallback) => invoke('mana:fs:readJson', { filePath, fallback }),
    writeJson: (filePath, data) => invoke('mana:fs:writeJson', { filePath, data }),
    appendJsonl: (filePath, line) => invoke('mana:fs:appendJsonl', { filePath, line }),
    listDir: (dir) => invoke('mana:fs:listDir', { dir }),
    ensureDir: (dir) => invoke('mana:fs:ensureDir', { dir }),
    pathExists: (p) => invoke('mana:fs:pathExists', { path: p }),
    deleteFile: (filePath) => invoke('mana:fs:deleteFile', { filePath }),
    pickDirectory: localOnly || ((opts) => invoke('mana:fs:pickDirectory', opts || {})),
    pickFile: localOnly || ((opts) => invoke('mana:fs:pickFile', opts || {})),
  };

  const config = {
    getApp: () => invoke('mana:config:getApp'),
    setApp: (patch) => invoke('mana:config:setApp', { patch }),
    setSecret: (id, value) => invoke('mana:config:setSecret', { id, value }),
    deleteSecret: (id) => invoke('mana:config:deleteSecret', { id }),
    listSecretIds: () => invoke('mana:config:listSecretIds'),
    secretsAvailable: () => invoke('mana:config:secretsAvailable'),
    listSkills: () => invoke('mana:config:listSkills'),
    getSkill: (id) => invoke('mana:config:getSkill', { id }),
    saveSkill: (skill) => invoke('mana:config:saveSkill', { skill }),
    deleteSkill: (id) => invoke('mana:config:deleteSkill', { id }),
    setSkillEnabled: (id, enabled) => invoke('mana:config:setSkillEnabled', { id, enabled }),
    exportSkill: (id) => invoke('mana:config:exportSkill', { id }),
    importSkill: (bundle) => invoke('mana:config:importSkill', { bundle }),
  };

  const novel = {
    list: () => invoke('mana:novel:list'),
    create: localOnly || ((payload) => invoke('mana:novel:create', payload || {})),
    open: (id) => invoke('mana:novel:open', { id }),
    close: () => invoke('mana:novel:close'),
    active: () => invoke('mana:novel:active'),
    saveMeta: (id, patch) => invoke('mana:novel:saveMeta', { id, patch }),
    importExisting: localOnly || ((dir, createIfMissing = false) => invoke('mana:novel:importExisting', { dir, createIfMissing })),
    remove: (id) => invoke('mana:novel:remove', { id }),
    listChapters: (id) => invoke('mana:novel:listChapters', { id }),
    readChapterTree: (id) => invoke('mana:novel:readChapterTree', { id }),
    listChapterMetas: (id) => invoke('mana:novel:listChapterMetas', { id }),
    importLegacy: (request) => invoke('mana:novel:importLegacy', request),
    readChapter: (id, name) => invoke('mana:novel:readChapter', { id, name }),
    readChapterSnapshot: (id, name) => invoke('mana:novel:readChapterSnapshot', { id, name }),
    saveChapter: (id, name, content, metadata, options) => invoke('mana:novel:saveChapter', { id, name, content, metadata, options }),
    deleteChapter: (id, name, options) => invoke('mana:novel:deleteChapter', { id, name, options }),
    deleteStructure: (id, request) => invoke('mana:novel:deleteStructure', { id, request }),
    listChapterRevisions: (id, name) => invoke('mana:novel:listChapterRevisions', { id, name }),
    readChapterRevision: (id, name, revisionId) => invoke('mana:novel:readChapterRevision', { id, name, revisionId }),
    restoreChapterRevision: (id, name, revisionId, options) => invoke('mana:novel:restoreChapterRevision', { id, name, revisionId, options }),
    readChapterMeta: (id, name) => invoke('mana:novel:readChapterMeta', { id, name }),
    computeChapterDisplayName: (id, seq, title) => invoke('mana:novel:computeChapterDisplayName', { id, seq, title }),
    computeNextInsertName: (id, afterFileName) => invoke('mana:novel:computeNextInsertName', { id, afterFileName }),
    getChapterNaming: (id) => invoke('mana:novel:getChapterNaming', { id }),
    setChapterNaming: (id, rule, separator) => invoke('mana:novel:setChapterNaming', { id, rule, separator }),
    nextChapterName: (id) => invoke('mana:novel:nextChapterName', { id }),
    onDataChanged: (handler) => onChannel('mana:novel:dataChanged', handler),
    onChapterChanged: (handler) => onChannel('mana:chapter:changed', handler),
    onActiveChanged: (handler) => onChannel('mana:novel:activeChanged', handler),
    listCharacters: (id) => invoke('mana:novel:listCharacters', { id }),
    readCharacter: (id, charId) => invoke('mana:novel:readCharacter', { id, charId }),
    writeCharacter: (id, character, options) => invoke('mana:novel:writeCharacter', { id, character, options }),
    deleteCharacter: (id, charId) => invoke('mana:novel:deleteCharacter', { id, charId }),
    listAssets: (id) => invoke('mana:novel:listAssets', { id }),
    readAsset: (id, assetId) => invoke('mana:novel:readAsset', { id, assetId }),
    upsertAsset: (id, asset) => invoke('mana:novel:upsertAsset', { id, asset }),
    deleteAsset: (id, assetId) => invoke('mana:novel:deleteAsset', { id, assetId }),
    grantAsset: (id, payload) => invoke('mana:novel:grantAsset', { id, payload }),
    revokeAsset: (id, payload) => invoke('mana:novel:revokeAsset', { id, payload }),
    applyAssetPatch: (id, patch) => invoke('mana:novel:applyAssetPatch', { id, patch }),
    auditAssets: (id) => invoke('mana:novel:auditAssets', { id }),
    listTimeline: (id) => invoke('mana:novel:listTimeline', { id }),
    appendTimeline: (id, event) => invoke('mana:novel:appendTimeline', { id, event }),
    commitManualDraft: (id, draft) => invoke('mana:novel:commitManualDraft', { id, draft }),
    replaceTimeline: (id, events) => invoke('mana:novel:replaceTimeline', { id, events }),
    readOutline: (id, selection = {}) => invoke('mana:novel:readOutline', { id, selection }),
    readWorld: (id) => invoke('mana:novel:readWorld', { id }),
    writeWorld: (id, world) => invoke('mana:novel:writeWorld', { id, world }),
    readStyleMemory: (id) => invoke('mana:novel:readStyleMemory', { id }),
    writeStyleMemory: (id, text) => invoke('mana:novel:writeStyleMemory', { id, text }),
    enrichCharacters: (id, fanworkName, characterIds, runId, onProgress) => invoke('mana:novel:enrichCharacters', { id, fanworkName, characterIds, runId }, onProgress),
    cancelEnrichment: (id, runId) => invoke('mana:novel:cancelEnrichment', { id, runId }),
    listReview: (id) => invoke('mana:novel:listReview', { id }),
    getReview: (id, reviewId) => invoke('mana:novel:getReview', { id, reviewId }),
    decideReview: (id, reviewId, decisions) => invoke('mana:novel:decideReview', { id, reviewId, decisions }),
    finishReview: (id, reviewId, approved) => invoke('mana:novel:finishReview', { id, reviewId, approved }),
    styleRegenerationState: (id) => invoke('mana:novel:styleRegenerationState', { id }),
    onStyleRegeneration: (handler) => onChannel('mana:novel:styleRegeneration', handler),
    styleSamplePreview: (id, options = {}) => invoke('mana:novel:styleSamplePreview', { id, options }),
    regenerateStyle: (id, options = {}) => invoke('mana:novel:regenerateStyle', { id, options }),
    regenerateCharacters: (id, confirmed, review = {}) => invoke('mana:novel:regenerateCharacters', { id, confirmed, ...review }),
    search: (id, query, options) => invoke('mana:novel:search', { id, query, options }),
  };

  const modelConfig = {
    snapshot: () => invoke('mana:modelConfig:snapshot'),
    startSetup: (payload) => invoke('mana:modelConfig:startSetup', payload),
    querySetup: (id) => invoke('mana:modelConfig:querySetup', { id }),
    retrySetup: (payload) => invoke('mana:modelConfig:retrySetup', payload),
    cancelSetup: (id) => invoke('mana:modelConfig:cancelSetup', { id }),
    discardSetup: (id) => invoke('mana:modelConfig:discardSetup', { id }),
    onSetupProgress: (handler) => onChannel('mana:modelConfig:setupProgress', handler),

    saveCredential: (credential, expectedRevision) => invoke('mana:modelConfig:saveCredential', { credential, expectedRevision }),
    deleteCredential: (id, expectedRevision) => invoke('mana:modelConfig:deleteCredential', { id, expectedRevision }),
    previewConnection: (payload) => invoke('mana:modelConfig:previewConnection', payload),
    discoverConnection: (payload) => invoke('mana:modelConfig:discoverConnection', payload),
    saveConnection: (connection, expectedRevision) => invoke('mana:modelConfig:saveConnection', { connection, expectedRevision }),
    saveRoleplaySettings: (payload) => invoke('mana:modelConfig:saveRoleplaySettings', payload),
    deleteConnection: (id, expectedRevision) => invoke('mana:modelConfig:deleteConnection', { id, expectedRevision }),
    verifyModel: (payload) => invoke('mana:modelConfig:verifyModel', payload),
    setActive: (connectionId, modelId, reasoningEffort, expectedRevision, interruptActive = false) => invoke('mana:modelConfig:setActive', { connectionId, modelId, reasoningEffort, expectedRevision, interruptActive }),
    onChanged: (handler) => onChannel('mana:modelConfig:changed', handler),
  };

  const codex = {
    status: () => invoke('mana:codex:status'),
    accountStatus: (payload) => invoke('mana:codex:accountStatus', payload || {}),
    accountLogin: (mode) => invoke('mana:codex:accountLogin', { mode }),
    accountCancel: (loginId) => invoke('mana:codex:accountCancel', { loginId }),
    accountLogout: () => invoke('mana:codex:accountLogout'),
    accountRateLimits: () => invoke('mana:codex:accountRateLimits'),
    refreshSubscriptionModels: (expectedRevision) => invoke('mana:codex:refreshSubscriptionModels', { expectedRevision }),
    startTurn: (payload) => invoke('mana:codex:startTurn', payload || {}),
    getConversationState: (payload) => invoke('mana:codex:getConversationState', payload || {}),
    getRunState: (payload) => invoke('mana:codex:getRunState', payload || {}),
    getRoleplayRecord: payload => invoke('mana:codex:getRoleplayRecord', payload || {}),
    setExecutionMode: payload => invoke('mana:codex:setExecutionMode', payload || {}),
    resolveChatContext: payload => invoke('mana:codex:resolveChatContext', payload || {}),
    getResourceContext: (payload) => invoke('mana:codex:getResourceContext', payload || {}),
    interrupt: (payload) => invoke('mana:codex:interrupt', payload || {}),
    resolveConfirmation: (payload) => invoke('mana:codex:resolveConfirmation', payload || {}),
    getWritingAuthorization: (novelId) => invoke('mana:codex:getWritingAuthorization', { novelId }),
    setWritingAuthorization: (novelId, mode) => invoke('mana:codex:setWritingAuthorization', { novelId, mode }),
    revokeWritingAuthorization: (novelId) => invoke('mana:codex:revokeWritingAuthorization', { novelId }),
    getWritingProgress: (novelId, conversationId) => invoke('mana:codex:getWritingProgress', { novelId, conversationId }),
    onEvent: (handler) => onChannel('mana:codex:event', handler),
  };

  const chatHistory = {
    onChanged: (handler) => onChannel('chatHistory:changed', handler),
    listThreads: (novelId) => invoke("mana:chatHistory:listThreads", { novelId }),
    createThread: (payload) => invoke("mana:chatHistory:createThread", payload || {}),
    getThread: (threadId) => invoke("mana:chatHistory:getThread", { threadId }),
    deleteThread: (threadId) => invoke("mana:chatHistory:deleteThread", { threadId }),
    renameThread: (threadId, title) => invoke("mana:chatHistory:renameThread", { threadId, title }),
    appendMessage: (threadId, message) => invoke("mana:chatHistory:appendMessage", { threadId, message }),
    editMessage: (threadId, messageId, text, options) => invoke("mana:chatHistory:editMessage", { threadId, messageId, text, options }),
    selectBranch: (threadId, messageId, options) => invoke("mana:chatHistory:selectBranch", { threadId, messageId, options }),
    deleteReply: (threadId, messageId, scope, options) => invoke("mana:chatHistory:deleteReply", { threadId, messageId, scope, options }),
    undoDelete: (threadId, operationId, options) => invoke("mana:chatHistory:undoDelete", { threadId, operationId, options }),
    revertToNode: (threadId, messageId) => invoke("mana:chatHistory:revertToNode", { threadId, messageId }),
    getStorageStats: () => invoke("mana:chatHistory:getStorageStats"),
    enforceQuota: (maxBytes) => invoke("mana:chatHistory:enforceQuota", { maxBytes }),
  };

  const offlineLog = {
    appendEntry: (entry) => invoke("mana:offlineLog:appendEntry", entry || {}),
    listUnsynced: (novelId) => invoke("mana:offlineLog:listUnsynced", { novelId }),
    listUnsyncedByType: (novelId) => invoke("mana:offlineLog:listUnsyncedByType", { novelId }),
    syncEntry: (novelId, entryId) => invoke('mana:offlineLog:syncEntry', { novelId, entryId }),
    markSynced: (entryIds) => invoke("mana:offlineLog:markSynced", { entryIds }),
    discardUnsynced: (novelId) => invoke("mana:offlineLog:discardUnsynced", { novelId }),
    getStorageStats: () => invoke("mana:offlineLog:getStorageStats"),
    enforceQuota: (maxBytes) => invoke("mana:offlineLog:enforceQuota", { maxBytes }),
  };

  const networkStatus = {
    set: (status) => invoke("mana:networkStatus:set", { status }),
  };

  const feedback = {
    submit: (payload, options) => invoke('mana:feedback:submit', { payload: payload || {}, options: options || {} }),
    getRecord: (feedbackId) => invoke('mana:feedback:getRecord', { feedbackId }),
    listOutbox: () => invoke('mana:feedback:listOutbox'),
    retrySync: (feedbackId) => invoke('mana:feedback:retrySync', { feedbackId }),
  };

  const lanRemote = {
    getStatus: () => invoke('mana:lan:getStatus'),
    ...(!localOnly ? {
      setEnabled: (enabled, port) => invoke('mana:lan:setEnabled', { enabled, port }),
      rotateCode: () => invoke('mana:lan:rotateCode'),
    } : {}),
  };

  const importBridge = {
    scanExisting: (novelId, options = {}) => invoke('mana:import:scanExisting', { novelId, options }),
    start: (payload) => invoke('mana:import:start', payload || {}),
    get: (runId) => invoke('mana:import:get', { runId }),
    listRuns: () => invoke('mana:import:listRuns'),
    cancel: (runId) => invoke('mana:import:cancel', { runId }),
    resume: (runId, onProgress) => invoke('mana:import:resume', { runId }, onProgress),
    finalize: (runId, target) => invoke('mana:import:finalize', { runId, target }),
    pickFiles: localOnly || (() => invoke("mana:import:pickFiles")),
    parseFiles: localOnly || ((filePaths) => invoke("mana:import:parseFiles", { filePaths })),
    checkDuplicate: localOnly || ((filePaths) => invoke("mana:import:checkDuplicate", { filePaths })),
    createStaging: (payload) => invoke("mana:import:createStaging", payload || {}),
    getStaging: (importId) => invoke("mana:import:getStaging", { importId }),
    listStaging: () => invoke("mana:import:listStaging"),
    discardStaging: (importId) => invoke("mana:import:discardStaging", { importId }),
    promoteToNovel: localOnly || ((importId, title, dir) => invoke("mana:import:promoteToNovel", { importId, title, dir })),
    cleanup: () => invoke("mana:import:cleanup"),
    analyze: (importId, options) => invoke("mana:import:analyze", { importId, retry: options?.retry === true, forceDomains:options?.forceDomains, reviewFeedback:options?.reviewFeedback }),
    finalizeAnalysis: (importId) => invoke("mana:import:finalizeAnalysis", { importId }),
    checkAnalysis: (importId) => invoke("mana:import:checkAnalysis", { importId }),
    detectConflicts: (importId, novelId) => invoke("mana:import:detectConflicts", { importId, novelId }),
    createMerge: (importId, novelId, opts) => invoke("mana:import:createMerge", { importId, novelId, ...(opts?.sharedCharacters === true ? { sharedCharacters: true } : {}) }),
    getMerge: (sessionId, opts) => invoke("mana:import:getMerge", { sessionId, ...(opts?.sharedCharacters === true ? { sharedCharacters: true } : {}) }),
    resolveConflict: (sessionId, itemId, decision, opts) => invoke("mana:import:resolveConflict", { sessionId, itemId, decision, ...opts }),
    resolveRunConflict: (runId, itemId, decision, opts) => invoke('mana:import:resolveConflict', { runId, itemId, decision, ...(opts || {}) }),
    resetMerge: (sessionId, itemId) => invoke("mana:import:resetMerge", { sessionId, ...(itemId !== undefined ? { itemId } : {}) }),
    getMergeSummary: (sessionId) => invoke("mana:import:getMergeSummary", { sessionId }),
    finalizeMerge: (sessionId) => invoke("mana:import:finalizeMerge", { sessionId }),
    getStagingCharacters: (importId) => invoke("mana:import:getStagingCharacters", { importId }),
    saveStagingCharacters: (importId, characters) => invoke("mana:import:saveStagingCharacters", { importId, characters }),
    listReview: (id) => invoke('mana:import:listReview', { id }),
    getReview: (id, reviewId) => invoke('mana:import:getReview', { id, reviewId }),
    decideReview: (id, reviewId, decisions) => invoke('mana:import:decideReview', { id, reviewId, decisions }),
    finishReview: (id, reviewId, approved) => invoke('mana:import:finishReview', { id, reviewId, approved }),
    enrichStagingCharacters: (importId, workAssignments) => invoke("mana:import:enrichStagingCharacters", { importId, workAssignments }),
    aiMerge: (leftContent, rightContent, conflictType, userNote) =>
      invoke("mana:import:aiMerge", { leftContent, rightContent, conflictType, userNote }),
  };

  return {
    ...(localOnly ? { isLanRemote: true } : {}),
    ipcVersion: () => 1,
    fs,
    config,
    novel,
    modelConfig,
    codex,
    chatHistory,
    offlineLog,
    feedback,
    lanRemote,
    networkStatus,
    prompt,
    import: importBridge,
    updater: {
      checkNow: () => invoke('mana:updater:checkNow'),
    },
  };
}

if (typeof module !== 'undefined' && typeof process !== 'undefined' && process.type !== 'renderer') {
  module.exports = { createManaApi };
} else {
  const { contextBridge, ipcRenderer } = require('electron');

  function onChannel(channel, handler) {
    const receive = (_event, value) => handler(value);
    ipcRenderer.on(channel, receive);
    return () => ipcRenderer.removeListener(channel, receive);
  }

  function request(channel, payload, onProgress) {
    if (typeof onProgress !== 'function') return ipcRenderer.invoke(channel, payload);
    const requestId = crypto.randomUUID();
    const detach = onChannel('mana:task:progress', packet => {
      if (packet.requestId !== requestId) return;
      try { onProgress(packet.summary); } catch { /* Observer failures do not change the result. */ }
    });
    try {
      return ipcRenderer.invoke(channel, { ...payload, progressRequestId: requestId }).finally(detach);
    } catch (error) {
      detach();
      throw error;
    }
  }

  /**
   * prompt — custom modal dialog to replace the removed window.prompt().
   * Uses DOM directly (preload and renderer share the DOM).
   * Returns Promise<string | null> — null means user cancelled.
   */
  const prompt = {
    show: (message, defaultValue) => {
      return new Promise((resolve) => {
        const overlay = document.createElement('div');
        overlay.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,0.5);display:flex;align-items:center;justify-content:center;';
        const dialog = document.createElement('div');
        dialog.style.cssText = 'background:#1e1e1e;border:1px solid #3c3c3c;border-radius:8px;padding:20px;min-width:320px;box-shadow:0 8px 32px rgba(0,0,0,0.3);';
        const msgEl = document.createElement('div');
        msgEl.textContent = message;
        msgEl.style.cssText = 'color:#cccccc;margin-bottom:12px;font-size:14px;';
        const input = document.createElement('input');
        input.type = 'text';
        input.value = defaultValue ?? '';
        input.style.cssText = 'width:100%;padding:8px 12px;background:#252526;border:1px solid #3c3c3c;color:#cccccc;border-radius:4px;font-size:14px;outline:none;box-sizing:border-box;';
        const btnRow = document.createElement('div');
        btnRow.style.cssText = 'display:flex;justify-content:flex-end;gap:8px;margin-top:16px;';
        const cancelBtn = document.createElement('button');
        cancelBtn.textContent = '取消';
        cancelBtn.style.cssText = 'padding:6px 16px;background:#3c3c3c;color:#cccccc;border:none;border-radius:4px;cursor:pointer;font-size:13px;';
        const okBtn = document.createElement('button');
        okBtn.textContent = '确定';
        okBtn.style.cssText = 'padding:6px 16px;background:#007acc;color:white;border:none;border-radius:4px;cursor:pointer;font-size:13px;';
        btnRow.appendChild(cancelBtn);
        btnRow.appendChild(okBtn);
        dialog.appendChild(msgEl);
        dialog.appendChild(input);
        dialog.appendChild(btnRow);
        overlay.appendChild(dialog);
        document.body.appendChild(overlay);
        input.focus();
        input.select();
        const close = (result) => { if (document.body.contains(overlay)) document.body.removeChild(overlay); resolve(result); };
        const onKeyDown = (e) => {
          if (e.key === 'Enter') { e.preventDefault(); close(input.value); }
          if (e.key === 'Escape') { e.preventDefault(); close(null); }
        };
        okBtn.onclick = () => close(input.value);
        cancelBtn.onclick = () => close(null);
        overlay.addEventListener('click', (e) => { if (e.target === overlay) close(null); });
        input.addEventListener('keydown', onKeyDown);
      });
    },
  };

  contextBridge.exposeInMainWorld('mana', createManaApi({ request, onChannel, prompt }));
}
