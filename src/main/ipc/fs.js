'use strict';

const { ipcMain, dialog, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const fsp = fs.promises;

function safeIpc(handler) {
  return async (event, ...args) => {
    try {
      return { ok: true, value: await handler(event, ...args) };
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  };
}

function getWindow(event) {
  return BrowserWindow.fromWebContents(event.sender) || BrowserWindow.getFocusedWindow();
}

// Credential and license material files must only flow through the dedicated
// secrets/config IPC, never through the generic fs bridge (renderer or LAN).
function protectedFiles() {
  const { paths } = require('../store/paths');
  return [
    path.resolve(paths().secrets),
    path.resolve(path.join(paths().root, 'providers.json')),
  ];
}

async function assertNotProtected(filePath) {
  const target = path.resolve(String(filePath || ''));
  const candidates = new Set(protectedFiles());
  for (const entry of [...candidates]) {
    try { candidates.add(await fsp.realpath(entry)); } catch { /* not present */ }
  }
  if (candidates.has(target)) {
    throw new Error('This file is managed by the application and cannot be accessed directly');
  }
  try {
    const real = await fsp.realpath(target);
    if (candidates.has(real)) {
      throw new Error('This file is managed by the application and cannot be accessed directly');
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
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
    try {
      const t = await fsp.readFile(filePath, 'utf8');
      return JSON.parse(t);
    } catch (err) {
      if (err.code === 'ENOENT') return fallback;
      throw err;
    }
  }));
  ipcMain.handle('mana:fs:writeJson', safeIpc(async (_e, { filePath, data }) => {
    await assertNotProtected(filePath);
    await fsp.mkdir(path.dirname(filePath), { recursive: true });
    await require('../store/jsonStore').writeJson(filePath, data);
  }));
  ipcMain.handle('mana:fs:appendJsonl', safeIpc(async (_e, { filePath, line }) => {
    await assertNotProtected(filePath);
    await fsp.mkdir(path.dirname(filePath), { recursive: true });
    return require('../store/projectTransactions').appendFile(filePath, JSON.stringify(line) + '\n');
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
  ipcMain.handle('mana:fs:pathExists', safeIpc(async (_e, { path: p }) => {
    try { await fsp.access(p); return true; } catch { return false; }
  }));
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
