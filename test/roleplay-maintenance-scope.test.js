'use strict';
const { requiresRoleplayCandidate } = require('../src/main/codex-runtime/writingScope');
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
async function main(){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'mana-roleplay-maintenance-'));process.env.MANA_USER_DATA_ROOT=path.join(root,'data');
 const data=require('../src/main/store/novelData'),runs=require('../src/main/store/chatRuns'),rp=require('../src/main/codex-runtime/roleplaySession');
 const {prepareNovelPatch}=require('../src/main/mcp/writingTools'),{getToolByName}=require('../src/main/mcp/tools');
 try{
  const novel=await require('../src/main/store/novels').createNovel({title:'章节维护范围',dir:path.join(root,'novel')});
  await data.writeChapterWithMeta(novel.dir,'chapter-001.md','原正文。\n',{}, {baseContent:''});const ref='chapter:chapter-001.md';
  const workspace=await require('../src/main/codex-runtime/nativeNovelWorkspace').syncNativeNovelWorkspace(novel,path.join(root,'workspace'));
  const run={runId:'maintenance',novelId:novel.id,status:'running',version:1,workspaceRoot:workspace.root,executionMode:'roleplay',taskConstraints:{operation:'edit',targetResourceRefs:[ref]},items:[],savedResources:[]};
  const save=async()=>runs.save({...run,version:++run.version});await save();const ctx={novel,novelDir:novel.dir,runId:run.runId,expectedRunId:run.runId};
  await getToolByName('read_novel_resource').handler({resourceRef:ref},ctx);const changes=[{resourceRef:ref,content:'用户指定的新正文。\n'}];
  const prepared=await prepareNovelPatch({changes},ctx);assert.ok(prepared.patch.includes('用户指定的新正文。'));assert.match(prepared.instruction,/原生 apply_patch/);assert.ok(!prepared.instruction.includes('functions.exec'));assert.match(prepared.instruction,/聊天代码块/);assert.equal(await data.readChapter(novel.dir,'chapter-001.md'),'原正文。\n');
  assert.equal(requiresRoleplayCandidate(run,[ref]),false);assert.deepEqual(await rp.completeCandidateEvidence(run,[{resourceRef:ref,afterContent:'用户指定的新正文。\n'}]),[{resourceRef:ref,afterContent:'用户指定的新正文。\n'}]);
  console.log('PASS roleplay-maintenance selected mode permits staging exact chapter edits, without formal save');
  run.taskConstraints.operation='roleplay';await save();await assert.rejects(prepareNovelPatch({changes},ctx),{code:'roleplay_authorship_required'});assert.equal(requiresRoleplayCandidate(run,[ref]),true);
  console.log('PASS roleplay-maintenance explicitly declared enactment still requires independent author');
  run.taskConstraints.operation='edit';run.roleplay={id:'actual-session'};await save();await assert.rejects(prepareNovelPatch({changes},ctx),{code:'roleplay_authorship_required'});await assert.rejects(prepareNovelPatch({preparationId:prepared.preparationId,changes},ctx),{code:'roleplay_authorship_required'});
  assert.equal(requiresRoleplayCandidate(run,[ref,'character-memory:a']),true);assert.equal(await data.readChapter(novel.dir,'chapter-001.md'),'原正文。\n');
  console.log('PASS roleplay-maintenance active enactment and cached maintenance candidate cannot bypass authorship');
  const mutation=require('../src/main/mcp/mutationService'),resource=await require('../src/main/mcp/novelResources').readResource(novel,ref);
  const transaction=await mutation.prepareChanges(novel,{reason:'approved isolated candidate',changes:[{resourceRef:ref,mode:'replace',baseHash:resource.sourceHash,content:'不得迟到保存。\n'}]});
  let entered,release;const lockEntered=new Promise(r=>entered=r),lockGate=new Promise(r=>release=r);
  const held=require('../src/main/store/projectTransactions').transaction(novel.dir,async()=>{entered();await lockGate;});await lockEntered;
  let cancelled=false;const pending=mutation.applyPrepared(novel,transaction,{assertCurrent(){if(cancelled)throw Object.assign(new Error('stopped while queued'),{code:'turn_interrupted'});}});
  const rejected=assert.rejects(pending,{code:'turn_interrupted'});cancelled=true;release();await held;await rejected;
  assert.equal(await data.readChapter(novel.dir,'chapter-001.md'),'原正文。\n');
  console.log('PASS roleplay-maintenance cancellation while waiting for the project transaction prevents formal write');

 }finally{await fs.rm(root,{recursive:true,force:true});}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
