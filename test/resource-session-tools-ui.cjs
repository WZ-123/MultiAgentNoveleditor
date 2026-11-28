'use strict';
const {app,BrowserWindow}=require('electron');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {jsonObjects}=require('./fixtures/roleplay-provider');
const fixture=require('./fixtures/fake-responses-server');
const ROOT=path.resolve(__dirname,'..'),live=process.argv.includes('--live');
const shared=process.env.MANA_RESOURCE_SESSION_SHARED,phase=process.env.MANA_RESOURCE_SESSION_PHASE;
const out=path.join(path.resolve(process.env.MANA_RESOURCE_SESSION_OUT),phase);
const receipt={passed:false,live,phase,pid:process.pid,cases:[],runs:[],checks:[]};
let win,service,fake,state,data,history,current,activeConversation,plan=[];
app.commandLine.appendSwitch('mute-audio');if(process.platform==='darwin')app.setActivationPolicy('accessory');
app.on('web-contents-created',(_,contents)=>contents.setAudioMuted(true));
const js=code=>win.webContents.executeJavaScript(code);
const checkpoint=()=>fs.writeFile(path.join(out,'result.json'),JSON.stringify(receipt,null,2));
async function until(fn,label,timeout=live?300000:90000){const end=Date.now()+timeout;while(Date.now()<end){if(await fn())return;await new Promise(r=>setTimeout(r,80));}throw new Error('Timeout '+label);}
const ui=code=>until(()=>js(`Boolean(${code})`),code);
async function shot(name){await js('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');await fs.writeFile(path.join(out,(current?current.id+'--':'')+name+'.png'),(await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true})).toPNG());}
const pass=name=>{receipt.checks.push({case:current?.id,name});console.log('TEST_PASS '+(current?current.id+': ':'')+name);};
const read=resourceRef=>({namespace:'mcp__novel_tools',toolName:'read_novel_resource',arguments:{resourceRef}});
function preparedPatch(body){const p=jsonObjects(body.input).filter(x=>x.preparedOnly&&x.patch).at(-1);assert.ok(p,'model did not receive a prepared patch');return {customToolName:'apply_patch',input:p.patch};}
async function snapshot(){
 const result={};for(const ref of ['world:lore','outline:master','chapter:chapter-001.md','chapter:chapter-002.md','character:a'])result[ref]=(await require('../src/main/mcp/novelResources').readResource(state.novel,ref)).content;return result;
}
function readEvidence(row,ref,expected){
 const matches=[];
 function visit(value){if(!value||typeof value!=='object')return;if(value.resourceRef===ref&&value.content===expected)matches.push(value);for(const v of Object.values(value))if(v&&typeof v==='object')visit(v);}
 for(const item of row.items||[])if(item.type==='mcpToolCall')visit(item.result?.structuredContent);
 assert.ok(matches.length,'real tool output must contain the complete formal '+ref);return matches.find(v=>v.hash)?.hash||require('node:crypto').createHash('sha256').update(expected).digest('hex');
}
async function ready(){await ui(`document.querySelector('[data-testid="codex-input"]')&&!document.querySelector('[data-testid="codex-input"]').disabled`);}
async function reload(){await new Promise(resolve=>{win.webContents.once('did-finish-load',resolve);win.reload();});await ready();}
async function selectThread(id){
 await js(`document.querySelector('button[aria-label="对话列表"]').click()`);await ui(`document.querySelector('[data-thread-id="${id}"] button')`);
 await js(`document.querySelector('[data-thread-id="${id}"] button').click()`);await ui(`!document.querySelector('button[aria-label="关闭对话列表"]')`);await ready();
 await js(`document.querySelector('button[aria-label="对话列表"]').click()`);await ui(`document.querySelector('[data-thread-id="${id}"]')?.className.includes('bg-white/10')`);
 await js(`document.querySelector('button[aria-label="关闭对话列表"]').click()`);await ui(`!document.querySelector('button[aria-label="关闭对话列表"]')`);activeConversation=id;
}
async function newThread(){
 const before=new Set((await history.listThreads(state.novel.id)).map(t=>t.id));
 await js(`document.querySelector('button[aria-label="对话列表"]').click()`);await ui(`document.querySelector('button[title="新对话"]')`);await js(`document.querySelector('button[title="新对话"]').click()`);
 let created;await until(async()=>{created=(await history.listThreads(state.novel.id)).find(t=>!before.has(t.id));return !!created;},'new conversation');await ui(`!document.querySelector('button[aria-label="关闭对话列表"]')`);await ready();await selectThread(created.id);return created.id;
}
async function mode(value){
 await js(`(()=>{const e=document.querySelector('[data-testid="chat-writing-mode"]');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('change',{bubbles:true}));})()`);
 await ui(`document.querySelector('[data-testid="chat-writing-mode"]').value===${JSON.stringify(value)}`);
 await until(async()=>(await history.getThread(activeConversation)).executionMode===value,'persisted conversation mode');
}
async function send(text){
 assert.equal(await js(`document.querySelector('[data-testid="chat-writing-mode"]').value`),current.mode,'the actual selected mode must match the scenario');
 const prior=new Set(service.runRecords.keys());
 if(current.skillName)await js(`window.dispatchEvent(new CustomEvent('mana:codex-prompt',{detail:${JSON.stringify({text,skillName:current.skillName,executionMode:current.mode})}}))`);
 else await js(`(()=>{const e=document.querySelector('[data-testid="codex-input"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,${JSON.stringify(text)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
 await ui(`document.querySelector('button[aria-label="发送"]')&&!document.querySelector('button[aria-label="发送"]').disabled`);await js(`document.querySelector('button[aria-label="发送"]').click()`);
 let row;await until(()=>{row=[...service.runRecords.values()].find(r=>!prior.has(r.runId)&&r.conversationId===activeConversation);return !!row;},'new run in selected conversation');return row.runId;
}
async function settle(id){
 await until(()=>['completed','interrupted','failed'].includes(service.runRecords.get(id)?.status),'host terminal');await ui(`!document.querySelector('button[aria-label="停止"]')&&!document.querySelector('[data-testid="codex-confirmation-card"]')`);
 const row=await service.getRunState({runId:id});assert.ok(['completed','interrupted'].includes(row.status),row.error);assert.equal(row.reasoningEffort,'max');assert.equal(row.conversationId,activeConversation);assert.equal(row.executionMode,current.mode);assert.equal(row.selectedSkillName||null,current.skillName||null);assert.ok(!row.roleplay);assert.equal(row.taskConstraints.memoryUpdateRequired,false);
 receipt.runs.push({case:current.id,runId:id,conversationId:row.conversationId,threadId:row.threadId,mode:row.executionMode,skill:row.selectedSkillName,effort:row.reasoningEffort,status:row.status,text:row.text,savedResources:row.savedResources,taskConstraints:row.taskConstraints,tools:row.items.filter(i=>i.type==='mcpToolCall').map(i=>({tool:i.tool,args:i.arguments,status:i.status,error:i.error,resultCode:i.result?.structuredContent?.code}))});await checkpoint();return row;
}
async function confirmation(id){await until(async()=>{const row=service.runRecords.get(id);if(['completed','interrupted','failed'].includes(row?.status))throw new Error('Chat ended before requested approval: '+(row.error||row.text));return js(`Boolean(document.querySelector('[data-testid="codex-confirmation-card"]'))`);},'native approval');}
async function decide(id,accept){await js(`[...document.querySelectorAll('[data-testid="codex-confirmation-card"] button')].find(b=>b.innerText.includes(${JSON.stringify(accept?'确认写入':'拒绝')})).click()`);return settle(id);}
async function flow(config){
 current=config;receipt.activeCase=config.id;const result={...config,passed:false};receipt.cases.push(result);await checkpoint();
 await selectThread(state.threads[config.thread]);
 if(config.transition==='modes'){await mode(config.mode==='ordinary'?'roleplay':'ordinary');await mode(config.mode);}
 else if(config.transition==='restore'){assert.equal(await js(`document.querySelector('[data-testid="chat-writing-mode"]').value`),'ordinary');}
 else await mode(config.mode);
 const before=await snapshot(),old=before[config.ref];
 plan=[read(config.ref),{text:old}];let id=await send('请完整读取'+config.label+'的正式内容并原样返回。只读取，不修改任何资料。'),row=await settle(id);assert.equal(row.savedResources.length,0);result.beforeHash=readEvidence(row,config.ref,old);assert.deepEqual(await snapshot(),before);
 if(config.oldNativeThread){assert.equal(row.threadId,config.oldNativeThread,'the restored conversation must resume its persisted native binding');result.nativeThreadResumed=true;}
 pass('selected conversation actually reads the complete current resource');
 const revised=config.value+'\n';
 async function proposal(accept){
  plan=[read(config.ref),{namespace:'mcp__novel_tools',toolName:'prepare_novel_patch',arguments:{changes:[{resourceRef:config.ref,replacements:[{oldText:old,newText:revised}]}]}},preparedPatch,read(config.ref),{text:revised}];
  const run=await send('请将'+config.label+'的全部内容原样改为“'+config.value+'”，只修改这一个资源。先读取最新内容，再展示原生差异让我批准。');await confirmation(run);assert.deepEqual(await snapshot(),before);await shot(accept?'awaiting-approval':'before-reject');
  if(config.switchPending&&!accept){const original=activeConversation,other=state.threads[config.thread==='A'?'B':'A'];await selectThread(other);await ui(`!document.querySelector('[data-testid="codex-confirmation-card"]')`);assert.deepEqual(await snapshot(),before);await shot('other-conversation-no-approval');await selectThread(original);await ui(`document.querySelector('[data-testid="codex-confirmation-card"]')&&document.querySelector('[data-testid="codex-chat-panel"]').dataset.runId===${JSON.stringify(run)}`);result.pendingApprovalIsolated=true;}
  return decide(run,accept);
 }
 row=await proposal(false);assert.equal(row.savedResources.length,0);assert.deepEqual(await snapshot(),before);pass('rejection leaves every formal resource unchanged and allows a new message');
 row=await proposal(true);assert.deepEqual(row.savedResources.map(r=>r.resourceRef),[config.ref]);assert.equal(row.taskResult.goalVerified,true);const after=await snapshot();assert.equal(after[config.ref],revised);assert.deepEqual({...after,[config.ref]:old},before);result.savedRunId=row.runId;pass('same-request resubmission obtains fresh approval and saves only its target');
 await reload();await selectThread(state.threads[config.thread]);await ui(`document.body.innerText.includes(${JSON.stringify(config.value)})`);assert.equal(await js(`document.querySelector('[data-testid="chat-writing-mode"]').value`),config.mode);
 plan=[read(config.ref),{text:revised}];id=await send('请再次用工具完整读取'+config.label+'的正式内容，原样返回，核对刚才批准的结果。只读取，不修改。');row=await settle(id);assert.equal(row.savedResources.length,0);result.afterHash=readEvidence(row,config.ref,revised);assert.notEqual(result.beforeHash,result.afterHash);assert.ok(row.text.includes(config.value));assert.deepEqual(await snapshot(),after);await shot('readback');
 if(config.ref.startsWith('chapter:')){await js(`document.querySelector('[data-chapter-file="chapter-001.md"]').click()`);await ui(`document.querySelector('[data-testid="chapter-editor-compat-textarea"]')?.value===${JSON.stringify(revised)}`);await shot('editor-readback');}
 result.passed=true;pass('history reload, fresh model tool read and formal data agree');await checkpoint();
}
app.whenReady().then(async()=>{
 await fs.mkdir(out,{recursive:true});process.env.MANA_USER_DATA_ROOT=path.join(shared,'data');process.env.MANA_AUTOMATED_TEST='1';app.setPath('userData',process.env.MANA_USER_DATA_ROOT);
 data=require('../src/main/store/novelData');history=require('../src/main/store/chatHistory');
 if(phase==='seed'){
  const novel=await require('../src/main/store/novels').createNovel({title:'资源与会话工具验收',dir:path.join(shared,'novel')});state={novel,threads:{},pid:process.pid};
  await data.writeChapterWithMeta(novel.dir,'chapter-001.md','甲坐在窗边。\n',{}, {baseContent:''});await data.writeChapterWithMeta(novel.dir,'chapter-002.md','乙留在屋里。\n',{}, {baseContent:''});await data.writeCharacter(novel.dir,{id:'a',name:'甲',personality:'谨慎'});await data.writeWorld(novel.dir,{lore:'城门夜间关闭。'});await data.writeOutlineMaster(novel.dir,'甲进城寻找木箱。\n');await require('../src/main/store/appConfig').save({lastNovelId:novel.id,lastNovelDir:novel.dir});
 }else{state=JSON.parse(await fs.readFile(path.join(shared,'state.json'),'utf8'));assert.notEqual(state.pid,process.pid);assert.deepEqual(await snapshot(),state.snapshot);receipt.independentHostRestart=true;}
 const model=require('../src/main/modelConfig');let baseUrl,apiKey;
 if(!live){fake=await fixture.createFakeResponsesServer({port:state.port||0,respond(body){const input=JSON.stringify(body.input);if(input.includes('Call the connection_probe tool exactly once'))return (body.input||[]).some(i=>i.type==='function_call_output')?{text:'true'}:{namespace:'mcp__novel_tools',toolName:'connection_probe',arguments:{}};if(!plan.length)return {text:'MANA_RESPONSES_OK'};const next=plan.shift();return typeof next==='function'?next(body):next;}});baseUrl=fake.origin;state.port=Number(new URL(baseUrl).port);}
 if(phase==='seed'){
  if(live){process.env.MANA_DEEPSEEK_KEY_SOURCE_ROOT||=path.join(os.homedir(),'Library/Application Support/MultiAgentNovelAssistant-dev/MultiAgentNovelAssistant');apiKey=await require('./deepseek-live-provider-ui-e2e').readExistingDeepSeekKey();baseUrl='https://api.deepseek.com';}else apiKey='resource-session-fixture';
  await model.saveCredential({id:'resource',apiKey});await model.saveConnection({id:'resource',name:live?'DeepSeek资源会话复核':'本地资源会话夹具',credentialId:'resource',baseUrl,templateId:'deepseek',auth:{mode:'bearer'},discovery:{status:'manual'},models:[{id:'deepseek-flash',name:'DeepSeek',...(!live?{capabilities:{reasoningEfforts:['max']}}:{})}]});
 }
 await require('../src/main/index').initBackend();service=require('../src/main/codex-runtime').getCodexSessionService();
 if(phase==='seed'){for(const mode of ['responses','tools'])await service.verifyModel({connectionId:'resource',modelId:'deepseek-flash',mode,reasoningEffort:'max'});await model.setActive({connectionId:'resource',modelId:'deepseek-flash',reasoningEffort:'max'});}
 const route=await model.activeRoute();assert.equal(route.connection.kind,'api');assert.equal(route.reasoningEffort,'max');if(live)assert.equal(route.connection.baseUrl,'https://api.deepseek.com');receipt.route={model:route.model.id,effort:route.reasoningEffort,kind:route.connection.kind,baseUrl:route.connection.baseUrl};
 win=new BrowserWindow({show:false,skipTaskbar:true,width:1440,height:1050,webPreferences:{preload:path.join(ROOT,'preload.js'),contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}});win.webContents.setAudioMuted(true);await win.loadFile(path.join(ROOT,process.env.MANA_RESOURCE_SESSION_DIST||'.cache/resource-session-dist','index.html'));await ready();pass('isolated backend and hidden muted renderer ready');
 if(phase==='seed'){
  state.threads.A=await newThread();state.threads.B=await newThread();
  const configs=[
   {id:'modes-world',transition:'modes',thread:'A',mode:'roleplay',ref:'world:lore',label:'世界观正文',value:'城门雨天关闭。'},
   {id:'modes-outline',transition:'modes',thread:'A',mode:'ordinary',skillName:'mana-outline',ref:'outline:master',label:'总纲',value:'甲进城寻找旧友。'},
   {id:'modes-chapter',transition:'modes',thread:'A',mode:'ordinary',skillName:'mana-fiction-writing',ref:'chapter:chapter-001.md',label:'第1章正文',value:'甲站在窗边。'},
   {id:'conversations-world',transition:'conversations',thread:'B',mode:'roleplay',ref:'world:lore',label:'世界观正文',value:'城门午间关闭。',switchPending:true},
   {id:'conversations-outline',transition:'conversations',thread:'A',mode:'ordinary',skillName:'mana-outline',ref:'outline:master',label:'总纲',value:'甲进城寻找地图。',switchPending:true},
   {id:'conversations-chapter',transition:'conversations',thread:'B',mode:'ordinary',skillName:'mana-fiction-writing',ref:'chapter:chapter-001.md',label:'第1章正文',value:'甲走到门边。',switchPending:true},
  ];for(const config of configs)await flow(config);
  state.snapshot=await snapshot();state.bindings={};for(const [name,id]of Object.entries(state.threads))state.bindings[name]=(await history.getThread(id)).codexBinding;await fs.writeFile(path.join(shared,'state.json'),JSON.stringify(state,null,2));receipt.seedBindings=state.bindings;
 }else{
  for(const [name,id]of Object.entries(state.threads)){const saved=await history.getThread(id);assert.ok(saved.messages.length);await selectThread(id);await ui(`document.body.innerText.includes('请将')`);assert.equal(saved.executionMode,'ordinary');}await shot('old-conversations-restored');pass('both persisted conversations and their histories reopen in a different host process');
  const configs=[
   {id:'restore-world',transition:'restore',thread:'A',mode:'ordinary',skillName:'mana-outline',ref:'world:lore',label:'世界观正文',value:'城门清晨关闭。',oldNativeThread:state.bindings.A.threadId},
   {id:'restore-outline',transition:'restore',thread:'B',mode:'ordinary',skillName:'mana-fiction-writing',ref:'outline:master',label:'总纲',value:'甲进城寻找灯塔。',oldNativeThread:state.bindings.B.threadId},
   {id:'restore-chapter',transition:'restore',thread:'A',mode:'ordinary',skillName:'mana-fiction-writing',ref:'chapter:chapter-001.md',label:'第1章正文',value:'甲坐在门边。'},
  ];for(const config of configs)await flow(config);
 }
 receipt.passed=true;
}).catch(async error=>{receipt.error=error.stack;console.error('TEST_FAIL '+error.stack);process.exitCode=1;if(service){const run=[...service.runRecords.values()].at(-1);if(run)receipt.failureRun=await service.getRunState({runId:run.runId}).then(r=>({runId:r.runId,status:r.status,text:r.text,error:r.error,conversationId:r.conversationId,tools:r.items?.filter(i=>i.type==='mcpToolCall')})).catch(()=>null);}if(win)await shot('failed').catch(()=>{});}).finally(async()=>{
 try{if(service)await service.dispose();if(fake)await fake.close();receipt.runtimeDisposed=true;}catch(error){receipt.passed=false;receipt.cleanupError=error.stack;}
 await fs.mkdir(out,{recursive:true});await checkpoint();console.log('TEST_DONE');app.exit(receipt.passed?0:1);
});
