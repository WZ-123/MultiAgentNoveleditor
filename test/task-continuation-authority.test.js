'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
async function main(){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'mana-continuation-authority-'));
 process.env.MANA_USER_DATA_ROOT=path.join(root,'data');
 const novels=require('../src/main/store/novels'),data=require('../src/main/store/novelData');
 const history=require('../src/main/store/chatHistory'),runs=require('../src/main/store/chatRuns');
 const {continuationCandidates,prepareTaskContinuation}=require('../src/main/codex-runtime/taskContinuation');
 const {readResource}=require('../src/main/mcp/novelResources');
 const novel=await novels.createNovel({title:'Continuation authority',dir:path.join(root,'novel')});
 await data.writeChapterWithMeta(novel.dir,'chapter-001.md','原始正文不变。',{}, {baseContent:''});
 const original=await readResource(novel,'chapter:chapter-001.md');
 let count=0;
 const test=async(name,fn)=>{await fn();count++;console.log('PASS continuation-authority '+name);};
 async function fixture(name){
  const thread=await history.createThread({novelId:novel.id,title:name});
  const payload={novelId:novel.id,conversationId:thread.id};
  async function attempt(id,overrides={}){
   const runId=name+'-'+id,userMessageId=runId+'-user';
   const taskConstraints={operation:'edit',savePolicy:'project',targetResourceRefs:[original.resourceRef],minBodyCjk:1000};
   const record={runId,novelId:novel.id,conversationId:thread.id,taskId:name+'-task',userMessageId,persistence:'chat',version:1,
    status:'completed',requestText:'补足本章至1000字',taskRequestText:'补足本章至1000字',taskConstraints,items:[],
    savedResources:[{resourceRef:original.resourceRef,mode:'replace',newHash:original.sourceHash}],
    taskResult:{goalVerified:false,goalStatus:'incomplete',constraints:taskConstraints,objective:{unmet:['word_count']},checks:{}},...overrides};
   await history.ensureUserMessage(thread.id,novel.id,{id:userMessageId,text:record.requestText});
   await runs.save(record);
   await history.saveRunMessage(thread.id,{id:runId+'-assistant',parentId:userMessageId,role:'assistant',text:'检查点',runtimeTaskRunId:runId,execution:{version:1}});
   return record;
  }
  return {payload,attempt};
 }
 try{
  await test('normal implicit and explicit continuation resolve the same saved checkpoint',async()=>{
   const {payload,attempt}=await fixture('normal'),source=await attempt('old',{executionMode:'roleplay',retryRequest:{editorContext:{novelId:novel.id,chapterFileName:'chapter-001.md'}}});
   assert.deepEqual((await continuationCandidates(payload)).map(r=>r.runId),[source.runId]);
   assert.deepEqual((await continuationCandidates({...payload,continueFromRunId:source.runId})).map(r=>r.runId),[source.runId]);
   const prepared=await prepareTaskContinuation({...payload,executionMode:'ordinary',editorContext:{novelId:novel.id,chapterFileName:'chapter-002.md'},continueFromRunId:source.runId});
   assert.deepEqual(prepared.editorContext,source.retryRequest.editorContext);assert.equal(prepared.executionMode,'roleplay');
   assert.deepEqual(prepared.continuation.savedResources,source.savedResources);assert.equal(prepared.taskId,source.taskId);
  });
  await test('a third continuation validates the latest ending once and skips superseded attempts',async()=>{
   const {payload,attempt}=await fixture('long-branch');
   const coverageHashes=[];
   for(const n of [91,92,93,94,95,96,97,98]){
    const name='chapter-0'+n+'.md',resourceRef='chapter:'+name;
    await data.writeChapterWithMeta(novel.dir,name,'已接受的正文 '+n,{}, {baseContent:''});
    coverageHashes.push({resourceRef,hash:(await readResource(novel,resourceRef)).sourceHash});
   }
   const review={origin:'host_readonly_analysis',ending:{coverageHashes,origin:'host_readonly_analysis'}};
   const verifiedEnding={status:'interrupted',reviewSubmission:{origin:review.origin},taskResult:{constraints:{requiresCompleteEnding:true},goalVerified:false,goalStatus:'incomplete',evidence:{reviewRecord:review}}};
   const old=await attempt('first',verifiedEnding);
   const second=await attempt('second',{...verifiedEnding,turnId:'second-turn',continuedFromRunId:old.runId});
   const latest=await attempt('third',{...verifiedEnding,turnId:'third-turn',continuedFromRunId:second.runId});
   const completion=require('../src/main/codex-runtime/taskCompletion'),refresh=completion.refreshPersistedEnding;
   const get=runs.get,reads=[],checks=[],chapterReads=[],readFile=fs.readFile;
   try{
    fs.readFile=async(file,...args)=>{if(typeof file==='string'&&/chapter-09[1-8]\.md$/u.test(file))chapterReads.push(path.basename(file));return readFile(file,...args);};
    runs.get=async id=>{reads.push(id);return get(id);};
    completion.refreshPersistedEnding=async record=>{checks.push(record.runId);return refresh(record);};
    const prepared=await prepareTaskContinuation({...payload,continueFromRunId:latest.runId});
    assert.equal(prepared.continuation.sourceRunId,latest.runId);
    assert.deepEqual({reads,checks},{reads:[latest.runId],checks:[latest.runId]});
    assert.deepEqual(chapterReads.sort(),coverageHashes.map(item=>item.resourceRef.slice(8)));
    checks.length=0;chapterReads.length=0;
    assert.deepEqual((await continuationCandidates(payload)).map(r=>r.runId),[latest.runId]);
    assert.deepEqual(checks,[latest.runId]);
    assert.equal(chapterReads.length,8);
    console.log('3 attempts, 8 ending sources: explicit continuation read 1 run and 8 chapters; branch listing verified 8 chapters');
   }finally{runs.get=get;completion.refreshPersistedEnding=refresh;fs.readFile=readFile;}
  });
  await test('a newer attempt published during ending verification closes the selected checkpoint',async()=>{
   const {payload,attempt}=await fixture('changed-branch'),old=await attempt('interrupted');
   const completion=require('../src/main/codex-runtime/taskCompletion'),refresh=completion.refreshPersistedEnding;
   let published=false;
   try{
    completion.refreshPersistedEnding=async record=>{
     if(!published){published=true;await attempt('newest',{status:'running',taskResult:null});}
     return refresh(record);
    };
    await assert.rejects(prepareTaskContinuation({...payload,continueFromRunId:old.runId}),{code:'continuation_unavailable'});
   }finally{completion.refreshPersistedEnding=refresh;}
  });
  await test('old explicit ID cannot reopen a goal completed by a newer attempt',async()=>{
   const {payload,attempt}=await fixture('done'),old=await attempt('old');
   await attempt('done',{taskResult:{goalVerified:true,goalStatus:'completed'}});
   assert.deepEqual(await continuationCandidates(payload),[]);
   assert.deepEqual(await continuationCandidates({...payload,continueFromRunId:old.runId}),[]);
   await assert.rejects(prepareTaskContinuation({...payload,continueFromRunId:old.runId}),e=>e.code==='continuation_unavailable');
  });
  await test('continuation keeps a frozen whole-book review target set when later chapters appear',async()=>{
   const {payload,attempt}=await fixture('frozen-review');
   const constraints={operation:'review',savePolicy:'read_only',reviewRequired:true,reviewScope:'whole_novel',reviewTargetResourceRefs:[original.resourceRef],reviewScopeBound:true};
   const source=await attempt('source',{requestText:'审查现有全书，只报告问题。',taskRequestText:'审查现有全书，只报告问题。',savedResources:[],taskConstraints:constraints,taskResult:{goalVerified:false,goalStatus:'incomplete',constraints,objective:{unmet:['narrative_review_not_run']},checks:{}}});
   await data.writeChapterWithMeta(novel.dir,'chapter-review-later.md','后来新增。',{}, {baseContent:''});
   const prepared=await prepareTaskContinuation({...payload,continueFromRunId:source.runId});
   await require('../src/main/codex-runtime/taskRequirements').bindRequirements(novel,prepared.taskConstraints);
   assert.deepEqual(prepared.taskConstraints.reviewTargetResourceRefs,[original.resourceRef]);
   assert.equal(prepared.taskConstraints.reviewScopeBound,true);
  });
  await test('continuation distinguishes an empty captured memory baseline from missing evidence',async()=>{
   const {hasMemoryBaselineSnapshot}=require('../src/main/codex-runtime/memoryBaseline');
   assert.equal(hasMemoryBaselineSnapshot({memoryBaselines:{},memoryBaselinesAvailable:true}),true);
   assert.equal(hasMemoryBaselineSnapshot({memoryBaselines:{},memoryBaselinesAvailable:false,taskConstraints:{preserveOriginalMemories:true}}),false);
   assert.equal(hasMemoryBaselineSnapshot({memoryBaselinesAvailable:true}),false);
   const constraints={operation:'edit',savePolicy:'project',targetResourceRefs:[original.resourceRef],minBodyCjk:1000,preserveOriginalMemories:true};
   for(const [name,memoryBaselines,memoryBaselinesAvailable] of [['empty',{},true],['missing',undefined,undefined]]){
    const {payload,attempt}=await fixture(name+'-baseline');
    const source=await attempt('source',{taskConstraints:constraints,memoryBaselines,memoryBaselinesAvailable,taskResult:{goalVerified:false,goalStatus:'incomplete',constraints,objective:{unmet:['word_count']},checks:{}}});
    const prepared=await prepareTaskContinuation({...payload,continueFromRunId:source.runId});
    assert.deepEqual(prepared.continuation.memoryBaselines,{});
    assert.equal(prepared.continuation.memoryBaselinesAvailable,memoryBaselinesAvailable===true);
   }
  });
  await test('interrupted startup keeps the real ancestral memory and execution checkpoint',async()=>{
   const {payload,attempt}=await fixture('startup-chain');
   const old=await attempt('original',{memoryBaselinesAvailable:true,memoryBaselines:{'character-memory:one':{entries:['original']}},turnId:'actual-turn',roleplay:{id:'actual-scene'}});
   const stopped=await attempt('startup',{status:'interrupted',continuedFromRunId:old.runId,memoryBaselinesAvailable:undefined});
   const prepared=await prepareTaskContinuation({...payload,continueFromRunId:stopped.runId});
   assert.equal(prepared.continuation.sourceRunId,stopped.runId);
   assert.equal(prepared.continuation.memoryBaselinesAvailable,true);
   assert.deepEqual(prepared.continuation.memoryBaselines,old.memoryBaselines);
   const checkpoint=await require('../src/main/codex-runtime/chatTaskContext').executionCheckpoint(stopped,history.getBranch(await history.getThread(payload.conversationId)));
   assert.equal(checkpoint.roleplay.id,'actual-scene');
  });
  await test('startup ancestry never crosses logical tasks or an actual model turn',async()=>{
   const {payload,attempt}=await fixture('startup-boundary');
   const old=await attempt('original',{memoryBaselinesAvailable:true,memoryBaselines:{old:true}});
   for(const overrides of [{taskId:'different-task'},{turnId:'new-actual-turn'}]){
    const latest=await attempt('new-'+String(!!overrides.turnId),{continuedFromRunId:old.runId,...overrides});
    const checkpoint=await require('../src/main/codex-runtime/chatTaskContext').executionCheckpoint(latest,history.getBranch(await history.getThread(payload.conversationId)));
    assert.equal(checkpoint.runId,latest.runId);
   }
  });
  await test('starting running approval and stopping attempts all close an older ID',async()=>{
   for(const status of ['starting','running','waiting-approval','stopping']){
    const {payload,attempt}=await fixture(status),old=await attempt('old');
    await attempt('active',{status,taskResult:null});
    assert.deepEqual(await continuationCandidates(payload),[]);
    assert.deepEqual(await continuationCandidates({...payload,continueFromRunId:old.runId}),[]);
    await assert.rejects(prepareTaskContinuation({...payload,continueFromRunId:old.runId}),e=>e.code==='continuation_unavailable');
   }
  });
  await test('legacy sources and their continued attempts use the same fallback task identity',async()=>{
   const {payload,attempt}=await fixture('legacy'),old=await attempt('old',{taskId:undefined});
   assert.equal((await prepareTaskContinuation({...payload,continueFromRunId:old.runId})).taskId,old.userMessageId);
   await attempt('done',{taskId:old.userMessageId,taskResult:{goalVerified:true,goalStatus:'completed'}});
   assert.deepEqual(await continuationCandidates({...payload,continueFromRunId:old.runId}),[]);
   await assert.rejects(prepareTaskContinuation({...payload,continueFromRunId:old.runId}),e=>e.code==='continuation_unavailable');
  });
  await test('unverified parse or startup failure does not hide the last verifiable unfinished attempt',async()=>{
   for(const taskResult of [null,{goalVerified:false,goalStatus:'unverified'}]){
    const {payload,attempt}=await fixture('failed-'+String(taskResult===null)),old=await attempt('old');
    await attempt('failed',{status:'failed',taskResult});
    assert.deepEqual((await continuationCandidates({...payload,continueFromRunId:old.runId})).map(r=>r.runId),[old.runId]);
    assert.equal((await prepareTaskContinuation({...payload,continueFromRunId:old.runId})).continuation.sourceRunId,old.runId);
   }
  });
  await test('a later startup failure cannot reopen an already completed or active logical task',async()=>{
   for(const status of ['completed','running']){
    const {payload,attempt}=await fixture('closed-then-failed-'+status),old=await attempt('old');
    await attempt('closed',{status,taskResult:status==='completed'?{goalVerified:true,goalStatus:'completed'}:null});
    await attempt('failed',{status:'failed',savedResources:[],taskResult:{goalVerified:false,goalStatus:'unverified'}});
    assert.deepEqual(await continuationCandidates(payload),[]);
    assert.deepEqual(await continuationCandidates({...payload,continueFromRunId:old.runId}),[]);
    await assert.rejects(prepareTaskContinuation({...payload,continueFromRunId:old.runId}),e=>e.code==='continuation_unavailable');
   }
  });
  await test('a newer verifiable incomplete attempt replaces an older checkpoint',async()=>{
   const {payload,attempt}=await fixture('newer'),old=await attempt('old'),latest=await attempt('latest',{status:'failed'});
   assert.deepEqual((await continuationCandidates(payload)).map(r=>r.runId),[latest.runId]);
   assert.deepEqual(await continuationCandidates({...payload,continueFromRunId:old.runId}),[]);
   await assert.rejects(prepareTaskContinuation({...payload,continueFromRunId:old.runId}),e=>e.code==='continuation_unavailable');
   assert.equal((await prepareTaskContinuation({...payload,continueFromRunId:latest.runId})).continuation.sourceRunId,latest.runId);
  });
  await test('only the current branch may close or supply a source',async()=>{
   const {payload,attempt}=await fixture('branch'),old=await attempt('old'),done=await attempt('done',{taskResult:{goalVerified:true,goalStatus:'completed'}});
   await history.revertToNode(payload.conversationId,done.userMessageId);
   assert.deepEqual((await continuationCandidates(payload)).map(r=>r.runId),[old.runId]);
   assert.equal((await prepareTaskContinuation({...payload,continueFromRunId:old.runId})).taskId,old.taskId);
   await assert.rejects(prepareTaskContinuation({...payload,continueFromRunId:done.runId}),e=>e.code==='continuation_mismatch');
  });
  await test('a source cannot cross a conversation or project',async()=>{
   const {payload,attempt}=await fixture('identity'),old=await attempt('old');
   const another=await history.createThread({novelId:novel.id,title:'other'});
   for(const other of [{...payload,conversationId:another.id},{...payload,novelId:'other-project'}]){
    assert.deepEqual(await continuationCandidates({...other,continueFromRunId:old.runId}),[]);
    await assert.rejects(prepareTaskContinuation({...other,continueFromRunId:old.runId}),e=>e.code==='continuation_mismatch');
   }
  });
  await test('restart recovery creates the latest interrupted checkpoint without reviving the older ID',async()=>{
   const {payload,attempt}=await fixture('recovery'),old=await attempt('old'),active=await attempt('active',{status:'running',taskResult:null});
   const {CodexSessionService}=require('../src/main/codex-runtime/codexSessionService');const service=new CodexSessionService();
   try{
    const recovered=await service.getRunState({runId:active.runId});assert.equal(recovered.status,'interrupted');assert.equal(recovered.taskResult.goalVerified,false);
    assert.deepEqual(await continuationCandidates({...payload,continueFromRunId:old.runId}),[]);
    assert.equal((await prepareTaskContinuation({...payload,continueFromRunId:active.runId})).continuation.sourceRunId,active.runId);
   }finally{await service.dispose();}
  });
  assert.equal((await readResource(novel,original.resourceRef)).sourceHash,original.sourceHash);
  console.log('task-continuation-authority: '+count+' scenarios passed; formal resource unchanged');
 }finally{await fs.rm(root,{recursive:true,force:true});}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
