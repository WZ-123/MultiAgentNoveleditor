'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const originalLoad = Module._load;
let fetchImpl;
Module._load = function (request, parent, isMain) {
  if (request === './networkFetch' && parent?.filename.endsWith('/import/searchEngine.js')) {
    return { networkFetch: (...args) => fetchImpl(...args), networkFetchJson: async () => { throw Error('Unexpected JSON fetch'); } };
  }
  return originalLoad.call(this, request, parent, isMain);
};
const search = require('../src/main/import/searchEngine');
Module._load = originalLoad;

test('generic page transport retains complete text with Infinity and forwards cancellation', async () => {
  const text = '正文限定。'.repeat(10000) + '末尾不能丢失。';
  const controller = new AbortController();
  let signal;
  fetchImpl = async (url, options) => {
    assert.equal(url, 'https://example.org/page');
    signal = options.signal;
    return new Response(text, { headers: { 'Content-Type': 'text/plain' } });
  };
  const result = await search.fetchWebPage('https://example.org/page', { maxChars: Infinity, abortSignal: controller.signal });
  assert.equal(result.text, text);
  assert.equal(result.url, 'https://example.org/page');
  controller.abort();
  assert.equal(signal.aborted, true);
  await assert.rejects(search.fetchWebPage('file:///tmp/private'), /unsupported protocol/);
});

test('Bing retains real HTTP(S) links without character-specific domain rewriting or filtering', async () => {
  fetchImpl = async () => new Response('<li class="b_algo"><a href="https://baidu.com/reference?x=1&amp;y=2">Source</a><p>Original snippet</p></li><li class="b_algo"><a href="javascript:alert(1)">Invalid</a></li>');
  const results = await search.SOURCES.bing.search('任意作品', 'zh');
  assert.deepEqual(results, [{ title: 'Source', snippet: 'Original snippet', url: 'https://baidu.com/reference?x=1&y=2', source: 'bing' }]);
});

test('general search keeps cultural source order independently of provider completion order', async () => {
  const originals = Object.fromEntries(Object.entries(search.SOURCES).map(([id, source]) => [id, source.search]));
  try {
    for (const [id, source] of Object.entries(search.SOURCES)) source.search = async query => {
      assert.equal(query, '任意查询');
      return [{ title: id, url: `https://${id}.example/`, snippet: id }];
    };
    const result = await search.searchWeb({ query: '任意查询', fanworkSphere: 'east-asian-jp' });
    assert.deepEqual(result.results.map(row => row.source), ['bangumi', 'moegirl', 'wikipedia', 'bing']);
    assert.deepEqual(result.sourceDetails.map(row => row.source), search.sourcePriority('east-asian-jp', 'zh'));
    assert.equal(typeof search.SOURCES.wikipedia.fetchPage, 'function', 'cultural origin detection still reads Wikipedia');
    assert.equal(search.searchCharacter, undefined);
    assert.equal(search.fetchBestPage, undefined);
  } finally {
    for (const [id, fn] of Object.entries(originals)) search.SOURCES[id].search = fn;
  }
});


test('native fallback transports the application cultural search language', async () => {
  fetchImpl = async (url, options) => {
    assert.equal(new URL(url).hostname, 'www.bing.com');
    assert.equal(new URL(url).searchParams.get('setlang'), 'ja-JP');
    assert.equal(options.headers['Accept-Language'], 'ja-JP');
    return new Response('');
  };
  await search.SOURCES.bing.search('任意查询', 'zh-CN', {searchLanguage:'ja-JP',fanworkSphere:'east-asian-jp'});
});

test('source directions preserve the query and only add the chosen site constraint', async () => {
  const query = '达妮娅 "鸣潮 / DLC版" -"后日谈" lang:ja';
  for (const [source, domain] of [['fandom', 'fandom.com'], ['biligame', 'wiki.biligame.com'], ['bangumi', 'bgm.tv']]) {
    let calls = 0;
    fetchImpl = async (url, options) => {
      calls++;
      const request = new URL(url);
      assert.equal(request.searchParams.get('q'), `${query} site:${domain}`);
      assert.equal(request.searchParams.get('setlang'), 'ja-JP');
      assert.equal(options.headers['Accept-Language'], 'ja-JP');
      return new Response('<li class="b_algo"><a href="https://source.example/exact?q=1">Unrelated name retained</a><p>All original qualifiers</p></li>');
    };
    const results = await search.SOURCES[source].search(query, 'ja-JP');
    assert.equal(calls, 1, 'no hidden alias lookup, per-character detail fetch or model call');
    assert.deepEqual(results, [{ title: 'Unrelated name retained', snippet: 'All original qualifiers', url: 'https://source.example/exact?q=1', source }]);
  }
});

test('general source selection reaches a real search without caller-only character metadata', async () => {
  const query = '未知人物 未知作品';
  const sent = [];
  fetchImpl = async url => {
    const request = new URL(url);
    sent.push(request.searchParams.get('q'));
    return new Response('<li class="b_algo"><a href="https://actual.example/page">Actual result</a></li>');
  };
  const result = await search.searchWeb({ query, preferredEngine: 'biligame' });
  assert.ok(sent.includes(`${query} site:wiki.biligame.com`));
  assert.ok(result.results.some(row => row.source === 'biligame' && row.url === 'https://actual.example/page'));
});
