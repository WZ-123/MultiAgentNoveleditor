'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const { once } = require('node:events');
const path = require('node:path');
const remote = require('../src/main/lan/remoteServer');
const ipc = require('../src/main/lan/ipcBridge');
const events = require('../src/main/events/clientEvents');

const loopback = { host: '127.0.0.1', port: 0 };

async function pair(status) {
  const auth = await fetch(status.loopbackUrl + '/api/lan/auth', {
    method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: status.accessCode }),
  });
  assert.equal(auth.status, 302);
  const cookie = auth.headers.get('set-cookie').split(';')[0];
  return (url, init = {}) => fetch(status.loopbackUrl + url, {
    ...init, headers: { ...init.headers, Cookie: cookie },
  });
}

async function subscribe(client) {
  const response = await client('/api/events');
  assert.equal(response.status, 200);
  const reader = response.body.getReader();
  assert.equal((await reader.read()).done, false);
  return reader;
}

async function bounded(promise) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('LAN operation did not finish')), 1000);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

test('stop closes all live event streams without waiting for clients', async t => {
  const subscribeToEvents = events.subscribe;
  const detached = t.mock.fn();
  t.mock.method(events, 'subscribe', listener => {
    const unsubscribe = subscribeToEvents(listener);
    return () => { unsubscribe(); detached(); };
  });
  const client = await pair(await remote.start(loopback));
  const streams = await Promise.all([subscribe(client), subscribe(client)]);
  try {
    assert.equal((await bounded(remote.stop())).running, false);
    for (const stream of streams) assert.equal((await bounded(stream.read())).done, true);
    assert.equal(detached.mock.callCount(), 2);
  } finally {
    for (const stream of streams) await stream.cancel();
    await remote.stop();
  }
});

test('rotation detaches the old subscriber before the next event and allows pairing again', async () => {
  const old = await pair(await remote.start(loopback));
  const stream = await subscribe(old);
  let fresh;
  try {
    const status = remote.rotateCode();
    events.emit('test:private', {});
    assert.equal((await bounded(stream.read())).done, true);
    assert.equal((await old('/api/events')).status, 401);
    fresh = await subscribe(await pair(status));
    events.emit('test:fresh', {});
    assert.match(new TextDecoder().decode((await bounded(fresh.read())).value), /test:fresh/);
  } finally {
    await stream.cancel();
    await fresh?.cancel();
    await remote.stop();
  }
});

test('restart waits for an accepted write and returns independent stop and start states', async t => {
  const client = await pair(await remote.start(loopback));
  const dir = await fs.mkdtemp(path.join(__dirname, '.lan-test-'));
  const file = path.join(dir, 'result');
  const ready = Promise.withResolvers();
  const hold = Promise.withResolvers();
  t.mock.method(ipc, 'hasHandler', channel => channel === 'mana:import:resume');
  t.mock.method(ipc, 'invoke', async () => {
    ready.resolve();
    await hold.promise;
    await fs.writeFile(file, 'done');
    return { ok: true };
  });
  try {
    const write = client('/api/rpc', {
      method: 'POST', body: JSON.stringify({ channel: 'mana:import:resume', payload: { runId: 'fixture' } }),
    }).then(response => response.json());
    await bounded(ready.promise);
    const stopped = remote.stop();
    const restarted = remote.start(loopback);
    await new Promise(resolve => setImmediate(resolve));
    hold.resolve();
    const [result, off, on] = await bounded(Promise.all([write, stopped, restarted]));
    assert.equal(result.ok, true);
    assert.equal(await fs.readFile(file, 'utf8'), 'done');
    assert.equal(off.running, false);
    assert.equal(on.running, true);
    await pair(on);
  } finally {
    hold.resolve();
    await remote.stop();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('queued start, stop and restart recover from a failed bind in call order', async () => {
  const occupied = http.createServer();
  occupied.listen(loopback);
  await once(occupied, 'listening');
  try {
    const failed = assert.rejects(remote.start({ ...loopback, port: occupied.address().port }), { code: 'EADDRINUSE' });
    const [, first, stopped, last] = await bounded(Promise.all([
      failed, remote.start(loopback), remote.stop(), remote.start(loopback),
    ]));
    assert.ok(first.running && first.port > 0);
    assert.equal(stopped.running, false);
    assert.ok(last.running && last.port > 0);
    assert.equal(remote.getStatus().port, last.port);
    const client = await pair(last);
    await remote.start({ ...loopback, port: last.port });
    assert.equal((await client('/api/lan/status')).status, 200);
  } finally {
    occupied.close();
    await remote.stop();
  }
});

test('starting with the same hostname and bound port preserves the paired session', async t => {
  // Keep the hostname distinct from the bound IP even on IPv6-first machines.
  const dns = require('node:dns');
  t.mock.method(dns, 'lookup', (host, options, callback) => {
    assert.equal(host, 'localhost');
    process.nextTick(callback, null, '127.0.0.1', 4);
  });
  const host = 'localhost';
  const status = await remote.start({ host, port: 0 });
  try {
    const client = await pair(status);
    await remote.start({ host, port: status.port });
    assert.equal((await client('/api/lan/status')).status, 200);
  } finally {
    await remote.stop();
  }
});
