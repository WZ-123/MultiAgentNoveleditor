'use strict';

const { DEFAULT_PORT, normalizeLanPort } = require('../../domain/lanPort.mjs');
const { safeIpc } = require('./safeIpc');
const { ipcMain } = require('electron');
const appConfig = require('../store/appConfig');
const lanRemote = require('../lan/remoteServer');

const loggedIpc = handler => safeIpc(handler, '[lanRemote ipc]');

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
      // Omitted/null keeps the saved port. Explicit numeric zero requests the default.
      port: normalizeLanPort((port ?? cfg.lanRemote?.port) || DEFAULT_PORT),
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
