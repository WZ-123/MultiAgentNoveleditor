'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const novels = require('../src/main/store/novels');
const data = require('../src/main/store/novelData');
const search = require('../src/main/search/searchEngine');
const resources = require('../src/main/mcp/novelResources');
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
  const originalUserDataRoot = process.env.MANA_USER_DATA_ROOT;
  process.env.MANA_USER_DATA_ROOT = path.join(root, 'user-data');
  async function fixture(name) {
    const dir = path.join(root, name); require('../src/main/store/paths').ensureNovelLayout(dir);
    await writeJson(path.join(dir, 'novel.json'), { id: name, title: name, structure });
    await data.writeChapterWithMeta(dir, 'chapter-001.md', '原正文', { volume: 1, section: 1 });
    await data.writeChapterWithMeta(dir, 'chapter-002.md', '其他卷正文', { volume: 2, section: 1 });
    return dir;
  }
  const request = (extra = {}) => ({ volumeId: 'v1', baseStructure: structure, chapterFiles: ['chapter-001.md'], confirmed: true, commandId: 'delete-test', ...extra });
  try {
    const one = 'chapter-001.md', two = 'chapter-002.md';
    const chapterLog = dir => path.join(dir, '.mana', 'chapter-delete-receipts.json');
    const structureLog = dir => path.join(dir, '.mana', 'structure-delete-receipts.json');
    const remove = (dir, name, commandId) => data.deleteChapter(dir, name, { confirmed: true, commandId });
    await check('a delete command belongs to one file even after a same-byte recreation', async () => {
      const dir = await fixture('command-target');
      const receipt = await remove(dir, one, 'original');
      await assert.rejects(remove(dir, two, 'original'), /命令|command/);
      await data.writeChapterWithMeta(dir, one, '原正文', { volume: 1, section: 1 });
      assert.deepEqual(await remove(dir, one, 'original'), receipt);
      assert.equal(await data.readChapter(dir, one), '原正文');
      assert.equal(await data.readChapter(dir, two), '其他卷正文');
      await remove(dir, 'chapter-999.md', 'missing');
      await assert.rejects(remove(dir, two, 'missing'), /命令|command/);
    });
    await check('parallel deletes in one project transaction keep both generations', async () => {
      const dir = await fixture('nested-deletes');
      await tx.transaction(dir, () => Promise.all([remove(dir, one, 'first'), remove(dir, two, 'second')]));
      assert.equal((await data.readChapterWithMeta(dir, one)).generation, 'deleted:first');
      assert.equal((await data.readChapterWithMeta(dir, two)).generation, 'deleted:second');
    });
    await check('a stale generation cannot legitimize an old draft or be silently repaired', async () => {
      const dir = await fixture('ledger-conflict');
      const before = await data.readChapterWithMeta(dir, one);
      const raw = await fs.readFile(path.join(dir, 'chapters', one));
      const receipt = await remove(dir, one, 'original');
      await fs.writeFile(path.join(dir, 'chapters', one), raw);
      const ledger = JSON.parse(await fs.readFile(chapterLog(dir)));
      for (const invalid of [
        { ...ledger, generations: { [one]: 'initial' } },
        { ...ledger, generations: { [one]: 'deleted:other' } },
        { ...ledger, generations: { [two]: 'deleted:original' } },
        { ...ledger, generations: [] }, { ...ledger, schemaVersion: 2 },
        { receipts: [receipt, receipt] }, { receipts: [{ ...receipt, deleted: 'false' }] },
        { receipts: [{ ...receipt, name: '../chapter-001.md' }] }, { receipts: [null] }, {}, null, [],
      ]) {
        const bytes = JSON.stringify(invalid);
        await fs.writeFile(chapterLog(dir), bytes);
        await assert.rejects(data.writeChapterWithMeta(dir, one, '旧草稿', before.metadata, { expectedGeneration: before.generation, baseContent: before.content }));
        await assert.rejects(data.readChapterWithMeta(dir, one));
        await assert.rejects(data.listChapterMetas(dir));
        await assert.rejects(remove(dir, one, 'original'));
        await assert.rejects(remove(dir, two, 'later'));
        assert.equal(await fs.readFile(chapterLog(dir), 'utf8'), bytes);
        assert.deepEqual(await fs.readFile(path.join(dir, 'chapters', one)), raw);
        assert.equal(await data.readChapter(dir, two), '其他卷正文');
      }
    });
    await check('neither deletion ledger accepts external links, including for replay', async () => {
      const dir = await fixture('foreign-ledger');
      await data.deleteStructure(dir, request());
      for (const file of [chapterLog(dir), structureLog(dir)]) {
        const foreign = file + '.external';
        await fs.rename(file, foreign);
        const bytes = await fs.readFile(foreign);
        for (const link of [fs.link, fs.symlink]) {
          await link(foreign, file);
          if (file === chapterLog(dir)) {
            await assert.rejects(data.readChapterWithMeta(dir, one));
            await assert.rejects(remove(dir, two, 'later'));
          }
          await assert.rejects(data.deleteStructure(dir, request()));
          assert.deepEqual(await fs.readFile(foreign), bytes);
          await fs.unlink(file);
        }
        await fs.rename(foreign, file);
      }
    });
    await check('a fresh volume delete cannot reuse a single-chapter receipt', async () => {
      for (const deleted of [true, false]) {
        const dir = await fixture('child-command-' + deleted);
        const file = path.join(dir, 'chapters', one);
        const bytes = await fs.readFile(file);
        if (!deleted) await fs.unlink(file);
        assert.equal((await remove(dir, one, 'delete-test:' + one)).deleted, deleted);
        await fs.writeFile(file, bytes);
        await assert.rejects(data.deleteStructure(dir, request()), /命令|command/);
        assert.deepEqual(await fs.readFile(file), bytes);
        assert.deepEqual(JSON.parse(await fs.readFile(path.join(dir, 'novel.json'))).structure, structure);
        await assert.rejects(fs.stat(structureLog(dir)), { code: 'ENOENT' });
      }
    });
    await check('legacy deletes, latest successful generation, pruned commands and extensions survive', async () => {
      const dir = await fixture('ledger-history');
      const old = { name: one, commandId: 'old', deleted: true };
      const latest = { ...old, commandId: 'latest' };
      const legacy = { extension: { v: true }, receipts: [old, latest, { name: one, commandId: 'missing', deleted: false }] };
      await fs.writeFile(chapterLog(dir), JSON.stringify(legacy));
      assert.equal((await data.readChapterWithMeta(dir, one)).generation, 'deleted:latest');
      assert.deepEqual(await remove(dir, one, 'old'), old);
      assert.deepEqual(JSON.parse(await fs.readFile(chapterLog(dir))), legacy);
      await remove(dir, 'chapter-999.md', 'later');
      const ledger = JSON.parse(await fs.readFile(chapterLog(dir)));
      assert.deepEqual(ledger.extension, legacy.extension);
      assert.equal(ledger.generations[one], 'deleted:latest');
      await fs.writeFile(chapterLog(dir), JSON.stringify({ ...ledger, receipts: [] }));
      await assert.rejects(remove(dir, one, 'latest'), /命令|command/);
      await assert.rejects(remove(dir, two, 'latest'), /命令|command/);
      assert.equal((await data.listChapterMetas(dir))[0].generation, 'deleted:latest');
    });
    await check('structure replay checks the recorded target and preserves ledger extensions', async () => {
      const dir = await fixture('structure-log');
      await fs.writeFile(structureLog(dir), JSON.stringify({ receipts: [], extension: 7 }));
      const receipt = await data.deleteStructure(dir, request());
      const ledger = JSON.parse(await fs.readFile(structureLog(dir)));
      assert.equal(ledger.extension, 7);
      for (const invalid of [
        { ...ledger, schemaVersion: 2 }, { receipts: [receipt, receipt] },
        { receipts: [{ ...receipt, volumeId: 'v2' }] }, { receipts: [{ ...receipt, removedFiles: [two] }] },
        { receipts: [{ ...receipt, deletedFiles: [] }] }, { receipts: [{ ...receipt, structure }] },
      ]) {
        await fs.writeFile(structureLog(dir), JSON.stringify(invalid));
        await assert.rejects(data.deleteStructure(dir, request()));
        assert.deepEqual(JSON.parse(await fs.readFile(structureLog(dir))), invalid);
      }
    });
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
    await check('volume deletion survives concurrent title and chapter naming saves', async () => {
      const id = 'settings-race';
      const dir = await fixture(id);
      await novels.createNovel({ title: id, dir });
      const metaFile = path.join(dir, 'novel.json');
      const title = '删除期间保存的新标题';
      const chapterNaming = { rule: 'Chapter {n}', separator: ' - ' };
      const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
      const bounded = async (promise, label) => {
        let timer;
        try {
          return await Promise.race([promise, new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error(`Timed out waiting for ${label}`)), 5000);
          })]);
        } finally { clearTimeout(timer); }
      };
      const deleteAtMeta = deferred(), deleteRelease = deferred();
      const titleAtProjectGate = deferred(), titleAtWrite = deferred();
      const originalWrite = tx.writeFile, originalExclusive = tx.exclusive;
      let deleting = true, captureProjectGate = false;
      tx.writeFile = async (file, value, ...args) => {
        if (file === metaFile) {
          const meta = JSON.parse(String(value));
          if (meta.title === title) titleAtWrite.resolve();
          else if (deleting) {
            deleteAtMeta.resolve();
            await deleteRelease.promise;
          }
        }
        return originalWrite(file, value, ...args);
      };
      tx.exclusive = (root, fn) => {
        if (captureProjectGate && root === dir) titleAtProjectGate.resolve();
        return originalExclusive(root, fn);
      };
      try {
        const deletion = data.deleteStructure(dir, request());
        await bounded(deleteAtMeta.promise, 'volume deletion metadata write');
        captureProjectGate = true;
        const titleSave = novels.saveNovelMeta(id, { title });
        const namingSave = novels.setChapterNamingRule(id, chapterNaming.rule, chapterNaming.separator);
        await bounded(Promise.race([titleAtProjectGate.promise, titleAtWrite.promise]), 'title save to reach the project boundary');
        captureProjectGate = false;
        deleting = false;
        deleteRelease.resolve();
        await deletion;
        await Promise.all([titleSave, namingSave]);
        const saved = JSON.parse(await fs.readFile(metaFile, 'utf8'));
        assert.deepEqual(saved.structure.volumes.map(volume => volume.id), ['v2']);
        assert.equal(saved.title, title);
        assert.deepEqual(saved.chapterNaming, chapterNaming);
        await assert.rejects(fs.access(path.join(dir, 'chapters/chapter-001.md')));
        assert.equal((await novels.listNovels()).find(entry => entry.id === id).title, title);
      } finally {
        deleting = false;
        deleteRelease.resolve();
        tx.writeFile = originalWrite;
        tx.exclusive = originalExclusive;
      }
    });
    await check('legacy tree deletion validates the reconstructed membership before upgrading', async () => {
      const dir = await fixture('legacy'); const legacy = { volumes: [{ name: '旧卷', sections: [{ name: '旧节' }] }] };
      await writeJson(path.join(dir, 'novel.json'), { id: 'legacy', structure: legacy });
      const { restoreNovelStructure, serializeNovelStructure } = await import('../src/domain/novelStructure.mjs');
      const base = serializeNovelStructure({ volumes: restoreNovelStructure(legacy, await data.listChapterMetas(dir)) });
      await data.deleteStructure(dir, { ...request(), volumeId: 'vol-0', sectionId: 'sec-0-0', baseStructure: base });
      assert.equal(await data.readChapter(dir, 'chapter-002.md'), '其他卷正文');
    });
    await check('v2 unowned external file is recovered without numeric reassignment; legacy still restores', async () => {
      const { restoreNovelStructure } = await import('../src/domain/novelStructure.mjs');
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
    await check('searchNovel reads legacy raw timeline aliases without normalizing disk records', async () => {
      const dir = await fixture('legacy-timeline-search');
      const records = [
        { id: 'legacy-event', ts: '2001-02-03T04:05:06.000Z', event: '旧正文中的钟楼暗号', involvedCharacters: ['旧参与者'] },
        { id: 'legacy-title', ts: '2002-03-04T05:06:07.000Z', title: '旧标题中的渡口' },
        { id: 'legacy-masked', ts: '2003-04-05T06:07:08.000Z', event: '被遮盖的旧正文', description: '', involvedCharacters: ['被遮盖的旧参与者'], participants: [] },
        { id: 'legacy-incomplete', ts: '2004-05-06T07:08:09.000Z', event: '仍可读取的旧事件', involvedCharacters: { incomplete: true } },
      ];
      const raw = `${records.map(record => JSON.stringify(record)).join('\n')}\n`;
      const file = path.join(dir, 'timeline/events.jsonl');
      await fs.writeFile(file, raw, 'utf8');

      const body = await search.searchNovel(dir, '钟楼暗号', { categories: ['timeline'] });
      assert.equal(body.status, 'complete'); assert.equal(body.failures.length, 0); assert.equal(body.results.length, 1);
      assert.equal(body.results[0].type, 'timeline_event'); assert.equal(body.results[0].matchField, 'title');
      assert.equal(body.results[0].snippet, '旧正文中的钟楼暗号'); assert.deepEqual(body.results[0].target, { type: 'timeline' });

      const title = await search.searchNovel(dir, '渡口', { categories: ['timeline'] });
      assert.equal(title.status, 'complete'); assert.equal(title.results.length, 1); assert.equal(title.results[0].snippet, '旧标题中的渡口');

      const participant = await search.searchNovel(dir, '旧参与者', { categories: ['timeline'] });
      assert.equal(participant.status, 'complete'); assert.equal(participant.results.length, 1);
      assert.equal(participant.results[0].matchField, 'participants'); assert.equal(participant.results[0].snippet, '旧参与者');

      for (const query of ['被遮盖的旧正文', '被遮盖的旧参与者']) {
        const masked = await search.searchNovel(dir, query, { categories: ['timeline'] });
        assert.equal(masked.status, 'complete'); assert.deepEqual(masked.results, []); assert.deepEqual(masked.failures, []);
      }
      const incomplete = await search.searchNovel(dir, '仍可读取', { categories: ['timeline'] });
      assert.equal(incomplete.status, 'complete'); assert.equal(incomplete.results.length, 1); assert.deepEqual(incomplete.failures, []);
      assert.equal(await fs.readFile(file, 'utf8'), raw);

      await fs.appendFile(file, `${JSON.stringify({ id: 'legacy-null', ts: '2005-06-07T08:09:10.000Z', event: '空值坏记录', description: null, participants: null })}\n`, 'utf8');
      const malformed = await search.searchNovel(dir, '钟楼暗号', { categories: ['timeline'] });
      assert.equal(malformed.status, 'partial'); assert.equal(malformed.results.length, 1);
      assert.equal(malformed.results[0].snippet, '旧正文中的钟楼暗号');
      assert.equal(malformed.failures.length, 1); assert.match(JSON.stringify(malformed.failures[0]), /\b5\b/);
    });
    await check('chapter searches recover once, read naming once and retain recovery failures', async () => {
      const dir = await fixture('chapter-search-reads');
      const meta = path.join(dir, 'novel.json');
      const cfg = { id: 'chapter-search-reads', chapterNaming: { rule: '序{n}', separator: '—' } };
      await writeJson(meta, cfg);
      const count = 3;
      for (let j = 0; j < count; j++) {
        await tx.transaction(dir, async () => ({ j }), { id: 'manual-draft:fixture-' + j, fingerprint: 'test-' + j });
      }
      // The OS temp directory can be an alias (e.g. /var → /private/var).
      // Count every read through either spelling, including duplicate reads.
      const canonicalDir = tx.canonicalRoot(dir);
      const pathsFor = (...parts) => [dir, canonicalDir].map(root => path.join(root, ...parts));
      const metaFiles = new Set(pathsFor('novel.json'));
      const ledgerFiles = new Set(pathsFor('.mana', 'chapter-delete-receipts.json'));
      const journalDir = path.join(canonicalDir, '.mana', 'transactions');
      // First access to assets may create an index with its own write receipts.
      const existing = new Set((await fs.readdir(journalDir)).flatMap(name => pathsFor('.mana', 'transactions', name)));
      const read = fs.readFile;
      let receipts = 0, configs = 0, ledgers = 0;
      fs.readFile = async (file, ...args) => {
        if (existing.has(file)) receipts++;
        if (metaFiles.has(file)) configs++;
        if (ledgerFiles.has(file)) ledgers++;
        return read(file, ...args);
      };
      try {
        assert.equal((await search.searchChapterContent(dir, '正文', 10)).length, 2);
        assert.deepEqual([receipts, configs], [count, 0]);
        const resource = await resources.readResource({ id: cfg.id, dir }, 'chapter:chapter-001.md');
        assert.equal(resource.content, '原正文');
        assert.equal(ledgers, 0);
        receipts = 0;
        assert.equal((await search.searchChapterNames(dir, '序', 10)).length, 2);
        assert.deepEqual([receipts, configs], [count, 1]);
        receipts = configs = 0;
        const result = await search.searchNovel(dir, '正文', { categories: ['chapters'] });
        assert.equal(result.status, 'complete');
        assert.deepEqual([receipts, configs], [count, 1]);
        receipts = configs = 0;
        const empty = await tx.transaction(dir, () => search.searchNovel(dir, '无匹配'));
        assert.deepEqual(empty, { status: 'complete', results: [], failures: [] });
        assert.deepEqual([receipts, configs], [count, 1]);
      } finally { fs.readFile = read; }
      await fs.writeFile(meta, '{bad naming');
      const fallback = await search.searchChapterNames(dir, 'chapter-001', 10);
      assert.equal(fallback[0].title, 'chapter-001.md');
      await fs.writeFile(meta, JSON.stringify({ ...cfg, chapterNaming: { rule: '新名{cn}' } }));
      assert.equal((await search.searchChapterNames(dir, '新名', 10)).length, 2);
      await fs.writeFile(path.join(journalDir, (await fs.readdir(journalDir))[0]), '{bad receipt');
      const failure = await search.searchNovel(dir, '无匹配', { categories: ['chapters', 'world'] });
      assert.equal(failure.status, 'failed');
      assert.deepEqual(failure.failures.map(item => item.scope), ['chapterContent', 'chapterNames', 'world']);
      assert.deepEqual(await search.searchNovel(dir, '无匹配', { categories: [] }), { status: 'complete', results: [], failures: [] });
      assert.equal((await search.searchNovel(dir, '   ')).status, 'complete');
    });

    await check('chapter absence stays distinct from empty editor drafts and existing empty resources', async () => {
      const dir = await fixture('chapter-empty');
      const entry = { id: 'chapter-empty', dir };
      const name = 'chapter-旧章.md';
      assert.equal(await data.readChapter(dir, name), '');
      assert.equal(await data.readChapterRaw(dir, name), '');
      assert.equal((await data.readChapterWithMeta(dir, name)).exists, false);
      assert.equal(await data.readChapterMeta(dir, name), null);
      await assert.rejects(resources.readResource(entry, 'chapter:' + name), { code: 'ENOENT' });
      await data.writeChapterWithMeta(dir, name, '', { title: '无正文' });
      assert.equal((await resources.readResource(entry, 'chapter:' + name)).content, '');
      assert.equal((await data.readChapterWithMeta(dir, name)).exists, true);
      assert.match(await data.readChapterRaw(dir, name), /无正文/);
    });
    await check('chapter headings respect the 4096 byte limit and reject incomplete UTF-8 only at EOF', async () => {
      const dir = await fixture('chapter-boundary');
      const name = 'chapter-001.md';
      const file = path.join(dir, 'chapters', name);
      const head = Buffer.concat([Buffer.from('# OK\n'.padEnd(4095)), Buffer.from('界')]);
      await fs.writeFile(file, Buffer.concat([head, Buffer.from([255])]));
      assert.equal((await data.listChapterMetas(dir))[0].title, 'OK');
      await assert.rejects(data.readChapter(dir, name), { code: 'invalid_utf8' });
      await fs.writeFile(file, head.subarray(0, 4096));
      await assert.rejects(data.readChapterMeta(dir, name), { code: 'invalid_utf8' });
    });
    await check('a linked chapter directory is rejected before enumeration or creation', async () => {
      const dir = await fixture('linked-folder');
      const other = await fixture('other-folder');
      const chapters = path.join(dir, 'chapters');
      await fs.rename(chapters, chapters + '-original');
      await fs.symlink(path.join(other, 'chapters'), chapters, 'dir');
      await assert.rejects(data.listChapters(dir), { code: 'invalid_resource_name' });
      await assert.rejects(data.writeChapter(dir, 'chapter-new.md', '新章'), { code: 'invalid_resource_name' });
      await assert.rejects(fs.access(path.join(other, 'chapters', 'chapter-new.md')), { code: 'ENOENT' });
    });
    for (const kind of ['symlink', 'link', 'invalid']) {
      await check('chapter reads and mutations reject ' + kind + ' before exposing or replacing the file', async () => {
        const dir = await fixture('chapter-' + kind);
        const other = await fixture('other-' + kind);
        const name = 'chapter-001.md';
        const file = path.join(dir, 'chapters', name);
        const foreign = path.join(other, 'chapters', name);
        const revision = await data.createChapterRevision(dir, name, '历史稿');
        await fs.unlink(file);
        if (kind === 'invalid') await fs.writeFile(file, Buffer.from([255]));
        else await fs[kind](foreign, file);
        const code = kind === 'invalid' ? 'invalid_utf8' : 'invalid_resource_name';
        for (const read of [data.readChapter, data.readChapterRaw, data.readChapterWithMeta, data.readChapterMeta]) {
          await assert.rejects(read(dir, name), { code });
        }
        await assert.rejects(data.listChapterMetas(dir), { code });
        await assert.rejects(data.listChaptersWithDisplay(dir), { code });
        const failures = [];
        assert.equal((await search.searchChapterContent(dir, '正文', 10, failures)).length, 1);
        assert.deepEqual(failures.map(f => [f.resource, f.code]), [[name, code]]);
        await assert.rejects(resources.readResource({ id: 'chapter-' + kind, dir }, 'chapter:' + name), { code });
        await assert.rejects(data.readChapterRevision(dir, name, revision.id), { code });
        await assert.rejects(data.deleteChapter(dir, name, { confirmed: true }), { code });
        await assert.rejects(data.writeChapterWithMeta(dir, name, '重建', {}, { expectedExists: false }), { code });
        await assert.rejects(data.writeChapter(dir, name, '覆盖'), { code });
        assert.equal((await data.listChapterRevisions(dir, name)).length, 1);
        assert.deepEqual(await fs.readFile(file), kind === 'invalid' ? Buffer.from([255]) : await fs.readFile(foreign));
      });
    }
    await check('chapter title failure waits for every started file read', async () => {
      const dir = await fixture('header-failure');
      const open = fs.open;
      let finished = false;
      const denied = Object.assign(new Error('拒绝读取标题'), { code: 'EACCES' });
      fs.open = async (file, ...args) => {
        if (file === path.join(dir, 'chapters/chapter-001.md')) throw denied;
        if (file !== path.join(dir, 'chapters/chapter-002.md')) return open(file, ...args);
        const fd = await open(file, ...args);
        const close = fd.close.bind(fd);
        fd.close = async () => { await close(); finished = true; };
        return fd;
      };
      try {
        await tx.exclusive(dir, async () => {
          await assert.rejects(search.searchChapterNames(dir, '无匹配', 10), error => error === denied);
          assert.equal(finished, true);
        });
        const result = await search.searchNovel(dir, '正文', { categories: ['chapters'] });
        assert.equal(result.status, 'partial');
        assert.equal(result.results.length, 2);
        assert.deepEqual(result.failures.map(item => item.scope), ['chapterNames']);
      } finally { fs.open = open; }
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
        data.listChapters = async () => { throw new Error('目录不可读'); };
        assert.equal((await search.searchNovel(root, '命中', { categories: ['chapters'] })).status, 'partial');
        data.listChapterMetas = async () => { throw new Error('标题不可读'); };
        assert.equal((await search.searchNovel(root, '命中', { categories: ['chapters'] })).status, 'failed');
        data.listCharacters = async () => [];
        assert.equal((await search.searchNovel(root, '无匹配', { categories: ['characters'] })).status, 'complete');
      } finally { Object.assign(data, originals); }
    });
  } finally {
    if (originalUserDataRoot === undefined) delete process.env.MANA_USER_DATA_ROOT;
    else process.env.MANA_USER_DATA_ROOT = originalUserDataRoot;
    await fs.rm(root, { recursive: true, force: true });
  }
  console.log(`TEST_SUMMARY ${passed}/${passed + failed} passed, ${failed} failed`); if (failed) process.exitCode = 1;
})();
