'use strict';
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
async function main() {
  const receipt = path.join(path.resolve(process.env.MANA_MESSAGE_EDIT_EVIDENCE_DIR || path.join(root, 'artifacts/chat-chain-audit/message-edit')), 'result.json');
  await fs.rm(receipt, { force: true });
  const binary = path.join(root, 'node_modules/electron/dist', process.platform === 'darwin' ? 'Electron.app/Contents/MacOS/Electron' : process.platform === 'win32' ? 'electron.exe' : 'electron');
  await new Promise((resolve, reject) => {
    const child = spawn(binary, ['test/chat-message-edit-ui.cjs', '--no-sandbox', '--mute-audio'], { cwd: root, stdio: 'inherit', env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, NODE_ENV: 'production' } });
    const timer = setTimeout(() => { child.kill(); reject(new Error('Message edit UI timed out')); }, 90000);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('exit', code => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error(`Message edit UI exited ${code}`)); });
  });
  const result = JSON.parse(await fs.readFile(receipt, 'utf8'));
  if (!result.passed || result.checks.length < 5 || !result.temporaryDataRemoved) throw new Error('Missing complete message edit receipt');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
