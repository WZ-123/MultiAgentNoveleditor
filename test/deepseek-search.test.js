'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createDeepSeekSearchClient } = require('../src/main/import/deepseekSearch');

test('official transport preserves every result, query operator, URL and public field', async () => {
  const body = { query: '甲 site:example.org OR site:example.net', count: 50, need_content: true, ori_question: '原始问题', localization: '' };
  const payload = { results: [{ url: 'https://example.org/a?x=1#exact', summary: '限制与代价', content: '正文'.repeat(20000), authority: -1, newField: { retained: true } }, { url: 'https://other.example/b' }], extra: ['unmodified'] };
  const client = createDeepSeekSearchClient({ apiKey: 'test-only-key', fetchImpl: async (url, options) => {
    assert.equal(url, 'https://api.deepseek.com/v1/tools/search');
    assert.equal(options.headers.Authorization, 'Bearer test-only-key');
    assert.equal(options.headers['Content-Type'], 'application/json');
    assert.equal(options.method, 'POST');
    assert.equal(options.redirect, 'error');
    assert.deepEqual(JSON.parse(options.body), body);
    return Response.json(payload);
  } });
  assert.deepEqual(await client.search(body), payload);
});

test('fetch preserves full Markdown and exact requested URL', async () => {
  const url = 'https://example.org/%E7%94%B2?x=1#reference';
  const page = { title: '', content: '# 甲\n\n限制、表格与链接[乙](https://example.net/)', future: 'public field', url: 'https://wrong.example/' };
  const client = createDeepSeekSearchClient({ apiKey: 'test-only-key', fetchImpl: async (endpoint, options) => {
    assert.equal(endpoint, 'https://api.deepseek.com/v1/tools/fetch');
    assert.deepEqual(JSON.parse(options.body), { url });
    return Response.json(page);
  } });
  assert.deepEqual(await client.fetchPage(url), { ...page, url });
});

test('HTTP failures preserve original public error payload without key in error message', async () => {
  for (const status of [401, 402, 403, 404, 429, 504]) {
    const payload = { error: { message: 'public provider message', type: 'upstream_error', code: 'public_code', param: null } };
    const client = createDeepSeekSearchClient({ apiKey: 'secret-test-value', fetchImpl: async () => Response.json(payload, { status }) });
    await assert.rejects(client.search({ query: '甲' }), error => {
      assert.equal(error.status, status);
      assert.deepEqual(error.responseBody, payload);
      assert.ok(!error.message.includes('secret-test-value'));
      return true;
    });
  }
});

test('malformed JSON preserves status and public response body', async () => {
  const client = createDeepSeekSearchClient({ apiKey: 'test-only-key', fetchImpl: async () => new Response('<unavailable>', { status: 502 }) });
  await assert.rejects(client.search({ query: '甲' }), error => error.status === 502 && error.responseBody === '<unavailable>');
});

test('validates protocol boundaries without rewriting Unicode queries or guessing semantics', async () => {
  let calls = 0;
  const client = createDeepSeekSearchClient({ apiKey: 'test-only-key', fetchImpl: async () => { calls++; return Response.json({ results: [] }); } });
  for (const query of ['', '  ', '甲'.repeat(129)]) await assert.rejects(client.search({ query }), TypeError);
  for (const count of [0, 51, 1.5]) await assert.rejects(client.search({ query: '甲', count }), TypeError);
  for (const url of ['file:///tmp/a', 'https://user:password@example.org', 'https://example.org/' + 'a'.repeat(8192)]) await assert.rejects(client.fetchPage(url), TypeError);
  assert.equal(calls, 0);
  assert.deepEqual(await client.search({ query: '𠮷'.repeat(128) }), { results: [] });
  assert.equal(calls, 1);
});

test('caller cancellation prevents a request and aborts a pending real response body', async () => {
  const aborted = new AbortController();
  aborted.abort();
  const unused = createDeepSeekSearchClient({ apiKey: 'test-only-key', fetchImpl: () => { throw Error('must not call'); } });
  await assert.rejects(unused.search({ query: '甲' }, { abortSignal: aborted.signal }), { name: 'AbortError' });

  const server = http.createServer((req, res) => { res.writeHead(200); res.write('{"results":'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const localUrl = `http://127.0.0.1:${server.address().port}`;
    const client = createDeepSeekSearchClient({ apiKey: 'test-only-key', timeoutMs: 100, fetchImpl: (_, options) => fetch(localUrl, options) });
    await assert.rejects(client.search({ query: '甲' }), error => ['TimeoutError', 'AbortError'].includes(error.name));
    const controller = new AbortController();
    const pending = client.fetchPage('https://example.org/', { abortSignal: controller.signal });
    setTimeout(() => controller.abort(), 20);
    await assert.rejects(pending, { name: 'AbortError' });
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
