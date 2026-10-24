'use strict';

const { ipcMain } = require('electron');
const { checkForUpdates } = require('../updater/versionChecker');

function safeIpc(handler) {
  return async (event, ...args) => {
    try {
      const value = await handler(event, ...args);
      return { ok: true, value };
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  };
}

let registered = false;

function registerUpdaterIpc() {
  // ipcMain.handle() channels never appear in eventNames(); use a module flag.
  if (registered) return;
  registered = true;

  ipcMain.handle('mana:updater:checkNow', safeIpc(async (event) => {
    // LAN remote invocations (event.sender === null, lanRemote) must not pop
    // modal dialogs on the desktop and hang until someone responds there.
    return await checkForUpdates({ silent: event?.lanRemote === true, force: true });
  }));
}

module.exports = { registerUpdaterIpc };
