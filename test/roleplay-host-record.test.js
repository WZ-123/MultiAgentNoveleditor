'use strict';
const { summary, recordPage } = require('../src/main/codex-runtime/roleplayProgress');

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {setTimeout: delay} = require('node:timers/promises');
const rp = require('../src/main/codex-runtime/roleplaySession');
const {ROLEPLAY_TOOLS} = require('../src/main/mcp/roleplayTools');
const sessions = require('../src/main/store/roleplaySessions');
const runs = require('../src/main/store/chatRuns');
const {CodexSessionService} = require('../src/main/codex-runtime/codexSessionService');

async function probe() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-theatre-host-'));
  const previousRoot=process.env.MANA_USER_DATA_ROOT;
  process.env.MANA_USER_DATA_ROOT = root;
  let host;
  try {
    const run = {runId:'qa-run', novelId:'novel', entry:{id:'novel'}, conversationId:'thread',
      status:'running', workspaceRoot:root, executionMode:'roleplay', roleplay:{id:'parent'}, taskConstraints:{}};
    const session = {id:'parent', ownerRunId:run.runId, novelId:run.novelId, conversationId:run.conversationId,
      status:'ready', phase:'ready', generation:1, revision:1, round:1, events:[], rounds:[],
      candidate:{revision:7, contents:{'chapter:test':'正文'}}};
    await runs.save(run);
    await sessions.save(session);
    const service = {activeRuns:new Map([[run.runId,run]]), _emitEvent(){}, async _checkpointRun(){}};
    const controller = new AbortController();
    const start = ROLEPLAY_TOOLS.find(tool => tool.name === 'start_roleplay');
    const call = start.handler({}, {novel:run.entry, novelDir:root, expectedRunId:run.runId, abortSignal:controller.signal});
    const dir = path.join(root, 'roleplay-requests');
    async function waitForFile(suffix) {
      for (let i=0; i<200; i++) {
        const files = await fs.readdir(dir).catch(() => []);
        const name = files.find(filename => filename.endsWith(suffix));
        if (name) return path.join(dir,name);
        await delay(10);
      }
      throw Error('Timed out waiting for '+suffix);
    }
    await waitForFile('.json');
    controller.abort();
    await assert.rejects(call, error => error.code === 'turn_interrupted');
    host = rp.attachHost(service);
    // A second request completes a real scan cycle. The withdrawn start never runs.
    const ctx = {novel:run.entry, novelDir:root, expectedRunId:run.runId};
    const state = ROLEPLAY_TOOLS.find(tool => tool.name === 'get_roleplay_state');
    const afterCancel = await state.handler({},ctx);
    assert.equal(afterCancel.structuredContent.revision,1);
    assert.equal(run.roleplayCandidateRevision,undefined);
    assert.deepEqual(await fs.readdir(dir),[]);
    const expired = path.join(dir,require('node:crypto').randomUUID()+'.json');
    await fs.writeFile(expired,JSON.stringify({runId:run.runId,action:'start',args:{},deadline:Date.now()-1}));
    const afterExpiry = await state.handler({},ctx);
    assert.equal(afterExpiry.structuredContent.revision,1);
    assert.deepEqual(await fs.readdir(dir),[]);
    const accepted = await start.handler({},ctx);
    assert.equal(accepted.structuredContent.candidate.revision,7);
    assert.equal(run.roleplayCandidateRevision,7);
    assert.deepEqual(await fs.readdir(dir),[]);
    console.log('入队取消及过期后检查点仍为 1，候选未绑定；正常启动可绑定版本 7，队列已清空');

    const child = {...session,id:'child',phase:'acting',status:'running',round:2,
      events:Array.from({length:21},(_,i)=>({id:'e'+i,round:2})),
      rounds:[{number:2}], perceptions:[{eventId:'e20'}]};
    await sessions.save({...session,revision:3,phase:'theatre',status:'running',chapterMode:'auto_roleplay',
      theatres:[{id:'scene-1',status:'running',session:child}]});
    const serviceState = {runRecords:new Map([[run.runId,run]]), threadRuns:new Map([[run.conversationId,run.runId]])};
    const getPage = offset=>CodexSessionService.prototype.getRoleplayRecord.call(serviceState,
      {novelId:run.novelId, conversationId:run.conversationId, runId:run.runId,offset});
    const first = await getPage(0), last = await getPage(first.nextOffset);
    assert.equal(first.activeTheatre.eventCount,21);
    assert.equal(first.recordSessionId,'child');
    assert.equal(first.events.length,20);
    assert.deepEqual(first.perceptions,[]);
    assert.deepEqual(last.events,[child.events[20]]);
    assert.deepEqual(last.perceptions,child.perceptions);
    assert.deepEqual(last.rounds,child.rounds);
    assert.equal(last.nextOffset,null);
    // Pagination reads already published records even if the worker is still on the same beat.
    await runs.save({...run,roleplay:{id:session.id,status:'running'}});
    const readProgress=sessions.getProgress;
    let waited=false,statePage;
    try{
      sessions.getProgress=async()=>{waited=true;return null;};
      statePage=await state.handler({offset:20},ctx);
    }finally{sessions.getProgress=readProgress;}
    assert.equal(waited,false,'reading a known next page entered the long poll');
    await runs.save({...run,roleplay:{id:session.id,status:'ready'}});
    assert.deepEqual(statePage.structuredContent.events,last.events);
    const acting={...child,phase:'acting',rounds:[...child.rounds,{number:3,resolved:false,proposals:{'character:a':{steps:[]}}}]};
    const current=summary(acting);
    assert.equal(current.round,2);
    assert.equal(current.currentRound,3);
    assert.equal(current.pendingResponses,1);
    assert.deepEqual(recordPage(acting,0).rounds,[child.rounds[0]]);
    assert.deepEqual(recordPage(acting,20).rounds,acting.rounds);
    const waiting={...acting,events:[],perceptions:[]};
    assert.deepEqual(recordPage(waiting).rounds,acting.rounds);
    await sessions.save({...session,revision:4});
    assert.equal((await getPage(0)).recordSessionId,'parent');
    const narrative=require('../src/main/codex-runtime/narrativeState');
    const old={...session,revision:5,chapterMode:'auto_roleplay',automaticPrepared:true,
      protocolVersion:7,perceptions:[],narrativeState:narrative.create(session),
      theatres:[{session:{status:'fragment_ready',narrativeState:{journal:[
        {hash:'old-child',batch:{events:[{id:'missing'}],perceptions:[]}}
      ]}}}]};
    await sessions.save(old);
    run.taskConstraints.savePolicy='chat_only';
    await assert.rejects(state.handler({},ctx),{code:'roleplay_automatic_recovery_required'});
    console.log('子场 21 条事件按 20+1 分页，两入口读到同一事件和见闻；结束后回到父章');
  } finally {
    host?.stop();
    await host?.settled();
    if(previousRoot===undefined)delete process.env.MANA_USER_DATA_ROOT;
    else process.env.MANA_USER_DATA_ROOT=previousRoot;
    await fs.rm(root,{recursive:true,force:true});
  }
}
test('queued cancellation, expiry and visible child record agree across the host and renderer API',probe);

test('a completed start is idempotent and inline delivery checks the current chapter',async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'mana-ready-candidate-'));
  const previous=process.env.MANA_USER_DATA_ROOT;
  process.env.MANA_USER_DATA_ROOT=root;
  let host;
  try{
    const novels=require('../src/main/store/novels'),data=require('../src/main/store/novelData');
    const {readResource}=require('../src/main/mcp/novelResources');
    const entry=await novels.createNovel({title:'候选生命周期',dir:path.join(root,'novel')});
    const ref='chapter:chapter-001.md', name='chapter-001.md';
    await data.writeChapterWithMeta(entry.dir,name,'原正文',{}, {baseContent:''});
    const source=await readResource(entry,ref);
    const run={runId:'owner',novelId:entry.id,entry,conversationId:'thread',status:'running',workspaceRoot:root,
      executionMode:'roleplay',roleplay:{id:'session'},taskConstraints:{savePolicy:'chat_only'}};
    const session={id:'session',ownerRunId:run.runId,novelId:entry.id,conversationId:'thread',status:'ready',
      phase:'ready',revision:4,generation:1,round:1,events:[],rounds:[],context:{},sources:[{resourceRef:ref,hash:source.sourceHash}],
      candidate:{revision:2,contents:{[ref]:'待交付正文'}}};
    await runs.save(run);await sessions.save(session);
    const service={activeRuns:new Map([[run.runId,run]]),_emitEvent(){},async _checkpointRun(){}};
    host=rp.attachHost(service);
    const ctx={novel:entry,novelDir:entry.dir,expectedRunId:run.runId};
    const start=ROLEPLAY_TOOLS.find(tool=>tool.name==='start_roleplay');
    const state=ROLEPLAY_TOOLS.find(tool=>tool.name==='get_roleplay_state');
    const a=await start.handler({},ctx),b=await start.handler({},ctx);
    assert.match(b.structuredContent.instruction,/在聊天中交付/u);
    assert.doesNotMatch(b.structuredContent.instruction,/prepare_novel_patch/u);
    const sameRevision=a.structuredContent.revision===b.structuredContent.revision;
    assert.equal(b.structuredContent.candidate.contents[ref],'待交付正文');
    await data.writeChapterWithMeta(entry.dir,name,'用户刚修改的正文',{}, {baseContent:source.content});
    let previewError=null;
    try{await state.handler({},ctx);}catch(error){previewError=error.code;}
    await assert.rejects(rp.candidateFor(run,session.id,2),{code:'roleplay_sources_changed'});
    assert.deepEqual({sameRevision,previewError},{sameRevision:true,previewError:'roleplay_sources_changed'});
    await sessions.save({...session,revision:5,chapterResourceRef:ref,craftContract:{postwriteProtocol:1},postwrite:{phase:'completed'}});
    await assert.rejects(state.handler({},ctx),{code:'roleplay_postwrite_incomplete'});
  }finally{
    host?.stop();await host?.settled();
    if(previous===undefined)delete process.env.MANA_USER_DATA_ROOT;else process.env.MANA_USER_DATA_ROOT=previous;
    await fs.rm(root,{recursive:true,force:true});
  }
});

test('a parent stopped after the host claimed start cannot bind the candidate',async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'mana-stop-claimed-'));
  const previous=process.env.MANA_USER_DATA_ROOT,read=sessions.get;
  process.env.MANA_USER_DATA_ROOT=root;
  let host;
  try{
    const run={runId:'r',entry:{id:'n'},novelId:'n',workspaceRoot:root,conversationId:'c',status:'running',executionMode:'roleplay',roleplay:{id:'s'},taskConstraints:{}};
    await runs.save(run);
    await sessions.save({id:'s',ownerRunId:'r',novelId:'n',conversationId:'c',phase:'ready',status:'ready',events:[],revision:1,round:0,generation:1,candidate:{revision:3,contents:{}}});
    const service={activeRuns:new Map([['r',run]]),_emitEvent(){},async _checkpointRun(){}};
    sessions.get=async id=>{const result=await read(id);run.interruptionRequested=true;return result;};
    host=rp.attachHost(service);
    let errorCode=null;
    try{await rp.request(run,'start');}catch(error){errorCode=error.code;}
    assert.deepEqual([errorCode,run.roleplayCandidateRevision,(await read('s')).revision],['turn_interrupted',undefined,1]);
  }finally{
    sessions.get=read;host?.stop();await host?.settled();
    if(previous===undefined)delete process.env.MANA_USER_DATA_ROOT;else process.env.MANA_USER_DATA_ROOT=previous;
    await fs.rm(root,{recursive:true,force:true});
  }
});

test('another conversation can read its scene while one host request is waiting',{timeout:15000},async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'mana-host-independent-'));
  const previous=process.env.MANA_USER_DATA_ROOT,readSession=sessions.get;
  process.env.MANA_USER_DATA_ROOT=root;
  const entered=Promise.withResolvers(),release=Promise.withResolvers();
  let host,first,second,sameConversation;
  try{
    const parents=['a','b'].map(id=>({runId:id,entry:{id},novelId:id,conversationId:id,workspaceRoot:root,status:'running',
      executionMode:'roleplay',roleplay:{id},taskConstraints:{}}));
    for(const run of parents){
      await runs.save(run);
      await sessions.save({id:run.runId,ownerRunId:run.runId,novelId:run.novelId,conversationId:run.conversationId,status:'paused',
        phase:'acting',events:[],round:1,revision:1,generation:1});
    }
    let aReads=0;
    sessions.get=async id=>{
      if(id==='a'&&++aReads===1){entered.resolve();await release.promise;}
      return readSession(id);
    };
    host=rp.attachHost({activeRuns:new Map(parents.map(run=>[run.runId,run])),_emitEvent(){},async _checkpointRun(){}});
    first=rp.request(parents[0],'state');
    await entered.promise;
    sameConversation=rp.request(parents[0],'state');
    second=rp.request(parents[1],'state');
    const result=await Promise.race([second,delay(5000,null,{ref:false})]);
    assert.equal(result?.id,'b','independent conversation waited behind the blocked scene');
    assert.equal(aReads,1,'a second request in the same parent overtook the first');
    release.resolve();
    assert.equal((await first).id,'a');
    assert.equal((await sameConversation).id,'a');
  }finally{
    release.resolve();await Promise.allSettled([first,second,sameConversation]);host?.stop();await host?.settled();
    sessions.get=readSession;
    if(previous===undefined)delete process.env.MANA_USER_DATA_ROOT;else process.env.MANA_USER_DATA_ROOT=previous;
    await fs.rm(root,{recursive:true,force:true});
  }
});
