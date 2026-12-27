'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');

async function nativeAnalysisReply(request,value) {
 assert.equal(request.readOnly,true);assert.equal(request.sourceDocuments[0].name,'source.txt');
 const source=request.sourceDocuments[0].text,quote=source.trim().slice(0,32);
 const observation=request.text.includes('你是并行文风观察任务'),verification=request.sourceDocuments.some(d=>d.name==='observations.txt');
 if(observation||verification){const lines=source.split('\n'),line=lines.findIndex(l=>l.trim()&&!l.startsWith('【'))+1;const body=observation?{observations:[{text:'测试来源内的表达观察',evidence:{ranges:[[line,line]]}}],authorConstraints:[]}:{data:String(value),claims:require('./fixtures/style-profile.cjs').claims(source),authorConstraints:[],evidence:{ranges:[[line,line]]},verification:{status:'supported',sourceChecked:true}};const response={text:JSON.stringify(body),threadId:'reaudit-style',turnId:String(Date.now()),items:[{type:'commandExecution',status:'completed'}]};assert.equal(await request.inspectResult(response),null);return response;}
 const data=typeof value==='object'&&!Array.isArray(value)?{...value,evidence:Object.fromEntries(Object.keys(value).map(key=>[key,{quote}]))}:value;
 const response={text:JSON.stringify({data,authorConstraints:[],evidence:{quote},verification:{status:'supported',sourceChecked:true}}),threadId:'reaudit-native-fixture',turnId:String(Date.now()),items:[{type:'commandExecution',status:'completed'}]};
 assert.equal(await request.inspectResult(response),null,'valid source-bound transport fixture must pass the current phase');return response;
}
function analysisValue(request,world={}) {
 const text=request.text;
 if(text.includes('任务：提取角色。')||text.includes('任务：提取组织')||text.includes('任务：提取实际发生'))return [];
 if(text.includes('任务：提取世界观。'))return world;
 return text.includes('任务：整理有原文')?'当前大纲意见':'当前文风意见';
}

(async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'mana-source-reaudit-'));
 process.env.MANA_USER_DATA_ROOT=path.join(root,'profile');
 const data=require('../src/main/store/novelData'),novels=require('../src/main/store/novels');
 let count=0;const test=async(name,fn)=>{await fn();count++;console.log('PASS source-reaudit '+name);};
 try {
  const entry=await novels.createNovel({title:'复核隔离作品',dir:path.join(root,'novel')});
  await test('literal extension keys are data, not inherited object properties, in normalization and patch',async()=>{
   const attributes=JSON.parse('{"__proto__":{"keep":true},"constructor":"literal"}');
   await data.writeCharacter(entry.dir,{id:'extensions',name:'扩展字段',attributes});
   let card=await data.readCharacter(entry.dir,'extensions');assert.equal(Object.hasOwn(card.attributes,'__proto__'),true);assert.equal(card.attributes.__proto__.keep,true);assert.equal(Object.getPrototypeOf(card.attributes),Object.prototype);
   await data.patchCharacter(entry.dir,'extensions',JSON.parse('{"attributes":{"__proto__":{"second":2}}}'));
   card=await data.readCharacter(entry.dir,'extensions');assert.deepEqual(card.attributes.__proto__,{keep:true,second:2});assert.equal(card.attributes.constructor,'literal');assert.equal({}.keep,undefined);
  });
  await test('an empty registered roster has no model-selectable specified or all participant set',async()=>{
   const {intentSchema}=require('./fixtures/legacy-task-intent');
   assert.deepEqual(intentSchema([],[],[]).properties.participants.properties.selection.enum,['unspecified']);
   assert.deepEqual(intentSchema([{resourceRef:'character:a',kind:'character'}],[],[]).properties.participants.properties.selection.enum,['specified','all','unspecified']);
   const schema=require('../src/main/codex-runtime/ordinaryWriting').preparationInput({}, {taskConstraints:{}},[],[]).outputSchema;
   const empty=schema({actors:[],taskScope:{}});assert.equal(empty.properties.participantCharacterRefs.maxItems,0);
   assert.ok(!empty.properties.narrativePerspective.anyOf.some(item=>item.properties?.mode?.enum.includes('limited')));
   const populated=schema({actors:[{characterRef:'character:a',card:{}}],taskScope:{}});
   assert.deepEqual(populated.properties.narrativePerspective.anyOf[0].properties.focusCharacterRef.enum,['character:a']);
   const bound=schema({actors:[{characterRef:'character:a',card:{}}],taskScope:{narrativePerspective:{mode:'limited',focusCharacterRef:'character:a'}}});
   assert.deepEqual(bound.properties.narrativePerspective.properties.mode.enum,['limited']);
  });
  await test('new metadata wrapping preserves every leading body newline and can clear the final identifying field',async()=>{
   const {parseFrontmatter,serializeFrontmatter}=require('../src/main/store/frontmatter');
   for(const body of ['正文','\n正文','\n\n正文','\r\n正文','\n\n']){
    assert.equal(parseFrontmatter(serializeFrontmatter({title:'章节',extension:'保留'},body)).body,body);
    await data.writeChapter(entry.dir,'chapter-001.md',body);
    await data.writeChapterWithMeta(entry.dir,'chapter-001.md',body,{title:'章节',extension:'保留'},{baseContent:body});
    assert.equal((await data.readChapterWithMeta(entry.dir,'chapter-001.md')).content,body);
    await data.writeChapterWithMeta(entry.dir,'chapter-001.md',body,{title:null},{baseContent:body});
    const cleared=await data.readChapterWithMeta(entry.dir,'chapter-001.md');
    assert.equal(cleared.content,body);assert.equal(cleared.metadata.extension,'保留');assert.equal(cleared.metadata.title,undefined);
   }
   assert.equal(parseFrontmatter(serializeFrontmatter({title:null,extension:'保留'},'正文')).metadata.extension,'保留');
   assert.throws(()=>serializeFrontmatter({format:'unknown',extension:'保留'},'正文'),/Unsupported/);
  });
  await test('an explicit foreign memory identity cannot append its facts to the requested character',async()=>{
   await data.writeCharacterMemory(entry.dir,{characterId:'a',factsKnown:[{id:'own',summary:'自己的事实'}]});
   await assert.rejects(data.patchCharacterMemory(entry.dir,'a',{characterId:'b',factsKnown:[{id:'foreign',summary:'别人的秘密'}]}),/mismatch/);
   assert.deepEqual((await data.readCharacterMemory(entry.dir,'a')).factsKnown,[{id:'own',summary:'自己的事实'}]);
   assert.deepEqual((await data.readCharacterMemory(entry.dir,'b')).factsKnown,[]);
  });
  await test('invalid analysis inputs stop before provider creation or checkpoint changes', async () => {
   const provider = require('../src/main/codex-runtime/nativeProvider');
   const create = provider.createNativeCodexProvider;
   let calls = 0;
   provider.createNativeCodexProvider = async () => { calls++; throw new Error('unexpected provider creation'); };
   try {
    const analyzer = require('../src/main/import/analysisJobs');
    const dir = path.join(root, 'analysis-inputs');
    for (const sub of ['chapters', 'sources', '.mana']) await fs.mkdir(path.join(dir, sub), { recursive: true });
    const chapter = 'chapters/chapter-001.md';
    const original = '起始正文';
    await fs.writeFile(path.join(dir, chapter), original);
    const outside = path.join(root, 'outside.json');
    const payload = Buffer.from('{"note":"外书"}');
    await fs.writeFile(outside, payload);
    const invalid = Buffer.concat([Buffer.from('{"note":"'), Buffer.from([255]), Buffer.from('"}')]);
    const failures = [];
    for (const rel of [chapter, 'sources/analysis-hints.md', '.mana/analysis-progress.json', '.mana/analysis-summary.json', '.mana/analysis-commit.json']) {
     const target = path.join(dir, rel);
     if (rel === chapter) await fs.unlink(target);
     for (const [kind, link] of [['hard', fs.link], ['symbolic', fs.symlink], ['invalid', null]]) {
      if (link) await link(outside, target);
      else await fs.writeFile(target, invalid);
      const error = await analyzer.startAnalyses(dir).then(() => null, e => e);
      if (error?.code !== (link ? 'invalid_resource_name' : 'invalid_utf8_resource')) failures.push([rel, kind, error?.message]);
      assert.deepEqual(await fs.readFile(target), link ? payload : invalid);
      await fs.unlink(target);
     }
     if (rel === chapter) await fs.writeFile(target, original);
    }
    assert.deepEqual(failures, []);
    const signal = AbortSignal.abort(new Error('cancelled by caller'));
    await assert.rejects(analyzer.startAnalyses(dir, { abortSignal: signal }), /cancelled by caller/);
    assert.equal(calls, 0);
    assert.deepEqual(await fs.readdir(path.join(dir, '.mana')), []);
    assert.deepEqual(await fs.readFile(outside), payload);
   } finally {
    provider.createNativeCodexProvider = create;
   }
  });
  await test('an unreadable complete opinion source stops analysis without a producer call or success checkpoint',async()=>{
   const dir=path.join(root,'unreadable');await fs.mkdir(path.join(dir,'chapters'),{recursive:true});await fs.mkdir(path.join(dir,'sources'));
   await fs.writeFile(path.join(dir,'chapters','chapter-001.md'),'正文');
   const hints=path.join(dir,'sources','analysis-hints.md');await fs.writeFile(hints,'早期约束和最终决定');
   const read=fs.readFile;fs.readFile=async(file,...rest)=>{if(String(file)===hints)throw Object.assign(new Error('opinion read denied'),{code:'EACCES'});return read(file,...rest);};
   try {await assert.rejects(require('../src/main/import/analysisJobs').startAnalyses(dir),error=>error.code==='EACCES');}finally{fs.readFile=read;}
   await assert.rejects(fs.stat(path.join(dir,'.mana','analysis-source.txt')),e=>e.code==='ENOENT');
   await assert.rejects(fs.stat(path.join(dir,'.mana','analysis-progress.json')),e=>e.code==='ENOENT');
  });
  await test('resume cannot apply a pending review when the summary loses its review ID', async () => {
   const staging = require('../src/main/import/stagingStorage');
   const saga = new (require('../src/main/import/importSaga').ImportSagaService)();
   const { importId } = await staging.createStagingProject({ chapters: [{ title: '第一章', content: '故事正文' }], metadata: {} });
   const dir = path.join(process.env.MANA_USER_DATA_ROOT, 'import-staging', importId);
   const { runId } = await saga.get(importId);
   const records = require('../src/main/import/reviewRecords');
   const { snapshot } = require('../src/main/import/resourcePlan');
   const relative = 'outlines/outline.md';
   const target = path.join(dir, relative);
   const proposal = { ...await snapshot(dir, relative), after: '待审大纲' };
   const plan = { id: 'analysis-123456', state: 'prepared', changes: [proposal] };
   const fields = records.fieldsForChanges(plan.changes, { analysisMarkdown: { [relative]: { citations: [] } } });
   const review = await records.create(dir, { kind: 'analysis', fields, plan });
   const file = path.join(dir, '.mana/analysis-summary.json');
   const summary = { chunkCount: 1, status: 'partial', reviewState: 'review', domains: [{ taskId: 'outline', status: 'complete' }] };
   await fs.writeFile(path.join(dir, '.mana/analysis-commit.json'), JSON.stringify(plan));
   await fs.writeFile(file, JSON.stringify(summary));
   assert.equal((await saga.resume(runId)).state, 'analyzing');
   const resumed = await saga.resume(runId);
   assert.equal((await snapshot(dir, relative)).before, proposal.before);
   assert.equal(resumed.state, 'review');
   assert.equal(resumed.analysisResult.reviewId, review.id);
   assert.equal(await fs.readFile(file, 'utf8'), JSON.stringify(summary));
   await records.decide(dir, review.id, { [fields[0].id]: 0 });
   const approved = await records.finish(dir, review.id, true);
   assert.equal(await fs.readFile(target, 'utf8'), proposal.after);
   await fs.writeFile(target, '作者确认后改写');
   const analyzer = require('../src/main/import/analysisJobs');
   assert.equal((await analyzer.startAnalyses(dir)).recovered, true);
   assert.deepEqual((await analyzer.finalizeAnalyses(dir)).receipt, approved.receipt);
   assert.equal(await fs.readFile(target, 'utf8'), '作者确认后改写');
   await fs.writeFile(file, JSON.stringify({ ...summary, reviewId: 'review-aaaa' }));
   await assert.rejects(analyzer.startAnalyses(dir), { code: 'recovery_required' });
  });
  await test('an unapproved plan needs explicit reanalysis and never writes the proposed files', async () => {
   const staging = require('../src/main/import/stagingStorage');
   const saga = new (require('../src/main/import/importSaga').ImportSagaService)();
   const { importId } = await staging.createStagingProject({ chapters: [{ title: '新章', content: '正文' }], metadata: {} });
   const dir = path.join(process.env.MANA_USER_DATA_ROOT, 'import-staging', importId);
   const { runId } = await saga.get(importId);
   const { snapshot } = require('../src/main/import/resourcePlan');
   const target = await snapshot(dir, 'outlines/outline.md');
   const plan = { id: 'analysis-123456', state: 'prepared', changes: [{ ...target, after: '旧计划内容' }] };
   await fs.writeFile(path.join(dir, '.mana/analysis-commit.json'), JSON.stringify(plan));
   await fs.writeFile(path.join(dir, '.mana/analysis-summary.json'), JSON.stringify({ status: 'complete', chunkCount: 1 }));
   const runtime = require('../src/main/codex-runtime'), service = runtime.getCodexSessionService(), original = service.runOneShot;
   let calls = 0;
   service.runOneShot = async request => { calls++; return nativeAnalysisReply(request, analysisValue(request)); };
   try {
    const blocked = await saga.resume(runId);
    assert.equal(blocked.error?.code, 'recovery_required');
    assert.equal(calls, 0);
    await saga.analyzeImport(runId, { forceDomains: ['outline'] });
    const reviewed = await saga.resume(runId);
    assert.equal(reviewed.state, 'review');
    assert.ok(reviewed.analysisResult.reviewId);
    assert.ok(calls > 0);
    assert.equal((await snapshot(dir, target.relative)).before, target.before);
   } finally { service.runOneShot = original; await runtime.disposeCodexSessionService(); }
  });
  await test('nested and standalone analysis commits recover receipts without replaying over new work', async () => {
   const storage = require('../src/main/store/projectTransactions');
   const analyzer = require('../src/main/import/analysisJobs');
   const { commitPlan, snapshot } = require('../src/main/import/resourcePlan');
   for (const nested of [false, true]) {
    const dir = path.join(root, 'committed-analysis-' + nested);
    const relative = 'outlines/main.md';
    await fs.mkdir(path.join(dir, 'outlines'), { recursive: true });
    const plan = { id: 'analysis-987654', state: 'prepared', changes: [{ ...await snapshot(dir, relative), after: '已保存' }] };
    const summary = { status: 'complete', chunkCount: 1 };
    const receipt = nested
     ? await storage.transaction(dir, () => commitPlan(dir, plan, async () => {}))
     : await storage.commitPlan(dir, plan);
    if (nested) summary.receipt = receipt;
    const commit = path.join(dir, '.mana/analysis-commit.json');
    const file = path.join(dir, '.mana/analysis-summary.json');
    await fs.writeFile(commit, JSON.stringify(plan));
    await fs.writeFile(file, JSON.stringify(summary));
    await fs.writeFile(path.join(dir, relative), '后续作者修改');
    assert.equal((await analyzer.startAnalyses(dir)).recovered, true);
    assert.deepEqual((await analyzer.finalizeAnalyses(dir)).receipt, receipt);
    assert.equal(await fs.readFile(file, 'utf8'), JSON.stringify(summary));
    assert.equal(await fs.readFile(commit, 'utf8'), JSON.stringify(plan));
    assert.equal(await fs.readFile(path.join(dir, relative), 'utf8'), '后续作者修改');
    plan.changes[0].after = '错误计划';
    await fs.writeFile(commit, JSON.stringify(plan));
    await assert.rejects(analyzer.startAnalyses(dir), { code: 'recovery_required' });
   }
  });
  await test('old prompt checkpoints are not reused after the analysis contract changes',async()=>{
   const dir=path.join(root,'checkpoint');await fs.mkdir(path.join(dir,'chapters'),{recursive:true});await fs.mkdir(path.join(dir,'.mana'));
   await fs.writeFile(path.join(dir,'chapters','chapter-001.md'),'正文');
   const source='\n\n## chapter-001.md\n\n正文';
   const fingerprint=require('../src/main/store/resourceIdentity').contentHashExact(source+'analysis-schema-v3');
   const prior=['characters','factions','timeline','world','outline','style'].map(taskId=>({taskId,chunkIndex:0,output:taskId==='world'?'{}':['outline','style'].includes(taskId)?'旧合同下的意见':'[]'}));
   await fs.writeFile(path.join(dir,'.mana','analysis-progress.json'),JSON.stringify({fingerprint,schemaVersion:3,chunks:[prior]}));
   const runtime=require('../src/main/codex-runtime'),service=runtime.getCodexSessionService(),original=service.runOneShot;let calls=0;
   service.runOneShot=async request=>{calls++;return nativeAnalysisReply(request,analysisValue(request));};
   try {
    const analyzer=require('../src/main/import/analysisJobs');await analyzer.startAnalyses(dir);await analyzer.finalizeAnalyses(dir);
    assert.equal(calls,12,'six domains must each extract and independently verify instead of reusing outdated checkpoints');
    const checkpoint=JSON.parse(await fs.readFile(path.join(dir,'.mana','analysis-progress.json'),'utf8'));
    assert.notEqual(checkpoint.fingerprint,fingerprint);
   }finally{service.runOneShot=original;await runtime.disposeCodexSessionService();}
  });
  await test('world replacement candidates project reviewed choices with frozen derived baselines',async()=>{
   const runtime=require('../src/main/codex-runtime'),service=runtime.getCodexSessionService(),original=service.runOneShot;
   const analyzer=require('../src/main/import/analysisJobs'),reviews=require('../src/main/import/reviewStore');
   try {for(const mode of ['accept','concurrent','old-plan','reject','group','item']){
    const dir=path.join(root,'world-'+mode);await require('../src/main/store/paths').ensureNovelLayout(dir);
    await fs.writeFile(path.join(dir,'chapters','chapter-001.md'),'片段。'.repeat(15000));
    const originalMeta=JSON.stringify({schemaVersion:2,rules:'规则甲'});await fs.writeFile(path.join(dir,'world/meta.json'),originalMeta);await fs.writeFile(path.join(dir,'world/lore.md'),'原有手写正文\n');
    const placesFile=path.join(dir,'world/places.json');
    const originalPlaces='{"schemaVersion":3, "places":[{"name":"旧城"}], "custom":true}\n';
    const withPlaces=mode==='group'||mode==='item';
    if(mode==='reject'||withPlaces)await fs.writeFile(placesFile,originalPlaces);
    const proposal={rules:'规则乙',isFanwork:null};
    if(withPlaces)proposal.places=[{name:'渡口',description:'新渡船'}];
    if(mode==='item')proposal.places[0].evidence={name:{quote:'片段。'},description:{quote:'片段。'}};
    let calls=0;service.runOneShot=async request=>{calls++;return nativeAnalysisReply(request,analysisValue(request,proposal));};
    await analyzer.startAnalyses(dir,{concurrency:1});const result=await analyzer.finalizeAnalyses(dir);assert.equal(calls,14,'five paired domains plus three style observations and one independent verifier');
    let review=await reviews.get(dir,result.reviewId);assert.ok(review.plan.changes.some(c=>c.relative==='world/lore.md'&&c.before==='原有手写正文\n'));
    const rules=review.fields.find(f=>f.keys?.at(-1)==='rules');assert.ok(rules,'new rules require explicit review against the frozen original');assert.equal(rules.originalValue,'规则甲');assert.equal(rules.candidates[0].value,'规则乙');
    if(withPlaces){
     const locations=review.fields.filter(f=>f.keys[0]==='places');
     assert.deepEqual(locations.map(f=>f.keys.join('.')),mode==='group'?['places']:['places','places.0.name','places.0.description']);
     assert.deepEqual(locations[0].originalValue,[{name:'旧城'}]);
    }
    const choices=Object.fromEntries(review.fields.map(f=>[f.id,mode==='reject'||(mode==='item'&&f.keys.at(-1)==='description')?'reject':0]));await reviews.decide(dir,review.id,choices);
    if(mode==='concurrent')await fs.writeFile(path.join(dir,'world/lore.md'),'审阅期间的新正文');
    if(mode==='old-plan'){
     const file=path.join(dir,'.mana/reviews',review.id+'.json');review=JSON.parse(await fs.readFile(file,'utf8'));review.plan.changes=review.plan.changes.filter(c=>c.relative!=='world/lore.md');await fs.writeFile(file,JSON.stringify(review));
    }
    if(['concurrent','old-plan'].includes(mode)){
     await assert.rejects(reviews.finish(dir,review.id,true),e=>e.code==='stale_import_review');
     assert.equal(await fs.readFile(path.join(dir,'world/lore.md'),'utf8'),mode==='concurrent'?'审阅期间的新正文':'原有手写正文\n');
     assert.equal(await fs.readFile(path.join(dir,'world/meta.json'),'utf8'),originalMeta,'failed commit must preserve the actual original metadata bytes');
    }else{
     const committed=await reviews.finish(dir,review.id,true);
     assert.equal((await data.readWorld(dir)).lore,mode==='reject'?'原有手写正文\n':'## 世界规则\n\n规则乙');
     assert.equal(committed.receipt.resources.find(item=>item.path==='world/places.json').changed,withPlaces);
     if(withPlaces){
      const saved=JSON.parse(await fs.readFile(placesFile,'utf8'));
      assert.equal(saved.custom,true);assert.equal(saved.schemaVersion,3);
      assert.deepEqual(saved.places[0],{name:'旧城'});assert.equal(saved.places[1].name,'渡口');
      assert.equal(saved.places[1].description,mode==='group'?'新渡船':undefined);
      assert.deepEqual(saved.places,(await data.readWorldMeta(dir)).places);
     }else if(mode==='reject')assert.equal(await fs.readFile(placesFile,'utf8'),originalPlaces);
     else await assert.rejects(fs.access(placesFile),{code:'ENOENT'});
    }
   }}finally{service.runOneShot=original;await runtime.disposeCodexSessionService();}
  });
  await test('completed ending refresh reaches current conversation, durable message, restart and direct continuation without inference',async()=>{
   const history=require('../src/main/store/chatHistory'),runs=require('../src/main/store/chatRuns');
   const {readResource}=require('../src/main/mcp/novelResources');
   const {assessReview}=require('../src/main/codex-runtime/reviewLedger');
   const {evaluateTaskResult}=require('../src/main/codex-runtime/taskCompletion');
   const {CodexSessionService}=require('../src/main/codex-runtime/codexSessionService');
   const continuation=require('../src/main/codex-runtime/taskContinuation');
   const body='她把钥匙还给祖母，两人握手言和。从此再没有失约。';
   await data.writeChapter(entry.dir,'chapter-002.md',body);const ref='chapter:chapter-002.md',resource=await readResource(entry,ref);
   const thread=await history.createThread({title:'版本评阅复核',novelId:entry.id});
   const request='请只读验收完整结局。';await history.ensureRuntimeMessage(thread.id,{id:'reaudit-user',role:'user',text:request});
   const constraints={operation:'review',targetResourceRefs:[ref],reviewTargetResourceRefs:[ref],reviewScope:'target_resources',reviewRequired:true,narrativeAuditRequired:true,requiresCompleteEnding:true};
   const report={issues:[],coveredResourceRefs:[ref],reviews:[{resourceRef:ref,aspects:['ending'],conclusion:'约定兑现',limitations:[]}],ending:{status:'passed',rationale:'钥匙归还且约定兑现',evidence:[{resourceRef:ref,quote:body,location:'L1'}]}};
   const items=[{type:'reviewSourceDelivery',origin:'host',status:'completed',result:{structuredContent:{resourceRef:ref,hash:resource.sourceHash,content:body,offset:0,mode:'content'}}}];
   const reviewRecord=await assessReview(entry,{taskConstraints:constraints,items,text:'```json\n'+JSON.stringify(report)+'\n```',resolutionAuthority:'independent_review'});
   const run={runId:'reaudit-ending',version:1,persistence:'chat',novelId:entry.id,conversationId:thread.id,userMessageId:'reaudit-user',taskId:'reaudit-task',status:'completed',messageStored:true,startedAt:new Date().toISOString(),text:'独立意见已记录',taskConstraints:constraints,requestText:request,taskRequestText:request,items,savedResources:[],reviewSubmission:{origin:'host_readonly_analysis',coverageHashes:reviewRecord.coverageHashes,report}};
   run.taskResult=await evaluateTaskResult({...run,entry,reviewRecord},true);assert.equal(run.taskResult.goalVerified,true);
   const progress=require('../src/main/codex-runtime/writingProgress');
   run.progress={novelId:entry.id,conversationId:thread.id,runId:run.runId,phase:'completed',goalStatus:'completed'};
   await progress.saveProgress(run.progress);
   await runs.save(run);await history.saveRunMessage(thread.id,{id:'run-message-'+run.runId,parentId:run.userMessageId,role:'assistant',text:run.text,runtimeTaskRunId:run.runId,execution:{version:1,status:'completed',taskResult:run.taskResult}});
   const service=new CodexSessionService();let inferences=0;service.runOneShot=async()=>{inferences++;throw Error('refresh must not infer');};
   assert.equal((await service.getConversationState({conversationId:thread.id})).run.taskResult.goalVerified,true);
   await progress.saveProgress({...run.progress,runId:'newer-task',phase:'waiting-model'});
   await data.writeChapter(entry.dir,'chapter-002.md',body+'\n门外却又响起无人解释的敲门声。');
   const payload={novelId:entry.id,conversationId:thread.id,text:'继续这个评阅任务',continueFromRunId:run.runId};
   assert.equal((await continuation.continuationCandidates(payload))[0].runId,run.runId,'a cached completed verdict cannot hide the stale task');
   assert.equal((await continuation.prepareTaskContinuation(payload)).taskId,run.taskId);
   const refreshed=(await service.getConversationState({conversationId:thread.id})).run;
   assert.equal(refreshed.taskResult.contentReview.ending.status,'stale');assert.equal(refreshed.taskResult.goalVerified,false);
   assert.equal((await progress.getProgress({novelId:entry.id,conversationId:thread.id})).runId,'newer-task','refreshing an old ending cannot overwrite a newer task progress entry');
   assert.equal((await runs.get(run.runId)).taskResult.contentReview.ending.status,'stale');
   assert.equal((await history.getThread(thread.id)).messages.find(m=>m.runtimeTaskRunId===run.runId).execution.taskResult.contentReview.ending.status,'stale');
   const restarted=new CodexSessionService();assert.equal((await restarted.getRunState({runId:run.runId})).taskResult.contentReview.ending.status,'stale');
   await data.writeChapter(entry.dir,'chapter-002.md',body);
   assert.equal((await restarted.getRunState({runId:run.runId})).taskResult.goalVerified,true,'exact bytes restored may reuse the still-attested original version');
   await assert.rejects(continuation.prepareTaskContinuation(payload),e=>e.code==='continuation_unavailable');
   assert.equal(inferences,0);
   for(const status of ['passed','failed','unknown']){
    const partialConstraints={...constraints,intentBinding:{version:3,reviewAspects:['format']}};
    const partialReport={...report,ending:{...report.ending,status}};
    const reviewRecord=await assessReview(entry,{taskConstraints:partialConstraints,items,text:'```json\n'+JSON.stringify(partialReport)+'\n```',resolutionAuthority:'independent_review'});
    assert.equal(reviewRecord.narrativeAudit.status,'incomplete');assert.equal(reviewRecord.ending.status,status,'missing format coverage must not erase a valid ending assessment');
    const result=await evaluateTaskResult({...run,entry,taskConstraints:partialConstraints,reviewRecord,reviewSubmission:{...run.reviewSubmission,report:partialReport}},true);
    assert.equal(result.contentReview.ending.status,status);assert.equal(result.goalVerified,false,'valid ending alone cannot satisfy missing review dimensions');
    assert.equal(result.checks.review.status,'incomplete');
   }
   const invalidReport={...report,reviews:[{...report.reviews[0],aspects:['format']}]};
   const invalid=await assessReview(entry,{taskConstraints:constraints,items,text:'```json\n'+JSON.stringify(invalidReport)+'\n```',resolutionAuthority:'independent_review'});
   assert.equal(invalid.ending.status,'required_not_evaluated','missing ending coverage remains invalid');
  });
  console.log('source-authority-reaudit: ok ('+count+' scenarios)');
 }finally{await fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
})().catch(error=>{console.error(error);process.exitCode=1;});
