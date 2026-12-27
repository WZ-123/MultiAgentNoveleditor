'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');

async function main(){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'mana-scoped-resource-'));
 process.env.MANA_USER_DATA_ROOT=path.join(root,'data');
 const novel=await require('../src/main/store/novels').createNovel({title:'Scoped resources',dir:path.join(root,'novel')});
 const data=require('../src/main/store/novelData'),{getToolByName}=require('../src/main/mcp/tools');
 const ctx={novel,novelDir:novel.dir};let passed=0;
 const call=async(name,args)=>(await getToolByName(name).handler(args,ctx)).structuredContent;
 const test=async(name,fn)=>{await fn();passed++;console.log('PASS scoped-resource '+name);};
 try{
  await data.writeChapterWithMeta(novel.dir,'chapter-001.md','甲留下了铜钥匙。',{}, {baseContent:''});
  await data.writeWorld(novel.dir,{lore:'铜钥匙属于旧城。',places:[]});
  await data.writeCharacter(novel.dir,{id:'a',name:'甲',personality:'谨慎'});
  const broken=path.join(novel.dir,'characters','a.json'),original=await fs.readFile(broken,'utf8');
  await fs.writeFile(broken,'{broken character');
  await test('chapter list ignores a corrupt unrelated character and preserves pagination',async()=>{
   const result=await call('list_novel_resources',{kinds:['chapter'],limit:1});
   assert.deepEqual(result.data.map(item=>item.resourceRef),['chapter:chapter-001.md']);assert.equal(result.total,1);assert.equal(result.hasMore,false);
  });
  await test('chapter search ignores a corrupt unrelated character and returns the exact target',async()=>{
   const result=await call('search_novel_resources',{kinds:['chapter'],query:'铜钥匙'});
   assert.equal(result.total,1);assert.equal(result.data[0].resourceRef,'chapter:chapter-001.md');
  });
  await test('world queries also remain usable without silently accepting corrupt character data',async()=>{
   assert.equal((await call('list_novel_resources',{kinds:['world']})).total,2);
   assert.equal((await call('search_novel_resources',{kinds:['world'],query:'铜钥匙'})).data[0].resourceRef,'world:lore');
   await assert.rejects(call('list_novel_resources',{kinds:['character']}),SyntaxError);
   await assert.rejects(call('list_novel_resources',{}),SyntaxError);
   await assert.rejects(call('search_novel_resources',{query:'铜钥匙'}),SyntaxError);
  });
  await fs.writeFile(broken,original);
  await test('unfiltered queries still include the complete resource set once the bad resource is repaired',async()=>{
   const result=await call('list_novel_resources',{});assert.ok(result.data.some(item=>item.resourceRef==='character:a'));
   const found=await call('search_novel_resources',{query:'甲'});assert.ok(found.data.some(item=>item.resourceRef==='character:a'));assert.ok(found.data.some(item=>item.resourceRef==='chapter:chapter-001.md'));
  });
  await test('entity list stays metadata-only and scoped search returns only allowed normalized records', async () => {
   await data.upsertAsset(novel.dir, { id: 'key', name: '钥匙', description: '谨慎保管' });
   const kinds = ['character', 'asset'];
   const listed = await call('list_novel_resources', { kinds });
   assert.equal(listed.total, 2);
   for (const item of listed.data) assert.deepEqual(Object.keys(item).sort(), ['kind', 'resourceRef', 'title', 'workspacePath']);
   const { searchResources, readResource } = require('../src/main/mcp/novelResources');
   const options = { kinds, query: '谨慎', allowedResourceRefs: ['asset:key'] };
   const found = await searchResources(novel, options);
   assert.deepEqual(found.data.map(item => item.resourceRef), ['asset:key']);
   assert.equal(found.data[0].sourceHash, (await readResource(novel, 'asset:key')).sourceHash);
   assert.equal(found.data[0].evidenceAuthority, false);
   assert.equal(Object.hasOwn(found.data[0], 'content'), false);
   await data.upsertAsset(novel.dir, { id: 'key', name: '钥匙', description: '已经归还' });
   assert.equal((await searchResources(novel, options)).total, 0);
   assert.equal((await call('search_novel_resources', { kinds, query: '谨慎' })).total, 1);
  });
  await test('exact world lore reads do not depend on the places JSON, while affected and full reads still fail',async()=>{
   const places=path.join(novel.dir,'world','places.json'),before=await fs.readFile(places,'utf8');
   await fs.writeFile(places,'{broken places');
   try{
    const lore=await call('read_novel_resource',{resourceRef:'world:lore'});assert.equal(lore.content,'铜钥匙属于旧城。');assert.ok(lore.hash);
    assert.deepEqual(await data.readWorld(novel.dir,{fields:['lore']}),{lore:'铜钥匙属于旧城。'});
    await assert.rejects(call('read_novel_resource',{resourceRef:'world:places'}),SyntaxError);
    await assert.rejects(data.readWorld(novel.dir),SyntaxError);
   }finally{await fs.writeFile(places,before);}
   assert.deepEqual(await data.readWorld(novel.dir),{lore:'铜钥匙属于旧城。',places:[]});
  });
  await test('timeline sync and search read the event list once plus a separate strict collection', async () => {
   const { searchResources, readResource } = require('../src/main/mcp/novelResources');
   const { syncNativeNovelWorkspace } = require('../src/main/codex-runtime/nativeNovelWorkspace');
   const file = path.join(novel.dir, 'timeline', 'events.jsonl');
   const rows = Array.from({ length: 32 }, (_, id) => ({ id, event: '小明赶路' + id, legacy: { position: id } }));
   await fs.writeFile(file, rows.map(row => JSON.stringify(row)).join('\n'));
   const original = fs.readFile;
   let reads = 0;
   fs.readFile = async (target, ...args) => {
    if (target === file) reads++;
    return original(target, ...args);
   };
   const options = { kinds: ['timeline'], query: '小明' };
   const ref = 'timeline:event:0';
   try {
    const workspace = await syncNativeNovelWorkspace(novel, path.join(root, 'workspaces'));
    assert.equal(reads, 2, 'sync must not reopen the timeline for each event');
    assert.deepEqual(JSON.parse(workspace.snapshots.get(ref).content), rows[0]);
    reads = 0;
    const found = await searchResources(novel, options);
    assert.equal(reads, 2, 'search must not reopen the timeline for each event');
    assert.equal(found.total, rows.length + 1);
    assert.equal(found.data.find(item => item.resourceRef === ref).sourceHash, workspace.snapshots.get(ref).sourceHash);
    reads = 0;
    const scoped = await searchResources(novel, { ...options, allowedResourceRefs: [ref] });
    assert.equal(reads, 1, 'a scoped event must not read the strict collection');
    assert.deepEqual(scoped.data.map(item => item.resourceRef), [ref]);
   } finally { fs.readFile = original; }
   await fs.writeFile(file, JSON.stringify({ id: 0, event: '已抵达' }));
   assert.equal(JSON.parse((await readResource(novel, ref)).content).event, '已抵达');
   assert.equal((await searchResources(novel, options)).total, 0);
  });
  await test('legacy duplicate events retain descriptor order and first-match content beside malformed lines', async () => {
   const { listResources, searchResources, readResource, readWorkspaceResources } = require('../src/main/mcp/novelResources');
   const file = path.join(novel.dir, 'timeline', 'events.jsonl');
   const first = { id: 0, summary: '旧标题', event: '抵达旧港', involvedCharacters: ['甲'] };
   const duplicate = { id: '0', title: '后来的标题', event: '另一条记录' };
   await fs.writeFile(file, [JSON.stringify(first), '{broken', '{}', JSON.stringify(duplicate)].join('\n'));
   const ref = 'timeline:event:0';
   const options = { kinds: ['timeline'], allowedResourceRefs: [ref], query: '抵达旧港' };
   const listed = await listResources(novel, options);
   assert.deepEqual(listed.data, [first.summary, duplicate.title].map(title => ({ resourceRef: ref, kind: 'timeline', title })));
   const direct = await readResource(novel, ref);
   assert.deepEqual(JSON.parse(direct.content), first);
   const found = await searchResources(novel, options);
   assert.deepEqual(found.data, listed.data.map(item => ({
    ...item, sourceHash: direct.sourceHash, snippet: direct.content, evidenceAuthority: false,
   })));
   const snapshots = (await readWorkspaceResources(novel)).filter(item => item.kind === 'timeline');
   assert.deepEqual(snapshots, [direct, direct]);
   await assert.rejects(readResource(novel, 'timeline:event:missing'), { code: 'context_incomplete' });
   await assert.rejects(readResource(novel, 'timeline:all'), { code: 'timeline_corrupt', line: 2 });
   await assert.rejects(searchResources(novel, { ...options, allowedResourceRefs: ['timeline:all'] }), { code: 'timeline_corrupt' });
  });
  const storage = require('../src/main/store/projectTransactions');
  const { searchResources, listResourceDescriptors } = require('../src/main/mcp/novelResources');
  const { syncNativeNovelWorkspace } = require('../src/main/codex-runtime/nativeNovelWorkspace');
  await test('one journal recovery per listing, search or workspace snapshot, including nested reads', async () => {
   const entry = await require('../src/main/store/novels').createNovel({ title: '回执读取', dir: path.join(root, 'receipts') });
   for (let i = 0; i < 4; i++) {
    await data.writeCharacter(entry.dir, { id: 'c' + i, name: '港口人物' + i });
    await data.upsertAsset(entry.dir, { id: 'a' + i, name: '港口资产' + i });
   }
   const count = 3;
   for (let j = 0; j < count; j++) {
    await storage.transaction(entry.dir, async () => ({ j }), { id: 'manual-draft:fixture-' + j, fingerprint: 'test-' + j });
   }
   const options = { kinds: ['character', 'asset', 'character-memory'], query: '港口' };
   const journals = path.join(storage.canonicalRoot(entry.dir), '.mana', 'transactions');
   const mirrors = path.join(root, 'mirrors');
   const { readFile, writeFile } = fs;
   let reads = 0;
   fs.readFile = async (file, ...args) => {
    if (path.dirname(file) === journals) reads++;
    return readFile(file, ...args);
   };
   fs.writeFile = async (file, ...args) => {
    if (file.startsWith(mirrors + path.sep)) {
     await assert.rejects(fs.stat(path.join(entry.dir, '.mana', 'storage.lock')), { code: 'ENOENT' });
    }
    return writeFile(file, ...args);
   };
   try {
    const workspace = await syncNativeNovelWorkspace(entry, mirrors);
    assert.ok(workspace.snapshots.has('asset:a0'));
    assert.equal(reads, count, 'workspace');
    reads = 0;
    assert.equal((await searchResources(entry, options)).total, 8);
    assert.equal(reads, count, 'search');
    reads = 0;
    assert.equal((await listResourceDescriptors(entry, options)).length, 12);
    assert.equal(reads, count, 'listing');
    reads = 0;
    await storage.transaction(entry.dir, async () => {
     await listResourceDescriptors(entry, options);
     await searchResources(entry, options);
    });
    assert.equal(reads, count, 'nested operations reuse the transaction');
    reads = 0;
    assert.deepEqual(await listResourceDescriptors(entry, { kinds: ['unknown'] }), []);
    assert.equal((await listResourceDescriptors(entry, { kinds: ['world'] })).length, 2);
    const empty = await searchResources(entry, { query: '港口', kinds: ['world'], allowedResourceRefs: ['character:c1'] });
    assert.equal(empty.total, 0);
    assert.equal(reads, 0, 'static metadata and an empty selection need no disk access');
   } finally { Object.assign(fs, { readFile, writeFile }); }
   const journal = path.join(journals, (await fs.readdir(journals))[0]);
   await fs.writeFile(journal, '{broken');
   await assert.rejects(searchResources(entry, options), SyntaxError);
   await assert.rejects(syncNativeNovelWorkspace(entry, mirrors), SyntaxError);
  });

  await test('parallel descriptor and search failures wait for sibling reads before returning', async () => {
   for (const [first, second, kinds] of [
    ['listCharacters', 'listAssets', ['character', 'asset']],
    ['readWorld', 'readStyleMemory', ['world', 'style']],
   ]) {
    const original = { [first]: data[first], [second]: data[second] };
    const failure = new Error('fixture failure');
    let finished = false;
    data[first] = async () => { throw failure; };
    data[second] = async () => { await new Promise(resolve => setImmediate(resolve)); finished = true; return []; };
    try {
     await assert.rejects(searchResources(novel, { kinds, query: '甲' }), error => error === failure);
     assert.equal(finished, true, second);
    } finally { Object.assign(data, original); }
   }
  });

  await test('a concurrent chapter write cannot split listing and content into different versions', async () => {
   const options = { query: '铜钥匙', kinds: ['chapter'] };
   const original = data.listChapters;
   const listed = Promise.withResolvers(), resume = Promise.withResolvers();
   data.listChapters = async dir => {
    const result = await original(dir);
    listed.resolve();
    await resume.promise;
    return result;
   };
   try {
    const search = searchResources(novel, options);
    await listed.promise;
    const write = storage.transaction(novel.dir, () =>
     storage.writeFile(path.join(novel.dir, 'chapters', 'chapter-001.md'), '改写后的正文'));
    resume.resolve();
    const [found] = await Promise.all([search, write]);
    assert.equal(found.total, 1);
    assert.equal((await searchResources(novel, options)).total, 0);
   } finally { resume.resolve(); data.listChapters = original; }
  });

  console.log('mcp-scoped-resource-queries: '+passed+' scenarios passed');
 }finally{await fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
