'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const data = require('../src/main/store/novelData');
const search = require('../src/main/search/searchEngine');
const tx = require('../src/main/store/projectTransactions');
const { writeJson } = require('../src/main/store/jsonStore');
const structure = { version: 2, volumes: [
  { id: 'v1', name: '卷一', sections: [{ id: 's1', name: '节一', chapterFiles: ['chapter-001.md'] }] },
  { id: 'v2', name: '卷二', sections: [{ id: 's2', name: '节二', chapterFiles: ['chapter-002.md'] }] },
] };
let failed = 0, passed = 0;
async function check(name, fn) { try { await fn(); passed++; console.log('PASS', name); } catch (e) { failed++; console.error('FAIL', name, e.stack); } }
(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-structure-search-'));
  async function fixture(name) {
    const dir = path.join(root, name); require('../src/main/store/paths').ensureNovelLayout(dir);
    await writeJson(path.join(dir, 'novel.json'), { id: name, title: name, structure });
    await data.writeChapterWithMeta(dir, 'chapter-001.md', '原正文', { volume: 1, section: 1 });
    await data.writeChapterWithMeta(dir, 'chapter-002.md', '其他卷正文', { volume: 2, section: 1 });
    return dir;
  }
  const request = (extra = {}) => ({ volumeId: 'v1', baseStructure: structure, chapterFiles: ['chapter-001.md'], confirmed: true, commandId: 'delete-test', ...extra });
  try {
    await check('confirmed volume delete commits files, tree, snapshots and idempotent receipt', async () => {
      const dir = await fixture('normal'); const r = await data.deleteStructure(dir, request());
      assert.deepEqual(r.deletedFiles, ['chapter-001.md']);
      await assert.rejects(fs.access(path.join(dir, 'chapters/chapter-001.md')));
      assert.equal(await data.readChapter(dir, 'chapter-002.md'), '其他卷正文');
      assert.equal(JSON.parse(await fs.readFile(path.join(dir, 'novel.json'))).structure.volumes[0].id, 'v2');
      assert.equal((await data.listChapterRevisions(dir, 'chapter-001.md')).some(r => r.source === 'delete'), true);
      assert.deepEqual(await data.deleteStructure(dir, request()), r);
      await assert.rejects(data.deleteStructure(dir, request({ volumeId: 'v2' })), /command|命令/);
    });
    await check('cancel, stale structure and mismatched chapter set never delete', async () => {
      const dir = await fixture('conflict');
      await assert.rejects(data.deleteStructure(dir, request({ confirmed: false })));
      await assert.rejects(data.deleteStructure(dir, request({ chapterFiles: ['chapter-002.md'] })));
      await assert.rejects(data.deleteStructure(dir, request({ baseStructure: { ...structure, version: 1 } })));
      assert.equal(await data.readChapter(dir, 'chapter-001.md'), '原正文');
    });
    await check('section deletion and empty volume commit without touching another section', async () => {
      const dir = await fixture('section'); await data.deleteStructure(dir, request({ sectionId: 's1' }));
      let meta = JSON.parse(await fs.readFile(path.join(dir, 'novel.json')));
      assert.deepEqual(meta.structure.volumes[0].sections, []);
      await data.deleteStructure(dir, request({ baseStructure: meta.structure, chapterFiles: [], commandId: 'empty' }));
      assert.equal(await data.readChapter(dir, 'chapter-002.md'), '其他卷正文');
    });
    await check('multi-section volume deletes its complete membership; empty section can be removed', async () => {
      const dir = await fixture('multi'); const base = structuredClone(structure);
      base.volumes[0].sections.push({ id: 's-extra', name: '第二节', chapterFiles: ['chapter-003.md', 'chapter-004.md'] });
      base.volumes[1].sections.push({ id: 'empty-section', name: '空节', chapterFiles: [] });
      await writeJson(path.join(dir, 'novel.json'), { id: 'multi', structure: base });
      await data.writeChapter(dir, 'chapter-003.md', '第三章'); await data.writeChapter(dir, 'chapter-004.md', '第四章');
      const r = await data.deleteStructure(dir, request({ baseStructure: base, chapterFiles: ['chapter-001.md', 'chapter-003.md', 'chapter-004.md'] }));
      assert.deepEqual((await data.listChapters(dir)).map(c => c.name), ['chapter-002.md']);
      await data.deleteStructure(dir, request({ volumeId: 'v2', sectionId: 'empty-section', baseStructure: r.structure, chapterFiles: [], commandId: 'empty-section' }));
      assert.equal(await data.readChapter(dir, 'chapter-002.md'), '其他卷正文');
    });
    await check('failure after deletes rolls back files, structure, revisions and receipts', async () => {
      const dir = await fixture('rollback'); const original = tx.writeFile;
      tx.writeFile = async (file, ...args) => { if (file === path.join(dir, 'novel.json')) throw new Error('injected meta failure'); return original(file, ...args); };
      try { await assert.rejects(data.deleteStructure(dir, request()), /injected/); } finally { tx.writeFile = original; }
      assert.equal(await data.readChapter(dir, 'chapter-001.md'), '原正文');
      assert.deepEqual(JSON.parse(await fs.readFile(path.join(dir, 'novel.json'))).structure, structure);
      assert.equal((await data.listChapterRevisions(dir, 'chapter-001.md')).length, 0);
      await data.deleteStructure(dir, request());
    });
    await check('interrupted transaction recovers before next read in a new process', async () => {
      const dir = await fixture('restart');
      const script = `const data = require(${JSON.stringify(require.resolve('../src/main/store/novelData'))});
        const tx = require(${JSON.stringify(require.resolve('../src/main/store/projectTransactions'))});
        const original = tx.writeFile;
        tx.writeFile = async (file, ...args) => { if (file === ${JSON.stringify(path.join(dir, 'novel.json'))}) process.exit(73); return original(file, ...args); };
        data.deleteStructure(${JSON.stringify(dir)}, ${JSON.stringify(request())}).catch(e => { console.error(e); process.exit(2); });`;
      const child = require('node:child_process').spawnSync(process.execPath, ['-e', script]);
      assert.equal(child.status, 73, child.stderr.toString());
      // Domain read acquires the existing project boundary and rolls back the unfinished journal.
      assert.equal(await data.readChapter(dir, 'chapter-001.md'), '原正文');
      assert.deepEqual(JSON.parse(await fs.readFile(path.join(dir, 'novel.json'))).structure, structure);
      await data.deleteStructure(dir, request());
    });
    await check('deletion generation and files recover together at applied and committed boundaries', async () => {
      for (const phase of ['applied', 'committed']) {
        const dir = await fixture('generation-crash-' + phase);
        const before = await data.readChapterWithMeta(dir, 'chapter-001.md');
        const script = `const atomic=require(${JSON.stringify(require.resolve('../src/main/store/atomicFile'))});
          const original=atomic.rawAtomicWriteFile;
          atomic.rawAtomicWriteFile=async(file,value,options)=>{const result=await original(file,value,options);
            if(file.includes('/.mana/transactions/')){const tx=JSON.parse(String(value)),last=tx.entries?.at(-1);
              if(${JSON.stringify(phase)}==='applied'&&tx.state==='writing'&&last?.relative==='.mana/chapter-delete-receipts.json'&&last.state==='applied')process.exit(81);
              if(${JSON.stringify(phase)}==='committed'&&tx.state==='committed')process.exit(82);
            }return result;};
          require(${JSON.stringify(require.resolve('../src/main/store/novelData'))}).deleteStructure(${JSON.stringify(dir)},${JSON.stringify(request())}).catch(e=>{console.error(e);process.exit(2)});`;
        const child = require('node:child_process').spawnSync(process.execPath, ['-e', script], { timeout: 20000 });
        assert.equal(child.status, phase === 'applied' ? 81 : 82, child.stderr.toString());
        const recovered = await data.readChapterWithMeta(dir, 'chapter-001.md');
        if (phase === 'applied') {
          assert.equal(recovered.content, before.content);assert.equal(recovered.generation, before.generation);
          assert.deepEqual(JSON.parse(await fs.readFile(path.join(dir, 'novel.json'))).structure, structure);
        } else {
          assert.equal(recovered.exists, false);assert.notEqual(recovered.generation, before.generation);
          await data.writeChapterWithMeta(dir, 'chapter-001.md', before.content, { volume: 1, section: 1 }, { expectedExists: false });
          await assert.rejects(data.writeChapterWithMeta(dir, 'chapter-001.md', '旧资源草稿', {}, { expectedExists: true, baseContent: before.content, expectedGeneration: before.generation }), e => e.code === 'chapter_generation_conflict');
          const retry = await data.deleteStructure(dir, request());assert.equal(retry.commandId, 'delete-test');
          assert.equal(await data.readChapter(dir, 'chapter-001.md'), before.content);
        }
        console.log('RECOVERY_READBACK', JSON.stringify({ phase, childExit: child.status,
          recoveredExists: recovered.exists, recoveredContent: recovered.content,
          beforeGeneration: before.generation, recoveredGeneration: recovered.generation,
          volumeCount: JSON.parse(await fs.readFile(path.join(dir, 'novel.json'))).structure.volumes.length }));
      }
    });
    await check('concurrent structural writer is serialized and stale confirmed target is rejected', async () => {
      const dir = await fixture('concurrent');
      const newer = structuredClone(structure); newer.volumes[0].sections[0].chapterFiles.push('chapter-003.md');
      let release, entered; const ready = new Promise(r => { entered = r; });
      const writer = tx.transaction(dir, async () => { entered(); await new Promise(r => { release = r; }); await data.writeChapterWithMeta(dir, 'chapter-003.md', '并发新正文', { volume: 1, section: 1 }); await writeJson(path.join(dir, 'novel.json'), { id: 'concurrent', structure: newer }); });
      await ready; const deletion = data.deleteStructure(dir, request()); release(); await writer;
      await assert.rejects(deletion, /结构已变化/);
      assert.equal(await data.readChapter(dir, 'chapter-001.md'), '原正文');
      assert.equal(await data.readChapter(dir, 'chapter-003.md'), '并发新正文');
    });
    await check('legacy tree deletion validates the reconstructed membership before upgrading', async () => {
      const dir = await fixture('legacy'); const legacy = { volumes: [{ name: '旧卷', sections: [{ name: '旧节' }] }] };
      await writeJson(path.join(dir, 'novel.json'), { id: 'legacy', structure: legacy });
      const { restoreNovelStructure, serializeNovelStructure } = await import('../src/components/novelStructure.mjs');
      const base = serializeNovelStructure({ volumes: restoreNovelStructure(legacy, await data.listChapterMetas(dir)) });
      await data.deleteStructure(dir, { ...request(), volumeId: 'vol-0', sectionId: 'sec-0-0', baseStructure: base });
      assert.equal(await data.readChapter(dir, 'chapter-002.md'), '其他卷正文');
    });
    await check('v2 unowned external file is recovered without numeric reassignment; legacy still restores', async () => {
      const { restoreNovelStructure } = await import('../src/components/novelStructure.mjs');
      const ch = { fileName: 'external.md', volume: 1, section: 1 };
      const volumes = restoreNovelStructure({ version: 2, volumes: [structure.volumes[1]] }, [ch]);
      assert.equal(volumes[0].sections[0].chapters.length, 0);
      assert.equal(volumes[0].sections[1].name, '未分组章节');
      assert.equal(restoreNovelStructure({ volumes: [structure.volumes[1]] }, [ch])[0].sections[0].chapters.length, 1);
    });
    await check('editor matching, full-text search and disk replacement resolve the same original span', async () => {
      const { collectPreferredTextMatches } = await import('../src/domain/textMatch.mjs');
      const dir = await fixture('normalized-match');
      const file = 'chapter-001.md';
      const original = '引号前缀。她说：　“今夜先别走。”后续不变。';
      const query = '她说: "今夜先别走。"';
      await data.writeChapter(dir, file, original);
      const preview = collectPreferredTextMatches(original, query);
      assert.equal(preview.matches.length, 1);
      const { start, end } = preview.matches[0];
      const result = await search.searchNovel(dir, query, { categories: ['chapters'] });
      const hits = result.results.filter(hit => hit.type === 'chapter_content');
      assert.equal(hits.length, 1);
      assert.deepEqual([hits[0].target.startOffset, hits[0].target.endOffset], [start, end]);
      assert.equal(original.slice(start, end), '她说：　“今夜先别走。”');
      await data.replaceChapterText(dir, file, query, '新句');
      assert.equal(await data.readChapter(dir, file), original.slice(0, start) + '新句' + original.slice(end));
    });
    await check('search distinguishes complete empty, partial unreadable resources and total failure', async () => {
      const originals = { listChapters: data.listChapters, readChapter: data.readChapter, listChapterMetas: data.listChapterMetas, listCharacters: data.listCharacters };
      try {
        data.listChapters = async () => [{ name: 'chapter-001.md' }, { name: 'chapter-002.md' }];
        data.listChapterMetas = async () => [];
        data.readChapter = async (_dir, name) => { if (name === 'chapter-001.md') throw Object.assign(new Error('denied'), { code: 'EACCES' }); return '命中正文'; };
        const r = await search.searchNovel(root, '命中', { categories: ['chapters'] });
        assert.equal(r.status, 'partial'); assert.ok(r.results.length); assert.equal(r.failures[0].resource, 'chapter-001.md'); assert.equal(r.failures[0].code, 'EACCES');
        data.listCharacters = async () => { throw new Error('损坏角色库'); };
        const bad = await search.searchNovel(root, '命中', { categories: ['characters'] });
        assert.equal(bad.status, 'failed'); assert.equal(bad.results.length, 0);
        data.readChapter = async () => { throw new Error('全部正文不可读'); };
        data.listChapterMetas = async () => { throw new Error('标题不可读'); };
        assert.equal((await search.searchNovel(root, '命中', { categories: ['chapters'] })).status, 'failed');
        data.listCharacters = async () => [];
        assert.equal((await search.searchNovel(root, '无匹配', { categories: ['characters'] })).status, 'complete');
      } finally { Object.assign(data, originals); }
    });
  } finally { await fs.rm(root, { recursive: true, force: true }); }
  console.log(`TEST_SUMMARY ${passed}/${passed + failed} passed, ${failed} failed`); if (failed) process.exitCode = 1;
})();
