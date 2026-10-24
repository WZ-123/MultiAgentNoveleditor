'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
async function main(){
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),'mana-tool-turn-binding-'));process.env.MANA_USER_DATA_ROOT=path.join(temp,'data');
 const model=require('../src/main/modelConfig'),data=require('../src/main/store/novelData'),history=require('../src/main/store/chatHistory');
 let {CodexSessionService}=require('../src/main/codex-runtime/codexSessionService');
 if(process.env.MANA_BINDING_BASELINE){const Module=require('node:module'),file=path.resolve(__dirname,'../src/main/codex-runtime/codexSessionService.js'),baseline=new Module(file,module);baseline.filename=file;baseline.paths=module.paths;baseline._compile(await fs.readFile(process.env.MANA_BINDING_BASELINE,'utf8'),file);CodexSessionService=baseline.exports.CodexSessionService;}
 const service=new CodexSessionService(),novel=await require('../src/main/store/novels').createNovel({title:'Turn ownership',dir:path.join(temp,'novel')});
 await data.writeChapterWithMeta(novel.dir,'chapter-001.md','Original.',{}, {baseContent:''});const thread=await history.createThread({novelId:novel.id,title:'same native thread'});
 model.activeRoute=async()=>({connection:{id:'fixture',kind:'api',templateId:'deepseek'},model:{id:'fixture',capabilities:{reasoningEfforts:[]},verification:{responses:'ok',tools:'ok'}},reasoningEffort:null});
 service.processManager={workspacesDirectory:path.join(temp,'workspaces'),request:async()=>({}),stop:async()=>{}};service._ensureProcess=async()=>service.processManager;service._bindConversation=async()=>'same-native-thread';service.runOneShot=async()=>{throw new Error('unexpected hidden model call');};
 let release,pendingStart,calls=0;service._startNativeTurn=async()=>++calls===1?{turn:{id:'old-turn'}}:new Promise(resolve=>{release=()=>resolve({turn:{id:'new-turn'}});});
 const notify=(id,item)=>service._onNotification({method:'item/completed',params:{threadId:'same-native-thread',turnId:id,item}});
 const finish=id=>service._onNotification({method:'turn/completed',params:{threadId:'same-native-thread',turn:{id,status:'completed'}}});
 try{
  await service.startTurn({runId:'old-run',novelId:novel.id,conversationId:thread.id,text:'First request'});await finish('old-turn');
  const starting=pendingStart=service.startTurn({runId:'new-run',novelId:novel.id,conversationId:thread.id,text:'Read project resource'}),deadline=Date.now()+10000;
  while(!release){if(Date.now()>deadline)throw new Error('native start not reached');await new Promise(r=>setTimeout(r,5));}
  const run=service.activeRuns.get('new-run');assert.equal(run.turnId,'');
  await notify('old-turn',{id:'stale-read',type:'mcpToolCall',server:'novel_tools',tool:'read_novel_resource',status:'completed',arguments:{resourceRef:'world:lore'},result:{structuredContent:{resourceRef:'world:lore',content:'stale result'}}});
  assert.equal(run.items.some(i=>i.id==='stale-read'),false,'old tool result must not enter a starting run');
  assert.equal(service._runForProtocolParams({threadId:'same-native-thread',turnId:'old-turn'}),undefined,'old tool approval cannot attach to a new starting run');
  await finish('old-turn');assert.equal(service.activeRuns.get('new-run'),run,'old terminal cannot release the new tool context');
  await notify('new-turn',{id:'early-current-read',type:'mcpToolCall',server:'novel_tools',tool:'read_novel_resource',status:'completed',arguments:{resourceRef:'chapter:chapter-001.md'},result:{structuredContent:{resourceRef:'chapter:chapter-001.md',content:'Original.'}}});
  assert.equal(run.items.some(i=>i.id==='early-current-read'),false,'early events await turn ownership');
  release();await starting;assert.equal(run.turnId,'new-turn');assert.equal(run.items.filter(i=>i.id==='early-current-read').length,1,'a legitimate early tool result must be replayed exactly once');
  assert.equal(service._runForProtocolParams({threadId:'other-thread',turnId:'new-turn'}),undefined,'turn ID does not override the thread binding');
  assert.equal(service._runForProtocolParams({threadId:'same-native-thread',turnId:'new-turn'}),run);await finish('new-turn');assert.equal(service.runRecords.get('new-run').status,'completed');
  console.log('tool-turn-binding: ok (stale results/terminal/approvals rejected, early current result replayed, exact thread/turn ownership)');
 }finally{release?.();await pendingStart?.catch(()=>{});await service.dispose();await fs.rm(temp,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
