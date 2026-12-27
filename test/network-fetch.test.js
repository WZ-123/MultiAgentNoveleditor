'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter, getEventListeners } = require('node:events');
const { Duplex, PassThrough } = require('node:stream');
const https = require('node:https');
const { networkFetch, networkFetchJson, hasProxyConfigured } = require('../src/main/import/networkFetch');
const { fetchWebPage, SOURCES } = require('../src/main/import/searchEngine');

const { createResearchTools } = require('../src/main/import/nativeResearchTools');

const url = 'https://example.invalid/page?q=1';
function clearProxyEnv(t) {
  const names = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy'];
  const saved = names.map(name => process.env[name]);
  t.after(() => names.forEach((name, i) => {
    if (saved[i] === undefined) delete process.env[name];
    else process.env[name] = saved[i];
  }));
  for (const name of names) delete process.env[name];
}

function setup(t, proxy = true) {
  clearProxyEnv(t);
  if (proxy) {
    process.env.HTTPS_PROXY = 'http://preferred.invalid:8080';
    process.env.HTTP_PROXY = 'http://other.invalid:8080';
  }
  const req = Object.assign(new EventEmitter(), { end: t.mock.fn(), destroy: t.mock.fn() });
  const res = Object.assign(new PassThrough(), {
    statusCode: 200, statusMessage: 'OK', headers: { 'content-type': 'application/json' },
  });
  const request = t.mock.method(https, 'request', (options, respond) => {
    req.end.mock.mockImplementation(() => respond(res));
    return req;
  });
  return { request, req, res };
}

test('proxy JSON success releases the caller signal and keeps HTTPS proxy priority', async t => {
  const { request, req, res } = setup(t);
  const controller = new AbortController();
  const pending = networkFetchJson(url, { signal: controller.signal, retries: 0 });
  const options = request.mock.calls[0].arguments[0];
  assert.equal(options.agent.proxy.hostname, 'preferred.invalid');
  assert.equal(options.path, '/page?q=1');
  res.end('{"name":"角色"}');
  assert.deepEqual(await pending, { name: '角色' });
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  controller.abort();
  assert.equal(req.destroy.mock.callCount(), 0);
});

test('request failure releases the caller signal', async t => {
  const { req } = setup(t);
  const { signal } = new AbortController();
  const pending = networkFetch(url, { signal });
  req.emit('error', new Error('unreachable'));
  await assert.rejects(pending, /unreachable/);
  assert.equal(getEventListeners(signal, 'abort').length, 0);
});

for (const event of ['error', 'aborted', 'close']) {
  test('page fetch rejects partial proxy response on ' + event, async t => {
    const { res } = setup(t);
    const tools = createResearchTools({ connection: { kind: 'local' } }, {});
    t.after(tools.close);
    const pending = tools.execute('fetch_web', { url });
    res.write('partial');
    res.emit(event, new Error('broken stream'));
    const result = await Promise.race([
      pending.catch(error => error),
      new Promise(resolve => setImmediate(resolve, 'still pending')),
    ]);
    assert.ok(result instanceof Error, String(result));
    assert.deepEqual(tools.evidence().blocks, []);
    assert.equal(tools.activity[0].success, false);
    if (event === 'error') assert.equal(result.message, 'broken stream');
  });
}

test('cancellation destroys an active request and skips a pre-cancelled request', async t => {
  const { req, request } = setup(t);
  const controller = new AbortController();
  const pending = networkFetch(url, { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(req.destroy.mock.callCount(), 1);
  await assert.rejects(networkFetch(url, { signal: controller.signal }), { name: 'AbortError' });
  assert.equal(request.mock.callCount(), 1);
});

test('without proxy the page reader uses native fetch with a timeout', async t => {
  const { request } = setup(t, false);
  assert.equal(hasProxyConfigured(), false);
  const direct = t.mock.method(globalThis, 'fetch', async () => new Response('正文'));
  assert.equal((await fetchWebPage(url)).text, '正文');
  assert.ok(direct.mock.calls[0].arguments[1].signal instanceof AbortSignal);
  assert.equal(request.mock.callCount(), 0);
});

test('a proxy request with a caller signal still obeys its timeout', async t => {
  const { req } = setup(t);
  const timer = new AbortController();
  t.mock.method(AbortSignal, 'timeout', () => timer.signal);
  const controller = new AbortController();
  const pending = networkFetch(url, { timeout: 30, signal: controller.signal });
  timer.abort();
  const destroyed = req.destroy.mock.callCount();
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(destroyed, 1);
});

test('a per-attempt timeout can retry with a fresh deadline and the same caller', async t => {
  setup(t, false);
  const controller = new AbortController();
  const deadlines = [new AbortController(), new AbortController()];
  let attempt = 0;
  t.mock.method(AbortSignal, 'timeout', () => deadlines[attempt].signal);
  const direct = t.mock.method(globalThis, 'fetch', async (_, { signal }) => {
    if (attempt++ === 0) deadlines[0].abort(new DOMException('Timeout', 'TimeoutError'));
    signal.throwIfAborted();
    return new Response('{"ok":true}');
  });
  const result = await networkFetchJson(url, { signal: controller.signal, timeout: 20, retries: 1 });
  assert.deepEqual(result, { ok: true });
  assert.equal(direct.mock.callCount(), 2);
  assert.equal(controller.signal.aborted, false);
});

for (const when of ['before request', 'during request', 'during retry delay']) {
  test('caller cancellation stops retries immediately ' + when, async t => {
    setup(t, false);
    const controller = new AbortController();
    const direct = t.mock.method(globalThis, 'fetch', async (_, { signal }) => {
      if (when === 'during request') controller.abort();
      signal.throwIfAborted();
      throw new Error('temporary failure');
    });
    if (when === 'before request') controller.abort();
    const outcome = networkFetchJson(url, { signal: controller.signal, retries: 1 }).catch(err => err);
    if (when === 'during retry delay') {
      await new Promise(resolve => setImmediate(resolve));
      controller.abort();
    }
    const immediate = await Promise.race([outcome, new Promise(resolve => setImmediate(resolve, null))]);
    await outcome;
    assert.equal(immediate?.name, 'AbortError');
    assert.equal(direct.mock.callCount(), when === 'before request' ? 0 : 1);
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  });
}

test('Bing and page reads each keep one deadline and propagate caller cancellation', async t => {
  setup(t, false);
  const controller = new AbortController();
  const timeout = t.mock.method(AbortSignal, 'timeout');
  const direct = t.mock.method(globalThis, 'fetch', async () => new Response('正文'));
  await SOURCES.bing.search('词条', 'zh', { abortSignal: controller.signal });
  await fetchWebPage(url, { abortSignal: controller.signal });
  assert.deepEqual(timeout.mock.calls.map(call => call.arguments[0]), [10000, 15000]);
  controller.abort();
  assert.deepEqual(direct.mock.calls.map(call => call.arguments[1].signal.aborted), [true, true]);
});

function mockProxy(t, secure = false) {
  clearProxyEnv(t);
  process.env.HTTPS_PROXY = (secure ? 'https' : 'http') + '://reader:p%40ss@proxy.invalid:8123';
  const transport = secure ? require('node:tls') : require('node:net');
  const writes = [];
  const connect = t.mock.method(transport, 'connect', options => new Duplex({
    signal: options.signal,
    read() {},
    write(chunk, encoding, done) {
      writes.push(chunk.toString());
      done();
    },
  }));
  return { connect, writes };
}

for (const secure of [false, true]) {
  test('cancellation closes pending CONNECT to ' + (secure ? 'HTTPS' : 'HTTP') + ' proxy', async t => {
    const { connect, writes } = mockProxy(t, secure);
    const controller = new AbortController();
    const pending = networkFetch('http://target.invalid:8000/page', { signal: controller.signal });
    const socket = connect.mock.calls[0].result;
    assert.match(writes[0], /^CONNECT target\.invalid:8000 HTTP\/1\.1/);
    assert.equal(connect.mock.calls[0].arguments[0].port, 8123);
    controller.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(socket.destroyed, true);
    assert.equal(socket.listenerCount('readable'), 0);
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
    assert.equal(writes.length, 1);
  });
}

test('authenticated CONNECT passes only the origin request through the tunnel', async t => {
  const { connect, writes } = mockProxy(t);
  const controller = new AbortController();
  const pending = networkFetch('http://target.invalid/page', { signal: controller.signal });
  const socket = connect.mock.calls[0].result;
  assert.match(writes[0], /^CONNECT target\.invalid:80 HTTP\/1\.1/);
  assert.ok(writes[0].includes('Proxy-Authorization: Basic ' + Buffer.from('reader:p@ss').toString('base64')));
  socket.push(Buffer.from('HTTP/1.1 200 Connection established\r\n\r\n'));
  await new Promise(resolve => setImmediate(resolve));
  assert.match(writes[1], /^GET \/page HTTP\/1\.1/);
  assert.doesNotMatch(writes[1], /Proxy-Authorization/i);
  socket.push(Buffer.from('HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok'));
  socket.push(null);
  assert.equal(await (await pending).text(), 'ok');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  assert.equal(socket.destroyed, true);
});
