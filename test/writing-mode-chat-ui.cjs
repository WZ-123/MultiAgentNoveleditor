'use strict';
const {app,BrowserWindow}=require('electron');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const assert=require('node:assert/strict');
const {jsonObjects}=require('./fixtures/roleplay-provider');
const ROOT=path.resolve(__dirname,'..'),live=process.argv.includes('--live');
const out=path.resolve(process.env.MANA_MODE_CHAT_EVIDENCE_DIR||'artifacts/chat-chain-audit/writing-mode-boundaries-2026-10-24/'+(live?'live':'ui'));
const receipt={passed:false,live,checks:[],runs:[]};
let temp,win,service,fake,plan=[];
app.commandLine.appendSwitch('mute-audio');
if(process.platform==='darwin')app.setActivationPolicy('accessory');
app.on('web-contents-created',(_,c)=>c.setAudioMuted(true));
const js=code=>win.webContents.executeJavaScript(code);
async function wait(code,timeout=live?300000:60000){
 const until=Date.now()+timeout;
 while(Date.now()<until){if(await js(`(async()=>Boolean(await (${code})))()`))return;await new Promise(r=>setTimeout(r,100));}
 throw new Error('UI timeout '+code);
}
async function shot(name){await js('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');await fs.writeFile(path.join(out,name+'.png'),(await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true})).toPNG());}
const pass=name=>{receipt.checks.push(name);console.log('TEST_PASS '+name);};
const read=resourceRef=>({namespace:'mcp__novel_tools',toolName:'read_novel_resource',arguments:{resourceRef}});
const tool=(toolName,args={})=>({namespace:'mcp__novel_tools',toolName,arguments:args});
const prepare=(resourceRef,replacements)=>tool('prepare_novel_patch',{changes:[{resourceRef,replacements}]});
function apply(body){const prepared=jsonObjects(body.input).filter(x=>x.preparedOnly&&x.patch).at(-1);assert.ok(prepared,'missing applicable prepared patch');return {customToolName:'apply_patch',input:prepared.patch};}
async function send(text,skillName){
 const priorRunId=[...service.runRecords.values()].at(-1)?.runId;
 if(skillName)await js(`window.dispatchEvent(new CustomEvent('mana:codex-prompt',{detail:${JSON.stringify({text,skillName,executionMode:'ordinary'})}}))`);
 else await js(`(()=>{const e=document.querySelector('[data-testid="codex-input"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,${JSON.stringify(text)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
 await wait(`document.querySelector('button[aria-label="发送"]')&&!document.querySelector('button[aria-label="发送"]').disabled`);
 await js(`document.querySelector('button[aria-label="发送"]').click()`);
 const deadline=Date.now()+15000;while([...service.runRecords.values()].at(-1)?.runId===priorRunId||[...service.runRecords.values()].at(-1)?.requestText!==text){if(Date.now()>deadline)throw new Error('request not dispatched');await new Promise(r=>setTimeout(r,50));}
}
async function settle(){const id=[...service.runRecords.values()].at(-1)?.runId,deadline=Date.now()+(live?300000:60000);while(!['completed','interrupted','failed'].includes(service.runRecords.get(id)?.status)){if(Date.now()>deadline)throw new Error('host run did not settle');await new Promise(r=>setTimeout(r,50));}await wait(`!document.querySelector('button[aria-label="停止"]')&&!document.querySelector('[data-testid="codex-confirmation-card"]')`);const run=[...service.runRecords.values()].at(-1);assert.ok(['completed','interrupted'].includes(run.status),run.error);receipt.runs.push({runId:run.runId,skillName:run.selectedSkillName,status:run.status,threadId:run.threadId,mode:run.executionMode,taskConstraints:run.taskConstraints,taskResult:run.taskResult,savedResources:run.savedResources,hasRoleplay:!!run.roleplay,hasReview:!!run.reviewSubmission});return run;}
async function decide(accept){await wait(`document.querySelector('[data-testid="codex-confirmation-card"]')`);await js(`[...document.querySelectorAll('[data-testid="codex-confirmation-card"] button')].find(b=>b.innerText.includes(${JSON.stringify(accept?'确认写入':'拒绝')})).click()`);return settle();}
async function mode(value){await js(`(()=>{const e=document.querySelector('[data-testid="chat-writing-mode"]');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('change',{bubbles:true}));})()`);await wait(`document.querySelector('[data-testid="chat-writing-mode"]').value===${JSON.stringify(value)}`);}
app.whenReady().then(async()=>{
 await fs.mkdir(out,{recursive:true});temp=await fs.mkdtemp(path.join(os.tmpdir(),'mana-mode-chat-'));process.env.MANA_USER_DATA_ROOT=path.join(temp,'data');process.env.MANA_AUTOMATED_TEST='1';app.setPath('userData',process.env.MANA_USER_DATA_ROOT);
 const data=require('../src/main/store/novelData'),novel=await require('../src/main/store/novels').createNovel({title:'写作流程与正常聊天',dir:path.join(temp,'novel')});
 const source='他不是因为害怕而是因为谨慎停下脚步。\n\n门边有一只旧木箱。\n';
 await data.writeChapterWithMeta(novel.dir,'chapter-001.md',source,{}, {baseContent:''});
 if (!live) await data.writeChapterWithMeta(novel.dir,'chapter-002.md','第二章独立正文。',{}, {baseContent:''});
 await data.writeCharacter(novel.dir,{id:'a',name:'甲',personality:'谨慎'});await data.writeWorld(novel.dir,{lore:'城门夜间关闭。'});await data.writeOutlineMaster(novel.dir,'甲进城寻找木箱。\n');
 await require('../src/main/store/appConfig').save({lastNovelId:novel.id,lastNovelDir:novel.dir});
 const model=require('../src/main/modelConfig');let apiKey='mode-fixture',baseUrl;
 if(live){process.env.MANA_DEEPSEEK_KEY_SOURCE_ROOT||=path.join(os.homedir(),'Library/Application Support/MultiAgentNovelAssistant-dev/MultiAgentNovelAssistant');apiKey=await require('./deepseek-live-provider-ui-e2e').readExistingDeepSeekKey();baseUrl='https://api.deepseek.com';}
 else{fake=await require('./fixtures/fake-responses-server').createFakeResponsesServer({respond(body){
  const schema=body.text?.format?.schema;
  if(schema?.properties?.reviews&&!schema.properties.decision){const result=require('./fixtures/fake-responses-server').candidateReviewFixture({...body,text:{format:{schema:{...schema,properties:{...schema.properties,decision:{enum:['revise']}}}}}});const report=JSON.parse(result.text);delete report.decision;delete report.summary;return {text:JSON.stringify(report)};}
  const text=JSON.stringify(body.input);
  if(text.includes('Call the connection_probe tool exactly once'))return (body.input||[]).some(i=>i.type==='function_call_output')?{text:'true'}:tool('connection_probe');
  if(!plan.length)return {text:'MANA_RESPONSES_OK'};
  const next=plan.shift();return typeof next==='function'?next(body):next;
 }});baseUrl=fake.origin;}
 await model.saveCredential({id:'mode',apiKey});await model.saveConnection({id:'mode',name:live?'DeepSeek模式复核':'模式流程夹具',credentialId:'mode',baseUrl,templateId:'deepseek',auth:{mode:'bearer'},discovery:{status:'manual'},models:[{id:'deepseek-flash',name:'DeepSeek'}]});
 await require('../src/main/index').initBackend();service=require('../src/main/codex-runtime').getCodexSessionService();
 for(const m of ['responses','tools'])await service.verifyModel({connectionId:'mode',modelId:'deepseek-flash',mode:m});await model.setActive({connectionId:'mode',modelId:'deepseek-flash',reasoningEffort:null});
 const route=await model.activeRoute();assert.equal(route.connection.kind==='codexSubscription',false);receipt.model=route.model.id;receipt.effort=route.reasoningEffort;
 win=new BrowserWindow({show:false,skipTaskbar:true,width:1440,height:1050,webPreferences:{preload:path.join(ROOT,'preload.js'),nodeIntegration:false,contextIsolation:true,sandbox:true,backgroundThrottling:false}});win.webContents.setAudioMuted(true);
 await win.loadFile(path.join(process.env.MANA_TEST_RENDERER_ROOT||path.join(ROOT,'.cache/writing-mode-dist'),'index.html'));await wait(`document.querySelector('[data-testid="codex-input"]')&&!document.querySelector('[data-testid="codex-input"]').disabled`);
 await js(`document.querySelector('[data-chapter-file="chapter-001.md"]').click()`);await wait(`window.__manaChapterEditorView`);

 // Real editor menu: a selected text operation must not become an enactment.
 await mode('roleplay');
 await js(`(()=>{const v=window.__manaChapterEditorView;v.dispatch({selection:{anchor:0,head:${source.indexOf('\n')}}});v.contentDOM.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:600,clientY:160}));})()`);
 await wait(`document.querySelector('[role="menu"]')`);
 await js(`[...document.querySelectorAll('[role="menu"] button')].find(b=>b.innerText==='去 AI 味润色').click()`);
 await wait(`document.querySelector('[data-testid="chat-edit-scope"]')`);
 assert.equal(await js(`document.querySelector('[data-testid="chat-writing-mode"]').value`),'ordinary','editor action inherited roleplay mode');
 const revised='他因谨慎停下脚步。';
 plan=[read('chapter:chapter-001.md'),tool('scan_de_ai_patterns',{resourceRef:'chapter:chapter-001.md'}),tool('check_de_ai_minimality',{original:source.split('\n')[0],candidate:revised}),prepare('chapter:chapter-001.md',[{oldText:source.split('\n')[0],newText:revised}]),apply,read('chapter:chapter-001.md'),{text:'选区修改已保存并读回。'}];
 await shot('editor-de-ai-draft');
 if (!live) {
  const start = service._startNativeTurn.bind(service);
  service._startNativeTurn = async () => { service._startNativeTurn = start; throw new Error('测试首次启动失败'); };
  await js(`document.querySelector('button[aria-label="发送"]').click()`);
  await wait(`document.querySelector('[data-testid="codex-error"]')?.innerText.includes('测试首次启动失败')`);
  const failed = [...service.runRecords.values()].at(-1);
  assert.equal(failed.editScope.mode,'selection');
  await mode('auto_roleplay');
  await win.reload();
  await wait(`document.querySelector('[data-testid=chat-writing-mode]')?.value==='auto_roleplay'`);
  await js(`document.querySelector('[data-chapter-file="chapter-002.md"]').click()`);
  await wait(`window.__manaChapterEditorView?.state.doc.toString()==='第二章独立正文。'`);
  await wait(`document.querySelector('[data-testid="codex-error"] button')`);
  await js(`document.querySelector('[data-testid="codex-error"] button').click()`);
  await wait(`document.querySelector('[data-testid="codex-confirmation-card"]')`);
  const retry = [...service.runRecords.values()].at(-1);
  assert.equal(retry.retryRequest.retryFromRunId,failed.runId);
  assert.deepEqual(retry.editScope,failed.editScope);
  assert.equal(retry.executionMode,'ordinary');
  assert.deepEqual(retry.retryRequest.editorContext,failed.retryRequest.editorContext);
  assert.equal((await require('../src/main/store/chatHistory').getThread(retry.conversationId)).executionMode,'auto_roleplay');
 } else await js(`document.querySelector('button[aria-label="发送"]').click()`);
 await wait(`document.querySelector('[data-testid="codex-confirmation-card"]')`);
 assert.equal(await data.readChapter(novel.dir,'chapter-001.md'),source);await shot('editor-de-ai-approval');let row=await decide(true);assert.equal(row.executionMode,'ordinary');assert.ok(!row.roleplay);
 const deAiSaved=await data.readChapter(novel.dir,'chapter-001.md');assert.notEqual(deAiSaved,source);assert.ok(deAiSaved.endsWith('\n\n门边有一只旧木箱。\n'));assert.equal(await js(`!!document.querySelector('[data-testid="chat-edit-scope"]')`),false);
 pass('editor de-AI shortcut overrides roleplay, preserves selection, approves and reads back without scene or memory');

 if (!live) {
  assert.equal(await data.readChapter(novel.dir,'chapter-002.md'),'第二章独立正文。');
  assert.equal(await js("document.querySelector('[data-testid=chat-writing-mode]').value"),'auto_roleplay');
  pass('retry after changing mode, reloading and opening chapter two saves only the original selection in chapter one');
  plan=[{text:'普通讨论结束。'}];
  await send('只讨论标题，不写入任何资料。');
  const fresh = await settle();
  assert.equal(fresh.retryRequest.editorContext.chapterFileName,'chapter-002.md');
  assert.equal(fresh.editScope.mode,'unrestricted');
  assert.equal(fresh.executionMode,'auto_roleplay');
  pass('next ordinary send uses chapter two and the current mode without inheriting the retry selection');
  const regenerate = `document.querySelector('[data-message-id="run-message-${row.runId}"] button[aria-label="重新生成回复"]')`;
  await wait(regenerate);
  await js(regenerate + '.click()');
  await wait("document.querySelector('[data-testid=codex-error]')?.innerText.includes('请重新选择')");
  const replay = [...service.runRecords.values()].at(-1);
  assert.notEqual(replay.runId,row.runId);
  assert.equal(replay.failure.code,'selection_stale');
  assert.deepEqual(replay.editScope,row.editScope);
  assert.equal(replay.selectedSkillName,'mana-de-ai');
  assert.equal(await data.readChapter(novel.dir,'chapter-001.md'),deAiSaved);
  assert.equal(replay.savedResources.length,0);
  pass('regenerating a saved selection retains its original range and skill and rejects the changed chapter version');
 }

 let personality='谨慎';const skillNames=['mana-fiction-writing','mana-de-ai','mana-outline','mana-consistency-review'];
 for(const [index,skillName] of skillNames.entries()){
  const label=skillName.replace('mana-','');
  if(!live){plan=[{text:'普通功能讨论结束。'}];await send('只解释角色卡怎样编辑，不做正文创作或审查。',skillName);row=await settle();assert.ok(!row.reviewRecord);assert.equal(row.taskConstraints.reviewRequired,false);assert.equal(row.taskConstraints.memoryUpdateRequired,false);}
  plan=[tool('search_novel_resources',{query:'甲'}),read('character:a'),{text:'人物读取完成。'}];
  if(!live){await send('搜索甲并读取他的角色卡，只说明现在的性格。',skillName);row=await settle();assert.equal(row.savedResources.length,0);}
  const next='沉稳'+['且直率','且果断','且细心','且耐心'][index];
  async function edit(accept){
   plan=[read('character:a'),prepare('character:a',[{oldText:personality,newText:next}]),apply,read('character:a'),{text:'角色卡修改已保存并读回。'}];
   await send(`请将甲角色卡的personality字段原样设为“${next}”。只修改这项资料，展示原生差异让我批准。`,skillName);await wait(`document.querySelector('[data-testid="codex-confirmation-card"]')`);assert.equal((await data.readCharacter(novel.dir,'a')).personality,personality);if(accept)await shot(label+'-card-approval');return decide(accept);
  }
  if(!live||index===3){await edit(false);assert.equal((await data.readCharacter(novel.dir,'a')).personality,personality);}
  row=await edit(true);assert.equal((await data.readCharacter(novel.dir,'a')).personality,next);personality=next;assert.ok(!row.roleplay);assert.equal(row.taskConstraints.memoryUpdateRequired,false);assert.ok(!row.reviewRecord);assert.equal(row.taskResult.goalVerified,true);
  const priorThread=row.threadId;
  plan=[read('world:lore'),prepare('world:lore',[{oldText:index?'城门雨天关闭。':'城门夜间关闭。',newText:index%2?'城门雨天关闭。':'城门晴天关闭。'}]),apply,read('world:lore'),{text:'世界观修改结束。'}];
  // An ordinary follow-up must drop the previous explicit skill and selection.
  if(!live){const old=(await data.readWorld(novel.dir)).lore.trim(),nextWorld=index%2?'城门雨天关闭。':'城门晴天关闭。';plan=[read('world:lore'),prepare('world:lore',[{oldText:old,newText:nextWorld}]),apply,read('world:lore'),{text:'世界观修改结束。'}];await send(`把世界观改为“${nextWorld}”，展示差异。`);row=await decide(true);assert.equal(row.selectedSkillName,null);assert.notEqual(row.threadId,priorThread);assert.equal((await data.readWorld(novel.dir)).lore.trim(),nextWorld);}
  await win.reload();await wait(`document.querySelector('[data-testid="codex-input"]')&&!document.querySelector('[data-testid="codex-input"]').disabled`);assert.equal((await data.readCharacter(novel.dir,'a')).personality,personality);assert.equal(await data.readChapter(novel.dir,'chapter-001.md'),deAiSaved);
  pass(live?label+' live card edit, approval, formal readback and reload without unrelated writing obligations':label+' allows normal discussion/read/search and card approval/readback/reload; unrelated follow-up drops skill and scope');
 }
 if(!live){
  // Actual outline and consistency-review workflows still function.
  plan=[read('outline:master'),prepare('outline:master',[{oldText:'寻找木箱',newText:'寻找旧友'}]),apply,read('outline:master'),{text:'总纲已保存。'}];await send('把总纲中的寻找木箱改为寻找旧友，展示差异。','mana-outline');await decide(true);assert.ok((await data.readOutlineMaster(novel.dir)).includes('寻找旧友'));pass('outline workflow still prepares, approves and formally reads master outline');
  plan=[tool('declare_task_requirements',{requirements:{operation:'review',reviewRequired:true,savePolicy:'read_only',reviewScope:'target_resources',targetResourceRefs:['chapter:chapter-001.md']}}),read('chapter:chapter-001.md'),tool('check_writing_task'),{text:'独立一致性审查完成。'}];await send('只审查第1章的一致性，不修改任何资料。','mana-consistency-review');row=await settle();assert.equal(row.taskResult.goalVerified,true);assert.ok(row.reviewSubmission);assert.equal(row.savedResources.length,0);await shot('consistency-review-complete');pass('explicit consistency review still invokes independent review and completes without changes');
  const before=await data.readChapter(novel.dir,'chapter-001.md');
  plan=[tool('declare_task_requirements',{requirements:{operation:'write',writingMode:'continuous',savePolicy:'project'}}),read('chapter:chapter-001.md'),prepare('chapter:chapter-001.md',[{oldText:'门边有一只旧木箱。',newText:'门边有一只旧木箱。甲停在箱边。'}]),apply,read('chapter:chapter-001.md'),{text:'连续写作片段已保存。'}];await send('继续写当前章节，在木箱后接一句甲停在箱边，展示差异。','mana-fiction-writing');row=await decide(true);assert.equal(row.taskConstraints.writingMode,'continuous');assert.notEqual(await data.readChapter(novel.dir,'chapter-001.md'),before);
  plan=[{text:'普通讨论，不继承连续写作目标。'}];await send('现在只讨论角色名字，不继续写。');row=await settle();assert.equal(row.taskConstraints.writingMode,'none');assert.equal(row.taskConstraints.operation,'unspecified');assert.equal(row.continuedFromRunId,null);pass('continuous writing can approve prose and then return to normal discussion without inherited goals');
 }
 await shot('normal-chat-after-workflows');receipt.passed=true;
}).catch(async error=>{receipt.error=error.stack;console.error(error);process.exitCode=1;if(win)await shot('failed').catch(()=>{});}).finally(async()=>{
 try{if(service)await service.dispose();if(fake)await fake.close();if(temp)await fs.rm(temp,{recursive:true,force:true,maxRetries:5,retryDelay:100});receipt.temporaryDataRemoved=true;}catch(e){receipt.passed=false;receipt.cleanupError=e.message;}
 await fs.mkdir(out,{recursive:true});await fs.writeFile(path.join(out,'result.json'),JSON.stringify(receipt,null,2));console.log('MODE_CHAT_UI_RESULT '+receipt.passed);app.exit(receipt.passed?0:1);
});
