'use strict';

const { safeIpc } = require('./safeIpc');
const { ipcMain } = require('electron');
const chatHistory = require('../store/chatHistory');
const appConfig = require('../store/appConfig');
const { getCodexSessionService } = require('../codex-runtime');
const { quotaBytesFromMB } = require('../../domain/storageQuota.mjs');
const { publicChatThread } = require('../../domain/nativeChatItems.mjs');

function assertThreadMutable(threadId) {
  const service = getCodexSessionService();
  if (!service.threadRuns.has(String(threadId))) return;
  const error = new Error('当前对话仍在生成中，请先停止本轮再编辑或回退');
  error.code = 'CHAT_TURN_ACTIVE';
  throw error;
}

function historyIpc(handler) {
  return safeIpc(async (...args) => publicChatThread(await handler(...args)), '[chatHistory ipc]');
}

function registerChatHistoryIpc() {
  ipcMain.handle('mana:chatHistory:listThreads', historyIpc(async (_e, { novelId }) => chatHistory.listThreads(novelId)));

  ipcMain.handle('mana:chatHistory:createThread', historyIpc(async (_e, payload) => {
    const { title, novelId } = payload || {};
    const cfg = await appConfig.load();
    const maxBytes = quotaBytesFromMB(cfg?.storageQuota?.chatHistoryMaxMB);
    return chatHistory.createThread({ title, novelId, maxBytes });
  }));

  ipcMain.handle('mana:chatHistory:getThread', historyIpc(async (_e, { threadId }) => {
    const thread = await chatHistory.getThread(threadId);
    if (!thread) return null;
    // Include branch (messages from root to currentNode)
    return chatHistory.getThreadView(thread);
  }));

  ipcMain.handle('mana:chatHistory:deleteThread', historyIpc(async (_e, { threadId }) => {
    assertThreadMutable(threadId);
    await chatHistory.deleteThread(threadId, async thread => {
      if (thread?.codexBinding?.threadId) await getCodexSessionService().archiveThread(thread.codexBinding.threadId);
    });
    return { ok: true };
  }));

  ipcMain.handle('mana:chatHistory:renameThread', historyIpc(async (_e, { threadId, title }) => {
    return chatHistory.renameThread(threadId, title);
  }));

  ipcMain.handle('mana:chatHistory:appendMessage', historyIpc(async (_e, { threadId, message }) => {
    return chatHistory.appendMessage(threadId, message);
  }));

  ipcMain.handle('mana:chatHistory:editMessage', historyIpc(async (_e, { threadId, messageId, text, options }) => {
    assertThreadMutable(threadId);
    const thread = await chatHistory.editMessage(threadId, messageId, text, options);
    await getCodexSessionService().reconcileBranchMutation(threadId, messageId);
    return chatHistory.getThreadView(thread);
  }));

  for (const method of ['selectBranch', 'deleteReply', 'undoDelete']) {
    ipcMain.handle(`mana:chatHistory:${method}`, historyIpc(async (_e, { threadId, messageId, scope, operationId, options }) => {
      assertThreadMutable(threadId);
      if (method === 'deleteReply') return chatHistory.deleteReply(threadId, messageId, scope, options);
      if (method === 'undoDelete') return chatHistory.undoDelete(threadId, operationId, options);
      return chatHistory.selectBranch(threadId, messageId, options);
    }));
  }

  ipcMain.handle('mana:chatHistory:revertToNode', historyIpc(async (_e, { threadId, messageId }) => {
    assertThreadMutable(threadId);
    const thread = await chatHistory.revertToNode(threadId, messageId);
    await getCodexSessionService().reconcileBranchMutation(threadId, messageId);
    if (!thread) return null;
    return { ...thread, branch: chatHistory.getBranch(thread) };
  }));

  ipcMain.handle('mana:chatHistory:getStorageStats', historyIpc(async () => chatHistory.getStorageStats()));

  ipcMain.handle('mana:chatHistory:enforceQuota', historyIpc(async (_e, { maxBytes }) => {
    return chatHistory.enforceQuota(maxBytes);
  }));
}

module.exports = { registerChatHistoryIpc };
