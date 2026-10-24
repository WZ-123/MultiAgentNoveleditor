'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');

test('one-shot reports actual tool events, isolates observers, and removes listeners on completion',async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'mana-style-progress-'));
  process.env.MANA_USER_DATA_ROOT=root;
  const {CodexSessionService}=require('../src/main/codex-runtime/codexSessionService');
  const service=new CodexSessionService();let runId;const events=[];
  service._startThread=async(_route,payload)=>{runId=payload.runId;return 'style-progress-thread';};
  service.archiveThread=async()=>{};
  service._startNativeTurn=async()=>{
    service.activeRuns.get(runId).text='{}';
    queueMicrotask(()=>{
      service.emit('event',{runId:'another-run',type:'item_completed',item:{type:'commandExecution',id:'wrong'}});
      service.emit('event',{runId,type:'item_completed',item:{type:'reasoning',text:'private'}});
      for(const type of ['item_started','item_completed'])service.emit('event',{runId,type,item:{type:'commandExecution',id:'read-source',status:'completed',command:'private command',output:'private source'}});
      service.emit('event',{runId,type:'turn_completed'});
    });
    return {turn:{id:'style-progress-turn'}};
  };
  try{
    await service.runOneShot({readOnly:true,route:{connection:{kind:'api'},model:{id:'deepseek-flash',verification:{tools:'ok'}}},text:'Read style source.',onActivity:event=>{events.push(event);if(event.type==='tool_started')throw Error('observer only');}});
    assert.deepEqual(events.map(e=>e.type),['tool_started','tool_completed']);
    assert.ok(events.every(e=>e.itemId==='read-source'&&typeof e.at==='number'));
    assert.ok(events.every(e=>!('command' in e)&&!('output' in e)&&!('text' in e)));
    assert.equal(service.listenerCount('event'),0);
    assert.equal(service.activeRuns.size,0);
  }finally{await service.dispose();await fs.rm(root,{recursive:true,force:true});}
});

test('native provider transports activity without changing read-only task authority',async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'mana-style-adapter-'));
  process.env.MANA_USER_DATA_ROOT=root;
  const runtime=require('../src/main/codex-runtime');
  const service=runtime.getCodexSessionService(),original=service.runOneShot;const events=[];
  service.runOneShot=async request=>{
    assert.equal(request.readOnly,true);assert.equal(request.novelId,undefined);
    request.onActivity({type:'tool_completed',itemId:'read'});return {text:'{}'};
  };
  try{const {provider}=await require('../src/main/codex-runtime/nativeProvider').createNativeCodexProvider();await provider.sendMessage({messages:[],onActivity:event=>events.push(event)});assert.equal(events.length,1);}
  finally{service.runOneShot=original;await runtime.disposeCodexSessionService();await fs.rm(root,{recursive:true,force:true});}
});
