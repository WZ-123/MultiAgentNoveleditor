'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const data = require('../src/main/store/novelData');

test('chapter saves preserve authored text and refuse to replace invalid UTF-8', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-chapter-text-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const name = 'chapter-001.md';
  const metadata = { title: '保留原文' };
  const original = '第一段。\n\n第二段。';
  await data.writeChapterWithMeta(dir, name, original, metadata);
  assert.equal(await data.readChapter(dir, name), original);

  // Literal escapes, deliberate spacing and a valid U+FFFD are all author text.
  const edited = ['第一行\\n\\n第二行', '', '', '', '锟斤拷', '第三行\uFFFD', ''].join('\n');
  const saved = await data.writeChapterWithMeta(dir, name, edited, metadata, { baseContent: original });
  assert.equal(await data.readChapter(dir, name), edited);
  const raw = await fs.readFile(saved.path);
  assert.deepEqual(raw.subarray(-Buffer.byteLength(edited)), Buffer.from(edited));

  const damaged = Buffer.concat([raw, Buffer.from([0xff])]);
  await fs.writeFile(saved.path, damaged);
  await assert.rejects(data.readChapter(dir, name), { code: 'invalid_utf8' });
  await assert.rejects(data.writeChapterWithMeta(dir, name, original, metadata), { code: 'invalid_utf8' });
  assert.deepEqual(await fs.readFile(saved.path), damaged);
});
