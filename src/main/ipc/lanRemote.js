'use strict';

const { safeIpc } = require('./safeIpc');
const { ipcMain } = require('electron');
const appConfig = require('../store/appConfig');
const lanRemote = require('../lan/remoteServer');

const loggedIpc = handler => safeIpc(handler, '[lanRemote ipc]');

function normalizePort(port) {
  const n = Number(port || lanRemote.DEFAULT_PORT);
  if (!Number.isFinite(n)) return lanRemote.DEFAULT_PORT;
  return Math.min(65535, Math.max(1024, Math.trunc(n)));
}

function registerLanRemoteIpc() {
  ipcMain.handle('mana:lan:getStatus', loggedIpc(async () => {
    const cfg = await appConfig.load();
    return {
      ...lanRemote.getStatus(),
      configured: cfg.lanRemote || {},
    };
  }));

  ipcMain.handle('mana:lan:setEnabled', loggedIpc(async (_event, { enabled, port } = {}) => {
    const cfg = await appConfig.load();
    const lanConfig = {
      ...(cfg.lanRemote || {}),
      enabled: enabled === true,
      port: normalizePort(port ?? cfg.lanRemote?.port),
    };
    await appConfig.save({ lanRemote: lanConfig });
    const status = await lanRemote.applyConfig(lanConfig);
    return {
      ...status,
      configured: lanConfig,
    };
  }));

  ipcMain.handle('mana:lan:rotateCode', loggedIpc(async () => {
    const cfg = await appConfig.load();
    return {
      ...lanRemote.rotateCode(),
      configured: cfg.lanRemote || {},
    };
  }));
}

module.exports = { registerLanRemoteIpc };
