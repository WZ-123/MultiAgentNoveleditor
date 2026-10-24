'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const style=require('../src/main/import/styleRegeneration'),reviews=require('../src/main/import/reviewStore');
async function fixture(fn){const root=await fs.mkdtemp(path.join(os.tmpdir(),'mana-style-unit-'));try{process.env.MANA_USER_DATA_ROOT=root;await fs.mkdir(path.join(root,'.mana'));await fs.mkdir(path.join(root,'chapters'));await fs.mkdir(path.join(root,'style'));await fs.writeFile(path.join(root,'chapters','chapter-001.md'),'“你好！”她说。\n她想了想，又摇头。');await fs.writeFile(path.join(root,'style','memory.md'),'原有文风\r\n');await fn(root);}finally{await fs.rm(root,{recursive:true,force:true});}}
const extractStyle=async()=>({output:'观察→犹疑→修正；短对话与动作交替。',evidence:{ranges:[[1,3]]},verification:{status:'supported',sourceChecked:true},authorConstraints:[],rounds:[]});
async function accept(root,id){const r=await reviews.get(root,id);await reviews.decide(root,id,Object.fromEntries(r.fields.map(f=>[f.id,0])));return reviews.finish(root,id,true);}
test('manual style is reviewed, durable, deduplicated, and read-back committed',()=>fixture(async root=>{let calls=0;const options={extractStyle:async()=>{calls++;return extractStyle();}};const [a,b]=await Promise.all([style.prepare(root,options),style.prepare(root,options)]);assert.equal(a.reviewId,b.reviewId);assert.equal(calls,1);assert.equal((await style.prepare(root,options)).reviewId,a.reviewId);assert.equal(await fs.readFile(path.join(root,'style/memory.md'),'utf8'),'原有文风\r\n');const r=await reviews.get(root,a.reviewId);assert.equal(r.fields.length,1);assert.ok(r.fields[0].candidates[0].sources[0].quoteExists);await accept(root,a.reviewId);assert.equal(await fs.readFile(path.join(root,'style/memory.md'),'utf8'),(await extractStyle()).output);assert.equal((await reviews.get(root,a.reviewId)).state,'committed');}));
test('reject retains original bytes and no style file is created if originally absent',()=>fixture(async root=>{const a=await style.prepare(root,{extractStyle});await reviews.decide(root,a.reviewId,{'style/memory.md:content':'reject'});await reviews.finish(root,a.reviewId,true);assert.equal(await fs.readFile(path.join(root,'style/memory.md'),'utf8'),'原有文风\r\n');await fs.unlink(path.join(root,'style/memory.md'));const b=await style.prepare(root,{extractStyle});await reviews.decide(root,b.reviewId,{'style/memory.md:content':'reject'});await reviews.finish(root,b.reviewId,true);await assert.rejects(fs.stat(path.join(root,'style/memory.md')),{code:'ENOENT'});}));
for(const kind of ['edit-style','edit-source','add-source','delete-source'])test('stale '+kind+' blocks reviewed replacement',()=>fixture(async root=>{const a=await style.prepare(root,{extractStyle});if(kind==='edit-style')await fs.writeFile(path.join(root,'style/memory.md'),'用户手改');if(kind==='edit-source')await fs.writeFile(path.join(root,'chapters/chapter-001.md'),'新正文');if(kind==='add-source')await fs.writeFile(path.join(root,'chapters/chapter-002.md'),'新章节');if(kind==='delete-source')await fs.unlink(path.join(root,'chapters/chapter-001.md'));await assert.rejects(accept(root,a.reviewId),{code:'stale_import_review'});assert.equal(await fs.readFile(path.join(root,'style/memory.md'),'utf8'),kind==='edit-style'?'用户手改':'原有文风\r\n');await reviews.finish(root,a.reviewId,false);}));
test('failure and empty source preserve prior style',()=>fixture(async root=>{await assert.rejects(style.prepare(root,{extractStyle:async()=>{throw Error('model unavailable');}}),/model unavailable/);assert.deepEqual(await reviews.list(root),[]);await fs.writeFile(path.join(root,'chapters/chapter-001.md'),'');await assert.rejects(style.prepare(root,{extractStyle}),/正文/);assert.equal(await fs.readFile(path.join(root,'style/memory.md'),'utf8'),'原有文风\r\n');}));
test('task-bound context always delivers current style even with an explicit chapter target',()=>fixture(async root=>{
 const data=require('../src/main/store/novelData');
 const context=await require('../src/main/codex-runtime/writingContext').buildWritingContext({dir:root},{taskConstraints:{targetResourceRefs:['chapter:chapter-001.md']}});
 assert.equal(context.sharedSources.find(s=>s.resourceRef==='style:memory').content,'原有文风\r\n');
 assert.ok(context.sharedSources.some(s=>s.resourceRef==='chapter:chapter-001.md'));
}));

test('unbound default context still includes chapter, world and outline alongside style',()=>fixture(async root=>{
 await fs.mkdir(path.join(root,'outlines'));await fs.writeFile(path.join(root,'outlines/outline.md'),'现有总纲');
 const context=await require('../src/main/codex-runtime/writingContext').buildWritingContext({dir:root},{taskConstraints:{}});
 for(const ref of ['style:memory','outline:master','world:lore','chapter:chapter-001.md'])assert.ok(context.sharedSources.some(s=>s.resourceRef===ref),ref);
}));
test('native analysis accepts one fenced final envelope after visible progress, retaining source checks',async()=>{
 const source='她看了看门。\n她摇头。';let calls=0;
 const provider={sendMessage:async req=>{require('./fixtures/style-profile.cjs').adapt(req);calls++;if(calls===2){const observations=req.sourceDocuments.find(d=>d.name==='observations.txt').text;assert.ok(observations.startsWith('[\n'));assert.ok(observations.endsWith('\n'));assert.equal(JSON.parse(observations)[0].observations[0].text,'先观察，再修正。');}const value=calls===1?{observations:[{text:'先观察，再修正。',evidence:{ranges:[[1,2]]}}],authorConstraints:[]}:{data:'先观察，再修正。',authorConstraints:[],evidence:{ranges:[[1,2]]},verification:{status:'supported',sourceChecked:true}};
 assert.equal(await req.inspectResult({text:'已读完原文，以下是核对结果。\n```json\n'+JSON.stringify(value)+'\n```',items:[{type:'commandExecution',status:'completed'}]}),null);}};
 const r=await require('../src/main/import/nativeAnalysis').analyze({provider,task:{id:'style'},source,instruction:'总结文风'});assert.equal(require('../src/main/import/styleProfile').readProfile(r.output).body,'先观察，再修正。');assert.equal(calls,2);
});
test('read-only source task receives actual directory and exact file paths without embedding source contents',()=>fixture(async root=>{
 const {CodexSessionService}=require('../src/main/codex-runtime/codexSessionService');const service=new CodexSessionService();let payload,input,sourceRoot;
 service._startThread=async(_route,p)=>{payload=p;sourceRoot=p.sourceRoot;assert.equal(await fs.readFile(path.join(sourceRoot,'source.txt'),'utf8'),'完整来源唯一标记');return 'thread-source';};
 service._startNativeTurn=async args=>{input=args.input;service.activeRuns.get(payload.runId).text='{}';queueMicrotask(()=>service.emit('event',{runId:payload.runId,type:'turn_completed'}));return {turn:{id:'turn-source'}};};
 service.archiveThread=async()=>{};
 const route={connection:{kind:'api'},model:{id:'k3',verification:{tools:'ok'}}};
 try{await service.runOneShot({route,readOnly:true,sourceDocuments:[{name:'source.txt',text:'完整来源唯一标记'}],text:'读取来源。'});assert.equal(payload.includeMcp,false);assert.equal(payload.disableAgents,true);assert.ok(input[0].text.includes(sourceRoot));assert.ok(input[0].text.includes(path.join(sourceRoot,'source.txt')));assert.ok(!input[0].text.includes('完整来源唯一标记'));await assert.rejects(fs.stat(sourceRoot),{code:'ENOENT'});}finally{await service.dispose();}
}));

test('ambiguous or truncated fenced model results remain errors rather than selecting a candidate',async()=>{
 for(const text of ['```json\n{"data":"one"}\n```\n```json\n{"data":"two"}\n```','done\n```json\n{"data":"unfinished\n```']){
  let feedback;const provider={sendMessage:async req=>{require('./fixtures/style-profile.cjs').adapt(req);feedback=await req.inspectResult({text,items:[{type:'commandExecution',status:'completed'}]});throw new Error('fixture stops after malformed response');}};
  await assert.rejects(require('../src/main/import/nativeAnalysis').analyze({provider,task:{id:'style'},source:'原文。',instruction:'总结'}),/fixture stops/);assert.match(feedback,/输出结构无效/);
 }
});
test('source author restrictions survive while unsupported host instructions are corrected in-thread',async()=>{
 const source='作者要求：不新增恋爱。\n她看了看门。';let call=0,repair;
 const draft={data:'观察后停顿。',authorConstraints:['作者要求：不新增恋爱。'],evidence:{ranges:[[1,2]]},verification:{status:'supported',sourceChecked:true}};
 const provider={sendMessage:async req=>{require('./fixtures/style-profile.cjs').adapt(req);call++;if(call===1){assert.equal(await req.inspectResult({text:JSON.stringify({observations:[{text:draft.data,evidence:draft.evidence}],authorConstraints:draft.authorConstraints}),items:[{type:'commandExecution',status:'completed'}]}),null);return;}
 repair=await req.inspectResult({text:JSON.stringify({...draft,authorConstraints:[...draft.authorConstraints,'返回Markdown字符串']}),items:[{type:'commandExecution',status:'completed'}]});assert.match(repair,/宿主任务和协议不是来源/);assert.match(repair,/须移出authorConstraints或按原文修正/);
 assert.equal(await req.inspectResult({text:JSON.stringify(draft),items:[{type:'commandExecution',status:'completed'}]}),null);
 }};
 const r=await require('../src/main/import/nativeAnalysis').analyze({provider,task:{id:'style'},source,instruction:'总结文风'});assert.equal(require('../src/main/import/styleProfile').readProfile(r.output).body,draft.data);assert.deepEqual(r.authorConstraints,draft.authorConstraints);assert.equal(r.rounds.length,3);
});
test('chapter edits during generation stop publication and removed sources are not recreated',()=>fixture(async root=>{
 await assert.rejects(style.prepare(root,{extractStyle:async()=>{await fs.writeFile(path.join(root,'chapters/chapter-001.md'),'运行中作者修改');return extractStyle();}}),/正文已变化/);assert.deepEqual(await reviews.list(root),[]);assert.equal(await fs.readFile(path.join(root,'style/memory.md'),'utf8'),'原有文风\r\n');
 await assert.rejects(style.prepare(root,{extractStyle:async()=>{await fs.rm(path.join(root,'chapters'),{recursive:true});return extractStyle();}}),/正文已变化/);await assert.rejects(fs.stat(path.join(root,'chapters')),{code:'ENOENT'});assert.deepEqual(await reviews.list(root),[]);
}));
test('publication requires current project identity before any review is written',()=>fixture(async root=>{
 await assert.rejects(style.prepare(root,{extractStyle,publishReview:async()=>{throw Error('项目已移除');}}),/项目已移除/);assert.deepEqual(await reviews.list(root),[]);assert.equal(await fs.readFile(path.join(root,'style/memory.md'),'utf8'),'原有文风\r\n');
}));

test('v2 evidence survives rejection, approved transaction, exact copy and context readback as one resource',()=>fixture(async root=>{
 const profiles=require('../src/main/import/styleProfile');
 const extract=async source=>{const body='用人物判断与事实落差组织阅读。',profile=profiles.createProfile(body,require('./fixtures/style-profile.cjs').claims(source),source);return {output:profiles.attachProfile(body,profile),styleProfile:profile,evidence:{ranges:[[1,3]]},authorConstraints:[],verification:{status:'supported',sourceChecked:true},rounds:[]};};
 const rejected=await style.prepare(root,{extractStyle:extract});await reviews.decide(root,rejected.reviewId,{'style/memory.md:content':'reject'});await reviews.finish(root,rejected.reviewId,true);assert.equal(await fs.readFile(path.join(root,'style/memory.md'),'utf8'),'原有文风\r\n');
 const pending=await style.prepare(root,{extractStyle:extract});await accept(root,pending.reviewId);const raw=await fs.readFile(path.join(root,'style/memory.md'),'utf8'),parsed=profiles.readProfile(raw);assert.equal(parsed.status,'supported');assert(parsed.profile.mapping.sampling);await fs.copyFile(path.join(root,'style/memory.md'),path.join(root,'copied-style.md'));assert.deepEqual(profiles.readProfile(await fs.readFile(path.join(root,'copied-style.md'),'utf8')).claims,parsed.claims);
 const context=await require('../src/main/codex-runtime/writingContext').buildWritingContext({dir:root},{taskConstraints:{}}),source=context.sharedSources.find(s=>s.resourceRef==='style:memory');assert.equal(source.content,parsed.body);assert.deepEqual(source.styleProfile.claims,parsed.claims);assert(!JSON.stringify(source).includes('sourceSnapshot'));
 const resource=await require('../src/main/mcp/novelResources').readResource({dir:root},'style:memory');const item={type:'writingSourceDelivery',origin:'host',purpose:'writing_preparation',executionRunId:'real-host-execution',status:'completed',result:{structuredContent:source}};const reads=require('../src/main/codex-runtime/readEvidence');assert(reads.completeReadRefs([item],[resource]).has('style:memory'));assert(reads.readIntervals([item],resource).every(([,end])=>end<resource.bytes));
 const fake=structuredClone(item);fake.result.structuredContent.styleProfile.claims[0].interpretation='伪造结论';assert(!reads.completeReadRefs([fake],[resource]).has('style:memory'));fake.result.structuredContent.hash='stale';assert(!reads.completeReadRefs([fake],[resource]).has('style:memory'));

}));
