'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { runManagedCase } = require('./electron-test-runner');
const root = path.resolve(__dirname, '..');
async function main() {
  const live = process.argv.includes('--live');
  const evidenceRoot = path.resolve(process.env.MANA_CHAT_TREE_EVIDENCE_ROOT || path.join(root, 'artifacts/chat-chain-audit/chat-tree'));
  const out = path.join(evidenceRoot, live ? 'live' : 'ui');
  const executable = path.join(root, 'node_modules/electron/dist', process.platform === 'darwin' ? 'Electron.app/Contents/MacOS/Electron' : process.platform === 'win32' ? 'electron.exe' : 'electron');
  const sources = ['src/components/AiChatPanel.jsx', 'src/main/store/chatTree.js', 'src/main/store/chatHistory.js', 'src/main/codex-runtime/codexSessionService.js', 'src/main/codex-runtime/chatRunLifecycle.js', 'src/main/codex-runtime/taskContinuation.js', 'src/main/ipc/chatHistory.js', 'src/main/lan/remoteServer.js', 'preload.js'];
  const fingerprint = async () => Object.fromEntries(await Promise.all(sources.map(async file => [file, crypto.createHash('sha256').update(await fs.readFile(path.join(root, file))).digest('hex')])));
  const before = await fingerprint();
  await fs.mkdir(out, { recursive: true });
  await fs.writeFile(path.join(out, 'source-before.json'), JSON.stringify(before, null, 2));
  const result = await runManagedCase({ label: live ? 'chat-tree-live-ui' : 'chat-tree-ui', executable, args: [live ? 'test/chat-tree-live-ui.cjs' : 'test/chat-tree-ui.cjs', '--mute-audio'], artifactRoot: out,
    startupTimeoutMs: 180000, testTimeoutMs: live ? 900000 : 180000, keepUserDataOnFailure: false });
  await fs.writeFile(path.join(out, 'runner.json'), JSON.stringify(result, null, 2));
  const after = await fingerprint();
  await fs.writeFile(path.join(out, 'source-after.json'), JSON.stringify(after, null, 2));
  if (JSON.stringify(before) !== JSON.stringify(after)) throw new Error('Source changed during chat tree verification');
  if (result.status !== 'passed') throw new Error('Chat tree UI failed; see ' + out);
  const receipt = JSON.parse(await fs.readFile(path.join(out, 'result.json'), 'utf8'));
  if (!receipt.passed || !receipt.temporaryDataRemoved || receipt.checks.length < (live ? 5 : 10)) throw new Error('Incomplete chat tree UI receipt');
  console.log(`chat-tree-ui: ok (${receipt.checks.length} checks)`);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
