'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {answer}=require('./fixtures/semantic-task-fixture');
async function main(){
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),'mana-semantic-authority-'));process.env.MANA_USER_DATA_ROOT=path.join(temp,'data');
 const {deriveRequirements,bindRequirements,validateExplicitConstraints}=require('../src/main/codex-runtime/taskRequirements');
 const {intentInput,intentSchema,bindTaskIntent}=require('./fixtures/legacy-task-intent');
 const {assertWriteScope}=require('../src/main/codex-runtime/writingScope');
 const data=require('../src/main/store/novelData');
 const history=require('../src/main/store/chatHistory');
 const runs=require('../src/main/store/chatRuns');
 const {CodexSessionService}=require('../src/main/codex-runtime/codexSessionService');
 const entry=await require('../src/main/store/novels').createNovel({title:'语义权威隔离回归',dir:path.join(temp,'novel')});
 await data.writeChapterWithMeta(entry.dir,'chapter-001.md','原文。',{}, {baseContent:''});
 for(const [id,name] of [['a','阿青'],['b','阿白']])await data.writeCharacter(entry.dir,{id,name});
 const ref='chapter:chapter-001.md';
 const route={connection:{kind:'api'},model:{id:'semantic-fixture',verification:{tools:'ok'}}};
 require('../src/main/modelConfig').activeRoute=async()=>route;
 const service=new CodexSessionService();
 service.processManager={workspacesDirectory:path.join(temp,'workspaces'),request:async()=>({}),stop:async()=>{}};
 service._ensureProcess=async()=>service.processManager;service._bindConversation=async()=> 'fixture-thread';
 let planned=null,nativeCalls=0,seenContext;
 service.runOneShot=async options=>{
  assert.equal(options.purpose,'task_intent');assert.equal(options.route,route);assert.equal(options.readOnly,true);
  seenContext=JSON.parse(options.text.slice(options.text.indexOf('\n')+1));
  return {text:typeof planned==='string'?planned:JSON.stringify(planned(seenContext)),modelId:route.model.id};
 };
 service._startNativeTurn=async()=>{nativeCalls++;return {turn:{id:'native-'+nativeCalls}};};
 const base=request=>answer({request:'unregistered semantic fixture',...{}});
 function raw(request,overrides={}){
  const value={...base(request),...overrides};
  return value;
 }
 const request='请按当前要求处理。';const input=await intentInput(entry,request,{});
 const bind=(value,previous={},options={})=>bindTaskIntent(previous,value,{text:request,descriptors:input.descriptors,unavailable:input.unavailable,...options});
 let count=0;const test=async(name,fn)=>{if(process.env.MANA_SEMANTIC_AUDIT_CASE&&!name.includes(process.env.MANA_SEMANTIC_AUDIT_CASE))return;await fn();count++;console.log('PASS semantic-authority '+name);};
 async function start(id,text,fn,extra={}){
  planned=fn;const thread=extra.conversationId?{id:extra.conversationId}:await history.createThread({title:id,novelId:entry.id});
  await service.startTurn({runId:id,conversationId:thread.id,novelId:entry.id,text,skillName:'mana-novel-workspace',...extra});
  return service.activeRuns.get(id);
 }
 const finish=run=>service._finalizeRun(run,{type:'turn_completed',runId:run.runId,conversationId:run.conversationId});
 try{
  await test('empty reference catalogues allow only empty arrays without fake identities',async()=>{
   const empty=intentSchema([],[],[]).properties;
   for(const key of ['targetResourceRefs','requiredReadResourceRefs','reviewTargetResourceRefs','deletionResourceRefs','missingRequestedSources'])assert.equal(empty[key].maxItems,0,key);
   assert.equal(empty.participants.properties.characterRefs.maxItems,0);
   assert.deepEqual(empty.perspective.properties.focusCharacterRef.type,'null');
   assert.ok(!empty.perspective.properties.mode.enum.includes('limited'));
   assert.ok(!JSON.stringify(empty).includes('__none__'));
   const available=intentSchema(input.descriptors,[],[]).properties;
   assert.equal(available.missingRequestedSources.maxItems,0);
   assert.deepEqual(available.targetResourceRefs.items.enum,input.descriptors.map(r=>r.resourceRef));
  });
  await test('invalid missing references still fail; actual required missing sources never disappear',async()=>{
   for(const value of [['__none__'],[ref],['chapter:foreign.md'],null,''])assert.throws(()=>bind({...raw(request),missingRequestedSources:value}),e=>e.code==='task_intent_invalid');
   const missing=[{resourceRef:'style:memory',kind:'style'}];
   assert.throws(()=>bind({...raw(request),missingRequestedSources:['style:memory']},{},{unavailable:missing}),e=>e.code==='task_sources_unavailable');
   assert.equal(bind({...raw(request),operation:'edit',savePolicy:'project',writingMode:'ordinary',targetResourceRefs:[ref],requiredReadResourceRefs:[ref],missingRequestedSources:[]}).operation,'edit');
   assert.equal(intentSchema(input.descriptors,missing,[]).properties.missingRequestedSources.maxItems,1);
  });
  await test('all audited phrases remain raw input before semantic parsing',async()=>{
   for(const text of ['审查功能怎么用？','角色扮演模式在哪里打开？','请解释“删除角色”按钮的作用','更新记忆功能怎么用？','原文1000字，请改写为2000字','不要忘记检查本章一致性','不是不保存，请写新章','继续未完成任务']){
    const p=await deriveRequirements({text,editorContext:{resourceRef:ref}});
    assert.equal(p.taskConstraints.operation,'unspecified');assert.equal(p.skillName,undefined);
    assert.equal(p.taskConstraints.minBodyCjk,null);assert.equal(p.taskConstraints.allowResourceDeletion,false);
    assert.equal(p.taskConstraints.memoryUpdateRequired,false);assert.equal(p.taskConstraints.reviewRequired,false);
   }
  });
  await test('schema never locks the operation to previous or supplied preclassification',async()=>{
   const value=await intentInput(entry,request,{operation:'review',memoryUpdateRequired:true});
   assert.ok(value.schema.properties.operation.enum.includes('read'));assert.ok(value.schema.properties.operation.enum.includes('unspecified'));
  });
  await test('semantic answer replaces all stale inferred constraints rather than OR merging',async()=>{
   const value=bind(raw(request),{operation:'review',memoryUpdateRequired:true,atomicMemoryWithChapter:true,reviewRequired:true,minBodyCjk:1000,allowResourceDeletion:true,requiredReadResourceRefs:['character:b']});
   assert.equal(value.operation,'unspecified');assert.equal(value.memoryUpdateRequired,false);assert.equal(value.reviewRequired,false);
   assert.equal(value.minBodyCjk,null);assert.equal(value.allowResourceDeletion,false);assert.deepEqual(value.requiredReadResourceRefs,[]);
  });
  await test('length, negation, ending and save decisions come only from structured semantic output',async()=>{
   const text='原文1000字，请改写为2000字，不要忘记自查；不是不保存。';
   const value=bindTaskIntent({},raw(text,{operation:'edit',savePolicy:'project',writingMode:'ordinary',targetResourceRefs:[ref],minBodyCjk:2000,reviewRequired:true,repairRequired:true,reviewScope:'target_resources'}),{text,descriptors:input.descriptors});
   assert.equal(value.minBodyCjk,2000);assert.equal(value.maxBodyCjk,null);assert.equal(value.reviewRequired,true);assert.equal(value.wordCountToleranceRatio,0);
   assert.equal(require('../src/main/codex-runtime/ordinaryWriting').shouldPrepare({persistence:'chat',text},value),true);
  });
  await test('all character reads do not manufacture all-character participation or memory writes',async()=>{
   const value=bind(raw(request,{operation:'write',savePolicy:'project',writingMode:'ordinary',wordCountScope:'new_writing',memoryUpdateRequired:true,memoryParticipantCount:1,
    requiredReadResourceRefs:['character:a','character:b'],participants:{selection:'specified',characterRefs:['character:a']}}));
   await bindRequirements(entry,value);assert.deepEqual(value.requiredWriteResourceRefs,['character-memory:a']);assert.deepEqual(value.participantCharacterRefs,['character:a']);
  });
  await test('malformed types, ranges, evidence, identities and injected host state are rejected',async()=>{
   for(const patch of [{minBodyCjk:'100'},{minBodyCjk:-1},{minBodyCjk:20,maxBodyCjk:10},{reviewRequired:'false'},{operation:'review',reviewRequired:false},{perspective:{mode:'unspecified',focusCharacterRef:'character:a'}},{targetResourceRefs:['chapter:other.md']},{targetResourceRefs:[ref,ref]},{memoryUpdateRequired:true},{evidence:{}},{intentBinding:{version:3,status:'bound'}},{continueFromRunId:'other'}]){
    assert.throws(()=>bind(raw(request,patch)),e=>e.code==='task_intent_invalid');
   }
   for(const patch of [{intentBinding:{version:3}},{allowedWriteResourceRefs:[ref]},{writeScopeBound:true},{wordCountToleranceRatio:0.1},{minBodyCjk:'100'},{operation:'delete'}])assert.throws(()=>validateExplicitConstraints(patch),e=>e.code==='task_constraints_invalid');
   const quoted=raw(request,{operation:'read'});quoted.evidence={operation:'用户从未说过'};assert.throws(()=>bind(quoted),e=>e.code==='task_intent_invalid');
  });
  await test('a structured complete-ending obligation derives the host review contract',async()=>{
   const value=raw(request,{operation:'write',savePolicy:'project',writingMode:'ordinary',requiresCompleteEnding:true,reviewRequired:false});
   const bound=bind(value);assert.equal(bound.requiresCompleteEnding,true);assert.equal(bound.reviewRequired,true);await bindRequirements(entry,bound);assert.equal(bound.narrativeAuditRequired,true);
  });
  await test('inactive review metadata cannot create an obligation or contaminate continuation',async()=>{
   const value=raw(request,{reviewRequired:false,reviewTargetResourceRefs:[ref],reviewSourceKinds:['character']});
   const bound=bind(value);assert.equal(bound.reviewRequired,false);assert.deepEqual(bound.reviewTargetResourceRefs,[]);assert.deepEqual(bound.reviewSourceKinds,[]);
   assert.throws(()=>bind(value,{},{explicitConstraints:{reviewTargetResourceRefs:[ref]}}),e=>e.code==='task_intent_invalid');
  });
  await test('explicit structured constraints cannot be changed by semantic output',async()=>{
   assert.throws(()=>bind(raw(request,{operation:'read'}),{},{explicitConstraints:{operation:'edit'}}),e=>e.code==='task_intent_invalid');
   const value=bind(raw(request,{operation:'read',requiredReadResourceRefs:['character:b','character:a']}),{},{explicitConstraints:{requiredReadResourceRefs:['character:a','character:b']}});
   assert.equal(value.requiredReadResourceRefs.length,2,'resource collections are sets, so order alone is not a conflict');
  });
  await test('review-and-repair freezes explicit write targets just like editing',async()=>{
   const value=bind(raw(request,{operation:'review',savePolicy:'project',reviewRequired:true,repairRequired:true,targetResourceRefs:[ref],reviewScope:'target_resources'}));
   await bindRequirements(entry,value);assertWriteScope(value,[ref]);
   assert.throws(()=>assertWriteScope(value,['character:a']),e=>e.code==='task_scope_violation');
  });
  await test('chat-only and read-only block project writes independently of prose',async()=>{
   for(const policy of ['chat_only','read_only']){
    const c=bind(raw(request,{operation:policy==='chat_only'?'write':'read',savePolicy:policy}));
    assert.throws(()=>assertWriteScope(c,[ref]),e=>e.code==='task_write_not_requested');
    assert.equal(require('../src/main/codex-runtime/ordinaryWriting').shouldPrepare({persistence:'chat',text:'请保存新章'},c),false);
   }
  });
  await test('delete permission is a set of concrete targets, not a global flag',async()=>{
   const value=bind(raw(request,{operation:'edit',savePolicy:'project',targetResourceRefs:[ref,'character:a'],deletionResourceRefs:['character:a']}));
   const workspaceRoot=path.join(temp,'delete-guard');
   const run={runId:'delete-guard',conversationId:'delete-thread',workspace:{root:workspaceRoot},nativeFileItems:new Map(),taskConstraints:value};
   const receiver={notificationQueue:Promise.resolve(),_runForProtocolParams:()=>run,ledger:{record:async()=>{}},runRecords:new Map(),_emitEvent:()=>{},_rejectNativeApproval:CodexSessionService.prototype._rejectNativeApproval};
   await assert.rejects(CodexSessionService.prototype._handleServerRequest.call(receiver,'item/fileChange/requestApproval',{itemId:'wrong-delete',fileChanges:[{path:path.join(workspaceRoot,'chapters/chapter-001.md'),kind:{type:'delete'},diff:'原文'}]}),e=>e.code==='task_delete_not_requested');
  });
  await test('normal chat entrance exposes raw request and editor context before any author call',async()=>{
   const text='更新记忆功能怎么用？';
   const run=await start('question',text,context=>raw(context.request),{editorContext:{resourceRef:ref}});
   assert.equal(seenContext.request,text);assert.deepEqual(seenContext.explicitConstraints,{});assert.equal(seenContext.editor.resourceRef,ref);
   assert.ok(seenContext.conversation.some(message=>message.role==='user'&&message.text===text));
   assert.equal(run.progress,null);assert.equal(run.taskConstraints.memoryUpdateRequired,false);assert.equal(run.skillName,'mana-novel-workspace');
   const tool=require('../src/main/mcp/tools').getToolByName('prepare_novel_patch');
   await assert.rejects(tool.handler({changes:[{resourceRef:ref,content:'不应保存'}]},{novel:entry,novelDir:entry.dir}),e=>e.code==='task_write_not_requested');
   assert.equal(await data.readChapter(entry.dir,'chapter-001.md'),'原文。');await finish(run);
  });
  await test('natural-language continuation binds source identity, saved evidence and original request',async()=>{
   const sourceText='请修改本章到100字。';
   const source=await start('source',sourceText,context=>raw(context.request,{operation:'edit',savePolicy:'project',targetResourceRefs:[ref],wordCountScope:'target_resources',minBodyCjk:100}));
   const saved=await require('../src/main/mcp/novelResources').readResource(entry,ref);
   source.committedResources=[{resourceRef:ref,mode:'replace',newHash:saved.sourceHash}];source.memoryBaselines={'character-memory:a':{characterId:'a',factsKnown:[{id:'old',summary:'旧记忆'}]}};
   await finish(source);assert.equal((await runs.get(source.runId)).taskResult.goalStatus,'incomplete');
   const next=await start('natural','接着把刚才没完成的目标补好。',context=>raw(context.request,{operation:'edit',savePolicy:'project',targetResourceRefs:[ref],wordCountScope:'target_resources',minBodyCjk:100,continueFromRunId:context.continuationCandidate.runId}),{conversationId:source.conversationId,skillName:undefined});
   assert.equal(next.skillName,'mana-novel-workspace');
   assert.equal(next.continuedFromRunId,source.runId);assert.equal(next.taskId,source.taskId);assert.equal(next.taskRequestText,sourceText);
   assert.deepEqual(next.memoryBaselines,source.memoryBaselines);assert.equal(next.reusedSavedResources.length,1);await finish(next);
  });
  await test('asking how to continue does not resume the prior task',async()=>{
   const source=await runs.get('natural');const run=await start('new-question','继续未完成任务是什么意思？',context=>raw(context.request),{conversationId:source.conversationId});
   assert.equal(run.continuedFromRunId,null);assert.deepEqual(run.reusedSavedResources,[]);assert.equal(run.taskConstraints.minBodyCjk,null);await finish(run);
  });
  await test('an intervening ordinary question does not hide an earlier unfinished task from semantic continuation',async()=>{
   const source=await runs.get('natural');
   const next=await start('after-question','继续完成问答之前的章节修改。',context=>{
    assert.ok(context.continuationCandidates.some(candidate=>candidate.runId===source.runId));
    return raw(context.request,{operation:'edit',savePolicy:'project',targetResourceRefs:[ref],wordCountScope:'target_resources',minBodyCjk:100,continueFromRunId:source.runId});
   },{conversationId:source.conversationId,skillName:undefined});
   assert.equal(next.continuedFromRunId,source.runId);assert.equal(next.reusedSavedResources.length,1);await finish(next);
  });
  await test('continuing an unchanged frozen whole-book review does not absorb later unrelated chapters',async()=>{
   const source=await start('review-source','审查现有全书，只报告问题。',context=>raw(context.request,{operation:'review',reviewRequired:true,reviewScope:'whole_novel',reviewTargetResourceRefs:[ref]}));
   await finish(source);await data.writeChapterWithMeta(entry.dir,'chapter-002.md','后来新增。',{}, {baseContent:''});
   const next=await start('review-continued','继续完成刚才的审查。',context=>raw(context.request,{operation:'review',reviewRequired:true,reviewScope:'whole_novel',reviewTargetResourceRefs:[ref],continueFromRunId:context.continuationCandidate.runId}),{conversationId:source.conversationId,skillName:undefined});
   assert.deepEqual(next.taskConstraints.reviewTargetResourceRefs,[ref]);assert.equal(next.taskConstraints.reviewScopeBound,true);await finish(next);
  });
  await test('legacy new-writing continuation retains factual original chapter absence',async()=>{
   const source=await start('legacy-new-source','写新章到100字并保存。',context=>raw(context.request,{operation:'write',savePolicy:'project',writingMode:'ordinary',wordCountScope:'new_writing',minBodyCjk:100}));
   const newRef='chapter:chapter-legacy.md';await data.writeChapterWithMeta(entry.dir,'chapter-legacy.md','旧任务短稿。',{}, {baseContent:''});
   const saved=await require('../src/main/mcp/novelResources').readResource(entry,newRef);
   source.committedResources=[{resourceRef:newRef,mode:'create',newHash:saved.sourceHash,nativeItemId:'legacy-commit'}];await finish(source);
   const record=await runs.get(source.runId);record.taskConstraints.intentBinding.version=2;record.taskResult.constraints.intentBinding.version=2;await runs.save(record);
   const next=await start('legacy-new-next','把刚才的新章补足。',context=>raw(context.request,{operation:'write',savePolicy:'project',writingMode:'ordinary',wordCountScope:'new_writing',minBodyCjk:100,continueFromRunId:source.runId}),{conversationId:source.conversationId,skillName:undefined});
   assertWriteScope(next.taskConstraints,[newRef]);
   assert.throws(()=>assertWriteScope(next.taskConstraints,[ref]),e=>e.code==='task_scope_violation');
   assert.deepEqual(next.taskConstraints.wordCountResourceRefs,[newRef]);await finish(next);
  });
  await test('fresh semantic policies replace historical policies while retaining chapter facts',async()=>{
   const value=bind(raw(request,{operation:'edit',savePolicy:'project',targetResourceRefs:[ref]}));
   Object.assign(value,{writeScopeBound:true,initialChapterResourceRefs:[ref],chapterWritePolicy:'new',resourceWritePolicy:'any'});
   await bindRequirements(entry,value);assert.equal(value.chapterWritePolicy,'any');assert.equal(value.resourceWritePolicy,'targets');assertWriteScope(value,[ref]);
   assert.deepEqual(value.initialChapterResourceRefs,[ref]);
  });
  await test('host provenance cannot be supplied by the model and never repeats long text in schema',async()=>{
   const long=request.repeat(1000),schema=require('./fixtures/legacy-task-intent').intentSchema(input.descriptors,[],[],long);
   assert.ok(JSON.stringify(schema).length<12000);assert.ok(!JSON.stringify(schema).includes(long));
   const value=bind(raw(request));assert.equal(value.intentBinding.evidence.currentRequest,request);
   const chat=raw(request,{operation:'write',savePolicy:'chat_only',wordCountScope:'new_writing'});assert.equal(bind(chat).savePolicy,'chat_only');
   const bad=raw(request);bad.evidence={operation:'request:continuation:unselected'};assert.throws(()=>bind(bad),e=>e.code==='task_intent_invalid');
  });
  await test('empty captured memory baseline is valid and unavailable markers persist',async()=>{
   const {hasMemoryBaselineSnapshot:available}=require('../src/main/codex-runtime/memoryBaseline');
   assert.equal(available({memoryBaselines:{},memoryBaselinesAvailable:true}),true);
   assert.equal(available({memoryBaselines:{},memoryBaselinesAvailable:false,taskConstraints:{preserveOriginalMemories:true}}),false);
   assert.equal(available({memoryBaselinesAvailable:true}),false);
   const source=await start('empty-baseline-source','修改到100字并保留原始记忆。',context=>raw(context.request,{operation:'edit',savePolicy:'project',targetResourceRefs:[ref],minBodyCjk:100,preserveOriginalMemories:true}));
   source.memoryBaselines={};source.memoryBaselinesAvailable=true;await finish(source);
   const next=await start('empty-baseline-next','继续保留原始记忆。',context=>raw(context.request,{operation:'edit',savePolicy:'project',targetResourceRefs:[ref],minBodyCjk:100,preserveOriginalMemories:true,continueFromRunId:source.runId}),{conversationId:source.conversationId,skillName:undefined});
   assert.deepEqual(next.memoryBaselines,{});assert.equal(next.memoryBaselinesAvailable,true);await finish(next);
   const result=await require('../src/main/codex-runtime/taskCompletion').evaluateTaskResult({...next,memoryBaselines:undefined,memoryBaselinesAvailable:false},true);
   assert.ok(result.objective.unmet.includes('memory_baseline_unavailable'));assert.equal(result.goalVerified,false);
  });
  await test('missing historical memory baseline cannot be replaced by current memory on continuation',async()=>{
   await data.writeCharacterMemory(entry.dir,{characterId:'a',factsKnown:[{id:'original',summary:'原记忆'}]});
   const source=await start('missing-memory-source','修改本章到100字并保留原始记忆。',context=>raw(context.request,{operation:'edit',savePolicy:'project',targetResourceRefs:[ref],minBodyCjk:100,preserveOriginalMemories:true}));
   await finish(source);const record=await runs.get(source.runId);delete record.memoryBaselines;delete record.memoryBaselinesAvailable;record.taskConstraints.intentBinding.version=2;record.taskResult.constraints.intentBinding.version=2;await runs.save(record);
   await data.writeCharacterMemory(entry.dir,{characterId:'a',factsKnown:[{id:'changed',summary:'任务后已经变化的记忆'}]});
   const before=nativeCalls;
   await assert.rejects(start('missing-memory-next','继续并保留任务开始前的原记忆。',context=>raw(context.request,{operation:'edit',savePolicy:'project',targetResourceRefs:[ref],minBodyCjk:100,preserveOriginalMemories:true,continueFromRunId:source.runId}),{conversationId:source.conversationId,skillName:undefined}),e=>e.code==='memory_baseline_unavailable');
   assert.equal(nativeCalls,before);assert.equal((await runs.get('missing-memory-next')).savedResources.length,0);
   assert.ok((await require('../src/main/codex-runtime/taskContinuation').continuationCandidates({conversationId:source.conversationId,novelId:entry.id})).some(candidate=>candidate.runId===source.runId),'failed startup must retain last verifiable unfinished source');
   const unprotected=await start('missing-memory-unprotected','继续，不要求冻结原始记忆。',context=>raw(context.request,{operation:'edit',savePolicy:'project',targetResourceRefs:[ref],minBodyCjk:100,preserveOriginalMemories:false,continueFromRunId:source.runId}),{conversationId:source.conversationId,skillName:undefined});
   assert.equal(unprotected.memoryBaselinesAvailable,false);assert.deepEqual(unprotected.memoryBaselines,{});await finish(unprotected);
   assert.equal((await runs.get(unprotected.runId)).memoryBaselinesAvailable,false);

  });
  await test('invalid semantic result fails with no author, no write and original request retained',async()=>{
   const before=nativeCalls;const thread=await history.createThread({title:'invalid',novelId:entry.id});planned='{"operation":"write"}';
   await assert.rejects(service.startTurn({runId:'invalid',conversationId:thread.id,novelId:entry.id,text:'保留这句原请求'}),e=>e.code==='task_intent_invalid');
   assert.equal(nativeCalls,before);const state=await runs.get('invalid');assert.equal(state.status,'failed');assert.equal(state.taskRequestText,'保留这句原请求');assert.equal(state.savedResources.length,0);
  });
  await test('scope child cancellation settles even when native turn startup has not returned',async()=>{
   const child=new CodexSessionService();const calls=[];let release,entered;
   child.processManager={request:async(method,params)=>{calls.push({method,params});},stop:async()=>{}};
   child._startThread=async()=> 'pending-thread';child.archiveThread=async()=>{};
   const begun=new Promise(resolve=>{entered=resolve;});
   child._startNativeTurn=async()=>{entered();return new Promise(resolve=>{release=resolve;});};
   const controller=new AbortController();const pending=child.runOneShot({text:'scope',readOnly:true,purpose:'task_intent',route,abortSignal:controller.signal});
   const rejected=assert.rejects(pending,e=>e.code==='turn_interrupted');await begun;controller.abort();await rejected;
   assert.equal(child.activeRuns.size,0);assert.equal(child.listenerCount('event'),0);
   release({turn:{id:'late-turn'}});await new Promise(resolve=>setTimeout(resolve,0));
   assert.ok(calls.some(call=>call.method==='turn/interrupt'&&call.params.turnId==='late-turn'));
   await child.dispose();
  });
  console.log('semantic-task-authority: '+count+' scenarios passed');
 } finally {await service.dispose();await fs.rm(temp,{recursive:true,force:true});}
}
main().catch(e=>{console.error(e);process.exitCode=1});
