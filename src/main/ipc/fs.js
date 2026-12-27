'use strict';

const { safeIpc } = require('./safeIpc');
const { ipcMain, dialog, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const fsp = fs.promises;
const { isProtectedFile } = require('./fileAccess');
const { readJson, writeJson, appendJsonl, pathExists } = require('../store/jsonStore');

function getWindow(event) {
  return BrowserWindow.fromWebContents(event.sender) || BrowserWindow.getFocusedWindow();
}

async function assertNotProtected(filePath) {
  if (await isProtectedFile(path.resolve(String(filePath || '')))) {
    throw new Error('This file is managed by the application and cannot be accessed directly');
  }
}

function registerFsIpc() {
  ipcMain.handle('mana:fs:readFile', safeIpc(async (_e, { filePath, encoding = 'utf8' }) => {
    await assertNotProtected(filePath);
    return fsp.readFile(filePath, encoding);
  }));
  ipcMain.handle('mana:fs:writeFile', safeIpc(async (_e, { filePath, content, encoding = 'utf8' }) => {
    await assertNotProtected(filePath);
    await fsp.mkdir(path.dirname(filePath), { recursive: true });
    return require('../store/projectTransactions').writeFile(filePath, content, { encoding });
  }));
  ipcMain.handle('mana:fs:readJson', safeIpc(async (_e, { filePath, fallback = null }) => {
    await assertNotProtected(filePath);
    return readJson(filePath, fallback);
  }));
  ipcMain.handle('mana:fs:writeJson', safeIpc(async (_e, { filePath, data }) => {
    await assertNotProtected(filePath);
    return writeJson(filePath, data);
  }));
  ipcMain.handle('mana:fs:appendJsonl', safeIpc(async (_e, { filePath, line }) => {
    await assertNotProtected(filePath);
    return appendJsonl(filePath, line);
  }));
  ipcMain.handle('mana:fs:listDir', safeIpc(async (_e, { dir }) => {
    try {
      const items = await fsp.readdir(dir, { withFileTypes: true });
      return items.map((d) => ({ name: d.name, isDirectory: d.isDirectory(), isFile: d.isFile() }));
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      throw err;
    }
  }));
  ipcMain.handle('mana:fs:ensureDir', safeIpc(async (_e, { dir }) => {
    await fsp.mkdir(dir, { recursive: true });
  }));
  ipcMain.handle('mana:fs:pathExists', safeIpc((_e, { path: p }) => pathExists(p)));
  ipcMain.handle('mana:fs:deleteFile', safeIpc(async (_e, { filePath }) => {
    await assertNotProtected(filePath);
    const absolute = path.resolve(filePath);
    const parent = path.dirname(absolute);
    // The raw file bridge is also exposed to LAN clients. Chapter deletion must
    // keep the same revision/generation boundary as the named novel operation.
    if (path.basename(parent) === 'chapters' && /^chapter-.+\.md$/u.test(path.basename(absolute))
      && fs.existsSync(path.join(parent, '..', 'novel.json'))) {
      await require('../store/novelData').deleteChapter(path.dirname(parent), path.basename(absolute), { confirmed: true });
    } else {
      await require('../store/projectTransactions').writeFile(absolute, null);
    }
    return { deleted: true };
  }));
  ipcMain.handle('mana:fs:pickDirectory', safeIpc(async (event, { title } = {}) => {
    const win = getWindow(event);
    const result = await dialog.showOpenDialog(win, {
      title: title || 'Choose directory',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || !result.filePaths.length) return null;
    return result.filePaths[0];
  }));
  ipcMain.handle('mana:fs:pickFile', safeIpc(async (event, { title, filters } = {}) => {
    const win = getWindow(event);
    const result = await dialog.showOpenDialog(win, {
      title: title || 'Choose file',
      properties: ['openFile'],
      filters: filters || undefined,
    });
    if (result.canceled || !result.filePaths.length) return null;
    return result.filePaths[0];
  }));
}

module.exports = { registerFsIpc };
