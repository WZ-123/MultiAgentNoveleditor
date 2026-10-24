'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {createFakeResponsesServer}=require('./fixtures/fake-responses-server');
async function main(){
 const modelId=process.argv.includes('--unlisted-model')?'kimi-discovered-fixture':'kimi-for-coding',templateId=process.argv.includes('--international')?'kimi-coding-international':'kimi-coding';
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'mana-kimi-native-patch-'));process.env.MANA_USER_DATA_ROOT=path.join(root,'data');
 const data=require('../src/main/store/novelData'),model=require('../src/main/modelConfig');
 const {CodexSessionService}=require('../src/main/codex-runtime/codexSessionService');
 let phase=0;const items=[],nativeFailures=[];
 const fake=await createFakeResponsesServer({respond(body){
  const text=JSON.stringify(body.input);
  if(!text.includes('Call the connection_probe tool exactly once')&&!text.includes('Reply with exactly: MANA_RESPONSES_OK')){assert.ok((body.tools||[]).some(tool=>tool.name==='apply_patch'),'Kimi request must actually declare native apply_patch');assert.ok(JSON.stringify(body).includes('current_turn_start'),'turn-start host receipt must reach the actual provider payload');assert.ok(JSON.stringify(body).includes('historyExecutionReceipts'));assert.ok((body.input||[]).filter(item=>item.role==='assistant').every(item=>!JSON.stringify(item).includes('historyExecutionReceipts')),'host facts must not be injected as assistant prose');}
  for(const item of body.input||[])if(item.type==='custom_tool_call_output'&&/verification failed|Failed to find expected lines|Invalid patch/iu.test(JSON.stringify(item.output)))nativeFailures.push(item.output);
  if(text.includes('Call the connection_probe tool exactly once'))return (body.input||[]).some(i=>i.type==='function_call_output')?{text:'true'}:{namespace:'mcp__novel_tools',toolName:'connection_probe',arguments:{}};
  if(text.includes('Reply with exactly: MANA_RESPONSES_OK'))return {text:'MANA_RESPONSES_OK'};
  const step=phase++;
  if(step===0)return {namespace:'mcp__novel_tools',toolName:'read_novel_resource',arguments:{resourceRef:'character:a'}};
  if(step===1)return {customToolName:'apply_patch',input:'*** Begin Patch\n*** Update File: characters/a.json\n@@\n-  "personality": "missing text",\n+  "personality": "果断",\n*** End Patch'};
  if(step===2)return {customToolName:'apply_patch',input:'*** Begin Patch\n*** Update File: characters/a.json\n@@\n-  "personality": "谨慎",\n+  "personality": "果断",\n*** End Patch'};
  if(step===3)return {namespace:'mcp__novel_tools',toolName:'read_novel_resource',arguments:{resourceRef:'character:a'}};
  return {text:'已修正补丁上下文，角色卡批准保存并读回。'};
 }});
 const service=new CodexSessionService();let timer;
 try{
  const novel=await require('../src/main/store/novels').createNovel({title:'工具修正回归',dir:path.join(root,'novel')});await data.writeCharacter(novel.dir,{id:'a',name:'甲',personality:'谨慎'});
  const thread=await require('../src/main/store/chatHistory').createThread({title:'补丁错误后修正',novelId:novel.id});
  await model.saveCredential({id:'retry',apiKey:'test-secret'});await model.saveConnection({id:'retry',name:'Tool Retry Fixture',credentialId:'retry',templateId,baseUrl:fake.origin,auth:{mode:'bearer'},discovery:{status:'manual'},models:[{id:modelId,name:'Fixture',capabilities:{maxOutputTokens:16}}]});
  for(const mode of ['responses','tools'])await service.verifyModel({connectionId:'retry',modelId,mode});await model.setActive({connectionId:'retry',modelId,reasoningEffort:null});assert.equal(service.processManager.modelCatalog.models[0].truncation_policy.limit,10000,'tool context budget is independent of model output capacity');
  const terminal=new Promise((resolve,reject)=>{timer=setTimeout(()=>reject(new Error('tool retry timed out')),60000);service.on('event',event=>{if(event.runId!=='retry-tool')return;if(event.type==='item_completed')items.push(event.item);if(event.type==='confirmation_requested')service.resolveConfirmation({runId:event.runId,confirmationId:event.confirmationId,accept:true}).catch(reject);if(['turn_completed','turn_failed','turn_interrupted'].includes(event.type))resolve(event);});});
  await service.startTurn({runId:'retry-tool',novelId:novel.id,conversationId:thread.id,persistence:'chat',text:'只将甲的角色卡性格改为果断，展示差异让我批准。'});
  const event=await terminal;
  if(process.env.MANA_TOOL_RETRY_EVIDENCE)await fs.writeFile(process.env.MANA_TOOL_RETRY_EVIDENCE,JSON.stringify({event,items,nativeFailures},null,2));
  assert.equal(event.type,'turn_completed',event.error);assert.equal((await data.readCharacter(novel.dir,'a')).personality,'果断');
  const state=await service.getRunState({runId:'retry-tool'});assert.equal(state.savedResources.length,1);assert.ok(phase>=5);
  assert.ok(nativeFailures.length,'the original verification error must reach the model, even when no fileChange event is emitted');
  console.log('kimi-native-patch: ok (invalid patch, model correction, approval, formal readback)');
 }finally{clearTimeout(timer);await service.dispose();await fake.close();await fs.rm(root,{recursive:true,force:true});}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
