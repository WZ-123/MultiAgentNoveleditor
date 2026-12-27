'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const novels = require('../src/main/store/novels');
const data = require('../src/main/store/novelData');
const merge = require('../src/main/import/mergeEngine');
const { scanExistingChapters } = require('../src/main/import/existingChapterScan');
const { ImportSagaService } = require('../src/main/import/importSaga');
const { contentHashExact } = require('../src/main/store/resourceIdentity');
const reviews = require('../src/main/import/reviewStore');
const reviewRecords = require('../src/main/import/reviewRecords');
const plans = require('../src/main/import/resourcePlan');
(async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-existing-scan-'));
  process.env.MANA_USER_DATA_ROOT = path.join(temp, 'data');
  let count = 0;
  async function check(name, fn) { await fn(); count++; console.log('PASS', name); }
  try {
    await checkScanSources(temp, check);
    const target = await novels.createNovel({ dir: path.join(temp, 'novel'), title: '已有小说' });
    await data.writeChapter(target.dir, 'chapter-001.md', '# 第一章\n旧章原文。');
    await data.writeChapter(target.dir, 'chapter-002.md', '# 第二章\n新章原文。');
    await data.writeCharacter(target.dir, { id: 'alice', name: 'Alice', background: '已有网页事实', _enrichment: { url: 'https://example.test/old' }, _importAuthorConstraints: ['作者限制原句'], _analysisCandidates: { background: [{ value: '已有网页事实', sources: [{ sourceFile: '.mana/analysis-source.txt', citations: [{ quote: '旧来源原句', sourceStart: 0 }] }] }] } });
    await fs.writeFile(path.join(target.dir, '.mana/analysis-source.txt'), '旧来源原句');
    await fs.writeFile(path.join(target.dir, 'world/meta.json'), JSON.stringify({ society: '旧社会制度', _importAuthorConstraints: ['世界作者限制'], _analysisCandidates: { society: [{ value: '旧社会制度', sources: [{ sourceFile: '.mana/analysis-source.txt' }] }] } }));
    await fs.mkdir(path.join(target.dir, 'outlines/volume-1/section-1'), { recursive: true });
    await fs.writeFile(path.join(target.dir, 'outlines/volume-1/section-1/outline.md'), '分层大纲原始资料');
    await fs.mkdir(path.join(target.dir, 'sources'), { recursive: true });
    await fs.writeFile(path.join(target.dir, 'sources/analysis-hints.md'), '旧模型曾漏掉的作者线索');
    const oldCard = await fs.readFile(path.join(target.dir, 'characters/alice.json'), 'utf8');
    const service = new ImportSagaService({ analyzer: { startAnalyses: async () => ({ runIds: [], taskIds: [] }), finalizeAnalyses: async () => ({ status: 'complete' }) } });
    let single;
    await check('selected chapter snapshot keeps full existing facts and original file provenance', async () => {
      await data.writeCharacterMemory(target.dir, { characterId: 'alice', factsKnown: [{ summary: '新记忆私密内容' }] });
      await fs.writeFile(path.join(target.dir, 'characters/old.memory.json'), JSON.stringify({ characterId: 'old', factsKnown: [{ summary: '旧记忆私密内容' }] }));
      await fs.writeFile(path.join(target.dir, 'characters/other.MeMoRy.json'), JSON.stringify({ characterId: 'other', factsKnown: [{ summary: '混合记忆私密内容' }] }));
      single = await scanExistingChapters(target.id, { chapterNames: ['chapter-002.md'] }, service);
      assert.equal(single.state, 'staged'); assert.equal(single.targetNovelId, target.id);
      const staged = path.join(process.env.MANA_USER_DATA_ROOT, 'import-staging', single.importId);
      assert.equal(await fs.readFile(path.join(staged, 'chapters/chapter-001.md'), 'utf8'), '# 第二章\n新章原文。');
      const hints = await fs.readFile(path.join(staged, 'sources/analysis-hints.md'), 'utf8');
      assert.doesNotMatch(hints, /记忆私密内容|characters\/\.memories\//);
      for (const text of ['已有网页事实', '作者限制原句', 'https://example.test/old', 'chapter-002.md', '分层大纲原始资料', '旧模型曾漏掉的作者线索']) assert.ok(hints.includes(text));
      assert.equal(await fs.readFile(path.join(target.dir, 'characters/alice.json'), 'utf8'), oldCard);
    });
    await check('full scan follows explicit structure, includes remaining chapters once', async () => {
      await novels.saveNovelMeta(target.id, { structure: { volumes: [{ sections: [{ chapterFiles: ['chapter-002.md', 'chapter-001.md', 'chapter-002.md'] }] }] } });
      const run = await scanExistingChapters(target.id, {}, service);
      const source = path.join(process.env.MANA_USER_DATA_ROOT, 'import-staging', run.importId);
      assert.equal(await fs.readFile(path.join(source, 'chapters/chapter-001.md'), 'utf8'), '# 第二章\n新章原文。');
      assert.equal(await fs.readFile(path.join(source, 'chapters/chapter-002.md'), 'utf8'), '# 第一章\n旧章原文。');
      await service.cancel(run.runId);
    });
    await check('empty, unsafe and missing explicit ranges fail without writes', async () => {
      for (const names of [[], ['../chapter-001.md'], ['chapter-404.md']]) await assert.rejects(scanExistingChapters(target.id, { chapterNames: names }, service));
    });
    await service.resume(single.runId); await service.resume(single.runId);
    const staged = path.join(process.env.MANA_USER_DATA_ROOT, 'import-staging', single.importId);
    const newSource = '新章原文。';
    const relative = `.mana/analysis-sources/${contentHashExact(newSource)}.txt`;
    await fs.mkdir(path.dirname(path.join(staged, relative)), { recursive: true });
    await fs.writeFile(path.join(staged, relative), newSource);
    await data.writeCharacter(staged, { id: 'alice', name: 'Alice', personality: '谨慎', _importAuthorConstraints: [], _analysisCandidates: { personality: [{ value: '谨慎', sources: [{ sourceFile: relative, citations: [{ quote: newSource, sourceStart: 0 }] }] }] } });
    const characterChange = { ...await plans.snapshot(staged, 'characters/alice.json'), before: null, beforeHash: 'missing' };
    characterChange.after = await fs.readFile(path.join(staged, 'characters/alice.json'), 'utf8');
    await fs.unlink(path.join(staged, 'characters/alice.json'));
    const factReview = await reviews.create(staged, { kind: 'analysis', plan: { changes: [characterChange] }, fields: reviews.fieldsForChanges([characterChange]) });
    await reviewRecords.decide(staged, factReview.id, Object.fromEntries(factReview.fields.map(field => [field.id, 0])));
    await reviewRecords.finish(staged, factReview.id, true);
    await data.writeWorld(staged, { lore: '新章世界资料', places: [] });
    await fs.writeFile(path.join(staged, 'world/meta.json'), JSON.stringify({ rules: '新章规则', society: '', _importAuthorConstraints: [], _analysisCandidates: { rules: [{ value: '新章规则', sources: [{ sourceFile: relative }] }] } }));
    let session;
    await check('merge reviews data only and retains saved facts, constraints and old evidence', async () => {
      session = await service.createMerge(single.runId, target.id);
      assert.ok(session.items.length); assert.ok(!session.items.some(item => item.type === 'chapter'));
      const candidate = JSON.parse(session.items.find(item => item.type === 'character').leftContent);
      assert.equal(candidate.background, '已有网页事实'); assert.deepEqual(candidate._importAuthorConstraints, ['作者限制原句']);
      assert.equal(candidate._enrichment.url, 'https://example.test/old');
      assert.equal(candidate._analysisCandidates.background[0].sources[0].sourceFile, '.mana/analysis-source.txt');
      assert.equal(candidate._factReviewId, factReview.id);
      assert.equal(candidate._analysisCandidates.personality, undefined, 'new candidates remain in their actual review ledger');
      const world = JSON.parse(session.items.find(item => item.relative === 'world/meta.json').leftContent);
      assert.equal(world.society, '旧社会制度'); assert.deepEqual(world._importAuthorConstraints, ['世界作者限制']);
      assert.equal(world._analysisCandidates.society[0].sources[0].sourceFile, '.mana/analysis-source.txt');
      assert.equal(world._analysisCandidates.rules[0].sources[0].sourceFile, relative);
      const character = session.items.find(item => item.type === 'character');
      await merge.resolveConflict(session.sessionId, character.id, 'left', { matchCharacterId: 'alice' });
      const rebound = await merge.getMergeSession(session.sessionId);
      assert.equal(JSON.parse(rebound.items.find(item => item.type === 'character').leftContent).background, '已有网页事实');
    });
    await check('acceptance commits candidate and immutable evidence in one formal plan; body stays unchanged', async () => {
      const before = await fs.readFile(path.join(target.dir, 'chapters/chapter-002.md'), 'utf8');
      for (const item of session.items) await merge.resolveConflict(session.sessionId, item.id, 'left');
      await merge.finalizeMerge(session.sessionId);
      assert.equal((await data.readCharacter(target.dir, 'alice')).personality, '谨慎');
      assert.equal(await fs.readFile(path.join(target.dir, relative), 'utf8'), newSource);
      assert.equal(await fs.readFile(path.join(target.dir, '.mana/analysis-source.txt'), 'utf8'), '旧来源原句');
      const world = JSON.parse(await fs.readFile(path.join(target.dir, 'world/meta.json'), 'utf8'));
      assert.equal(world._analysisCandidates.society[0].sources[0].sourceFile, '.mana/analysis-source.txt');
      assert.equal(await fs.readFile(path.join(target.dir, world._analysisCandidates.rules[0].sources[0].sourceFile), 'utf8'), newSource);
      assert.equal(await fs.readFile(path.join(target.dir, 'chapters/chapter-002.md'), 'utf8'), before);
      const saved = await merge.getMergeSession(session.sessionId);
      assert.ok(saved.receipt.resources.some(item => item.path === relative));
      const ledger = await reviews.get(target.dir, factReview.id);
      assert.equal(ledger.root, target.dir); assert.equal(ledger.sourceRoot, staged);
      assert.equal(ledger.state, 'committed');
      const source = ledger.fields.flatMap(field => field.candidates.flatMap(candidate => candidate.sources)).find(source => source.sourceFile);
      assert.equal(await fs.readFile(path.join(target.dir, source.sourceFile), 'utf8'), newSource);
      assert.ok(saved.receipt.resources.some(item => item.path === `.mana/reviews/${factReview.id}.json`));
    });
    await check('new run cancellation retains prior accepted source and formal facts', async () => {
      const run = await scanExistingChapters(target.id, { chapterNames: ['chapter-001.md'] }, service);
      await service.cancel(run.runId);
      assert.equal((await service.get(run.runId)).state, 'cancelled');
      assert.equal(await fs.readFile(path.join(target.dir, relative), 'utf8'), newSource);
      assert.equal((await data.readCharacter(target.dir, 'alice')).background, '已有网页事实');
    });
    async function prepareNext(label) {
      const run = await scanExistingChapters(target.id, { chapterNames: ['chapter-002.md'] }, service);
      await service.resume(run.runId); await service.resume(run.runId);
      const root = path.join(process.env.MANA_USER_DATA_ROOT, 'import-staging', run.importId);
      await data.writeCharacter(root, { id: 'alice', name: 'Alice', personality: label });
      const source = `.mana/analysis-sources/${contentHashExact(label)}.txt`;
      await fs.mkdir(path.dirname(path.join(root, source)), { recursive: true });
      await fs.writeFile(path.join(root, source), label);
      return { run, source, session: await service.createMerge(run.runId, target.id) };
    }
    await check('rejecting all changes keeps formal bytes and creates no new evidence files', async () => {
      const before = await fs.readFile(path.join(target.dir, 'characters/alice.json'), 'utf8');
      const next = await prepareNext('拒绝候选');
      for (const item of next.session.items) await merge.resolveConflict(next.session.sessionId, item.id, 'right');
      await merge.finalizeMerge(next.session.sessionId);
      assert.equal(await fs.readFile(path.join(target.dir, 'characters/alice.json'), 'utf8'), before);
      await assert.rejects(fs.access(path.join(target.dir, next.source)), { code: 'ENOENT' });
    });
    await check('editing a reviewed character prevents stale scan save and evidence publication', async () => {
      const next = await prepareNext('过期候选');
      for (const item of next.session.items) await merge.resolveConflict(next.session.sessionId, item.id, 'left');
      const card = await data.readCharacter(target.dir, 'alice');
      await data.writeCharacter(target.dir, { ...card, personality: '作者并发编辑' });
      await assert.rejects(merge.finalizeMerge(next.session.sessionId), { code: 'stale_import_review' });
      assert.equal((await data.readCharacter(target.dir, 'alice')).personality, '作者并发编辑');
      await assert.rejects(fs.access(path.join(target.dir, next.source)), { code: 'ENOENT' });
      await service.cancel(next.run.runId);
    });
    await check('evidence snapshot version is protected by the same commit decision', async () => {
      const next = await prepareNext('独立新来源');
      for (const item of next.session.items) await merge.resolveConflict(next.session.sessionId, item.id, 'left');
      const before = await fs.readFile(path.join(target.dir, 'characters/alice.json'), 'utf8');
      await fs.writeFile(path.join(target.dir, next.source), '外部不同来源');
      await assert.rejects(merge.finalizeMerge(next.session.sessionId), { code: 'stale_import_review' });
      assert.equal(await fs.readFile(path.join(target.dir, 'characters/alice.json'), 'utf8'), before);
      assert.equal(await fs.readFile(path.join(target.dir, '.mana/analysis-source.txt'), 'utf8'), '旧来源原句');
      await service.cancel(next.run.runId);
    });
    await check('editing or deleting a captured chapter before merge preparation rejects obsolete scan results', async () => {
      const file = path.join(target.dir, 'chapters/chapter-002.md');
      const original = await fs.readFile(file, 'utf8');
      for (const action of ['edit', 'delete']) {
        const run = await scanExistingChapters(target.id, { chapterNames: ['chapter-002.md'] }, service);
        await service.resume(run.runId); await service.resume(run.runId);
        const root = path.join(process.env.MANA_USER_DATA_ROOT, 'import-staging', run.importId);
        await data.writeCharacter(root, { id: 'alice', name: 'Alice', personality: '来自旧章的候选' });
        const cardBefore = await fs.readFile(path.join(target.dir, 'characters/alice.json'), 'utf8');
        if (action === 'edit') await fs.writeFile(file, '作者扫描后修改的正文'); else await fs.unlink(file);
        await assert.rejects(service.createMerge(run.runId, target.id), error => error.code === 'stale_import_review' && error.message.includes('来源章节'));
        assert.equal(await fs.readFile(path.join(target.dir, 'characters/alice.json'), 'utf8'), cardBefore);
        if (action === 'edit') assert.equal(await fs.readFile(file, 'utf8'), '作者扫描后修改的正文'); else await assert.rejects(fs.access(file), { code: 'ENOENT' });
        await service.cancel(run.runId);
        await fs.writeFile(file, original);
      }
    });
    await check('editing a captured chapter after review prevents formal writes and never restores the old chapter', async () => {
      const next = await prepareNext('来源过期候选');
      for (const item of next.session.items) await merge.resolveConflict(next.session.sessionId, item.id, 'left');
      const file = path.join(target.dir, 'chapters/chapter-002.md');
      const original = await fs.readFile(file, 'utf8');
      const cardBefore = await fs.readFile(path.join(target.dir, 'characters/alice.json'), 'utf8');
      await fs.writeFile(file, '审阅期间作者修改的正文');
      await assert.rejects(merge.finalizeMerge(next.session.sessionId), error => error.code === 'stale_import_review' && error.message.includes('来源章节'));
      assert.equal(await fs.readFile(file, 'utf8'), '审阅期间作者修改的正文');
      assert.equal(await fs.readFile(path.join(target.dir, 'characters/alice.json'), 'utf8'), cardBefore);
      await assert.rejects(fs.access(path.join(target.dir, next.source)), { code: 'ENOENT' });
      assert.equal((await service.get(next.run.runId)).commitDecision, null);
      await service.cancel(next.run.runId);
      await fs.writeFile(file, original);
    });
    await check('an unrelated chapter edit does not invalidate a selected-chapter scan or become a write', async () => {
      const next = await prepareNext('明确范围的新候选');
      for (const item of next.session.items) await merge.resolveConflict(next.session.sessionId, item.id, 'left');
      const file = path.join(target.dir, 'chapters/chapter-001.md');
      await fs.writeFile(file, '未扫描章节的后续作者编辑');
      await merge.finalizeMerge(next.session.sessionId);
      assert.equal(await fs.readFile(file, 'utf8'), '未扫描章节的后续作者编辑');
      const saved = await merge.getMergeSession(next.session.sessionId);
      assert.equal(saved.plan.sourceDependencies.length, 1);
      assert.equal(saved.plan.sourceDependencies[0].relative, 'chapters/chapter-002.md');
      assert.ok(saved.plan.changes.every(change => !change.relative.startsWith('chapters/')));
      assert.ok(saved.receipt.resources.every(resource => !resource.path.startsWith('chapters/')));
    });
    console.log(`TEST_PASS existing-chapter-scan ${count}/${count}; no model calls`);
  } finally { await fs.rm(temp, { recursive: true, force: true }); }
})().catch(error => { console.error(error); process.exitCode = 1; });

async function checkScanSources(temp, check) {
  const book = await novels.createNovel({ dir: path.join(temp, 'scan'), title: '扫描范围' });
  const other = await novels.createNovel({ dir: path.join(temp, 'other'), title: '另一本书' });
  const external = path.join(other.dir, 'chapters/chapter-001.md');
  await fs.writeFile(external, '另一本书的原文');
  const root = await fs.realpath(book.dir);
  const file = relative => path.join(root, relative);
  const name = 'chapter-第一章.md';
  const original = Buffer.from('\uFEFF---\r\ntitle: 第一章\r\n---\r\n\r\n原文\uFFFD\r\n');
  await fs.writeFile(file('chapters/' + name), original);
  await fs.mkdir(file('sources'));
  await fs.mkdir(file('outlines/volume-1'));
  const selected = { chapterNames: [name] };
  let starts = 0;
  const scan = options => scanExistingChapters(book.id, options, { start({ parsed }) { starts++; return parsed; } });
  async function refuses(code) {
    const before = starts;
    for (const options of [{}, selected]) await assert.rejects(scan(options), { code });
    assert.equal(starts, before, 'unsafe sources must fail before starting analysis');
  }
  await check('full and selected scans reject linked or undecodable input before analysis', async () => {
    for (const relative of ['chapters/' + name, 'world/lore.md', 'outlines/volume-1/outline.md', 'sources/analysis-hints.md', 'novel.json']) {
      const target = file(relative);
      const saved = await fs.readFile(target).catch(error => { if (error.code !== 'ENOENT') throw error; });
      if (saved) await fs.unlink(target);
      for (const link of [fs.link, fs.symlink]) {
        await link(external, target);
        await refuses('invalid_resource_name');
        await fs.unlink(target);
      }
      await fs.writeFile(target, Buffer.from([0xff]));
      await refuses('invalid_utf8');
      if (saved) await fs.writeFile(target, saved);
      else await fs.unlink(target);
    }
    assert.equal(await fs.readFile(external, 'utf8'), '另一本书的原文');
  });
  await check('directory aliases are rejected before enumerating chapters or recursive hints', async () => {
    for (const relative of ['chapters', 'world', 'outlines/volume-1']) {
      const dir = file(relative);
      await fs.rename(dir, dir + '.saved');
      await fs.symlink(path.dirname(external), dir);
      const readdir = fs.readdir;
      fs.readdir = async (target, ...args) => {
        assert.notEqual(target, dir, 'must check the directory before listing it');
        return readdir(target, ...args);
      };
      try { await refuses('invalid_resource_name'); }
      finally {
        fs.readdir = readdir;
        await fs.unlink(dir);
        await fs.rename(dir + '.saved', dir);
      }
    }
  });
  await check('scan checks project identity again inside the captured version', async () => {
    const meta = file('novel.json');
    const before = await fs.readFile(meta);
    const read = fs.readFile;
    let changed = false;
    fs.readFile = async (target, ...args) => {
      const bytes = await read(target, ...args);
      if (target === meta && !changed) {
        changed = true;
        await fs.writeFile(meta, JSON.stringify({ id: other.id }));
      }
      return bytes;
    };
    try { await refuses('recovery_required'); }
    finally { fs.readFile = read; await fs.writeFile(meta, before); }
    assert.equal(changed, true);
  });
  await check('selected chapters keep raw bytes and order, excluding unrelated invalid sources', async () => {
    const extra = 'chapter-002.md';
    await fs.writeFile(file('chapters/' + extra), '另一章');
    await fs.writeFile(file('chapters/chapter-bad.md'), Buffer.from([0xff]));
    await fs.writeFile(file('world/unrelated.bin'), Buffer.from([0xff]));
    await fs.writeFile(file('characters/private.memory.json'), Buffer.from([0xff]));
    await fs.writeFile(file('characters/old.MEMORY.json'), JSON.stringify({ id: 'old.MEMORY', name: '旧版角色卡' }));
    const parsed = await scan({ chapterNames: [name, extra, name] });
    assert.deepEqual(parsed.chapters.map(ch => ch.content), [original.toString(), '另一章']);
    const source = parsed.metadata.importMeta.existingChapterScan;
    assert.deepEqual(source.chapterNames, [name, extra]);
    assert.equal(source.sources[0].hash, contentHashExact(original));
    assert.match(parsed.metadata.analysisHints, /旧版角色卡/u);
    await assert.rejects(scan({}), { code: 'invalid_utf8' });
  });
}
