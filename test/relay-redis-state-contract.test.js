'use strict';

const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { createScfRedisRelayState } = require('../relay-worker/src/scf-redis-state.cjs');
const { assertStateContract } = require('./relay-platform-adapter-contract.test.js');

const requireRelayDependency = createRequire(path.join(__dirname, '..', 'relay-worker', 'package.json'));
const Redis = requireRelayDependency('ioredis');

const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

async function waitForSocket(socketPath, server) {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (fs.existsSync(socketPath)) return;
    if (server.startupError) throw server.startupError;
    if (server.exitCode !== null || server.signalCode !== null) {
      throw new Error(`redis-server exited before opening its Unix socket (${server.stderrText})`);
    }
    await delay(25);
  }
  throw new Error(`redis-server did not open its Unix socket (${server.stderrText})`);
}

async function stopServer(server) {
  if (!server.pid || server.exitCode !== null || server.signalCode !== null) return;
  const exited = once(server, 'exit');
  server.kill('SIGTERM');
  await exited;
}

async function run() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mana-relay-redis-'));
  const socketPath = path.join(directory, 'redis.sock');
  const server = spawn('redis-server', [
    '--port', '0',
    '--unixsocket', socketPath,
    '--dir', directory,
    '--save', '',
    '--appendonly', 'no',
    '--protected-mode', 'yes',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  server.stderrText = '';
  server.stderr.setEncoding('utf8');
  server.stderr.on('data', chunk => {
    server.stderrText = (server.stderrText + chunk).slice(-8_000);
  });
  server.startupError = null;
  server.once('error', error => { server.startupError = error; });
  let client;
  try {
    await waitForSocket(socketPath, server);
    client = new Redis(socketPath, {
      connectTimeout: 1_000,
      commandTimeout: 3_000,
      enableOfflineQueue: false,
      lazyConnect: true,
      maxRetriesPerRequest: 0,
      retryStrategy: null,
    });
    await client.connect();
    await assertStateContract(createScfRedisRelayState('', { client }), 'SCF real Redis');
    console.log('TEST_PASS relay-redis-state-contract');
  } finally {
    if (client) client.disconnect();
    await stopServer(server);
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

if (require.main === module) run().catch(error => {
  console.error(`TEST_FAIL relay-redis-state-contract: ${error.stack || error}`);
  process.exitCode = 1;
});

module.exports = { run };
