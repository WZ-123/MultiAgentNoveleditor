'use strict';

// Perimeter security regression (2026-10-20 fixes):
// - LAN RPC denies credential files (secrets.json/providers.json) even inside allowed roots
// - LAN RPC rejects symlink escapes out of allowed roots
// - LAN auth throttles brute-force attempts and locks the client out
// - appConfig.save serializes concurrent patches (no read-back mismatch, no lost update)
// - relay client maps 409 -> request_in_progress (retryable) and upstream_terminal -> terminal

const assert = require('node:assert');
const fs = require('node:fs');
const fsp = fs.promises;
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(os.tmpdir(), `mana-perimeter-test-${process.pid}`);
fs.mkdirSync(ROOT, { recursive: true });
process.env.MANA_USER_DATA_ROOT = ROOT;

async function testLanPathGuards() {
  const remoteServer = require('../src/main/lan/remoteServer.js');
  const { paths } = require('../src/main/store/paths.js');
  const assertRpcAllowed = remoteServer._debug.assertRpcAllowed;

  fs.writeFileSync(paths().secrets, '{"schemaVersion":2,"records":{}}');
  fs.writeFileSync(path.join(paths().root, 'normal.txt'), 'ok');
  fs.symlinkSync('/etc/hosts', path.join(paths().root, 'escape-link'));

  await assert.rejects(
    () => assertRpcAllowed('mana:fs:readFile', { filePath: paths().secrets }),
    /not available to remote clients/u,
  );
  await assert.rejects(
    () => assertRpcAllowed('mana:fs:writeFile', { filePath: paths().secrets, content: 'x' }),
    /not available to remote clients/u,
  );
  await assert.rejects(
    () => assertRpcAllowed('mana:fs:readFile', { filePath: path.join(paths().root, 'escape-link') }),
    /limited to app data/u,
  );
  await assert.rejects(
    () => assertRpcAllowed('mana:fs:readFile', { filePath: '/etc/hosts' }),
    /limited to app data/u,
  );
  await assertRpcAllowed('mana:fs:readFile', { filePath: path.join(paths().root, 'normal.txt') });
  console.log('PASS lan path guards deny secrets/symlink escape, allow normal files');
}

async function testLanAuthThrottle() {
  const remoteServer = require('../src/main/lan/remoteServer.js');
  const status = await remoteServer.start({ host: '127.0.0.1', port: 0 });
  const base = `http://127.0.0.1:${status.port}`;
  try {
    const statuses = [];
    for (let i = 0; i < 6; i += 1) {
      const res = await fetch(`${base}/api/lan/auth`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: '000000' }),
        redirect: 'manual',
      });
      statuses.push(res.status);
      await res.text();
    }
    assert.deepStrictEqual(statuses, [401, 401, 401, 401, 401, 429]);
    const locked = await fetch(`${base}/api/lan/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: status.accessCode }),
      redirect: 'manual',
    });
    await locked.text();
    assert.strictEqual(locked.status, 429, 'even the correct code must be rejected while locked');
    console.log('PASS lan auth throttles brute-force attempts');
  } finally {
    await remoteServer.stop();
  }
}

async function testAppConfigConcurrentSave() {
  const appConfig = require('../src/main/store/appConfig.js');
  for (let i = 0; i < 10; i += 1) {
    const settled = await Promise.allSettled([
      appConfig.save({ updater: { skipVersion: '', autoDownload: false, lastCheckAt: `t-${i}` } }),
      appConfig.save({ lanRemote: { enabled: true, port: 8788 } }),
    ]);
    const rejected = settled.filter((r) => r.status === 'rejected');
    assert.strictEqual(rejected.length, 0, `concurrent save rejected: ${rejected[0]?.reason}`);
    const cfg = await appConfig.load();
    assert.strictEqual(cfg.updater.lastCheckAt, `t-${i}`);
    assert.strictEqual(cfg.lanRemote.enabled, true);
    await appConfig.save({ lanRemote: { enabled: false, port: 8788 } });
  }
  console.log('PASS appConfig concurrent saves are serialized');
}

async function testRelayClientErrorMapping() {
  const { RelayClient } = require('../src/main/sync/relayClient.js');
  const client = new RelayClient({ relayUrl: 'http://127.0.0.1:9', getAccessToken: async () => 'token' });
  const conflict = client._normalizeError(409, { code: 'request_in_progress' });
  assert.strictEqual(conflict.code, 'request_in_progress');
  assert.strictEqual(conflict.type, 'retryable');
  const terminal = client._normalizeError(400, { code: 'upstream_terminal' });
  assert.strictEqual(terminal.code, 'upstream_terminal');
  assert.strictEqual(terminal.type, 'terminal');
  const server = client._normalizeError(500, { code: 'internal_error' });
  assert.strictEqual(server.code, 'relay_unavailable');
  assert.strictEqual(server.type, 'retryable');
  console.log('PASS relay client maps 409/upstream_terminal correctly');
}

(async () => {
  try {
    await testLanPathGuards();
    await testLanAuthThrottle();
    await testAppConfigConcurrentSave();
    await testRelayClientErrorMapping();
    console.log('TEST_PASS perimeter-security-regression');
  } catch (err) {
    console.error('TEST_FAIL perimeter-security-regression:', err);
    process.exitCode = 1;
  } finally {
    fs.rmSync(ROOT, { recursive: true, force: true });
  }
})();
