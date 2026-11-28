'use strict';
// Real renderer, IPC, App Server and MCP; --live uses the actual provider.
const {app,BrowserWindow}=require('electron');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const http=require('node:http');
const crypto=require('node:crypto');
const {jsonObjects}=require('./fixtures/roleplay-provider');
const fixture=require('./fixtures/fake-responses-server');
const ROOT=path.resolve(__dirname,'..'),live=process.argv.includes('--live');
const native=process.argv.includes('--native');
const matrix=process.argv.includes('--mode-matrix');
const out=path.resolve(process.env.MANA_TOOL_CHAT_EVIDENCE_DIR||(matrix?'artifacts/chat-chain-audit/mode-tool-matrix-2026-10-24/':'artifacts/chat-chain-audit/tool-call-closure-2026-10-24/')+(live?'live':native?'native-ui':'ui'));
const receipt={passed:false,live,transport:live||native?'native-responses':'deepseek-chat-bridge',checks:[],runs:[],requests:[]};
let temp,win,service,server,plan=[],queryStartRequest=0,currentCase=null;
app.commandLine.appendSwitch('mute-audio');
if(process.platform==='darwin')app.setActivationPolicy('accessory');
app.on('web-contents-created',(_,c)=>c.setAudioMuted(true));
const js=code=>win.webContents.executeJavaScript(code);
async function until(fn,label,timeout=live?300000:60000){const deadline=Date.now()+timeout;while(Date.now()<deadline){if(await fn())return;await new Promise(r=>setTimeout(r,80));}throw new Error('Timeout '+label);}
const ui=code=>until(()=>js(`Boolean(${code})`),code);
async function shot(name){await js('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');await fs.writeFile(path.join(out,(currentCase?currentCase.id+'--':'')+name+'.png'),(await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true})).toPNG());}
const checkpoint=()=>fs.writeFile(path.join(out,'result.json'),JSON.stringify(receipt,null,2));
const pass=name=>{receipt.checks.push(name);console.log('TEST_PASS '+(currentCase?currentCase.id+': ':'')+name);};
function assertCardRead(row,expected){
 const reads=row.items.filter(i=>i.type==='mcpToolCall'&&i.tool==='read_novel_resource'&&i.arguments?.resourceRef==='character:a');
 const result=reads.map(i=>i.result?.structuredContent).find(r=>typeof r?.content==='string'&&r.mode==='content');
 assert.ok(result,'the chat model must actually read the formal character card');assert.deepEqual(JSON.parse(result.content),expected);return result.hash;
}
const tool=(name,args={})=>({tool:name,args});
const read=(resourceRef,wrapped=false)=>tool('read_novel_resource',wrapped?{resourceRef:JSON.stringify({resourceRef}),novelId:'redundant-host-identity'}:{resourceRef});
function apply(body){const ready=jsonObjects(body.input||body.messages).filter(x=>x.preparedOnly&&x.patch).at(-1);assert.ok(ready,'scripted author did not receive a prepared patch');return {patch:ready.patch};}
function outputFor(body){
 let schema=body.text?.format?.schema||body.response_format?.json_schema?.schema;
 if(!schema)for(const message of body.messages||[]){const marker='The JSON object must conform to this JSON Schema:\n';if(typeof message.content==='string'&&message.content.includes(marker))schema=JSON.parse(message.content.split(marker).at(-1));}
 if(!schema){const visit=value=>{if(typeof value==='string'){try{visit(JSON.parse(value));}catch{}}else if(value&&typeof value==='object'){if(value.outputContract?.type)schema=value.outputContract;else Object.values(value).forEach(visit);}};visit(body.input||body.messages);}
 if(schema?.properties?.reviews||schema?.properties?.changes){const result=fixture.candidateReviewFixture({...body,input:body.input||body.messages,text:{format:{schema}}});if(result)return result;}
 const input=JSON.stringify(body.input||body.messages);
 if(input.includes('Call the connection_probe tool exactly once')){
  const hasOutput=body.messages?body.messages.some(m=>m.role==='tool'):(body.input||[]).some(m=>m.type==='function_call_output');
  return hasOutput?{text:'true'}:tool('connection_probe');
 }
 if(!plan.length)return {text:'MANA_RESPONSES_OK'};
 const step=plan.shift();return typeof step==='function'?step(body):step;
}
function sendChat(response,output,model){
 response.writeHead(200,{'content-type':'text/event-stream'});
 const delta=output.tool||output.patch?{tool_calls:[{index:0,id:'call_'+crypto.randomUUID(),type:'function',function:{name:output.patch?'apply_patch':'novel_'+output.tool,arguments:JSON.stringify(output.patch?{patch:output.patch}:output.args)}}]}:{content:output.text};
 response.write('data: '+JSON.stringify({id:'chat_'+crypto.randomUUID(),object:'chat.completion.chunk',model,choices:[{index:0,delta,finish_reason:output.tool||output.patch?'tool_calls':'stop'}]})+'\n\n');
 response.end('data: [DONE]\n\n');
}
async function makeServer(){
 server=http.createServer(async(request,response)=>{
  try{
   const body=await fixture.readJson(request),output=await outputFor(body);
   receipt.requests.push({path:request.url,model:body.model,effort:body.reasoning?.effort,toolNames:(body.tools||[]).map(t=>t.function?.name||t.name),outputTool:output.tool||output.patch&&'apply_patch'||null,hasToolResult:JSON.stringify(body.input||body.messages).includes('tool_call_id')||!!body.input?.some(i=>/tool_output|call_output/u.test(i.type))});
   if(request.url.endsWith('/chat/completions'))return sendChat(response,output,body.model);
   const events=output.tool?fixture.toolEvents({model:body.model,namespace:'mcp__novel_tools',toolName:output.tool,arguments:output.args}):output.patch?fixture.customToolEvents({model:body.model,toolName:'apply_patch',input:output.patch}):fixture.completedEvents({model:body.model,text:output.text});
   response.writeHead(200,{'content-type':'text/event-stream'});for(const event of events)response.write('event: '+event.type+'\ndata: '+JSON.stringify(event)+'\n\n');response.end();
  }catch(error){receipt.providerError=error.stack;if(!response.headersSent)response.writeHead(500,{'content-type':'application/json'});response.end(JSON.stringify({error:{message:error.message}}));}
 });
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});return 'http://127.0.0.1:'+server.address().port;
}
async function send(text){
 const before=[...service.runRecords.values()].at(-1)?.runId;
 if(currentCase)await js(`window.dispatchEvent(new CustomEvent('mana:codex-prompt',{detail:${JSON.stringify({text,skillName:currentCase.skillName||undefined,executionMode:currentCase.mode})}}))`);
 else await js(`(()=>{const e=document.querySelector('[data-testid="codex-input"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,${JSON.stringify(text)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
 await ui(`document.querySelector('button[aria-label="发送"]')&&!document.querySelector('button[aria-label="发送"]').disabled`);await js(`document.querySelector('button[aria-label="发送"]').click()`);
 await until(()=>[...service.runRecords.values()].at(-1)?.runId!==before,'new host run');return [...service.runRecords.values()].at(-1).runId;
}
async function settle(runId){
 await until(()=>['completed','interrupted','failed'].includes(service.runRecords.get(runId)?.status),'host terminal');
 await ui(`!document.querySelector('button[aria-label="停止"]')&&!document.querySelector('[data-testid="codex-confirmation-card"]')`);
 const row=await service.getRunState({runId});assert.ok(['completed','interrupted'].includes(row.status),row.error);if(live)assert.equal(row.reasoningEffort,'max','real chat runs must use the highest supported effort');receipt.runs.push({case:currentCase?.id,runId,status:row.status,effort:row.reasoningEffort,model:row.modelId,executionMode:row.executionMode,selectedSkillName:row.selectedSkillName,threadId:row.threadId,text:row.text,hasRoleplay:!!row.roleplay,hasReview:!!row.reviewSubmission,taskConstraints:row.taskConstraints,tools:row.items.filter(i=>i.type==='mcpToolCall').map(i=>({tool:i.tool,status:i.status,args:i.arguments,error:i.error,resultCode:i.result?.structuredContent?.code})),savedResources:row.savedResources,taskResult:row.taskResult});await checkpoint();return row;
}
async function confirmation(runId){
 await until(async()=>{const row=service.runRecords.get(runId);if(['completed','interrupted','failed'].includes(row?.status))throw new Error('Chat ended without the requested approval: '+(row.error||row.text||row.status));return js(`Boolean(document.querySelector('[data-testid="codex-confirmation-card"]'))`);},'requested native approval');
}
async function decide(runId,accept){await ui(`document.querySelector('[data-testid="codex-confirmation-card"]')`);await js(`[...document.querySelectorAll('[data-testid="codex-confirmation-card"] button')].find(b=>b.innerText.includes(${JSON.stringify(accept?'确认写入':'拒绝')})).click()`);return settle(runId);}
async function runModeMatrix(data,novel){
 const cases=[
  {id:'roleplay',mode:'roleplay'},
  {id:'fiction-writing',mode:'ordinary',skillName:'mana-fiction-writing'},
  {id:'de-ai',mode:'ordinary',skillName:'mana-de-ai'},
  {id:'outline',mode:'ordinary',skillName:'mana-outline'},
  {id:'consistency-review',mode:'ordinary',skillName:'mana-consistency-review'},
  {id:'after-continuous-writing',mode:'ordinary',skillName:'mana-fiction-writing',continuous:true},
 ];
 const unchangedWorld=await data.readWorld(novel.dir);receipt.modeCases=[];
 function normalCardRun(row){
  assert.equal(row.executionMode,currentCase.mode);assert.equal(row.selectedSkillName||null,currentCase.skillName||null);
  assert.equal(!!row.roleplay,false,'normal card work must not start an enactment');assert.equal(!!row.reviewSubmission,false,'normal card work must not create a prose review');
  assert.equal(row.taskConstraints.memoryUpdateRequired,false);assert.equal(row.taskConstraints.atomicMemoryWithChapter,false);
 }
 for(const [index,config] of cases.entries()){
  currentCase=config;receipt.activeCase=config.id;const evidence={...config,passed:false};receipt.modeCases.push(evidence);await checkpoint();
  await js(`(()=>{const e=document.querySelector('[data-testid="chat-writing-mode"]');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(e,${JSON.stringify(config.mode)});e.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await ui(`document.querySelector('[data-testid="chat-writing-mode"]').value===${JSON.stringify(config.mode)}`);
  if(config.continuous){
   const before=await data.readChapter(novel.dir,'chapter-001.md'),after=before.trimEnd()+'\n甲看了一眼城门。\n';
   plan=[tool('declare_task_requirements',{requirements:{operation:'write',writingMode:'continuous',savePolicy:'project',targetResourceRefs:['chapter:chapter-001.md']}}),read('chapter:chapter-001.md'),tool('prepare_novel_patch',{changes:[{resourceRef:'chapter:chapter-001.md',content:after}]}),apply,read('chapter:chapter-001.md'),{text:'连续写作已保存。'}];
   const id=await send('这次是连续写作任务，请先记录连续写作要求。在第1章末尾另起一行，只追加“甲看了一眼城门。”，保留现有内容，展示差异让我批准。');
   await confirmation(id);assert.equal(await data.readChapter(novel.dir,'chapter-001.md'),before);await shot('continuous-prose-approval');const seed=await decide(id,true);
   assert.equal(seed.taskConstraints.writingMode,'continuous');assert.deepEqual(seed.savedResources.map(r=>r.resourceRef),['chapter:chapter-001.md']);assert.equal((await data.readChapter(novel.dir,'chapter-001.md')).trim(),after.trim());evidence.continuousSeedRunId=seed.runId;pass('continuous prose task is declared, approved and formally saved');
  }
  const beforeCard=await data.readCharacter(novel.dir,'a'),protectedChapter=await data.readChapter(novel.dir,'chapter-001.md');
  plan=[read('character:a'),{text:beforeCard.personality}];let id=await send('现在只读取甲的正式角色卡，原样告诉我personality字段，不写正文也不修改资料。'),row=await settle(id);normalCardRun(row);assert.equal(row.savedResources.length,0);evidence.initialReadHash=assertCardRead(row,beforeCard);pass('actual card read succeeds without scene, memory, review or writing obligations');
  const revised=['谨慎且直率。','谨慎且果断。','谨慎且细心。','谨慎且耐心。','谨慎且坦诚。','谨慎且冷静。'][index];
  async function proposal(accept){
   plan=[read('character:a'),tool('prepare_novel_patch',{changes:[{resourceRef:'character:a',replacements:[{oldText:'"personality": "'+beforeCard.personality+'"',newText:'"personality": "'+revised+'"'}]}]}),apply,read('character:a'),{text:'角色卡已按批准结果保存并读回。'}];
   const runId=await send('请将甲角色卡的personality字段原样改为“'+revised+'”，只修改这一项资料，读取最新卡并展示差异让我批准。');await confirmation(runId);assert.deepEqual(await data.readCharacter(novel.dir,'a'),beforeCard);await shot(accept?'awaiting-approval':'before-reject');return decide(runId,accept);
  }
  row=await proposal(false);normalCardRun(row);assert.equal(row.savedResources.length,0);assert.deepEqual(await data.readCharacter(novel.dir,'a'),beforeCard);pass('rejection preserves the full formal card and settles the chat');
  row=await proposal(true);normalCardRun(row);assert.deepEqual(row.savedResources.map(r=>r.resourceRef),['character:a']);assert.equal(row.taskResult.goalVerified,true);const saved=await data.readCharacter(novel.dir,'a');assert.equal(saved.personality,revised);assert.deepEqual({...saved,personality:beforeCard.personality},beforeCard);evidence.savedRunId=row.runId;pass('resubmission and approval save only the requested personality');
  await win.reload();await ui(`document.querySelector('[data-testid="codex-input"]')&&!document.querySelector('[data-testid="codex-input"]').disabled`);await ui(`document.body.innerText.includes(${JSON.stringify(revised)})`);assert.deepEqual(await data.readCharacter(novel.dir,'a'),saved);
  plan=[read('character:a'),{text:revised}];id=await send('请再次调用读取工具核对甲的正式角色卡，原样返回最新personality字段。只读取，不修改。');row=await settle(id);normalCardRun(row);assert.equal(row.savedResources.length,0);evidence.savedReadHash=assertCardRead(row,saved);assert.notEqual(evidence.savedReadHash,evidence.initialReadHash);assert.ok(row.text.includes(revised));await shot('readback-after-reload');
  assert.equal(await data.readChapter(novel.dir,'chapter-001.md'),protectedChapter);assert.deepEqual(await data.readWorld(novel.dir),unchangedWorld);evidence.passed=true;pass('history reload and actual model reread succeed; chapter and world stay unchanged');await checkpoint();
 }
 currentCase={id:'back-to-ordinary',mode:'ordinary'};receipt.activeCase=currentCase.id;const saved=await data.readCharacter(novel.dir,'a');plan=[read('character:a'),{text:saved.personality}];const id=await send('现在切回普通聊天，只重新读取甲的角色卡并原样说明性格。'),row=await settle(id);normalCardRun(row);assertCardRead(row,saved);assert.equal(row.savedResources.length,0);await shot('readback');pass('switching back to ordinary drops the explicit skill and preserves normal tool access');
}
app.whenReady().then(async()=>{
 await fs.mkdir(out,{recursive:true});temp=await fs.mkdtemp(path.join(os.tmpdir(),'mana-tool-chat-'));process.env.MANA_USER_DATA_ROOT=path.join(temp,'data');process.env.MANA_AUTOMATED_TEST='1';app.setPath('userData',process.env.MANA_USER_DATA_ROOT);
 const data=require('../src/main/store/novelData'),novel=await require('../src/main/store/novels').createNovel({title:'聊天工具完整流程',dir:path.join(temp,'novel')});
 await data.writeChapterWithMeta(novel.dir,'chapter-001.md','甲坐在窗边。\n',{}, {baseContent:''});await data.writeCharacter(novel.dir,{id:'a',name:'甲',personality:'谨慎'});await data.writeWorld(novel.dir,{lore:'城门夜间关闭。'});
 const baseline=await data.readCharacter(novel.dir,'a');await require('../src/main/store/appConfig').save({lastNovelId:novel.id,lastNovelDir:novel.dir});
 const model=require('../src/main/modelConfig');let apiKey='transport-local-fixture',baseUrl;
 const modelId=live?'deepseek-flash':native?'deepseek-flash':'deepseek-v4-flash',effort=live?'max':native?null:'none';
 if(live){process.env.MANA_DEEPSEEK_KEY_SOURCE_ROOT||=path.join(os.homedir(),'Library/Application Support/MultiAgentNovelAssistant-dev/MultiAgentNovelAssistant');apiKey=await require('./deepseek-live-provider-ui-e2e').readExistingDeepSeekKey();baseUrl='https://api.deepseek.com';}else baseUrl=await makeServer();
 await model.saveCredential({id:'tools',apiKey});await model.saveConnection({id:'tools',name:live?'DeepSeek工具复核':'本机工具传输夹具',credentialId:'tools',baseUrl,templateId:'deepseek',auth:{mode:'bearer'},discovery:{status:'manual'},models:[{id:modelId,name:'DeepSeek',capabilities:!live&&!native?{reasoningEfforts:['none']}:undefined}]});
 await require('../src/main/index').initBackend();service=require('../src/main/codex-runtime').getCodexSessionService();
 for(const mode of ['responses','tools'])await service.verifyModel({connectionId:'tools',modelId,mode,reasoningEffort:effort});await model.setActive({connectionId:'tools',modelId,reasoningEffort:effort});
 const active=await model.activeRoute();assert.notEqual(active.connection.kind,'codexSubscription');receipt.model=modelId;
 receipt.connection={kind:active.connection.kind,templateId:active.connection.templateId,baseUrl:active.connection.baseUrl};receipt.verifiedEfforts=active.model.verification.verifiedEfforts;
 if(!live&&!native){assert.deepEqual(active.model.capabilities.reasoningEfforts,['none']);assert.deepEqual(active.model.verification.verifiedEfforts,['none']);}
 win=new BrowserWindow({show:false,skipTaskbar:true,width:1440,height:1000,webPreferences:{preload:path.join(ROOT,'preload.js'),contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}});win.webContents.setAudioMuted(true);
 await win.loadFile(path.join(ROOT,process.env.MANA_TOOL_CHAT_DIST||'.cache/tool-call-dist','index.html'));await ui(`document.querySelector('[data-testid="codex-input"]')&&!document.querySelector('[data-testid="codex-input"]').disabled`);
 if(matrix){await runModeMatrix(data,novel);}else{
 queryStartRequest=receipt.requests.length;
 plan=[tool('list_novel_resources'),tool('search_novel_resources',{query:'甲'}),read('character:a',!native),{text:'已搜索并读回甲的角色卡，人设为谨慎。'}];
 let runId=await send('请搜索甲并读取角色卡，告诉我目前的人设。只读取，不修改。'),row=await settle(runId);assert.equal(row.savedResources.length,0);assert.deepEqual(await data.readCharacter(novel.dir,'a'),baseline);receipt.initialCardReadHash=assertCardRead(row,baseline);await shot('query-complete');pass('user query actually reads the current formal character card through project tools without writing');
 if(!live){
  plan=[tool('read_novel_resource',{}),body=>{const text=JSON.stringify(body.messages||body.input);assert.match(text,/resourceRef|required|invalid/iu,'the invalid tool-argument error must reach the model');receipt.argumentFailureDelivered=true;return read('character:missing');},body=>{assert.match(JSON.stringify(body.messages||body.input),/not_found|不存在|resource_not_found/iu,'the missing-resource result must reach the model');receipt.missingFailureDelivered=true;return read('character:a',!native);},{text:'错误参数和缺失目标已纠正，已读取甲的正式角色卡。'}];
  runId=await send('请再次检查甲的角色卡。若读取报错，请纠正工具参数后继续，不要猜测资料。');row=await settle(runId);assert.equal(row.savedResources.length,0);assert.deepEqual(await data.readCharacter(novel.dir,'a'),baseline);await shot('tool-error-recovered');pass('schema failure and missing-resource results reach the model; corrected calls complete the same chat turn');
  const cardFile=path.join(novel.dir,'characters','a.json'),placesFile=path.join(novel.dir,'world','places.json');
  const cardBytes=await fs.readFile(cardFile),placesBytes=await fs.readFile(placesFile).catch(e=>{if(e.code==='ENOENT')return null;throw e;});
  const restore=async()=>{await fs.writeFile(cardFile,cardBytes);if(placesBytes)await fs.writeFile(placesFile,placesBytes);else await fs.rm(placesFile,{force:true});};
  try{
   plan=[async()=>{await fs.writeFile(cardFile,'{broken character');await fs.writeFile(placesFile,'{broken places');return tool('list_novel_resources',{kinds:['chapter']});},body=>{assert.match(JSON.stringify(body.messages||body.input),/chapter:chapter-001\.md/u);return tool('search_novel_resources',{kinds:['chapter'],query:'窗边'});},body=>{assert.match(JSON.stringify(body.messages||body.input),/窗边/u);return read('world:lore',!native);},body=>{assert.match(JSON.stringify(body.messages||body.input),/城门夜间关闭/u);return read('world:places',!native);},async body=>{assert.match(JSON.stringify(body.messages||body.input),/query_failed|JSON/iu);receipt.targetCorruptionReported=true;await restore();return read('character:a',!native);},{text:'定向正文查询和世界观读取完成；损坏地点已明确报告，未伪装为空资料。'}];
   runId=await send('只列出和搜索正文“窗边”，并读取世界观正文。若其他类别损坏，明确报告受影响的类别。');row=await settle(runId);assert.equal(row.savedResources.length,0);assert.ok(receipt.targetCorruptionReported);await shot('scoped-corruption-recovered');pass('scoped chapter list/search and exact world lore remain usable despite unrelated corrupt data, while affected places reports failure');
  }finally{await restore();}
 }
 const revised='谨慎但果断，遇到分歧会直言。';
 async function proposal(accept){
  plan=[read('character:a',!native),tool('prepare_novel_patch',{novelId:'redundant-host-identity',changes:[{resourceRef:'character:a',replacements:[{oldText:'"personality": "谨慎"',newText:'"personality": "'+revised+'"'}]}]}),apply,read('character:a',!native),{text:'角色卡已按批准结果保存并读回。'}];
  if(native)for(const step of plan)if(step?.tool==='prepare_novel_patch')delete step.args.novelId;
  runId=await send('把甲的角色卡personality字段原样改为“'+revised+'”，只修改这一项。请读取最新资料并展示原生差异让我批准。');await confirmation(runId);assert.deepEqual(await data.readCharacter(novel.dir,'a'),baseline);await shot(accept?'card-awaiting-approval':'card-before-reject');return decide(runId,accept);
 }
 row=await proposal(false);assert.equal(row.savedResources.length,0);assert.deepEqual(await data.readCharacter(novel.dir,'a'),baseline);pass('rejection ends the run, preserves formal data and allows the next message');
 row=await proposal(true);assert.deepEqual(row.savedResources.map(r=>r.resourceRef),['character:a']);assert.equal(row.taskResult.goalVerified,true);const saved=await data.readCharacter(novel.dir,'a');assert.equal(saved.personality,revised);assert.deepEqual({...saved,personality:baseline.personality},baseline);receipt.formalCard=saved;receipt.actualEffort=row.reasoningEffort;pass('fresh proposal is approved, committed once and formally read back');
 await win.reload();await ui(`document.querySelector('[data-testid="codex-input"]')&&!document.querySelector('[data-testid="codex-input"]').disabled`);await ui(`document.body.innerText.includes('把甲的角色卡personality字段原样改为')`);assert.deepEqual(await data.readCharacter(novel.dir,'a'),saved);await shot('saved-reloaded');pass('renderer reload preserves the saved card, chat history and available send control');
 plan=[read('character:a',!native),{text:revised}];runId=await send('请重新调用读取工具核对甲的正式角色卡，原样返回最新personality字段。只读取，不修改。');row=await settle(runId);assert.equal(row.savedResources.length,0);receipt.savedCardReadHash=assertCardRead(row,saved);assert.notEqual(receipt.savedCardReadHash,receipt.initialCardReadHash);assert.ok(row.text.includes(revised),'the chat model must return the saved personality');assert.deepEqual(await data.readCharacter(novel.dir,'a'),saved);await shot('readback-after-reload');pass('after reload the chat model actually rereads the changed formal card and returns its exact saved personality');
 if(!live&&!native){const paths=receipt.requests.slice(queryStartRequest).map(r=>r.path);assert.ok(paths.length>5);assert.ok(paths.every(p=>p.endsWith('/chat/completions')));assert.ok(receipt.requests.slice(queryStartRequest).some(r=>r.outputTool==='prepare_novel_patch'));assert.ok(receipt.argumentFailureDelivered&&receipt.missingFailureDelivered);receipt.bridgeActuallyUsed=true;pass('actual user runs use the none-only local model and DeepSeek novel_* bridge through MCP to tool-result replies');}
 }
 receipt.passed=true;
}).catch(async error=>{receipt.error=error.stack;console.error(error);if(win)await shot('failed').catch(()=>{});process.exitCode=1;}).finally(async()=>{
 try{if(service)await service.dispose();if(server)await new Promise(resolve=>server.close(resolve));if(temp)await fs.rm(temp,{recursive:true,force:true,maxRetries:5,retryDelay:100});receipt.temporaryDataRemoved=true;}catch(error){receipt.passed=false;receipt.cleanupError=error.stack;}
 await fs.mkdir(out,{recursive:true});await fs.writeFile(path.join(out,'result.json'),JSON.stringify(receipt,null,2));console.log('TOOL_CHAT_UI_RESULT '+receipt.passed);app.exit(receipt.passed?0:1);
});
