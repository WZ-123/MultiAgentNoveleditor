'use strict';
const assert = require('node:assert/strict');
const { parseDuckDuckGoResults } = require('../src/main/import/searchEngine');
const html = `<a href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fen.wikipedia.org%2Fwiki%2FAlex_Vale&amp;rut=source" class="result__a">Alex &amp; Vale</a>
<a class="result__snippet">First real source.</a>
<a class="result__a" href="javascript:alert(1)">Invalid source</a><a class="result__snippet">Cannot attach to previous source.</a>
<a class="result__a">Missing target</a>
<a class='result__a' href='https://example.org/character?x=1&amp;y=2'>Second source</a><a href="/snippet" class="result__snippet">Second quote.</a>`;
const rows = parseDuckDuckGoResults(html);
assert.equal(rows.length, 2);
assert.deepEqual(rows[0], { title: 'Alex & Vale', snippet: 'First real source.', url: 'https://en.wikipedia.org/wiki/Alex_Vale', source: 'duckduckgo' });
assert.equal(rows[1].url, 'https://example.org/character?x=1&y=2'); assert.equal(rows[1].snippet, 'Second quote.');
assert.equal(parseDuckDuckGoResults('<a class="result__a" href="https://baidu.com/reference">Public source</a>')[0].url, 'https://baidu.com/reference', 'transport does not reject a source using a character-specific domain blacklist');
console.log('TEST_PASS real target URLs, redirect/entity decoding, invalid-target rejection and result/snippet ownership');
