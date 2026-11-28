'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
const crypto = require('node:crypto');
const {waitForSceneProgress} = require('../src/main/mcp/roleplayTools');
const store = require('../src/main/store/roleplaySessions');
const run = {roleplay: {id: 's', status: 'running'}};

test('meaningful phase, round, child or terminal changes wake the waiting parent', async () => {
  const start = {status:'running', phase:'setup', round:0, children:[]};
  for (const change of [{phase:'acting'}, {round:1}, {children:[{id:'scene',phase:'author',round:1}]}, {status:'paused'}]) {
    let time = 0, reads = 0;
    await waitForSceneProgress(run, null, {
      now: () => time, sleep: async ms => { time += ms; },
      read: async () => ++reads === 1 ? start : {...start, ...change}
    });
    assert.equal(time, 500);
    assert.equal(reads, 2);
  }
});

test('a silent scene returns bounded progress without reading hundreds of times', async () => {
  let time = 0, reads = 0;
  await waitForSceneProgress(run, null, {
    now: () => time, sleep: async ms => { time += ms; },
    read: async () => { reads++; return {status:'running',phase:'setup',round:0}; }
  });
  assert.equal(time, 60000);
  assert.ok(reads < 22);
  assert.ok(time + 25000 < require('../src/main/codex-runtime/limits').MCP_TOOL_TIMEOUT_SEC * 1000);
  const controller = new AbortController();
  const waiting = waitForSceneProgress(run, controller.signal, {read:async () => ({status:'running'})});
  controller.abort();
  await assert.rejects(waiting, {code:'turn_interrupted'});
});

test('checkpoints migrate old saves and reuse large unchanged history while polling only the head', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),'mana-roleplay-storage-'));
  const old = process.env.MANA_USER_DATA_ROOT;
  process.env.MANA_USER_DATA_ROOT = tmp;
  try {
    const session = {id:'old',generation:1,revision:2,status:'running',phase:'setup',round:0,
      context:{text:'旧资料'.repeat(10000)},rounds:Array.from({length:96},(_,i)=>({number:i,text:'旧'.repeat(260)}))};
    const file = path.join(store.directory(), crypto.createHash('sha256').update(session.id).digest('hex')+'.json');
    await fs.mkdir(store.directory());
    await fs.writeFile(file, JSON.stringify(session));
    assert.deepEqual(await store.get(session.id),session);
    assert.equal((await store.getProgress(session.id)).phase,'setup');
    await store.save(session, {expectedRevision:2,expectedGeneration:1});
    const first = JSON.parse(await fs.readFile(file,'utf8'));
    const firstChunk = path.join(file+'.parts', first.fields.rounds[0]);
    const oldInode = (await fs.stat(firstChunk)).ino;
    session.revision++;
    session.phase = 'acting';
    session.rounds.push({number:96,text:'新行动'});
    await store.save(session,{expectedRevision:2,expectedGeneration:1});
    const next = JSON.parse(await fs.readFile(file,'utf8'));
    assert.equal(next.fields.context,first.fields.context);
    assert.deepEqual(next.fields.rounds.slice(0,3),first.fields.rounds);
    assert.equal((await fs.stat(firstChunk)).ino,oldInode);
    assert.deepEqual(await store.get(session.id),session);
    assert.ok((await fs.stat(file)).size < 2048);
    await assert.rejects(store.save(session,{expectedRevision:2,expectedGeneration:1}),/stale_generation/);
    // Reading progress must never open any private content or historical page.
    await fs.unlink(firstChunk);
    assert.equal((await store.getProgress(session.id)).phase,'acting');
    await assert.rejects(store.get(session.id),{code:'ENOENT'});
  } finally {
    if (old === undefined) delete process.env.MANA_USER_DATA_ROOT; else process.env.MANA_USER_DATA_ROOT = old;
    await fs.rm(tmp,{recursive:true,force:true});
  }
});

test('host revise only rewinds accepted events for the authorized replay route', async () => {
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'mana-roleplay-revision-route-'));
  const priorRoot=process.env.MANA_USER_DATA_ROOT;
  process.env.MANA_USER_DATA_ROOT=tmp;
  const roleplay=require('../src/main/codex-runtime/roleplaySession');
  const runs=require('../src/main/store/chatRuns');
  const entry={id:'novel',dir:tmp};
  try {
    for(const route of ['writer','composition','replay','default-writer']){
      const run={runId:'route-'+route,entry,novelId:entry.id,conversationId:'thread',status:'running',executionMode:'roleplay',items:[],taskConstraints:{}};
      const session={id:crypto.randomUUID(),ownerRunId:run.runId,novelId:entry.id,conversationId:run.conversationId,status:'ready',phase:'ready',generation:1,revision:1,round:1,protocolVersion:6,creationProtocolVersion:1,
        sources:[],feedback:[],participants:[],events:[{id:'accepted',round:1}],rounds:[{number:1,resolved:true}],plotPlan:[],initialScene:'已经开场',
        outputs:{'actor:1:character:a':{id:'actor-output'}},calls:[{key:'actor:1:character:a',runId:'actor-execution'}],composition:{intent:'旧构思'},candidateRevision:1,candidate:{revision:1,contents:{}}};
      run.roleplay={id:session.id};
      run.candidateReview={decision:'revise',candidateRevision:1,revisionRoute:{target:route==='default-writer'?'writer':route,fromRound:route==='replay'?1:0}};
      await store.save(session);
      await runs.save({...run,entry:undefined});
      let checkpoint;
      const host=roleplay.attachHost({activeRuns:new Map([[run.runId,run]]),_emitEvent(){},async _checkpointRun(){
        checkpoint??=await store.get(session.id);
        run.interruptionRequested=true;
      }});
      try{
        const args={...(route==='default-writer'?{}:{target:route}),reviewRevision:1,feedback:'按审查路由修订',fromRound:1,...(route==='composition'?{replay:true}:{})};
        if(route==='replay'){
          await assert.rejects(roleplay.request(run,'revise',{...args,fromRound:2}),{code:'roleplay_review_stale'});
          assert.equal(checkpoint,undefined);
        }
        // The fixture stops the parent immediately after the first durable checkpoint.
        await assert.rejects(roleplay.request(run,'revise',args),{code:'turn_interrupted'});
        assert(checkpoint);
        assert.deepEqual(checkpoint.events,route==='replay'?[]:session.events);
        assert.equal(checkpoint.round,route==='replay'?0:1);
        assert.equal(checkpoint.calls[0].invalidated,route==='replay'?true:undefined);
        if(route==='composition')assert.equal(checkpoint.composition,null);
      }finally{host.stop();await host.settled();}
    }
  }finally{
    if(priorRoot===undefined)delete process.env.MANA_USER_DATA_ROOT;else process.env.MANA_USER_DATA_ROOT=priorRoot;
    await fs.rm(tmp,{recursive:true,force:true});
  }
});

test('one returned actor wakes the wait before the rest of the same round finishes',async()=>{
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'mana-returned-actor-'));
  const prior=process.env.MANA_USER_DATA_ROOT;
  process.env.MANA_USER_DATA_ROOT=tmp;
  try{
    for(const child of [false,true]){
      const active={id:'scene',phase:'acting',status:'running',round:2,rounds:[{number:3,proposals:{}}]};
      const session=child?{id:'chapter',status:'running',phase:'theatre',round:0,theatres:[{id:'scene',session:active}]}:active;
      session.revision=1;session.generation=1;
      await store.save(session);
      let elapsed=0;
      await waitForSceneProgress({roleplay:{id:session.id,status:'running'}},null,{
        now:()=>elapsed,sleep:async ms=>{
          if(!elapsed){active.rounds[0].proposals.a={privateIntent:'私有答复'};session.revision++;await store.save(session);}
          elapsed+=ms;
        }
      });
      assert.equal(elapsed,500,'the new response was already published at the first poll');
      assert.doesNotMatch(JSON.stringify(await store.getProgress(session.id)),/私有答复/u);
    }
  }finally{
    if(prior===undefined)delete process.env.MANA_USER_DATA_ROOT;else process.env.MANA_USER_DATA_ROOT=prior;
    await fs.rm(tmp,{recursive:true,force:true});
  }
});
