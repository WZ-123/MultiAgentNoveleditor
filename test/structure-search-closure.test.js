'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const data=require('../src/main/store/novelData'),search=require('../src/main/search/searchEngine'),{writeJson}=require('../src/main/store/jsonStore');
let passed=0,failed=0;async function check(name,fn){try{await fn();passed++;console.log('PASS',name);}catch(e){failed++;console.error('FAIL',name,e.stack);}}
(async()=>{const root=await fs.mkdtemp(path.join(os.tmpdir(),'mana-closure-fixed-'));const {restoreNovelStructure,serializeNovelStructure}=await import('../src/domain/novelStructure.mjs');
const structure={version:2,volumes:[{id:'v1',name:'目标卷',sections:[{id:'s1',name:'节',chapterFiles:['chapter-001.md']}]},{id:'empty',name:'空卷',sections:[]}]};
async function fixture(name){const dir=path.join(root,name);require('../src/main/store/paths').ensureNovelLayout(dir);await writeJson(path.join(dir,'novel.json'),{id:name,structure});await data.writeChapterWithMeta(dir,'chapter-001.md','',{volume:1,section:1});return dir;}
try{
await check('deleted empty file rejects an existing-resource save and requires explicit creation',async()=>{const dir=await fixture('empty');await data.deleteStructure(dir,{confirmed:true,commandId:'delete',volumeId:'v1',baseStructure:structure,chapterFiles:['chapter-001.md']});await assert.rejects(data.writeChapterWithMeta(dir,'chapter-001.md','未决定的草稿',{}, {baseContent:'',expectedExists:true}),/snapshot mismatch|不存在|删除/);await assert.rejects(fs.access(path.join(dir,'chapters/chapter-001.md')));await data.writeChapterWithMeta(dir,'chapter-001.md','明确恢复的草稿',{}, {baseContent:'',expectedExists:false});assert.equal(await data.readChapter(dir,'chapter-001.md'),'明确恢复的草稿');await assert.rejects(data.writeChapterWithMeta(dir,'chapter-001.md','覆盖恢复',{}, {expectedExists:false}));});
await check('same-name empty recreation rejects its predecessor generation despite equal body',async()=>{
 const dir=await fixture('generation-aba'),before=await data.readChapterWithMeta(dir,'chapter-001.md');
 await data.deleteChapter(dir,'chapter-001.md',{confirmed:true,commandId:'initial'});
 await data.writeChapterWithMeta(dir,'chapter-001.md','',{}, {expectedExists:false});
 const after=await data.readChapterWithMeta(dir,'chapter-001.md');assert.notEqual(after.generation,before.generation);
 await assert.rejects(data.writeChapterWithMeta(dir,'chapter-001.md','旧草稿',{}, {baseContent:'',expectedExists:true,expectedGeneration:before.generation}),e=>e.code==='chapter_generation_conflict');
 assert.equal(await data.readChapter(dir,'chapter-001.md'),'');
 await data.writeChapterWithMeta(dir,'chapter-001.md','核对后的新稿',{}, {baseContent:'',expectedExists:true,expectedGeneration:after.generation});
 assert.equal(await data.readChapter(dir,'chapter-001.md'),'核对后的新稿');assert.equal((await data.listChapterMetas(dir))[0].generation,after.generation);
});
await check('generation survives receipt pruning and a fresh process',async()=>{
 const dir=await fixture('generation-pruning');await data.deleteChapter(dir,'chapter-001.md',{confirmed:true,commandId:'kept-generation'});
 await data.writeChapterWithMeta(dir,'chapter-001.md','',{}, {expectedExists:false});const first=await data.readChapterWithMeta(dir,'chapter-001.md');
 const ledgerFile=path.join(dir,'.mana/chapter-delete-receipts.json'),ledger=JSON.parse(await fs.readFile(ledgerFile,'utf8'));
 ledger.receipts=Array.from({length:500},(_,i)=>({commandId:'old-'+i,name:'chapter-999.md',deleted:false}));await writeJson(ledgerFile,ledger);await data.deleteChapter(dir,'chapter-998.md',{commandId:'prune'});
 const {spawnSync}=require('node:child_process');const child=spawnSync(process.execPath,['-e',`require(${JSON.stringify(require.resolve('../src/main/store/novelData'))}).readChapterWithMeta(${JSON.stringify(dir)},'chapter-001.md').then(x=>process.stdout.write(JSON.stringify(x)))`],{encoding:'utf8',timeout:20000});
 assert.equal(child.status,0,child.stderr);assert.equal(JSON.parse(child.stdout).generation,first.generation);
});
await check('history restore rejects a same-bytes replacement after preview',async()=>{
 const dir=await fixture('history-generation'),rev=await data.createChapterRevision(dir,'chapter-001.md','历史正文',{volume:1,section:1},{source:'manual'});
 const preview=await data.readChapterRevision(dir,'chapter-001.md',rev.id),raw=await fs.readFile(path.join(dir,'chapters/chapter-001.md'),'utf8');
 await data.deleteChapter(dir,'chapter-001.md',{confirmed:true,commandId:'history-delete'});await data.writeChapterWithMeta(dir,'chapter-001.md','',{volume:1,section:1},{expectedExists:false});
 assert.equal(await fs.readFile(path.join(dir,'chapters/chapter-001.md'),'utf8'),raw);
 await assert.rejects(data.restoreChapterRevision(dir,'chapter-001.md',rev.id,{previewHash:preview.previewHash,targetHash:preview.targetHash,targetGeneration:preview.targetGeneration,baseContent:''}),e=>e.code==='chapter_generation_conflict');
 assert.equal(await data.readChapter(dir,'chapter-001.md'),'');
});
await check('v2 recovery permits confirmed deletion of unrelated empty volume without losing external files',async()=>{const dir=await fixture('external');await data.writeChapterWithMeta(dir,'chapter-002.md','外部新增',{volume:1,section:1});const base=serializeNovelStructure({volumes:restoreNovelStructure(structure,await data.listChapterMetas(dir))});const receipt=await data.deleteStructure(dir,{confirmed:true,commandId:'external-empty',volumeId:'empty',baseStructure:base,chapterFiles:[]});assert.equal(receipt.structure.volumes.some(v=>v.id==='empty'),false);assert.equal(await data.readChapter(dir,'chapter-002.md'),'外部新增');const recovered=receipt.structure.volumes[0].sections.find(s=>s.chapterFiles.includes('chapter-002.md'));assert.ok(recovered);});
await check('missing mappings do not make unrelated deletion permanently stale',async()=>{const dir=await fixture('missing');await fs.unlink(path.join(dir,'chapters/chapter-001.md'));const base=serializeNovelStructure({volumes:restoreNovelStructure(structure,await data.listChapterMetas(dir))});await data.deleteStructure(dir,{confirmed:true,commandId:'missing-empty',volumeId:'empty',baseStructure:base,chapterFiles:[]});});
await check('timeline parse failures retain line identity and distinguish failed and partial search',async()=>{const dir=await fixture('timeline');const file=path.join(dir,'timeline/events.jsonl');await fs.writeFile(file,'{"id":"bad","description":"损坏命中"\n');let result=await search.searchNovel(dir,'命中',{categories:['timeline']});assert.equal(result.status,'failed');assert.ok(result.failures.some(f=>f.resource==='timeline/events.jsonl'&&f.line===1));await fs.appendFile(file,JSON.stringify({id:'valid',description:'有效命中'})+'\n');result=await search.searchNovel(dir,'命中',{categories:['timeline']});assert.equal(result.status,'partial');assert.equal(result.results[0].title,'有效命中');assert.ok(result.failures.some(f=>f.line===1));});
await check('queued ordinary save after deletion cannot recreate an empty chapter',async()=>{const dir=await fixture('queued-delete');let release,entered;const started=new Promise(r=>{entered=r}),gate=new Promise(r=>{release=r});const deletion=require('../src/main/store/projectTransactions').transaction(dir,async()=>{await data.deleteStructure(dir,{confirmed:true,commandId:'queued',volumeId:'v1',baseStructure:structure,chapterFiles:['chapter-001.md']});entered();await gate;});await started;const save=data.writeChapterWithMeta(dir,'chapter-001.md','迟到自动保存',{}, {baseContent:'',expectedExists:true});const rejected=assert.rejects(save,/snapshot mismatch/);release();await deletion;await rejected;assert.equal((await data.readChapterWithMeta(dir,'chapter-001.md')).exists,false);});
await check('simultaneous explicit restorations allow exactly one creator',async()=>{const dir=await fixture('double-create');await fs.unlink(path.join(dir,'chapters/chapter-001.md'));const results=await Promise.allSettled(['甲恢复','乙恢复'].map(content=>data.writeChapterWithMeta(dir,'chapter-001.md',content,{}, {expectedExists:false})));assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.filter(r=>r.status==='rejected').length,1);assert.equal(await data.readChapter(dir,'chapter-001.md'),'甲恢复');});
await check('tied chapter results retain file order before truncation regardless of read completion', async () => {
 const dir = await fixture('chapter-order');
 const names = Array.from({ length: 8 }, (_, i) => 'chapter-00' + (i + 1) + '.md');
 for (const name of names) await fs.writeFile(path.join(dir, 'chapters', name), '同分正文');
 const read = data.readChapter;
 try {
  for (const cap of [2, 8]) {
   const second = Promise.withResolvers();
   data.readChapter = async (directory, name) => {
    const text = await read(directory, name);
    if (name === names[0]) await second.promise;
    if (name === names[1]) setImmediate(second.resolve);
    return text;
   };
   const result = await search.searchNovel(dir, '同分', { categories: ['chapters'], maxResultsPerCategory: cap });
   assert.deepEqual(result.results.filter(item => item.type === 'chapter_content').map(item => item.target.chapterFileName), names.slice(0, cap));
  }
 } finally { data.readChapter = read; }
});
await check('concurrent search scopes keep failure counts independent',async()=>{const originals={listChapters:data.listChapters,readChapter:data.readChapter,listChapterMetas:data.listChapterMetas,listTimeline:data.listTimeline};try{data.listChapters=async()=>[{name:'chapter-001.md'}];data.listChapterMetas=async()=>[];let release;let gate=new Promise(r=>{release=r});data.readChapter=async()=>{await gate;return '正常正文';};data.listTimeline=async(_dir,options)=>{await Promise.resolve();options.onError({line:2,code:'invalid_jsonl',message:'bad'});release();return [];};let result=await search.searchNovel(root,'无匹配',{categories:['chapters','timeline']});assert.equal(result.failures.some(f=>f.scope==='chapterContent'),false);gate=new Promise(r=>{release=r});data.readChapter=async()=>{release();throw Error('chapter denied');};data.listTimeline=async()=>{await gate;await new Promise(r=>setImmediate(r));return [];};result=await search.searchNovel(root,'无匹配',{categories:['chapters','timeline']});assert.equal(result.failures.some(f=>f.scope==='timeline'),false);assert.equal(result.status,'partial');}finally{Object.assign(data,originals);}});
await check('semantic timeline failures retain physical lines and valid neighbors without changing disk bytes',async()=>{const dir=await fixture('semantic');const file=path.join(dir,'timeline/events.jsonl');const input='\n'+JSON.stringify({id:'good',description:'应保留命中'})+'\n'+JSON.stringify({id:'bad',description:123,participants:['命中']})+'\n{bad json\n';await fs.writeFile(file,input);const result=await search.searchNovel(dir,'命中',{categories:['timeline']});assert.equal(result.status,'partial');assert.equal(result.results.length,1);assert.equal(result.results[0].title,'应保留命中');assert.ok(result.failures.some(f=>f.resource==='timeline/events.jsonl'&&f.line===3&&f.code==='invalid_record'));assert.ok(result.failures.some(f=>f.line===4&&f.code==='invalid_jsonl'));assert.equal(await fs.readFile(file,'utf8'),input);});
await check('valid JSON non-records are failed diagnostics, while valid legacy textual events remain searchable',async()=>{const dir=await fixture('shapes');const file=path.join(dir,'timeline/events.jsonl');await fs.writeFile(file,'null\nfalse\n123\n"string"\n[]\n{}\n');let result=await search.searchNovel(dir,'命中',{categories:['timeline']});assert.equal(result.status,'failed');assert.equal(result.failures.filter(f=>Number.isInteger(f.line)).length,6);await fs.writeFile(file,JSON.stringify({title:'旧格式命中'})+'\n'+JSON.stringify({id:'valid-blank',description:''})+'\n');result=await search.searchNovel(dir,'命中',{categories:['timeline']});assert.equal(result.status,'complete');assert.equal(result.results[0].title,'旧格式命中');await data.appendTimelineEvent(dir,{id:'nullable-title',title:null,description:'空标题也命中'});result=await search.searchNovel(dir,'命中',{categories:['timeline']});assert.equal(result.status,'complete');assert.ok(result.results.some(item=>item.title==='空标题也命中'));});
}finally{await fs.rm(root,{recursive:true,force:true});}console.log(`TEST_SUMMARY ${passed}/${passed+failed} passed, ${failed} failed`);if(failed)process.exitCode=1;})().catch(e=>{console.error(e);process.exitCode=1;});
