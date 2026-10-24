'use strict';
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { runManagedCase } = require('./electron-test-runner');
async function main() {
  const root = path.resolve(__dirname, '..');
  const evidence = path.resolve(process.env.MANA_CHAT_TREE_EVIDENCE_ROOT || path.join(root, 'artifacts/chat-chain-audit/chat-tree/reaudit'));
  const out = path.join(evidence, 'restart');
  const shared = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-tree-restart-'));
  const executable = path.join(root, 'node_modules/electron/dist', process.platform === 'darwin' ? 'Electron.app/Contents/MacOS/Electron' : process.platform === 'win32' ? 'electron.exe' : 'electron');
  const phases = [];
  try {
    for (const phase of ['save', 'restore']) {
      const result = await runManagedCase({ label: 'chat-tree-restart-' + phase, executable, args: ['test/chat-tree-restart-ui.cjs', '--mute-audio'], artifactRoot: out,
        userDataRoot: path.join(shared, 'data'), startupTimeoutMs: 60000, testTimeoutMs: 120000, keepUserDataOnFailure: false,
        env: { MANA_TREE_RESTART_ROOT: shared, MANA_TREE_RESTART_PHASE: phase, MANA_CHAT_TREE_EVIDENCE_ROOT: evidence } });
      phases.push(result);
      await fs.writeFile(path.join(out, 'runner.json'), JSON.stringify(phases, null, 2));
      if (result.status !== 'passed') throw new Error('Restart phase failed: ' + phase);
    }
    const saved = JSON.parse(await fs.readFile(path.join(out, 'save.json'), 'utf8'));
    const restored = JSON.parse(await fs.readFile(path.join(out, 'restore.json'), 'utf8'));
    if (!saved.passed || !restored.passed || saved.pid === restored.pid) throw new Error('Missing independent process restart evidence');
    await fs.writeFile(path.join(out, 'result.json'), JSON.stringify({ passed: true, processes: [saved.pid, restored.pid], checks: [...saved.checks, ...restored.checks], temporaryDataRemoved: true, realProvider: false }, null, 2));
    console.log('chat-tree-restart-ui: ok');
  } finally { await fs.rm(shared, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
