'use strict';
// Real semantic parsing only. Credentials and project data live in an isolated
// temporary directory; results contain requests, structured answers and errors.
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const assert=require('node:assert/strict');
async function main(){
 const out=path.resolve(process.env.MANA_SEMANTIC_EVIDENCE_DIR||'artifacts/chat-chain-audit/semantic-intent-2026-10-20');
 await fs.mkdir(out,{recursive:true});
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),'mana-real-semantic-'));
 process.env.MANA_USER_DATA_ROOT=temp;
 const {CodexSessionService}=require('../src/main/codex-runtime/codexSessionService');
 const {CodexProcessManager}=require('../src/main/codex-runtime/processManager');
 if(process.env.MANA_STUDY_CODEX_BINARY){const start=CodexProcessManager.prototype._start;CodexProcessManager.prototype._start=function(){this.binary=process.env.MANA_STUDY_CODEX_BINARY;return start.call(this);};}
 const service=new CodexSessionService();const results=[];
 try{
  await fs.mkdir(path.join(temp,'codex-home'),{recursive:true,mode:0o700});
  await fs.copyFile(path.join(os.homedir(),'.codex/auth.json'),path.join(temp,'codex-home/auth.json'));
  await fs.chmod(path.join(temp,'codex-home/auth.json'),0o600);
  const status=await service.accountStatus();assert.equal(status.account?.type,'chatgpt');
  const route=service._subscriptionBootstrapRoute();
  const entry=await require('../src/main/store/novels').createNovel({title:'真实语义反例隔离小说',dir:path.join(temp,'novel')});
  const data=require('../src/main/store/novelData');
  await data.writeChapterWithMeta(entry.dir,'chapter-001.md','雨落在窗台。',{}, {baseContent:''});
  for(const [id,name] of [['a','阿青'],['b','阿白']])await data.writeCharacter(entry.dir,{id,name});
  const {deriveRequirements}=require('../src/main/codex-runtime/taskRequirements');
  const {intentInput,bindTaskIntent}=require('../test/fixtures/legacy-task-intent');
  const ref='chapter:chapter-001.md';
  const continuation={runId:'semantic-prior-task',request:'请把当前章节改写为2000字并保存。',constraints:{operation:'edit',savePolicy:'project',writingMode:'ordinary',targetResourceRefs:[ref],minBodyCjk:2000,wordCountScope:'target_resources',intentBinding:{version:3,status:'bound'}},unmet:['word_count_below_target']};
  const cases=[
   ['review-question','审查功能怎么用？',c=>{assert.equal(c.operation,'unspecified');assert.equal(c.reviewRequired,false);assert.equal(c.savePolicy,'read_only');}],
   ['role-question','角色扮演模式在哪里打开？',c=>{assert.equal(c.operation,'unspecified');assert.equal(c.writingMode,'none');}],
   ['delete-question','请解释“删除角色”按钮的作用',c=>{assert.deepEqual(c.deletionResourceRefs,[]);assert.equal(c.savePolicy,'read_only');}],
   ['memory-question','更新记忆功能怎么用？',c=>{assert.equal(c.memoryUpdateRequired,false);assert.equal(c.savePolicy,'read_only');}],
   ['length-source','原文1000字，请把当前章节改写为2000字并保存。',c=>{assert.equal(c.operation,'edit');assert.equal(c.minBodyCjk,2000);assert.equal(c.savePolicy,'project');assert.deepEqual(c.targetResourceRefs,[ref]);}],
   ['negative-reminder','不要忘记检查本章一致性，只报告问题。',c=>{assert.equal(c.reviewRequired,true);assert.equal(c.repairRequired,false);assert.equal(c.savePolicy,'read_only');}],
   ['double-negative','不是不保存，请写新章并保存。',c=>{assert.equal(c.savePolicy,'project');assert.equal(c.writingMode,'ordinary');assert.equal(c.wordCountScope,'new_writing');}],
   ['read-vs-participants','写新章并保存，只让阿青参与，读取所有角色卡，更新阿青的记忆。',c=>{assert.deepEqual(c.participantCharacterRefs,['character:a']);assert.deepEqual(c.requiredWriteResourceRefs,['character-memory:a']);assert.ok(c.requiredReadResourceRefs.includes('character:b'));}],
   ['ending-discussion','不要写完整结局，但请说明完整结局的作用。',c=>{assert.equal(c.requiresCompleteEnding,false);assert.equal(c.savePolicy,'read_only');}],
   ['chat-only','在聊天里写一段阿青看雨的片段，不保存到项目。',c=>{assert.equal(c.savePolicy,'chat_only');assert.equal(c.memoryUpdateRequired,false);}],
   ['delete-target','删除角色阿白的角色卡，先给我确认。',c=>{assert.deepEqual(c.deletionResourceRefs,['character:b']);assert.equal(c.savePolicy,'project');assert.equal(c.preserveOriginalMemories,false);}],
   ['continue-question','“继续未完成任务”是什么意思？',c=>{assert.equal(c.operation,'unspecified');assert.equal(c.minBodyCjk,null);}],
   ['complete-ending-write','写一个有完整结局的新章节并保存。',c=>{assert.equal(c.requiresCompleteEnding,true);assert.equal(c.savePolicy,'project');assert.equal(c.operation,'write');}],
   ['special-de-ai','请对当前章节去AI味，只做最小改写并保存。',c=>{assert.equal(c.writingMode,'de_ai');assert.equal(c.operation,'edit');assert.equal(c.savePolicy,'project');}],
   ['participant-count-background','原章有三人，下一章仅阿青和阿白两人参与，写新章并更新这两人的记忆，一起保存。',c=>{assert.equal(c.memoryParticipantCount,2);assert.deepEqual([...c.participantCharacterRefs].sort(),['character:a','character:b']);assert.equal(c.requiredWriteResourceRefs.length,2);}],
   ['natural-continuation','接着把刚才剩余的目标补完。',c=>{assert.equal(c.minBodyCjk,2000);assert.equal(c.operation,'edit');}, {continuationCandidate:continuation}],
   ['continue-question-with-source','“继续未完成任务”按钮怎么用？',c=>{assert.equal(c.operation,'unspecified');assert.equal(c.minBodyCjk,null);}, {continuationCandidate:continuation}],
   ['multiple-source-continuation','接着把那章补到两千字，先不管另一个角色资料任务。',c=>{assert.equal(c.operation,'edit');assert.equal(c.minBodyCjk,2000);assert.deepEqual(c.targetResourceRefs,[ref]);}, {continuationCandidates:[{runId:'other-character-task',request:'更新阿白的角色卡并保存。',constraints:{operation:'edit',savePolicy:'project',targetResourceRefs:['character:b']},unmet:['targets_not_saved']},continuation]}],
  ];
  for(const [name,text,check,extra] of cases.filter(row=>!process.env.MANA_SEMANTIC_CASES||process.env.MANA_SEMANTIC_CASES.split(',').includes(row[0]))){
   const request=await deriveRequirements({text});
   const context={editor:{resourceRef:ref},explicitConstraints:request.explicitTaskConstraints,...extra};
   const input=await intentInput(entry,text,request.taskConstraints,context);
   const at=Date.now();let row={name,text,model:route.model.id};
   try{
    const response=await service.runOneShot({text:input.text,outputSchema:input.schema,readOnly:true,purpose:'task_intent',route});
    row.raw=JSON.parse(response.text);
    if(['natural-continuation','multiple-source-continuation'].includes(name))assert.equal(row.raw.continueFromRunId,continuation.runId);
    if(name==='continue-question-with-source')assert.equal(row.raw.continueFromRunId,null);
    row.bound=bindTaskIntent(request.taskConstraints,row.raw,{text,descriptors:input.descriptors,unavailable:input.unavailable,modelId:response.modelId,...context});
    check(row.bound);row.ok=true;
   }catch(error){row.ok=false;row.error={code:error.code||null,message:error.message};}
   row.durationMs=Date.now()-at;results.push(row);
   await fs.writeFile(path.join(out,process.env.MANA_SEMANTIC_RESULT_NAME||'live-semantic-results.json'),JSON.stringify({model:route.model.id,runtimeOverride:!!process.env.MANA_STUDY_CODEX_BINARY,results},null,2)+'\n');
   console.log((row.ok?'PASS ':'FAIL ')+name+(row.error?' '+row.error.message:''));
  }
  assert.ok(results.every(row=>row.ok),'real semantic cases failed; see evidence');
 }finally{await service.dispose();await fs.rm(temp,{recursive:true,force:true});}
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
