'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter, getEventListeners } = require('node:events');
const { PassThrough } = require('node:stream');
const https = require('node:https');
const { networkFetch, networkFetchJson, hasProxyConfigured } = require('../src/main/import/networkFetch');
const { fetchWebPage } = require('../src/main/import/searchEngine');

const { createResearchTools } = require('../src/main/import/nativeResearchTools');

const url = 'https://example.invalid/page?q=1';
function setup(t, proxy = true) {
  const names = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy'];
  const saved = names.map(name => process.env[name]);
  t.after(() => names.forEach((name, i) => {
    if (saved[i] === undefined) delete process.env[name];
    else process.env[name] = saved[i];
  }));
  for (const name of names) delete process.env[name];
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
