'use strict';
const { requiresRoleplayCandidate } = require('../src/main/codex-runtime/writingScope');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
async function main(){
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),'mana-direct-runtime-'));process.env.MANA_USER_DATA_ROOT=path.join(temp,'data');
 const modelConfig=require('../src/main/modelConfig');
 const runs=require('../src/main/store/chatRuns');
 const history=require('../src/main/store/chatHistory');
 const data=require('../src/main/store/novelData');
 const novel=await require('../src/main/store/novels').createNovel({title:'直接对话隔离测试',dir:path.join(temp,'novel')});
 await data.writeChapterWithMeta(novel.dir,'chapter-024.md','原始正文。',{}, {baseContent:''});
 const ref='chapter:chapter-024.md';
 const {CodexSessionService}=require('../src/main/codex-runtime/codexSessionService');
 const service=new CodexSessionService();
 const route={connection:{id:'fixture',kind:'api',templateId:'deepseek'},model:{id:'fixture',capabilities:{reasoningEfforts:[]},verification:{tools:'ok',responses:'ok'}},reasoningEffort:null};
 modelConfig.activeRoute=async()=>route;
 service.processManager={workspacesDirectory:path.join(temp,'workspaces'),request:async()=>({}),stop:async()=>{}};
 service._ensureProcess=async()=>service.processManager;service._bindConversation=async()=> 'native-thread';
 service.runOneShot=async()=>{throw new Error('ordinary dialogue dispatched a hidden model call');};
 let received=[];service._startNativeTurn=async input=>{received.push(input);return {turn:{id:'native-'+received.length}};};
 const tools=require('../src/main/mcp/writingTools').WRITING_TOOLS;
 const declare=tools.find(t=>t.name==='declare_task_requirements');
 const ctx={novel,novelDir:novel.dir};
 const start=async(id,text,extra={})=>{
  const thread=await history.createThread({novelId:novel.id,title:id});
  await service.startTurn({runId:id,conversationId:thread.id,novelId:novel.id,text,...extra});
  return service.activeRuns.get(id);
 };
 const finish=async run=>service._finalizeRun(run,{type:'turn_completed',runId:run.runId,conversationId:run.conversationId});
 let count=0;const test=async(name,fn)=>{await fn();count++;console.log('PASS direct-dialogue '+name);};
 try{
  await test('original complaint and ordinary discussion reach one native dialogue without an intent parser or output form',async()=>{
   for(const text of ['第24章的莉音对话完全缺少女性应有的性吸引力，像个机器人','审查功能怎么用？','只讨论，不修改项目。']){
    const run=await start('direct-'+received.length,text);
    assert.equal(received.at(-1).input[0].text,text);assert.equal(received.at(-1).outputSchema,undefined);
    assert.equal(run.taskConstraints.intentBinding,null);assert.equal(run.preparationStage,undefined);
    require('../src/main/codex-runtime/writingScope').assertWriteScope(run.taskConstraints,[ref]);
    await finish(run);
   }
   assert.equal(received.length,3);assert.equal(await data.readChapter(novel.dir,'chapter-024.md'),'原始正文。');
  });
  await test('legacy new-writing and exact-edit requests keep the original input on the selected native model',async()=>{
   const nativeBefore=received.length;
   const requests=[
    '传统写作模式写下一章，只让林岚参与，先读取前章与角色资料。',
    '修改 chapter:chapter-024.md，只把“原始正文。”改成“原始修改。”'
   ];
   for(const text of requests){
    const before=received.length;
    const run=await start('legacy-direct-'+before,text);
    assert.equal(received.length,before+1);
    const nativeTurn=received.at(-1);
    assert.equal(nativeTurn.input[0].text,text);
    assert.equal(nativeTurn.model,route.model.id);
    assert.equal(nativeTurn.outputSchema,undefined);
    assert.equal(run.preparationStage,undefined);
    const saved=await runs.get(run.runId);
    assert.equal(saved.preparationStage,undefined);
    assert.ok(!saved.writingPreparations||Object.keys(saved.writingPreparations).length===0);
    await finish(run);
   }
   assert.equal(received.length,nativeBefore+2);
   await assert.rejects(fs.stat(path.join(novel.dir,'chapters/chapter-025.md')),e=>e.code==='ENOENT');
   assert.equal(await data.readChapter(novel.dir,'chapter-024.md'),'原始正文。');
  });
  await test('roleplay mode preserves normal chat scope until an enactment starts',async()=>{
   const rp=require('../src/main/codex-runtime/roleplaySession');
   const run=await start('roleplay-maintenance','修改角色卡人设',{executionMode:'roleplay'});
   assert.equal(run.taskConstraints.operation,'unspecified');assert.equal(run.taskConstraints.memoryUpdateRequired,false);
   require('../src/main/codex-runtime/writingScope').assertWriteScope(run.taskConstraints,['character:a','world:lore','character-memory:a']);
   assert.equal(requiresRoleplayCandidate(run,['character:a','world:lore']),false);
   assert.equal(requiresRoleplayCandidate(run,[ref]),false);
   assert.deepEqual(await rp.completeCandidateEvidence(run,[{resourceRef:ref,afterContent:'用户指定的替换正文'}]),[{resourceRef:ref,afterContent:'用户指定的替换正文'}]);
   run.taskConstraints.operation='roleplay';assert.equal(requiresRoleplayCandidate(run,[ref]),true);
   assert.deepEqual(await rp.completeCandidateEvidence(run,[{resourceRef:'character:a',afterContent:'人设'}]),[{resourceRef:'character:a',afterContent:'人设'}]);
   await assert.rejects(rp.completeCandidateEvidence(run,[{resourceRef:ref,afterContent:'越权正文'}]),{code:'roleplay_scope_denied'});
   await finish(run);
   const readOnly=await start('roleplay-read','只读资料',{executionMode:'roleplay',taskConstraints:{operation:'read'}});
   assert.equal(readOnly.taskConstraints.savePolicy,'read_only');assert.equal(readOnly.taskConstraints.memoryUpdateRequired,false);
   assert.throws(()=>require('../src/main/codex-runtime/writingScope').assertWriteScope(readOnly.taskConstraints,['character:a']),{code:'task_write_not_requested'});
   await finish(readOnly);
  });
  await test('writing skills do not impose scene, memory, review or output contracts on normal chat',async()=>{
   for(const skillName of ['mana-fiction-writing','mana-de-ai','mana-outline','mana-consistency-review']){
    const run=await start('skill-chat-'+skillName,'解释人物资料如何编辑',{skillName});
    const selected = received.at(-1).input.find(item => item.type === 'skill' && item.name === skillName);
    assert.ok(selected);
    assert.deepEqual(run.ordinaryBrief.writingGuidance, [{ name: skillName, text: await fs.readFile(selected.path, 'utf8') }]);
    assert.equal(run.taskConstraints.operation,'unspecified');assert.equal(run.taskConstraints.memoryUpdateRequired,false);assert.equal(run.taskConstraints.reviewRequired,false);
    assert.equal(received.at(-1).outputSchema,undefined);assert.equal(run.preparationStage,undefined);
    require('../src/main/codex-runtime/writingScope').assertWriteScope(run.taskConstraints,['character:a','world:lore']);
    run.text='人物资料可以在聊天中提出修改并确认差异。';
    await service._onNotification({method:'turn/completed',params:{threadId:run.threadId,turn:{id:run.turnId,status:'completed'}}});
    assert.equal(run.reviewRecord,undefined,'a skill alone must not record a fictional review');
   }
  });
  await test('ordinary, continuous and de-AI mode hints alone preserve normal project work',async()=>{
   for(const writingMode of ['ordinary','continuous','de_ai']){
    const run=await start('mode-hint-'+writingMode,'修改角色卡资料',{taskConstraints:{writingMode}});
    assert.equal(run.taskConstraints.operation,'unspecified');assert.equal(run.taskConstraints.reviewRequired,false);assert.equal(run.taskConstraints.memoryUpdateRequired,false);
    assert.equal(run.preparationStage,undefined);require('../src/main/codex-runtime/writingScope').assertWriteScope(run.taskConstraints,['character:a','world:lore']);
    await finish(run);
   }
  });
  await test('changing the selected writing skill rebuilds native context and imports only dialogue',async()=>{
   const originalStart=service._startThread,originalResume=service._resumeThread;
   let starts=0,resumes=0;
   service._startThread=async()=> 'skill-context-'+(++starts);service._resumeThread=async()=>{resumes++;};
   const thread=await history.createThread({novelId:novel.id,title:'skill-boundary'});
   try{
    const bind=async (skillName,taskConstraints)=>CodexSessionService.prototype._bindConversation.call(service,route,{novelId:novel.id,conversationId:thread.id,persistence:'chat',executionMode:'ordinary',skillName,taskConstraints},await history.getThread(thread.id));
    const first=await bind('mana-de-ai');assert.equal(await bind('mana-de-ai'),first);assert.equal(resumes,1);
    const normal=await bind(undefined);assert.notEqual(normal,first);assert.equal(await bind(undefined),normal);
    const review=await bind('mana-consistency-review');assert.notEqual(review,normal);assert.equal(starts,3);
    const autoReview=await bind(undefined,{reviewRequired:true});assert.equal(autoReview,review,'same effective skills should reuse context');
    const autoWriting=await bind(undefined,{operation:'edit'});assert.notEqual(autoWriting,autoReview);assert.notEqual(await bind(undefined),autoWriting);assert.equal(starts,5);
   }finally{service._startThread=originalStart;service._resumeThread=originalResume;}
  });
  await test('obsolete rejection instructions rebuild context while preserving the rejected draft for a new proposal',async()=>{
   const originalStart=service._startThread,originalResume=service._resumeThread,originalEnsure=service._ensureProcess;
   const imported=[];let starts=0,resumes=0;
   service._startThread=async()=> 'reproposal-native-'+(++starts);service._resumeThread=async()=>{resumes++;};
   service._ensureProcess=async()=>({request:async(method,params)=>{if(method==='thread/inject_items')imported.push(...params.items);return {};}});
   const thread=await history.createThread({novelId:novel.id,title:'rejected-draft-reproposal'});
   const rejection={changes:[{resourceRef:ref,beforeContent:'原始正文。',afterContent:'新正文。'}]};
   await history.appendMessage(thread.id,{...history.createMessage({role:'assistant',text:'本次已拒绝，未保存。'}),execution:{userRejection:rejection,savedResources:[],status:'interrupted'}});
   const payload={novelId:novel.id,conversationId:thread.id,persistence:'chat',executionMode:'ordinary'};
   const bind=async()=>CodexSessionService.prototype._bindConversation.call(service,route,payload,await history.getThread(thread.id));
   try{
    const first=await bind(),binding=(await history.getThread(thread.id)).codexBinding;
    await history.updateCodexBinding(thread.id,{...binding,providerFingerprint:binding.providerFingerprint.replace(/writing-tools-v[^:]+/u,'writing-tools-obsolete')});
    assert.notEqual(await bind(),first);assert.equal(starts,2);assert.equal(resumes,0);
    const text=imported.at(-1).content[0].text;assert.ok(!text.includes('宿主执行回执'));assert.ok(text.includes('后续用户可要求修订或重提'));assert.ok(text.includes('新候选仍须重新批准'));assert.ok(text.includes(JSON.stringify(rejection)));
    await history.appendMessage(thread.id,{...history.createMessage({role:'assistant',text:'历史保存样例',parentId:(await history.getThread(thread.id)).currentNodeId}),runtimeTaskRunId:'prior-saved-run',execution:{status:'completed',savedResources:[{resourceRef:'world:lore',newHash:'actual-host-receipt'}]}});
    await history.updateCodexBinding(thread.id,null);await bind();const saved=imported.find(item=>item.content[0].text.includes('历史保存样例'));assert.equal(saved.content[0].text,'历史保存样例');
    await history.appendMessage(thread.id,{...history.createMessage({role:'assistant',text:'旧格式未知保存证据',parentId:(await history.getThread(thread.id)).currentNodeId}),execution:{status:'completed'}});
    await history.updateCodexBinding(thread.id,null);await bind();const legacy=imported.find(item=>item.content[0].text.includes('旧格式未知保存证据'));assert.equal(legacy.content[0].text,'旧格式未知保存证据');
   }finally{service._startThread=originalStart;service._resumeThread=originalResume;service._ensureProcess=originalEnsure;}
   await service.startTurn({runId:'host-receipt-projection',novelId:novel.id,conversationId:thread.id,persistence:'chat',text:'核对本次执行状态'});const hostReceipts=JSON.parse(received.at(-1).additionalContext.historyExecutionReceipts.value);assert.ok(hostReceipts.some(receipt=>receipt.runId==='prior-saved-run'&&receipt.savedResources[0]?.newHash==='actual-host-receipt'));assert.ok(hostReceipts.some(receipt=>receipt.savedResources===null));await finish(service.activeRuns.get('host-receipt-projection'));
   const text='请把正文改为新正文，展示差异让我批准。',run=await start('renewed-request',text,{executionMode:'roleplay'});
   assert.equal(received.at(-1).input[0].text,text);const receipt=JSON.parse(received.at(-1).additionalContext.turnStartReceipt.value);assert.equal(receipt.runId,run.runId);assert.equal(receipt.novelId,novel.id);assert.deepEqual(receipt.approvedFileItems,[]);assert.deepEqual(receipt.savedResources,[]);assert.ok(received.at(-1).additionalContext.dialogueWorkflow.value.includes('用户可以重新要求相同修改'));await finish(run);
  });
  await test('explicit read-only and explicit resource scope remain hard constraints without semantic preclassification',async()=>{
   for(const savePolicy of ['read_only','chat_only']){
    const restricted=await start('explicit-'+savePolicy,'请处理',{taskConstraints:{savePolicy}});
    assert.throws(()=>require('../src/main/codex-runtime/writingScope').assertWriteScope(restricted.taskConstraints,[ref]),e=>e.code==='task_write_not_requested');await finish(restricted);
   }
   const scoped=await start('explicit-scope','请处理',{taskConstraints:{targetResourceRefs:[ref]}});
   assert.throws(()=>require('../src/main/codex-runtime/writingScope').assertWriteScope(scoped.taskConstraints,['world:lore']),e=>e.code==='task_scope_violation');await finish(scoped);
  });
  await test('optional declaration persists actual task goals and survives a stale host checkpoint',async()=>{
   const run=await start('declared','修改本章并达到200字');ctx.expectedRunId=run.runId;
   const stale=await runs.get(run.runId);
   const args={requirements:{operation:'edit',savePolicy:'project',targetResourceRefs:[ref],minBodyCjk:200,wordCountScope:'target_resources'}};
   const result=await declare.handler(args,ctx);assert.equal(result.structuredContent.taskConstraints.minBodyCjk,200);
   await runs.save(stale);assert.equal((await runs.get(run.runId)).taskConstraints.minBodyCjk,200);
   let initialProgressEventCount = 0;
   const capture = (event) => {
    if (event.type === 'writing_progress' && event.runId === run.runId) {
     initialProgressEventCount += 1;
    }
   };
   service.on('event', capture);
   try {
    await Promise.all([
     service._syncDeclaredRequirements(run),
     service._checkpointRun(run.runId),
    ]);
    assert.equal(initialProgressEventCount, 1, 'the first synchronization must publish initial progress exactly once');
   } finally {
    service.off('event', capture);
   }
   assert.equal(run.taskConstraints.minBodyCjk,200);
   assert.ok(run.progress,'an accepted project declaration must publish active writing progress');
   const progressCounters=(progress=run.progress)=>progress&&({
    startedAtMs:progress.startedAtMs,
    initialTotalBodyCjk:progress.initialTotalBodyCjk,
    totalSavedBodyCjk:progress.totalSavedBodyCjk,
    runNetBodyCjk:progress.runNetBodyCjk,
    lastSavedAt:progress.lastSavedAt,
   });
   const baseline=progressCounters();
   assert.ok(baseline.totalSavedBodyCjk>0,'the baseline must come from the existing chapter on disk');
   assert.equal(baseline.runNetBodyCjk,0);
   assert.equal(baseline.lastSavedAt,null);
   assert.equal(baseline.startedAtMs,Date.parse(stale.startedAt),'progress must start at the persisted run start');
   await declare.handler({requirements:{...args.requirements}},ctx);
   assert.deepEqual(progressCounters(),baseline,'a matching declaration must not reset progress counters or run time');
   await service._checkpointRun(run.runId);
   const persisted=await service.getWritingProgress({novelId:novel.id,conversationId:run.conversationId});
   assert.equal(run.progress.target.minimum,200,'active progress must expose the declared minimum target');
   assert.equal(persisted.target.minimum,200,'persisted progress must expose the declared minimum target');
   assert.deepEqual(progressCounters(persisted),baseline,'checkpoint persistence must preserve the repeated declaration baseline');
   await assert.rejects(declare.handler({requirements:{...args.requirements,minBodyCjk:1}},ctx),e=>e.code==='task_scope_changed');
   assert.deepEqual(progressCounters(),baseline,'a rejected declaration must leave active progress unchanged');
   await service._checkpointRun(run.runId);
   assert.deepEqual(progressCounters(await service.getWritingProgress({novelId:novel.id,conversationId:run.conversationId})),baseline,'a rejected declaration must not alter persisted progress');
   await finish(run);assert.equal((await service.getRunState({runId:run.runId})).taskResult.goalStatus,'incomplete');
   await assert.rejects(declare.handler(args,ctx),e=>e.code==='preparation_task_inactive');
   const explicit=await start('declared-explicit','继续写作',{taskConstraints:{savePolicy:'project',operation:'edit'}});ctx.expectedRunId=explicit.runId;
   const explicitBaseline=await service.getWritingProgress({novelId:novel.id,conversationId:explicit.conversationId});assert.ok(explicitBaseline);
   await declare.handler({requirements:{...args.requirements,minBodyCjk:250}},ctx);await service._checkpointRun(explicit.runId);
   const explicitStored=await service.getWritingProgress({novelId:novel.id,conversationId:explicit.conversationId});
   assert.equal(explicitStored.initialTotalBodyCjk,explicitBaseline.initialTotalBodyCjk);
   assert.equal(explicitStored.startedAtMs,explicitBaseline.startedAtMs);
   assert.equal(explicit.progress.target.minimum,250,'active explicit progress must expose the updated minimum target');
   assert.equal(explicitStored.target.minimum,250,'persisted explicit progress must expose the updated minimum target');
   assert.equal(explicitStored.runNetBodyCjk,explicitBaseline.runNetBodyCjk);
   assert.equal(explicitStored.totalSavedBodyCjk,explicitBaseline.totalSavedBodyCjk);
   await finish(explicit);
  });
  await test('model declarations cannot override caller restrictions or target a foreign resource',async()=>{
   const run=await start('restricted-declaration','只读',{taskConstraints:{savePolicy:'read_only'}});ctx.expectedRunId=run.runId;
   await assert.rejects(declare.handler({requirements:{savePolicy:'project'}},ctx),e=>e.code==='task_scope_violation');
   await assert.rejects(declare.handler({requirements:{targetResourceRefs:['character:foreign']}},ctx),e=>e.code==='task_intent_invalid');
   assert.equal(run.progress,null,'rejected declarations under read-only constraints must not create progress');
   assert.equal(await service.getWritingProgress({novelId:novel.id,conversationId:run.conversationId}),null,'rejected declarations must not claim saved data');
   assert.equal((await runs.get(run.runId)).taskConstraints.savePolicy,'read_only');await finish(run);
   const read=await start('read-operation','只读',{taskConstraints:{operation:'read'}});ctx.expectedRunId=read.runId;
   await assert.rejects(declare.handler({requirements:{savePolicy:'project'}},ctx),e=>e.code==='task_scope_violation');
   assert.equal(read.progress,null);await finish(read);
  });
  await test('optional continuation reuses the same task identity, original requirements and persisted checkpoint',async()=>{
   const source=await runs.get('declared');
   await service.startTurn({runId:'declared-continue',conversationId:source.conversationId,novelId:novel.id,text:'接着处理刚才的目标。'});
   const run=service.activeRuns.get('declared-continue');ctx.expectedRunId=run.runId;
   await declare.handler({continueFromRunId:source.runId},ctx);
   await service._checkpointRun(run.runId);
   assert.equal(run.taskId,source.taskId);assert.equal(run.taskConstraints.minBodyCjk,200);
   assert.equal(run.continuedFromRunId,source.runId);
   assert.equal((await runs.get(run.runId)).taskId,source.taskId);
   await finish(run);assert.equal((await runs.get(run.runId)).continuedFromRunId,source.runId);
  });
  await test('highest supported effort is selected independent of metadata order and verification is specific to it',async()=>{
   const {highestReasoningEffort}=await import('../src/domain/modelReasoning.mjs');
   assert.equal(highestReasoningEffort({capabilities:{reasoningEfforts:['max','low','high']}}),'max');
   assert.equal(highestReasoningEffort({capabilities:{reasoningEfforts:['high','xhigh','medium']}}),'xhigh');
   assert.equal(highestReasoningEffort({capabilities:{reasoningEfforts:[]}}),null);
   const model={id:'fixture',capabilities:{reasoningEfforts:['max','low']},verification:{byEffort:{low:{responses:'ok',tools:'ok',credentialRevision:1}}}};
   const api={connection:{id:'fixture',kind:'api',templateId:'deepseek'},model,reasoningEffort:'low',credentialRevision:1,fingerprint:'low-route'};
   modelConfig.activeRoute=async()=>structuredClone(api);modelConfig.load=async()=>({connections:[{id:'fixture',models:[model]}]});
   const checked=[];service.verifyModel=async args=>{checked.push([args.mode,args.reasoningEffort]);model.verification.byEffort.max={...model.verification.byEffort.max,[args.mode]:'ok',credentialRevision:1};};
   const selected=await service._highestChatRoute();assert.equal(selected.reasoningEffort,'max');
   assert.deepEqual(checked,[['responses','max'],['tools','max']]);
   assert.notEqual(selected.fingerprint,'low-route');
   await service._highestChatRoute();assert.equal(checked.length,2,'verified highest effort is reused');
  });
  await test('an explicit subscription medium selection survives chat routing and task delegation',async()=>{
   const route={connection:{id:'codex-subscription',kind:'codexSubscription'},model:{id:'gpt-6.1-sol',capabilities:{reasoningEfforts:['medium','high','max']}},reasoningEffort:'medium',fingerprint:'selected-medium'};
   modelConfig.activeRoute=async()=>structuredClone(route);const selected=await service._highestChatRoute();assert.equal(selected.reasoningEffort,'medium');assert.equal(selected.fingerprint,'selected-medium');assert.equal((await service._defaultTaskRoute()).reasoningEffort,'medium');
   const implicit=await service._highestChatRoute({...route,reasoningEffort:null});assert.equal(implicit.reasoningEffort,'max');
  });
  console.log(`direct-dialogue-runtime: ok (${count} scenarios)`);
 }finally{await service.dispose();await fs.rm(temp,{recursive:true,force:true});}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
