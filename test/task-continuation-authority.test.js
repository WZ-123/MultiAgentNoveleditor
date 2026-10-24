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
   const {payload,attempt}=await fixture('normal'),source=await attempt('old');
   assert.deepEqual((await continuationCandidates(payload)).map(r=>r.runId),[source.runId]);
   assert.deepEqual((await continuationCandidates({...payload,continueFromRunId:source.runId})).map(r=>r.runId),[source.runId]);
   const prepared=await prepareTaskContinuation({...payload,continueFromRunId:source.runId});
   assert.deepEqual(prepared.continuation.savedResources,source.savedResources);assert.equal(prepared.taskId,source.taskId);
  });
  await test('old explicit ID cannot reopen a goal completed by a newer attempt',async()=>{
   const {payload,attempt}=await fixture('done'),old=await attempt('old');
   await attempt('done',{taskResult:{goalVerified:true,goalStatus:'completed'}});
   assert.deepEqual(await continuationCandidates(payload),[]);
   assert.deepEqual(await continuationCandidates({...payload,continueFromRunId:old.runId}),[]);
   await assert.rejects(prepareTaskContinuation({...payload,continueFromRunId:old.runId}),e=>e.code==='continuation_unavailable');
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
