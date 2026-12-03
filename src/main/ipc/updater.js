'use strict';

const { safeIpc } = require('./safeIpc');
const { ipcMain } = require('electron');
const { checkForUpdates } = require('../updater/versionChecker');

let registered = false;

function registerUpdaterIpc() {
  // ipcMain.handle() channels never appear in eventNames(); use a module flag.
  if (registered) return;
  registered = true;

  ipcMain.handle('mana:updater:checkNow', safeIpc(async (event) => {
    // LAN remote invocations (event.sender === null, lanRemote) must not pop
    // modal dialogs on the desktop and hang until someone responds there.
    return await checkForUpdates({
      silent: event?.lanRemote === true,
      force: true,
      interactive: event?.lanRemote !== true,
    });
  }));
}

module.exports = { registerUpdaterIpc };
