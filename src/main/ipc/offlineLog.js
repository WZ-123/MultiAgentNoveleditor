'use strict';

const { safeIpc } = require('./safeIpc');
const { ipcMain } = require('electron');
const offlineLog = require('../store/offlineLog');
const { syncEntry } = require('../sync/offlineSync');

const loggedIpc = handler => safeIpc(handler, '[offlineLog ipc]');

function registerOfflineLogIpc() {
  ipcMain.handle('mana:offlineLog:appendEntry', loggedIpc(async (_e, entry) => {
    return offlineLog.appendEntry({ ...entry, persistence: 'pending' });
  }));

  ipcMain.handle('mana:offlineLog:listUnsynced', loggedIpc(async (_e, { novelId }) => {
    return offlineLog.listUnsyncedEntries(novelId);
  }));

  ipcMain.handle('mana:offlineLog:listUnsyncedByType', loggedIpc(async (_e, { novelId }) => {
    return offlineLog.listUnsyncedByType(novelId);
  }));

  ipcMain.handle('mana:offlineLog:syncEntry', loggedIpc(async (_e, { novelId, entryId }) => syncEntry(novelId, entryId)));

  ipcMain.handle('mana:offlineLog:markSynced', loggedIpc(async (_e, { entryIds }) => {
    return offlineLog.markSynced(entryIds);
  }));

  ipcMain.handle('mana:offlineLog:discardUnsynced', loggedIpc(async (_e, { novelId }) => {
    return offlineLog.discardUnsynced(novelId);
  }));

  ipcMain.handle('mana:offlineLog:getStorageStats', loggedIpc(async () => offlineLog.getStorageStats()));

  ipcMain.handle('mana:offlineLog:enforceQuota', loggedIpc(async (_e, { maxBytes }) => {
    return offlineLog.enforceQuota(maxBytes);
  }));
}

module.exports = { registerOfflineLogIpc };
