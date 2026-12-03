'use strict';

const Module = require('node:module');
const path = require('node:path');

const mode = process.argv[2];
const mainPath = path.resolve(__dirname, '../..', 'main.js');
const originalLoad = Module._load;
const app = {
  isPackaged: mode === 'packaged-sync',
  commandLine: { appendSwitch() {} },
  setActivationPolicy() {},
  setName() {},
  setPath() {},
  getPath() { return '/unused'; },
  on() {},
  whenReady() { return new Promise(() => {}); },
  exit(code) {
    process.exitCode = code;
    console.log(`SYNTHETIC_APP_EXIT ${code}`);
  },
};
const electron = {
  app,
  BrowserWindow: class BrowserWindow {},
  session: {},
  dialog: { showErrorBox() { console.log('SYNTHETIC_ERROR_BOX'); } },
};

Module._load = function load(request, parent, isMain) {
  if (request === 'electron') return electron;
  if (request === './src/main/index.js' && parent?.filename === mainPath) {
    console.log(`SYNTHETIC_BEFORE_BACKEND uncaught=${process.listenerCount('uncaughtException')} rejection=${process.listenerCount('unhandledRejection')} automated=${process.env.MANA_AUTOMATED_TEST === '1' ? 1 : 0}`);
    if (mode.endsWith('-sync')) throw new ReferenceError('getPlatformAssetPattern is not defined');
    if (mode.endsWith('-exception')) {
      setImmediate(() => { throw new Error('synthetic asynchronous startup failure'); });
    }
    if (mode.endsWith('-rejection')) {
      setImmediate(() => { Promise.reject(new Error('synchronous-free asynchronous rejection')); });
    }
    return {};
  }
  if (parent?.filename === mainPath && request.startsWith('./src/main/')) return {};
  return originalLoad.call(this, request, parent, isMain);
};

require(mainPath);
