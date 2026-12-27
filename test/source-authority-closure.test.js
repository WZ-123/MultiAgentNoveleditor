'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-source-authority-'));
  process.env.MANA_USER_DATA_ROOT = path.join(root, 'profile');
  const data = require('../src/main/store/novelData');
  const novels = require('../src/main/store/novels');
  const { parseFrontmatter, serializeFrontmatter } = require('../src/main/store/frontmatter');
  const { canonicalCandidate, prepareChanges } = require('../src/main/mcp/mutationService');
  const { readResource, writeResource, deleteResource } = require('../src/main/mcp/novelResources');
  const legacy = require('../src/main/store/legacyMigration');
  let count = 0;
  async function test(name, fn) { await fn(); count++; console.log('PASS source-authority ' + name); }
  try {
    const a = await novels.createNovel({ title: '隔离甲', dir: path.join(root, 'a') });
    const b = await novels.createNovel({ title: '隔离乙', dir: path.join(root, 'b') });
    await test('explicit blanks, short revisions, extension fields and attribution survive canonical save and patch', async () => {
      const original = { id:'a', name:'甲', quotes:'', aliases:[], personality:'', bio:'用户最新修订', attributes:{语言特点:'低声说话'}, extra:{safe:1}, __raw:{bio:'已经过时的旧简介。'.repeat(10), quotes:'旧台词', aliases:['旧别名'], extraOld:{kept:true}} };
      const normalized = data.normalizeCharacter(original);
      assert.equal(normalized.bio, original.bio); assert.equal(normalized.quotes,''); assert.equal(normalized.personality,''); assert.deepEqual(normalized.aliases,[]);
      assert.deepEqual(normalized.extraOld,{kept:true}); assert.deepEqual(normalized.extra,{safe:1});
      assert.equal(data.normalizeCharacter({...original,bio:'对手说：“你真无耻。”'}).quotes,'');
      assert.deepEqual(data.normalizeCharacter(normalized), normalized);
      const candidate = canonicalCandidate('character:a',JSON.stringify(original));
      await data.writeCharacter(a.dir,JSON.parse(candidate)); assert.deepEqual(await data.readCharacter(a.dir,'a'),JSON.parse(candidate));
      await data.patchCharacter(a.dir,'a',{bio:'',quotes:'',aliases:[],attributes:{__delete:['语言特点']},__delete:['extraOld']});
      const read = await data.readCharacter(a.dir,'a'); assert.equal(read.bio,''); assert.equal(read.quotes,''); assert.deepEqual(read.aliases,[]); assert.deepEqual(read.attributes,{}); assert.equal(read.extraOld,undefined);
      const migrated=data.normalizeCharacter({id:'old',__raw:JSON.stringify({name:'旧卡',bio:'原简介',custom:42,attributes:{外貌:'旧外貌'}})});
      assert.equal(migrated.bio,'原简介'); assert.equal(migrated.custom,42); assert.equal(migrated.appearance,''); assert.equal(migrated.attributes.外貌,'旧外貌');
    });
    await test('invalid memories reject before candidate approval or formal write; omission and empty are distinct', async () => {
      for(const invalid of [null,[],{characterId:'a',factsKnown:'她知道钥匙在船上'},{characterId:'a',factsKnown:null},{characterId:'a',factsKnown:['旧文本']}]) {
        assert.throws(()=>data.normalizeCharacterMemory(invalid,'a'));
        assert.throws(()=>canonicalCandidate('character-memory:a',JSON.stringify(invalid)));
      }
      await data.writeCharacterMemory(a.dir,{characterId:'a',factsKnown:[{id:'key',summary:'钥匙在船上',custom:1}],custom:{keep:true}});
      await assert.rejects(data.patchCharacterMemory(a.dir,'a',{factsKnown:'不应丢弃'}));
      const previous = await data.readCharacterMemory(a.dir,'a'); assert.equal(previous.factsKnown[0].summary,'钥匙在船上');
      const r = await readResource(a,'character-memory:a');
      await assert.rejects(prepareChanges(a,{reason:'错误记忆',changes:[{resourceRef:r.resourceRef,mode:'replace',baseHash:r.sourceHash,content:{characterId:'a',factsKnown:'坏类型'}}]}));
      await data.writeCharacterMemory(a.dir,{...previous,factsKnown:[]}); assert.deepEqual((await data.readCharacterMemory(a.dir,'a')).factsKnown,[]);
      assert.deepEqual((await data.readCharacterMemory(a.dir,'absent')).factsKnown,[]);
      const badFile=path.join(a.dir,'characters','.memories',require('node:crypto').createHash('sha256').update('bad').digest('hex')+'.json'); await fs.mkdir(path.dirname(badFile),{recursive:true});
      for(const malformed of [null,false,{characterId:'bad',factsKnown:'旧事实'}]) { await fs.writeFile(badFile,JSON.stringify(malformed));await assert.rejects(data.readCharacterMemory(a.dir,'bad')); }
    });
    const memoryFile = id => path.join(a.dir, 'characters', '.memories', require('../src/main/store/resourceIdentity').contentHashExact(id) + '.json');
    await test('memory read, replacement, patch and deletion agree on the stored identity and shape', async () => {
      const id = 'owner', ref = 'character-memory:' + id;
      const file = memoryFile(id);
      const own = { characterId: id, factsKnown: [{ id: 'owned' }] };
      const other = { characterId: 'other', factsKnown: [{ id: 'unrelated' }] };
      await data.writeCharacterMemory(a.dir, own);
      await data.writeCharacterMemory(a.dir, other);
      const original = await fs.readFile(file);
      const unrelated = await fs.readFile(memoryFile('other'));
      const invalidUtf8 = Buffer.concat([Buffer.from('{"characterId":"owner","note":"'), Buffer.of(255), Buffer.from('"}')]);
      for (const value of [JSON.stringify(other), '{}', 'null', '{', invalidUtf8, JSON.stringify({ characterId: id, factsKnown: 1 })]) {
        await fs.writeFile(file, value);
        for (const operation of [
          () => readResource(a, ref), () => data.characterMemoryExists(a.dir, id),
          () => data.writeCharacterMemory(a.dir, own), () => data.patchCharacterMemory(a.dir, id, {}),
          () => deleteResource(a, ref),
        ]) {
          await assert.rejects(operation);
          assert.deepEqual(await fs.readFile(file), Buffer.from(value));
        }
      }
      await fs.writeFile(file, original);
      for (const body of [{}, { ...other, factsKnown: [] }]) {
        await assert.rejects(writeResource(a, ref, body));
        assert.deepEqual(await fs.readFile(file), original);
        assert.deepEqual(await fs.readFile(memoryFile('other')), unrelated);
      }
    });
    await test('MCP memory reads use one snapshot when the file disappears', async () => {
      const id = 'single', ref = 'character-memory:' + id;
      const file = memoryFile(id);
      await data.writeCharacterMemory(a.dir, { characterId: id, factsKnown: [{ id: 'seen' }] });
      const read = fs.readFile;
      let reads = 0;
      fs.readFile = async (target, ...args) => {
        if (target !== file) return read(target, ...args);
        reads++;
        const value = await read(target, ...args);
        await fs.unlink(file);
        return value;
      };
      try {
        assert.deepEqual(JSON.parse((await readResource(a, ref)).content).factsKnown, [{ id: 'seen' }]);
        assert.equal(reads, 1);
      } finally { fs.readFile = read; }
      await assert.rejects(readResource(a, ref), error => error.details?.reason === 'resource_not_found');
      assert.deepEqual((await data.readCharacterMemory(a.dir, id)).factsKnown, []);
    });
    await test('legacy memory deletion checks both copies first and project rollback restores both', async () => {
      const id = 'prior+id', ref = 'character-memory:' + id;
      const file = memoryFile(id);
      const legacy = path.join(a.dir, 'characters', 'prior_id.memory.json');
      const old = JSON.stringify({ characterId: id, factsKnown: [{ id: 'first' }], extended: 7 });
      await fs.writeFile(legacy, old);
      const updated = await data.patchCharacterMemory(a.dir, id, { factsKnown: [{ id: 'second' }] });
      assert.deepEqual(updated.factsKnown.map(item => item.id), ['first', 'second']);
      assert.equal(updated.extended, 7);
      assert.equal(await fs.readFile(legacy, 'utf8'), old);
      const current = await fs.readFile(file);
      await fs.writeFile(legacy, JSON.stringify({ characterId: id, factsKnown: false }));
      await assert.rejects(deleteResource(a, ref));
      assert.deepEqual(await fs.readFile(file), current);
      await fs.writeFile(legacy, old);
      await assert.rejects(require('../src/main/store/projectTransactions').transaction(a.dir, async () => {
        await deleteResource(a, ref);
        for (const target of [file, legacy]) await assert.rejects(fs.stat(target), { code: 'ENOENT' });
        throw new Error('fixture abort');
      }), /fixture abort/);
      assert.deepEqual(await fs.readFile(file), current);
      assert.equal(await fs.readFile(legacy, 'utf8'), old);
      await deleteResource(a, ref);
      for (const target of [file, legacy]) await assert.rejects(fs.stat(target), { code: 'ENOENT' });
    });
    await test('canonical and old memory links cannot supply or redirect a record', async () => {
      const id = 'linked';
      const outside = path.join(root, 'outside.json');
      const value = JSON.stringify({ characterId: id, factsKnown: [{ id: 'external' }] });
      await fs.writeFile(outside, value);
      for (const link of [memoryFile(id), path.join(a.dir, 'characters', id + '.memory.json')]) {
        for (const makeLink of [fs.symlink, fs.link]) {
          await makeLink(outside, link);
          try {
            await assert.rejects(data.readCharacterMemory(a.dir, id), /link/);
            await assert.rejects(data.writeCharacterMemory(a.dir, { characterId: id }), /link/);
            await assert.rejects(data.deleteCharacterMemory(a.dir, id), /link/);
            assert.equal((await fs.stat(link)).ino, (await fs.stat(outside)).ino);
            assert.equal(await fs.readFile(outside, 'utf8'), value);
          } finally { await fs.unlink(link); }
        }
      }
    });
    await test('ordinary Markdown and unsupported YAML preserve all bytes; recognized metadata roundtrips scalar types', async () => {
      for(const text of ['---\n这是一封必须保留的信。\n---\n后续正文。','---\nnote: 信件内容\n---\n后续正文。','引文\n---\ntitle: 内嵌\n---\n正文','---\ntitle: 有标题\n嵌入文档\n---\n正文','---\ntitle: X\nlist: [a,b]\n---\n正文']) {
        assert.equal(parseFrontmatter(text).metadata,null);
        await data.writeChapter(a.dir,'chapter-001.md',text); assert.equal(await data.readChapter(a.dir,'chapter-001.md'),text);
        const read=await data.readChapterWithMeta(a.dir,'chapter-001.md');await data.writeChapterWithMeta(a.dir,'chapter-001.md',read.content,read.metadata,{baseContent:read.content});
        assert.equal(await data.readChapterRaw(a.dir,'chapter-001.md'),text);
      }
      assert.equal(parseFrontmatter('---\n  title: 旧缩进格式\n  custom: 保留\n---\n正文').metadata.custom,'保留');
      assert.equal(parseFrontmatter('---\ntitle: 标题\nunknown:\n  child: 值\n---\n正文').metadata,null);
      const text='\uFEFF---\r\ntitle： "001"\r\nvolume: 2\r\ncustom: \'it\'\'s kept\'\r\n---\r\n\r\n\r\n正文';
      const parsed=parseFrontmatter(text); assert.equal(parsed.metadata.title,'001');assert.equal(parsed.metadata.volume,2);assert.equal(parsed.metadata.custom,"it's kept");assert.equal(parsed.body,'\r\n正文');
      await data.writeChapter(a.dir,'chapter-001.md',text);await data.writeChapterWithMeta(a.dir,'chapter-001.md','新正文',parsed.metadata,{baseContent:parsed.body});
      assert.equal(await data.readChapterRaw(a.dir,'chapter-001.md'),text.slice(0,text.length-parsed.body.length)+'新正文');
      await data.writeChapterWithMeta(a.dir,'chapter-001.md','再修正文',{title:'新标题'},{baseContent:'新正文'});
      assert.equal((await data.readChapterWithMeta(a.dir,'chapter-001.md')).metadata.custom,"it's kept");
      const round=parseFrontmatter(serializeFrontmatter({title:'001',custom:'a\nb',volume:-2},'正文')); assert.deepEqual(round.metadata,{title:'001',custom:'a\nb',volume:-2});
    });
    await test('renderer default migration never writes, historical targets and unreadable caches are explicit', async () => {
      const moduleText=await fs.readFile(path.resolve('src/services/legacyMigration.js'),'utf8');
      const service=await import('data:text/javascript;base64,'+Buffer.from(moduleText).toString('base64'));
      const values=new Map([['mana-chapters-v1',JSON.stringify([{content:'旧稿'}])]]);
      global.localStorage={getItem:key=>values.get(key)||null,key:index=>[...values.keys()][index],get length(){return values.size;}};
      let calls=0;global.window={mana:{novel:{importLegacy:async()=>{calls++;return {};}}}};
      try {
        assert.equal(await service.migrateLegacyToNovel('new-A'),null);assert.equal(await service.migrateLegacyToNovel('new-B'),null);assert.equal(calls,0);
        values.set('mana-migrated-to-novel-old-owner','1');
        await assert.rejects(service.migrateLegacyToNovel('new-B',{confirmed:true}),/其他作品/);assert.equal(calls,0);
        global.localStorage.getItem=()=>{throw new Error('storage unavailable');};assert.throws(()=>service.inspectLegacySource(),/storage unavailable/);
      } finally {delete global.localStorage;delete global.window;}
    });
    const source={chaptersRaw:JSON.stringify([{content:'原旧章一'},{content:'原旧章二'}]),styleRaw:'旧文风\n'};
    await test('opening/inspection cannot migrate; explicit destination owns source once and transaction failure is retryable', async () => {
      await assert.rejects(legacy.importLegacy({novelId:b.id,source,confirmed:false})); assert.equal((await data.listChapters(b.dir)).length,0);
      const write=data.writeChapter; let writes=0;
      data.writeChapter=async(...args)=>{if(++writes===2)throw new Error('injected write failure');return write(...args);};
      try {await assert.rejects(legacy.importLegacy({novelId:b.id,source,confirmed:true}),/injected/);} finally {data.writeChapter=write;}
      assert.equal((await data.listChapters(b.dir)).length,0);assert.equal(await data.readStyleMemory(b.dir),'');
      await assert.rejects(legacy.importLegacy({novelId:a.id,source,confirmed:true}),/绑定/);
      await assert.rejects(legacy.importLegacy({novelId:b.id,source:{...source,styleRaw:'已改变来源'},confirmed:true}),/来源已改变/);
      const receipt=await legacy.importLegacy({novelId:b.id,confirmed:true,resume:true});assert.equal(receipt.migratedChapters,2);
      assert.equal(await data.readChapterRaw(b.dir,'chapter-001.md'),'原旧章一');assert.equal(await data.readStyleMemory(b.dir),'旧文风\n');
      assert.deepEqual(await legacy.importLegacy({novelId:b.id,source,confirmed:true}),receipt);
      assert.deepEqual(await legacy.importLegacy({novelId:b.id,confirmed:true,resume:true}),receipt);
      await data.writeChapter(b.dir,'chapter-001.md','用户后来修订');await legacy.importLegacy({novelId:b.id,source,confirmed:true});assert.equal(await data.readChapterRaw(b.dir,'chapter-001.md'),'用户后来修订');
    });
    await test('read failure never becomes an empty target or completed claim', async () => {
      await fs.rm(path.join(process.env.MANA_USER_DATA_ROOT,'legacy-browser-source.json'));
      const list=data.listChapters; data.listChapters=async()=>{throw new Error('read denied');};
      try {await assert.rejects(legacy.importLegacy({novelId:a.id,source,confirmed:true}),/read denied/);} finally {data.listChapters=list;}
      await assert.rejects(fs.stat(path.join(process.env.MANA_USER_DATA_ROOT,'legacy-browser-source.json')),e=>e.code==='ENOENT');
      const read=data.readStyleMemory;data.readStyleMemory=async()=>{throw new Error('style read denied');};
      // Empty, new target ensures both preflight reads are reached.
      const c=await novels.createNovel({title:'隔离丙',dir:path.join(root,'c')});
      try {await assert.rejects(legacy.importLegacy({novelId:c.id,source,confirmed:true}),/style read denied/);}finally{data.readStyleMemory=read;}
      await assert.rejects(fs.stat(path.join(process.env.MANA_USER_DATA_ROOT,'legacy-browser-source.json')),e=>e.code==='ENOENT');
      await fs.writeFile(path.join(process.env.MANA_USER_DATA_ROOT,'legacy-browser-source.json'),'null');
      await assert.rejects(legacy.importLegacy({novelId:c.id,source,confirmed:true}),/记录损坏/);
      assert.equal(await fs.readFile(path.join(process.env.MANA_USER_DATA_ROOT,'legacy-browser-source.json'),'utf8'),'null');
    });
    await test('an unassigned imported title cannot prepend an empty Markdown heading to intact source', async () => {
      const source = '# 第1章 档案\n\n林青十八岁。林清年龄未提及。\n';
      const staging = require('../src/main/import/stagingProject');
      const staged = await staging.createStagingProject({ chapters: [{ title: '', content: source }] });
      const dir = path.join(process.env.MANA_USER_DATA_ROOT, 'import-staging', staged.importId);
      assert.equal(await fs.readFile(path.join(dir, 'chapters/chapter-001.md'), 'utf8'), source);
      assert.equal((await data.readChapterMeta(dir, 'chapter-001.md')).title, '第1章 档案');
    });
    await test('all early and final user decisions survive full-length staging in source order', async () => {
      const {buildAnalysisHints}=require('../src/main/import/chatboxParser');
      const transcript={messages:[{role:'user',content:'早期有效约束：不得删除甲。\n'+'早期设定。'.repeat(17000)},{role:'user',content:'最终修改：保留所有旧角色，不要换名字。'}]};
      const hints=buildAnalysisHints(transcript,30000);assert.ok(hints.includes(transcript.messages[0].content));assert.ok(hints.includes(transcript.messages[1].content));assert.ok(hints.includes('用户消息 2'));
      assert.ok(hints.indexOf(transcript.messages[0].content) < hints.indexOf(transcript.messages[1].content));
      const staged=await require('../src/main/import/stagingProject').createStagingProject({chapters:[{title:'片段',content:'正文'}],metadata:{analysisHints:hints}});
      const dir=path.join(process.env.MANA_USER_DATA_ROOT,'import-staging',staged.importId);assert.equal(await fs.readFile(path.join(dir,'sources','analysis-hints.md'),'utf8'),hints);
      const extractor=require('../src/main/import/chatboxDraftExtractor'),originalExtract=extractor.extractFinalDraftFromChatbox;
      extractor.extractFinalDraftFromChatbox=async()=>({chapters:[{title:'暂存正文',content:'正文'}]});
      try {
        const files=[];
        for(const [index,decision] of ['早期仍有效决定','最终修订意见'].entries()) {
          const file=path.join(root,`source-${index}.html`);files.push(file);
          await fs.writeFile(file,`<html><title>来源${index}</title><body>chatboxai.app<div class="mb-4"><b>USER:</b><div class="break-words">${decision}</div></div><hr/></div></body></html>`);
        }
        const combined=await require('../src/main/import/fileParser').parseNovelFiles(files);
        assert.equal(combined.metadata.analysisHints.split('早期仍有效决定').length-1,1);
        assert.equal(combined.metadata.analysisHints.split('最终修订意见').length-1,1);
        assert.ok(combined.metadata.analysisHints.includes('导入来源 1 · source-0.html'));
        assert.ok(combined.metadata.analysisHints.includes('导入来源 2 · source-1.html'));
      } finally {extractor.extractFinalDraftFromChatbox=originalExtract;}

    });
    await test('ending assessment passes only independent current complete evidence; refusal, unknown and changed versions stay open', async () => {
      const {assessReview}=require('../src/main/codex-runtime/reviewLedger');
      const {evaluateTaskResult}=require('../src/main/codex-runtime/taskCompletion');
      const jobs=require('../src/main/codex-runtime/narrativeReviewJobs');
      await data.writeChapter(a.dir,'chapter-002.md','他归还钥匙，与旧友告别。所有约定已兑现。');
      const resource=await readResource(a,'chapter:chapter-002.md'),ref=resource.resourceRef;
      const run={entry:a,taskConstraints:{operation:'write',targetResourceRefs:[ref],requiresCompleteEnding:true,narrativeAuditRequired:true,reviewRequired:true},committedResources:[{resourceRef:ref,mode:'replace',newHash:resource.sourceHash}],items:[{type:'reviewSourceDelivery',origin:'host',status:'completed',result:{structuredContent:{resourceRef:ref,hash:resource.sourceHash,content:resource.content,offset:0,mode:'content'}}}],text:'完成'};
      const bundle={targets:[ref],sources:[resource],citations:jobs.citationCatalogue([resource]),taskConstraints:run.taskConstraints};
      assert.ok(jobs.makeReviewSchema(bundle).properties.ending.required.includes('evidence'));assert.ok(jobs.makeReviewSchema(bundle).properties.reviews.items.properties.aspects.items.enum.includes('ending'));
      const report={issues:[],coveredResourceRefs:[ref],reviews:[{resourceRef:ref,aspects:['ending'],conclusion:'主要约定兑现，归还钥匙构成收束。',limitations:[]}],ending:{status:'passed',rationale:'结尾回应钥匙约定',evidence:[{resourceRef:ref,quote:resource.content,location:'L1'}]}};
      for(const status of ['passed','failed','unknown']) {
        report.ending.status=status;
        run.reviewRecord=await assessReview(a,{...run,text:'```json\n'+JSON.stringify(report)+'\n```',resolutionAuthority:'independent_review'});
        run.reviewSubmission={origin:'host_readonly_analysis',report};
        const result=await evaluateTaskResult(run,true);assert.equal(result.goalVerified,status==='passed');assert.equal(result.contentReview.ending.status,status);
        const history=require('../src/main/store/chatHistory'),runs=require('../src/main/store/chatRuns');
        const thread=await history.createThread({novelId:a.id,title:'结局继续-'+status});
        const runId='ending-'+status;
        await history.ensureRuntimeMessage(thread.id,{id:'message-'+status,role:'assistant',text:'结局评阅',runtimeTaskRunId:runId});
        await runs.save({runId,version:1,novelId:a.id,conversationId:thread.id,taskId:'logical-ending',status:'completed',taskConstraints:run.taskConstraints,taskResult:result,savedResources:run.committedResources});
        const saved=await runs.get(runId);assert.equal(saved.taskResult.contentReview.ending.status,status);
        const payload={novelId:a.id,conversationId:thread.id,text:'继续未完成任务',continueFromRunId:runId};
        const continueTask=require('../src/main/codex-runtime/taskContinuation').prepareTaskContinuation;
        if(status==='passed') await assert.rejects(continueTask(payload),e=>e.code==='continuation_unavailable');
        else {
          const next=await continueTask(payload);assert.equal(next.taskId,'logical-ending');assert.equal(next.taskConstraints.requiresCompleteEnding,true);
          assert.equal(next.continuation.savedResources[0].newHash,resource.sourceHash);
          if(status==='unknown') assert.equal(require('../src/main/codex-runtime/ordinaryWriting').shouldPrepare({...next,persistence:'chat'},next.taskConstraints),false);
        }

      }
      report.ending.status='passed';run.reviewRecord=await assessReview(a,{...run,text:'```json\n'+JSON.stringify(report)+'\n```',resolutionAuthority:'independent_review'});
      await data.writeChapter(a.dir,'chapter-002.md','结局已改，约定尚未兑现。');
      const changed=await evaluateTaskResult(run,true);assert.equal(changed.goalVerified,false);assert.equal(changed.contentReview.ending.status,'stale');
      const unattested=await assessReview(a,{...run,text:'```json\n'+JSON.stringify(report)+'\n```'});assert.equal(unattested.ending.status,'required_not_evaluated');
    });
    await test('metadata rejects linked files and invalid UTF-8 before reading, saving or deleting', async () => {
      const entry = await novels.createNovel({ title: '登记原书', dir: path.join(root, 'guarded-meta') });
      const file = path.join(entry.dir, 'novel.json');
      const name = 'chapter-001.md';
      await data.writeChapterWithMeta(entry.dir, name, '原稿', { volume: 1, section: 1 });
      const structure = { version: 2, volumes: [
        { id: 'v1', name: '卷一', sections: [{ id: 's1', name: '节一', chapterFiles: [name] }] },
      ] };
      const request = { commandId: 'guarded-delete', confirmed: true, volumeId: 'v1', chapterFiles: [name], baseStructure: structure };
      const foreign = path.join(root, 'foreign.json');
      const bytes = Buffer.from(JSON.stringify({
        id: entry.id, title: '同编号外书', annotation: '!', chapterNaming: { rule: '外部{n}' }, structure,
      }));
      await fs.writeFile(foreign, bytes);
      const broken = Buffer.from(bytes);
      broken[broken.indexOf('!')] = 0xff;
      for (const makeLink of [fs.symlink, fs.link, null]) {
        await fs.unlink(file);
        if (makeLink) await makeLink(foreign, file);
        else await fs.writeFile(file, broken);
        const code = makeLink ? 'invalid_resource_name' : 'invalid_utf8';
        for (const operation of [
          () => novels.readNovelMetadata(entry.dir, { expectedId: entry.id }),
          () => novels.openNovel(entry.id),
          () => novels.importExistingNovel(entry.dir),
          () => readResource(entry, 'novel:meta'),
          () => data.readChapterNaming(entry.dir),
          () => novels.saveNovelMeta(entry.id, { title: '禁止保存' }),
          () => writeResource(entry, 'novel:meta', { id: entry.id, title: '禁止写入' }),
          () => data.deleteStructure(entry.dir, request),
        ]) await assert.rejects(operation(), { code });
        assert.deepEqual(await fs.readFile(file), makeLink ? bytes : broken);
        assert.deepEqual(await fs.readFile(foreign), bytes);
        assert.equal(await data.readChapter(entry.dir, name), '原稿');
        assert.equal((await novels.listNovels()).find(row => row.id === entry.id).title, entry.title);
      }
      // Directory-only callers historically read configuration without a registered ID.
      const chapterNaming = { rule: '旧稿{n}', separator: '-' };
      await fs.writeFile(file, JSON.stringify({ chapterNaming, structure, extra: '保留' }));
      assert.deepEqual(await data.readChapterNaming(entry.dir), chapterNaming);
      await assert.rejects(novels.openNovel(entry.id), { code: 'recovery_required' });
      await data.deleteStructure(entry.dir, request);
      assert.equal(JSON.parse(await fs.readFile(file, 'utf8')).extra, '保留');
    });
    await test('registered public entry points reject swapped identities without changing bytes and can recover', async () => {
      const first=await novels.createNovel({title:'身份甲',dir:path.join(root,'identity-a')});
      const second=await novels.createNovel({title:'身份乙',dir:path.join(root,'identity-b')});
      const firstFile=path.join(first.dir,'novel.json'),secondFile=path.join(second.dir,'novel.json');
      const firstBytes=await fs.readFile(firstFile),secondBytes=await fs.readFile(secondFile);
      await fs.writeFile(firstFile,secondBytes);
      for(const operation of [
        ()=>novels.getNovelById(first.id),()=>novels.pathsFor(first.id),()=>novels.openNovel(first.id),
        ()=>novels.saveNovelMeta(first.id,{title:'不得覆盖乙'}),()=>novels.getChapterNamingRule(first.id),
        ()=>novels.setChapterNamingRule(first.id,'第{n}节'),
      ]) await assert.rejects(operation(),error=>error.code==='recovery_required');
      await assert.rejects(novels.createNovel({title:'不得覆盖登记目录',dir:first.dir}),error=>error.code==='resource_name_conflict');
      assert.deepEqual(await fs.readFile(firstFile),secondBytes);assert.deepEqual(await fs.readFile(secondFile),secondBytes);
      assert.equal((await novels.listNovels()).find(entry=>entry.id===first.id).title,'身份甲');
      assert.equal((await novels.openNovel(second.id)).meta.id,second.id);
      await fs.writeFile(firstFile,firstBytes);
      const recovered=await novels.openNovel(first.id);assert.equal(recovered.entry.id,first.id);assert.equal(recovered.meta.id,first.id);
      assert.equal(await novels.getNovelById('not-registered'),null);
    });
    await test('create validates aliases and copied identities before writes while explicit import retains move controls', async () => {
      const original=await novels.createNovel({title:'搬迁源',dir:path.join(root,'move-source')});
      await novels.saveNovelMeta(original.id,{customExtension:{kept:true}});
      const originalFile=path.join(original.dir,'novel.json'),originalBytes=await fs.readFile(originalFile);
      const copiedDir=path.join(root,'move-copy'),copiedFile=path.join(copiedDir,'novel.json');
      await fs.mkdir(copiedDir,{recursive:true});await fs.writeFile(copiedFile,originalBytes);
      await assert.rejects(novels.createNovel({title:'不得隐式搬迁',dir:copiedDir}),error=>error.code==='recovery_required');
      assert.deepEqual(await fs.readFile(copiedFile),originalBytes);assert.deepEqual(await fs.readFile(originalFile),originalBytes);
      await assert.rejects(fs.stat(path.join(copiedDir,'.mana-project')),error=>error.code==='ENOENT');
      await assert.rejects(fs.stat(path.join(copiedDir,'chapters')),error=>error.code==='ENOENT');
      const alias=path.join(root,'move-source-alias');await fs.symlink(original.dir,alias,'dir');
      assert.equal((await novels.readNovelMetadata(alias, { expectedId: original.id })).title, original.title);
      assert.equal(JSON.parse((await readResource({ ...original, dir: alias }, 'novel:meta')).content).id, original.id);
      assert.deepEqual(await novels.createNovel({title:'重复创建',dir:alias}),{id:original.id,title:original.title,dir:alias});
      assert.deepEqual(await fs.readFile(originalFile),originalBytes);
      await assert.rejects(novels.importExistingNovel(copiedDir,{allowMove:false}),error=>error.code==='recovery_required');
      assert.equal((await novels.openNovel(original.id)).entry.dir,original.dir);
      const receipt={projectId:original.id,targetDir:copiedDir,receiptId:'promotion-kept'};
      assert.deepEqual(await novels.importExistingNovel(copiedDir,{promotionReceipt:receipt}),{id:original.id,title:original.title,dir:copiedDir});
      assert.equal((await novels.openNovel(original.id)).entry.dir,copiedDir);
      assert.deepEqual((await novels.listNovels()).find(entry=>entry.id===original.id).importPromotionReceipt,receipt);
      assert.deepEqual(await fs.readFile(originalFile),originalBytes);
      await novels.importExistingNovel(original.dir);assert.equal((await novels.openNovel(original.id)).entry.dir,original.dir);
    });
    await test('opening a valid legacy import creates the standard layout only after metadata validation', async () => {
      const legacyDir=path.join(root,'legacy-open'),legacyFile=path.join(legacyDir,'novel.json');
      await fs.mkdir(legacyDir,{recursive:true});
      await fs.writeFile(legacyFile,JSON.stringify({id:'legacy-open-id',title:'旧项目',legacyField:{kept:true}}));
      const imported=await novels.importExistingNovel(legacyDir);
      assert.equal(imported.id,'legacy-open-id');
      await assert.rejects(fs.stat(path.join(legacyDir,'chapters')),error=>error.code==='ENOENT');
      const opened=await novels.openNovel(imported.id);
      assert.equal(opened.meta.legacyField.kept,true);
      assert.equal((await fs.stat(path.join(legacyDir,'chapters'))).isDirectory(),true);
      assert.equal((await fs.stat(path.join(legacyDir,'characters'))).isDirectory(),true);
      const corruptDir=path.join(root,'legacy-corrupt'),corruptFile=path.join(corruptDir,'novel.json');
      await fs.mkdir(corruptDir,{recursive:true});await fs.writeFile(corruptFile,JSON.stringify({id:'legacy-corrupt-id',title:'损坏旧项目'}));
      const corrupt=await novels.importExistingNovel(corruptDir);await fs.writeFile(corruptFile,'null');
      await assert.rejects(novels.openNovel(corrupt.id),error=>error.code==='recovery_required');
      await assert.rejects(fs.stat(path.join(corruptDir,'chapters')),error=>error.code==='ENOENT');
    });
    await test('import retries metadata that appears while waiting for the registry lock', async () => {
      const dir=path.join(root,'import-appears'),file=path.join(dir,'novel.json');
      await fs.mkdir(dir,{recursive:true});
      const transactions=require('../src/main/store/projectTransactions'),exclusive=transactions.exclusive;let appeared=false;
      transactions.exclusive=async(key,operation)=>{
        if(!appeared&&!String(key).includes('novel-identity-leases')) {
          appeared=true;await fs.writeFile(file,JSON.stringify({id:'import-appears-id',title:'等待期间出现',legacyField:{kept:true}}));
        }
        return exclusive(key,operation);
      };
      let imported;
      try{imported=await novels.importExistingNovel(dir);}finally{transactions.exclusive=exclusive;}
      assert.deepEqual(imported,{id:'import-appears-id',title:'等待期间出现',dir});
      assert.equal(appeared,true);
      assert.equal(JSON.parse(await fs.readFile(file,'utf8')).legacyField.kept,true);
    });
    await test('an inaccessible offline registration does not block independent create or import', async () => {
      const staleParent=path.join(root,'offline-enotdir-parent'),staleDir=path.join(staleParent,'legacy');
      const stale=await novels.createNovel({title:'离线旧登记',dir:staleDir});
      const staleRegistration=(await novels.listNovels()).find(entry=>entry.id===stale.id);
      await fs.rename(staleDir,path.join(root,'offline-enotdir-moved'));
      await fs.rmdir(staleParent);await fs.writeFile(staleParent,'ordinary file blocks the old path');
      const created=await novels.createNovel({title:'独立新建',dir:path.join(root,'independent-after-enotdir')});
      assert.equal(created.title,'独立新建');
      const importDir=path.join(root,'independent-import-after-enotdir');
      await fs.mkdir(importDir,{recursive:true});
      await fs.writeFile(path.join(importDir,'novel.json'),JSON.stringify({id:'independent-import-enotdir-id',title:'独立导入'}));
      assert.deepEqual(await novels.importExistingNovel(importDir),{id:'independent-import-enotdir-id',title:'独立导入',dir:importDir});
      assert.deepEqual((await novels.listNovels()).find(entry=>entry.id===stale.id),staleRegistration);
    });
    await test('missing corrupt and offline metadata stay distinguishable without read-path initialization', async () => {
      const absent=path.join(root,'absent-import');
      await assert.rejects(novels.importExistingNovel(absent),error=>error.code==='novel_metadata_missing');
      await assert.rejects(fs.stat(absent),error=>error.code==='ENOENT');
      const offline=await novels.createNovel({title:'离线项目',dir:path.join(root,'offline')});
      await fs.rm(offline.dir,{recursive:true,force:true});
      await assert.rejects(novels.getNovelById(offline.id),error=>error.code==='recovery_required');
      await assert.rejects(novels.openNovel(offline.id),error=>error.code==='recovery_required');
      await assert.rejects(novels.importExistingNovel(offline.dir),error=>error.code==='recovery_required');
      assert.ok((await novels.listNovels()).some(entry=>entry.id===offline.id));
      await assert.rejects(fs.stat(offline.dir),error=>error.code==='ENOENT');
      await novels.removeFromRegistry(offline.id);assert.equal(await novels.getNovelById(offline.id),null);
      const missing=await novels.createNovel({title:'登记后缺失',dir:path.join(root,'registered-missing')});
      const alias=path.join(root,'registered-missing-alias');await fs.symlink(missing.dir,alias,'dir');
      await fs.rm(path.join(missing.dir,'novel.json'));
      await assert.rejects(novels.importExistingNovel(alias),error=>error.code==='recovery_required');
      const corrupt=await novels.createNovel({title:'损坏项目',dir:path.join(root,'corrupt')}),corruptFile=path.join(corrupt.dir,'novel.json');
      await fs.writeFile(corruptFile,'{"id":');
      await assert.rejects(novels.getNovelById(corrupt.id),error=>/JSON|Unexpected|position/i.test(error.message));
      await fs.writeFile(corruptFile,'null');
      await assert.rejects(novels.getNovelById(corrupt.id),error=>error.code==='recovery_required');
      const racedDir=path.join(root,'import-race'),racedFile=path.join(racedDir,'novel.json');
      await fs.mkdir(racedDir,{recursive:true});await fs.writeFile(racedFile,JSON.stringify({id:'import-race-id',title:'等待期间消失',legacyField:{kept:true}}));
      const transactions=require('../src/main/store/projectTransactions'),exclusive=transactions.exclusive;let removed=false;
      transactions.exclusive=async(key,operation)=>{
        if(!removed&&String(key).includes('novel-identity-leases')){removed=true;await fs.rm(racedFile);}
        return exclusive(key,operation);
      };
      try{await assert.rejects(novels.importExistingNovel(racedDir),error=>error.code==='recovery_required');}finally{transactions.exclusive=exclusive;}
      assert.equal(removed,true);await assert.rejects(fs.stat(path.join(racedDir,'chapters')),error=>error.code==='ENOENT');
    });
    console.log('source-authority-closure: ok ('+count+' scenarios)');
  } finally { await fs.rm(root,{recursive:true,force:true}); }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
