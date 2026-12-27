'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-manual-draft-'));
  process.env.MANA_USER_DATA_ROOT = path.join(root, 'userdata');
  const novels = require('../src/main/store/novels');
  const data = require('../src/main/store/novelData');
  const tx = require('../src/main/store/projectTransactions');
  const { commitManualDraft } = require('../src/main/store/manualDrafts');
  const { canonicalCandidate } = require('../src/main/mcp/mutationService');
  let count = 0;
  const test = async (name, fn) => { await fn(); count++; console.log('PASS manual-draft ' + name); };
  const entry = await novels.createNovel({ title: '隔离草稿', dir: path.join(root, 'novel') });
  const dir = entry.dir;
  const commit = (dataType, baseline, value) => commitManualDraft(dir, { dataType, baseline, value, draftId: require('node:crypto').randomUUID(), revision: 0 });
  try {
    await test('outline master uses one file across legacy UI drafts, native workspace and MCP mutations', async () => {
      const target = await novels.createNovel({ title: '大纲路径', dir: path.join(root, 'outline-paths') });
      const main = path.join(target.dir, 'outlines/main.md'), master = path.join(target.dir, 'outlines/outline.md');
      const { readResource } = require('../src/main/mcp/novelResources');
      const mutations = require('../src/main/mcp/mutationService');
      const workspace = require('../src/main/codex-runtime/nativeNovelWorkspace');
      await data.writeOutlineNodes(target.dir, [{ id: 'node', title: '新总纲', summary: '规范入口' }]);
      assert.ok((await data.readOutlineMaster(target.dir)).includes('规范入口'));
      await assert.rejects(fs.access(main), { code: 'ENOENT' });
      await fs.unlink(master);
      await fs.writeFile(main, '  旧导入总纲\n\n');
      assert.equal(await data.readOutlineMaster(target.dir), '  旧导入总纲\n\n');
      await assert.rejects(fs.access(master), { code: 'ENOENT' });
      const native = await workspace.syncNativeNovelWorkspace(target, path.join(root, 'outline-native-workspaces'));
      assert.equal(await fs.readFile(path.join(native.root, 'outlines/master.md'), 'utf8'), await fs.readFile(main, 'utf8'));
      await fs.writeFile(path.join(native.root, 'outlines/master.md'), '原生修改同一总纲\n');
      const changes = await workspace.collectNativeNovelChanges(native);
      assert.equal(changes[0].resourceRef, 'outline:master');
      await mutations.applyPrepared(target, await mutations.prepareChanges(target, { reason: '核验旧导入大纲交接', changes }));
      assert.equal(await fs.readFile(main, 'utf8'), '原生修改同一总纲\n');
      await assert.rejects(fs.access(master), { code: 'ENOENT' });
      await fs.writeFile(master, '规范总纲');
      assert.equal((await readResource(target, 'outline:master')).content, '规范总纲');
      const snapshot = await readResource(target, 'outline:master');
      await mutations.applyPrepared(target, await mutations.prepareChanges(target, { reason: '核验规范总纲交接', changes: [{ resourceRef: 'outline:master', mode: 'replace', baseHash: snapshot.sourceHash, content: '规范总纲新版本' }] }));
      assert.equal(await fs.readFile(master, 'utf8'), '规范总纲新版本');
      assert.equal(await fs.readFile(main, 'utf8'), '原生修改同一总纲\n');
      await assert.rejects(commitManualDraft(target.dir, { dataType: 'outline', baseline: '原生修改同一总纲\n', value: '旧路径不应覆盖', draftId: 'outline-stale-path', revision: 0, resourcePath: main }), { code: 'stale_manual_draft' });
      await data.writeOutlineNodes(target.dir, [{ title: '节点更新也使用规范入口' }]);
      assert.ok((await data.readOutlineMaster(target.dir)).includes('节点更新也使用规范入口'));
      assert.equal(await fs.readFile(main, 'utf8'), '原生修改同一总纲\n');
    });
    await test('registered outline reads bind hierarchy, text and draft to one project', async () => {
      const Module = require('node:module');
      const handlers = new Map();
      const original = Module._load;
      try {
        Module._load = function (name, ...args) {
          if (name === 'electron') return { ipcMain: { handle: (key, fn) => handlers.set(key, fn) } };
          return original.call(this, name, ...args);
        };
        require('../src/main/ipc/novel').registerNovelIpc();
      } finally { Module._load = original; }
      const target = await novels.createNovel({ title: '层级', dir: path.join(root, 'hierarchy') });
      const read = (selection, id = target.id) => handlers.get('mana:novel:readOutline')({}, { id, selection });
      const base = path.join(target.dir, 'outlines');
      const legacy = path.join(base, 'main.md'), master = path.join(base, 'outline.md');
      await fs.writeFile(path.join(base, 'another.md'), '无关笔记');
      await novels.openNovel(entry.id);
      const empty = (await read()).value;
      assert.equal(empty.path, master);
      assert.equal(empty.text, '');
      assert.deepEqual(empty.hierarchy.volumes, []);
      await fs.writeFile(legacy, '  旧入口\n');
      assert.equal((await read({ level: 'master' })).value.text, '  旧入口\n');
      await fs.writeFile(master, '规范入口');
      const section = path.join(base, 'volume-002/section-003');
      await fs.mkdir(section, { recursive: true });
      await fs.mkdir(path.join(base, 'volume-010'));
      await fs.writeFile(path.join(section, '../outline.md'), '# 卷标题');
      await fs.writeFile(path.join(section, 'chapter-011.md'), '# 章标题\n原文');
      await fs.writeFile(path.join(section, 'chapter-002.md'), '无标题');
      const snapshot = (await read()).value;
      assert.equal(snapshot.text, '规范入口');
      assert.deepEqual(snapshot.hierarchy.volumes.map(v => v.title), ['卷标题', '第10卷']);
      assert.deepEqual(snapshot.hierarchy.volumes[0].sections[0].chapters.map(c => c.title), ['第2章', '章标题']);
      const choice = { level: 'section', volIdx: 2, secIdx: 3 };
      const missing = (await read(choice)).value;
      assert.equal(missing.text, '');
      assert.equal(missing.label, '第3节');
      assert.equal(missing.path, path.join(section, 'outline.md'));
      const chapter = { ...choice, level: 'chapter', chIdx: 11 };
      const selected = (await read(chapter)).value;
      assert.equal(selected.text, '# 章标题\n原文');
      await commitManualDraft(target.dir, { dataType: 'outline', draftId: 'selected-chapter', revision: 0,
        resourcePath: selected.path, baseline: selected.text, value: '修改' });
      assert.equal((await read(chapter)).value.text, '修改');
      assert.equal(await fs.readFile(master, 'utf8'), '规范入口');
      assert.equal((await read({}, 'unknown')).ok, false);
      for (const invalid of [null, [], 'master', { path: master }, { level: 'volume' }, { level: 'unknown' },
        { ...choice, path: legacy }, { ...choice, volIdx: -1 }, { ...choice, secIdx: 1.5 },
        { ...chapter, chIdx: '11' }, { ...chapter, chIdx: Number.MAX_SAFE_INTEGER + 1 }]) {
        assert.equal((await read(invalid)).ok, false, JSON.stringify(invalid));
      }
      await fs.mkdir(missing.path);
      assert.equal((await read(choice)).ok, false);
      await fs.symlink(path.join(base, 'volume-002'), path.join(base, 'volume-005'), 'dir');
      assert.equal((await read({ ...chapter, volIdx: 5 })).ok, false);
      await fs.symlink(path.join(root, 'external.md'), path.join(section, 'chapter-007.md'));
      assert.equal((await read({ ...chapter, chIdx: 7 })).ok, false);
    });
    await test('summary, outline and style reject linked or corrupt text before reading or changing a draft', async () => {
      const { readResource, writeResource, deleteResource } = require('../src/main/mcp/novelResources');
      const { novelPaths, outlineChapterPath } = require('../src/main/store/paths');
      const book = await novels.createNovel({ title: '资料边界', dir: path.join(root, 'text-boundary') });
      const np = novelPaths(book.dir);
      const source = await novels.createNovel({ title: '另一部书', dir: path.join(root, 'text-source') });
      const other = novelPaths(source.dir).styleMemory;
      await fs.writeFile(other, '另一部书的私有文本');
      const name = 'chapter-001.md';
      const cases = [
        ['chapter-summary:' + name, path.join(np.summaries, name + '.md'), () => data.readSummary(book.dir, name),
          () => data.appendSummary(book.dir, { chapterRef: name, summary: '改' }), true],
        ['outline:master', np.outlineMaster, () => data.readOutlineMaster(book.dir)],
        ['outline:chapter:1:1:1', outlineChapterPath(book.dir, 1, 1, 1), () => data.readOutlineChapter(book.dir, 1, 1, 1), null, true],
        ['style:memory', np.styleMemory, () => data.readStyleMemory(book.dir), () => data.appendStyleMemory(book.dir, { delta: '改' })],
      ];
      for (const [ref, file, read, append, physical] of cases) {
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.rm(file, { force: true });
        assert.equal(await read(), '');
        if (physical) await assert.rejects(readResource(book, ref), { code: 'ENOENT' });
        else assert.equal((await readResource(book, ref)).content, '');
        await writeResource(book, ref, '');
        assert.equal((await readResource(book, ref)).content, '');
        if (physical) await deleteResource(book, ref);
        else await fs.unlink(file);
        for (const kind of ['hard', 'soft', 'invalid']) {
          if (kind === 'hard') await fs.link(other, file);
          if (kind === 'soft') await fs.symlink(other, file);
          if (kind === 'invalid') await fs.writeFile(file, Buffer.from([255]));
          const error = { code: kind === 'invalid' ? 'invalid_utf8' : 'invalid_resource_name' };
          const before = await fs.readFile(file);
          await assert.rejects(readResource(book, ref), error, ref + ' ' + kind);
          await assert.rejects(read(), error);
          await assert.rejects(writeResource(book, ref, '覆盖'), error);
          if (append) await assert.rejects(append(), error);
          if (physical) await assert.rejects(deleteResource(book, ref), error);
          if (ref.startsWith('outline:')) await assert.rejects(commitManualDraft(book.dir, {
            dataType: 'outline', draftId: ref + kind, revision: 0, resourcePath: file, baseline: before.toString(), value: '手动覆盖',
          }), error);
          assert.deepEqual(await fs.readFile(file), before);
          await fs.unlink(file);
        }
      }
      assert.equal(await fs.readFile(other, 'utf8'), '另一部书的私有文本');
      await fs.writeFile(outlineChapterPath(book.dir, 1, 1, '0001'), '旧编号');
      assert.equal(await data.readOutlineChapter(book.dir, 1, 1, '0001'), '旧编号');
      assert.equal(await data.readOutlineChapter(book.dir, 1, 1, 1), '');
      await assert.rejects(data.readOutlineChapter(book.dir, '1/../../style', 1, 1));
      await assert.rejects(readResource(book, 'outline:chapter:9007199254740993:1:1'));
      await fs.writeFile(np.outlineMain, '旧大纲');
      await fs.link(other, np.outlineMaster);
      await assert.rejects(data.readOutlineMaster(book.dir), { code: 'invalid_resource_name' });
      assert.equal(await fs.readFile(np.outlineMain, 'utf8'), '旧大纲');
    });
    await test('MCP exact chapter filenames and legacy summary keys remain distinct', async () => {
      const { readResource, writeResource, listResourceDescriptors } = require('../src/main/mcp/novelResources');
      const book = await novels.createNovel({ title: '摘要文件名', dir: path.join(root, 'summary-paths') });
      const chapterRef = 'chapter-雪.md';
      await data.appendSummary(book.dir, { chapterRef, summary: '旧摘要' });
      const ref = 'chapter-summary:' + chapterRef;
      await assert.rejects(readResource(book, ref), { code: 'ENOENT' });
      await writeResource(book, ref, '精确名称');
      assert.equal((await readResource(book, ref)).content, '精确名称');
      assert.match(await data.readSummary(book.dir, chapterRef), /旧摘要/);
      const summaries = path.join(book.dir, 'summaries');
      await fs.rename(summaries, summaries + '-saved');
      await fs.symlink(path.join(dir, 'summaries'), summaries, 'dir');
      await assert.rejects(listResourceDescriptors(book, { kinds: ['chapter-summary'] }), { code: 'invalid_resource_name' });
      await assert.rejects(writeResource(book, ref, '禁止'), { code: 'invalid_resource_name' });
      await assert.rejects(fs.access(path.join(dir, 'summaries', chapterRef + '.md')), { code: 'ENOENT' });
    });
    await test('concurrent collection addition is not a deletion permit', async () => {
      await data.writeCharacter(dir, { id: 'a', name: '甲' });
      const baseline = await data.listCharacters(dir);
      await data.writeCharacter(dir, { id: 'b', name: '乙' });
      const receipt = await commit('characters', baseline, baseline.map(c => ({ ...c, name: '甲改' })));
      assert.equal(receipt.committed, true);
      assert.deepEqual((await data.listCharacters(dir)).map(c => c.name).sort(), ['乙', '甲改'].sort());
    });
    await test('changed and deleted targets are checked before any write', async () => {
      const baseline = await data.listCharacters(dir);
      await data.writeCharacter(dir, { ...baseline.find(c => c.id === 'b'), name: '乙并发' });
      await assert.rejects(commit('characters', baseline, baseline.filter(c => c.id !== 'b').map(c => ({ ...c, name: '不应写入' }))), e => e.code === 'stale_manual_draft');
      assert.equal((await data.readCharacter(dir, 'a')).name, '甲改');
      assert.equal((await data.readCharacter(dir, 'b')).name, '乙并发');
    });
    await test('unchanged neighbors are not overwritten by an old draft', async () => {
      const baseline = await data.listCharacters(dir);
      await data.writeCharacter(dir, { ...baseline.find(c => c.id === 'b'), custom: '后来事实' });
      await commit('characters', baseline, baseline.map(c => c.id === 'a' ? { ...c, name: '甲再改' } : c));
      assert.equal((await data.readCharacter(dir, 'b')).custom, '后来事实');
    });
    await test('partial failure rolls back written cards and keeps concurrent additions', async () => {
      const baseline = await data.listCharacters(dir);
      const original = data.writeCharacter; let n = 0;
      data.writeCharacter = async (...args) => { if (++n === 2) throw new Error('injected second write failure'); return original(...args); };
      try { await assert.rejects(commit('characters', baseline, baseline.map(c => ({ ...c, name: '失败' }))), /injected/); }
      finally { data.writeCharacter = original; }
      assert.deepEqual(await data.listCharacters(dir), baseline);
    });
    await test('lost acknowledgement retry returns original receipt without replaying stale bytes', async () => {
      const baseline = await data.listCharacters(dir);
      const request = { dataType:'characters',baseline,value:baseline.map(c=>c.id==='a'?{...c,name:'幂等保存'}:c),draftId:'durable-retry',revision:1 };
      const receipt = await commitManualDraft(dir, request);
      await data.writeCharacter(dir, {...await data.readCharacter(dir,'a'), name:'保存后的新事实'});
      assert.deepEqual(await commitManualDraft(dir, request),receipt);
      assert.equal((await data.readCharacter(dir,'a')).name,'保存后的新事实');
      await assert.rejects(commitManualDraft(dir,{...request,value:[]}),/reused/);
    });
    await test('duplicate and identity-less entities fail without writes', async () => {
      await assert.rejects(commit('assets', [], [{ id: 'x' }, { id: 'x' }]), /唯一/);
      for (const dataType of ['characters', 'assets']) {
        await assert.rejects(commit(dataType, [], [{ id: 0 }]), /非空/);
        await assert.rejects(commit(dataType, [], [{ id: '  ' }]), /非空/);
      }
      assert.deepEqual(await data.listAssets(dir), []);
    });
    const imported = { id: 'e1', timestamp: '第二天上午', title: '交接', event: '乙交出钥匙', type: 'plot', importance: 'major', involvedCharacters: ['乙'], evidence: '原文', extension: { source: '导入' } };
    await test('imported timeline no-op and migration preserve semantics and sources', async () => {
      await tx.writeFile(path.join(dir, 'timeline/events.jsonl'), JSON.stringify(imported) + '\n');
      await commit('timeline', [imported], [imported]);
      assert.deepEqual(await data.listTimeline(dir), [imported]);
      await data.replaceTimeline(dir, [imported]);
      const migrated = (await data.listTimeline(dir))[0];
      for (const [key, value] of Object.entries(imported)) assert.deepEqual(migrated[key], value);
      assert.equal(migrated.when, imported.timestamp); assert.equal(migrated.description, imported.event);
      assert.deepEqual(migrated.participants, ['乙']); assert.equal(migrated.schemaVersion, 2);
      const candidate = JSON.parse(canonicalCandidate('timeline:all', JSON.stringify([imported])))[0];
      assert.equal(candidate.when, imported.timestamp); assert.equal(candidate.evidence, imported.evidence);
      assert.deepEqual(data.normalizeTimelineEvent(migrated), migrated);
      assert.equal(data.normalizeTimelineEvent({ ...migrated, description: '', participants: [] }).description, '');
      await assert.rejects(data.replaceTimeline(dir, [{ ...imported, participants: 'invalid' }]), /participants/);
    });
    await test('timeline finite numeric IDs use logical keys and preserve stored number types', async () => {
      const file = path.join(dir, 'timeline/events.jsonl');
      const zero = { ...imported, id: 0, title: '零' };
      const negative = { ...imported, id: -2.5, title: '负数' };
      const positive = { ...imported, id: 42, title: '正数' };
      const neighbor = { ...imported, id: 99, title: '未知邻居', custom: '并发新增保留' };
      const baseline = [zero, negative, positive];
      await tx.writeFile(file, [zero, neighbor, negative, positive].map(item => JSON.stringify(item)).join('\n') + '\n');
      const value = [
        { ...positive, title: '正数改' },
        { ...zero, id: '0', title: '零改' },
        { ...negative, title: '负数改' },
      ];
      const receipt = await commit('timeline', baseline, value);
      assert.deepEqual(receipt.snapshot.map(item => item.id), [42, 99, 0, -2.5]);
      assert.ok(receipt.snapshot.every(item => typeof item.id === 'number'));
      const saved = await data.listTimeline(dir);
      assert.deepEqual(saved, receipt.snapshot);
      assert.equal(saved.find(item => item.id === 0).title, '零改');
      assert.equal(saved.find(item => item.id === 0).evidence, '原文');
      assert.equal(saved[1].custom, '并发新增保留');
      const disk = (await fs.readFile(file, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
      assert.ok(disk.every(item => typeof item.id === 'number'));
      await assert.rejects(commit('timeline', baseline, value), e => e.code === 'stale_manual_draft');
      const beforeInvalid = await fs.readFile(file, 'utf8');
      for (const id of ['', '  ', NaN, Infinity, -Infinity, null, undefined, true, {}, []]) {
        await assert.rejects(commit('timeline', [], [{ ...imported, id }]), /非空/);
      }
      await assert.rejects(commit('timeline', [], [{ ...imported, id: 0 }, { ...imported, id: '0' }]), /唯一/);
      await assert.rejects(commit('timeline', [], [{ ...imported, id: 7 }, { ...imported, id: '7' }]), /唯一/);
      assert.equal(await fs.readFile(file, 'utf8'), beforeInvalid);
    });
    await test('timeline manual drafts reject malformed and non-object storage without deleting bytes', async () => {
      const file = path.join(dir, 'timeline/events.jsonl');
      const zero = { ...imported, id: 0, title: '零', legacy: { retain: true } };
      const one = { ...imported, id: 1, title: '一', unknown: '保留' };
      for (const corruptLine of ['{broken', 'false', 'null', '[]', '0', 'true', '"文本"']) {
        const original = `${JSON.stringify(zero)}\n\n${corruptLine}\n${JSON.stringify(one)}\n`;
        await fs.writeFile(file, original);
        await assert.rejects(
          commit('timeline', [zero, one], [zero, { ...one, title: '一（修改）' }]),
          (error) => {
            assert.equal(error.code, 'timeline_corrupt');
            assert.equal(error.line, 3);
            return true;
          },
        );
        assert.equal(await fs.readFile(file, 'utf8'), original);
      }
    });
    await test('timeline ordering is explicit and preserves unseen neighbors and concurrent fields', async () => {
      const first={...imported,id:'order-a'},second={...imported,id:'order-b'};
      const baseline=[first,second],neighbor={...imported,id:'order-new',custom:'并发新增保留'};
      await tx.writeFile(path.join(dir,'timeline/events.jsonl'),[first,neighbor,{...second,concurrent:'未编辑字段'}].map(JSON.stringify).join('\n')+'\n');
      await commit('timeline',baseline,[second,first]);
      const saved=await data.listTimeline(dir);
      assert.deepEqual(saved.map(item=>item.id),['order-b','order-new','order-a']);
      assert.equal(saved[0].concurrent,'未编辑字段');assert.deepEqual(saved[1],neighbor);
      const {advanceDraftBaseline}=await import('../src/components/dataTabSave.mjs');
      assert.deepEqual(advanceDraftBaseline({dataType:'timeline',baseline,text:JSON.stringify([second,first])},saved),[second,first]);
      await assert.rejects(commit('timeline',baseline,[second,first]),e=>e.code==='stale_manual_draft');
      await tx.writeFile(path.join(dir,'timeline/events.jsonl'),JSON.stringify(imported)+'\n');
    });
    await test('single event mutation leaves unapproved legacy neighbors intact', async () => {
      const neighbor = { ...imported, id: 'neighbor' };
      await tx.writeFile(path.join(dir, 'timeline/events.jsonl'), [imported, neighbor].map(e => JSON.stringify(e)).join('\n') + '\n');
      await data.replaceTimelineEvent(dir, 'e1', { ...imported, event: '新事件' });
      assert.deepEqual((await data.listTimeline(dir))[1], neighbor);
      await data.replaceTimelineEvent(dir, 'e1', null);
      assert.deepEqual(await data.listTimeline(dir), [neighbor]);
    });
    await test('normal native single-event and canonical collection are independently preparable without formal writes', async () => {
      const { syncNativeNovelWorkspace } = require('../src/main/codex-runtime/nativeNovelWorkspace');
      const { readResource } = require('../src/main/mcp/novelResources');
      const { prepareNovelPatch } = require('../src/main/mcp/writingTools');
      const runs = require('../src/main/store/chatRuns');
      const workspace = await syncNativeNovelWorkspace(entry, path.join(root,'workspace'));
      const run = {runId:'timeline-reachability',novelId:entry.id,status:'running',version:1,workspaceRoot:workspace.root,taskConstraints:{operation:'edit',targetResourceRefs:['timeline:all','timeline:event:neighbor']},items:[]};
      await runs.save(run);
      const ref = 'timeline:event:neighbor', current = await readResource(entry,ref);
      const ctx = {novel:entry,novelDir:dir,expectedRunId:run.runId};
      const individual=await prepareNovelPatch({changes:[{resourceRef:ref,baseHash:current.sourceHash,content:JSON.stringify({...imported,id:'neighbor',event:'新事件'})}]},ctx);
      assert.ok(individual.patch.includes('timeline/event-neighbor.json'));
      assert.equal((await readResource(entry,ref)).sourceHash,current.sourceHash);
      const all = await readResource(entry,'timeline:all');
      const prepared = await prepareNovelPatch({changes:[{resourceRef:'timeline:all',baseHash:all.sourceHash,content:JSON.stringify([{...imported,id:'neighbor',event:'集合新事件'}])}]},ctx);
      assert.ok(prepared.patch.includes('timeline/events.json'));
      const { prepareChanges, applyPrepared } = require('../src/main/mcp/mutationService');
      const result = await applyPrepared(entry,await prepareChanges(entry,{reason:'single event helper guard',changes:[{resourceRef:'timeline:event:created',mode:'create',content:{...imported,id:'created'}}]}));
      assert.equal(result.status,'committed');
      assert.deepEqual((await data.listTimeline(dir)).find(event=>event.id==='neighbor'),{...imported,id:'neighbor'});
    });
    await test('character form unchanged roundtrip retains commas typed attributes and extension-only skins', async () => {
      const { createCharacterDraft, finishCharacterDraft } = await import('../src/components/characterFormDraft.mjs');
      const card = { id: 'form', name: '甲', aliases: ['Bond, James Bond'], attributes: { 秘密: { 事实: '钥匙在船上', 来源: '亲眼所见' }, 级别: 3 }, skins: [{ scenario: '雨夜', custom: '应保留' }], unknown: { nested: true }, relationships: { b: { custom: '关系' } } };
      const draft = createCharacterDraft(card);
      assert.deepEqual(finishCharacterDraft(card, draft), card);
      draft.edited = { name: true, attributeRows: true }; draft.name = '新名';
      draft.attributeRows[1].value = '';
      const next = finishCharacterDraft(card, draft);
      assert.deepEqual(next.attributes.秘密, card.attributes.秘密); assert.equal(next.attributes.级别, '');
      assert.deepEqual(next.aliases, card.aliases); assert.deepEqual(next.skins, card.skins);
    });
    await test('renderer save rejects rebound identity and missing entity ID before calling host', async () => {
      const {saveDataTabEdit} = await import('../src/components/dataTabSave.mjs');
      let called=0;const mana={novel:{commitManualDraft:async()=>{called++;}}};
      const draft={id:'identity',novelId:'A',dataType:'characters',baseline:[],revision:1};
      await assert.rejects(saveDataTabEdit({mana,novelId:'B',dataType:'characters',editText:'[]',draft}),/身份/);
      await assert.rejects(saveDataTabEdit({mana,novelId:'A',dataType:'assets',editText:'[]',draft}),/身份/);
      await assert.rejects(saveDataTabEdit({mana,novelId:'A',dataType:'characters',editText:JSON.stringify([{name:'无固定身份'}]),draft}),/固定 id/);
      assert.equal(called,0);
    });
    await test('LAN HTTP draft IDs work without secure-context randomUUID', async () => {
      const { createDraftId } = await import('../src/components/manualDraftIdentity.mjs');
      assert.notEqual(createDraftId({}),createDraftId({}));
    });
    await test('draft notifications identify this page across tabs but not other clients or direct writes', async () => {
      const { createDraftId, isLocalDraft } = await import('../src/components/manualDraftIdentity.mjs');
      const other = await import('../src/components/manualDraftIdentity.mjs?other-page');
      const { createCharacterDraft } = await import('../src/components/characterFormDraft.mjs');
      const form = createCharacterDraft({ id: 'person-a' });
      for (const id of [createDraftId(), createDraftId({}), form.draftId]) {
        assert.equal(isLocalDraft(id), true);
        assert.equal(other.isLocalDraft(id), false);
      }
      for (const id of [undefined, form.id, other.createDraftId()]) assert.equal(isLocalDraft(id), false);
    });
    await test('save receipt advances only submitted changes and never unseen neighbors', async () => {
      const { advanceDraftBaseline } = await import('../src/components/dataTabSave.mjs');
      const before = [{id:'a', name:'old'}, {id:'known', name:'old-neighbor'}];
      const submitted = { dataType:'characters', baseline:before, text:JSON.stringify([{id:'a',name:'saved'},before[1]]) };
      assert.deepEqual(advanceDraftBaseline(submitted, [{id:'a',name:'saved'},{id:'known',name:'concurrent-neighbor'},{id:'new',name:'unseen'}]), [{id:'a',name:'saved'},before[1]]);
    });
    await test('autosave IDs are immutable and restore requires preview hash and current baseline', async () => {
      const file = 'chapter-001.md';
      await data.writeChapterWithMeta(dir, file, '旧稿', {});
      const r1 = await data.createChapterRevision(dir, file, '旧稿', {}, { source: 'autosave' });
      const preview = await data.readChapterRevision(dir, file, r1.id);
      const r2 = await data.createChapterRevision(dir, file, '新稿', {}, { source: 'autosave' });
      assert.notEqual(r1.id, r2.id);
      assert.equal((await data.readChapterRevision(dir, file, r1.id)).content, '旧稿');
      await data.writeChapterWithMeta(dir, file, '客户端乙', {});
      await assert.rejects(data.restoreChapterRevision(dir, file, r1.id, { previewHash: preview.previewHash, targetHash: preview.targetHash, baseContent: '旧稿' }), /snapshot mismatch/);
      assert.equal(await data.readChapter(dir, file), '客户端乙');
      await assert.rejects(data.restoreChapterRevision(dir, file, r1.id, { previewHash: 'wrong', baseContent: '客户端乙' }), /预览/);
      const currentPreview = await data.readChapterRevision(dir, file, r1.id);
      await data.restoreChapterRevision(dir, file, r1.id, { previewHash: currentPreview.previewHash, targetHash: currentPreview.targetHash, baseContent: '客户端乙' });
      assert.equal(await data.readChapter(dir, file), '旧稿');
      const metaPreview = await data.readChapterRevision(dir, file, r1.id);
      await data.writeChapterWithMeta(dir, file, '旧稿', { title: '并发标题' });
      await assert.rejects(data.restoreChapterRevision(dir, file, r1.id, { previewHash: metaPreview.previewHash, targetHash: metaPreview.targetHash, baseContent: '旧稿' }), /snapshot mismatch/);
      assert.equal((await data.readChapterWithMeta(dir, file)).metadata.title, '并发标题');
    });
    console.log(`TEST_PASS manual-drafts ${count}`);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
