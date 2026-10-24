'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {randomUUID,createHash}=require('node:crypto');
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function runSourceAuthorityLiveUi(win){
 if(process.env.MANA_SOURCE_LIVE_AUTH_APPROVED!=='1')throw new Error('User approval for temporary credentials required');
 const out=path.resolve(process.env.MANA_SOURCE_LIVE_OUT||'artifacts/data-import-safety-audit/source-authority-2026-10-20/live-followup/round-1');await fs.mkdir(out,{recursive:true});
 const root=process.env.MANA_USER_DATA_ROOT,authDir=path.join(root,'codex-home');
 const runtime=require('../src/main/codex-runtime'),service=runtime.getCodexSessionService();
 const data=require('../src/main/store/novelData'),novels=require('../src/main/store/novels'),history=require('../src/main/store/chatHistory'),runs=require('../src/main/store/chatRuns');
 const resources=require('../src/main/mcp/novelResources');
 const evidence={at:new Date().toISOString(),cases:[],calls:[],rendererErrors:[],rawRequestsOnly:true,modelResponseInjected:false};
 const save=()=>fs.writeFile(path.join(out,'result.json'),JSON.stringify(evidence,null,2));
 const shot=async name=>{await sleep(200);const file=path.join(out,name+'.png');await fs.writeFile(file,(await win.capturePage()).toPNG());console.log('TEST_SCREENSHOT '+file);};
 const js=(fn,...args)=>win.webContents.executeJavaScript(`(${fn.toString()})(...${JSON.stringify(args)})`,true);
 async function wait(fn,label,ms=30000){const until=Date.now()+ms;while(Date.now()<until){if(await fn())return;await sleep(150);}throw new Error(label);}
 const click=selector=>js(selector=>{const target=document.querySelector(selector);if(!target)throw new Error('missing '+selector);if(target.disabled)throw new Error('disabled '+selector);target.click();},selector);
 const clickText=text=>js(text=>{const button=[...document.querySelectorAll('button')].find(el=>el.getBoundingClientRect().width&&el.textContent.trim()===text);if(!button)throw new Error('missing button '+text);if(button.disabled)throw new Error('disabled '+text);button.click();},text);
 let current=null;
 const originalOneShot=service.runOneShot.bind(service);
 service.runOneShot=async options=>{
  const call={case:current?.name,purpose:options.purpose||null,skill:options.skillName||null,inputChars:options.text?.length,startedAt:new Date().toISOString()};evidence.calls.push(call);
  const index=evidence.calls.length;await fs.writeFile(path.join(out,`call-${index}-input.txt`),options.text||'');
  try{const response=await originalOneShot(options);call.model=response.modelId;call.threadId=response.threadId;call.turnId=response.turnId;await fs.writeFile(path.join(out,`call-${index}-output.txt`),response.text);return response;}
  catch(error){call.error={message:error.message,code:error.code};throw error;}
  finally{call.finishedAt=new Date().toISOString();await save();}
 };
 win.webContents.on('console-message',event=>{if(event.level==='error'||event.level===3)evidence.rendererErrors.push(event.message);});
 const {CodexProcessManager}=require('../src/main/codex-runtime/processManager');const start=CodexProcessManager.prototype._start;
 CodexProcessManager.prototype._start=function(){this.binary=process.env.MANA_STUDY_CODEX_BINARY;return start.call(this);};
 async function test(name,fn){if(process.env.MANA_SOURCE_LIVE_CASES&&!process.env.MANA_SOURCE_LIVE_CASES.split(',').includes(name))return;current={name,startedAt:new Date().toISOString()};evidence.cases.push(current);try{current.result=await fn();current.ok=true;console.log('TEST_PASS '+name);}catch(error){current.ok=false;current.error={message:error.message,code:error.code,stack:error.stack};await shot('failure-'+name);console.log('TEST_FAIL '+name+' '+error.message);}current.finishedAt=new Date().toISOString();await save();}
 const chapterName='chapter-001.md',ref='chapter:'+chapterName;
 let entry,acceptedRun,unknownRun;
 async function reload(){await new Promise(resolve=>{win.webContents.once('did-finish-load',resolve);win.webContents.reload();});await wait(()=>js(()=>!!document.querySelector('[data-testid="codex-input"]')),'chat missing');}
 async function openChapter(){await wait(()=>js(()=>!!document.querySelector('[data-chapter-file="chapter-001.md"]')),'chapter tree missing');await click('[data-chapter-file="chapter-001.md"]');const expected=await data.readChapter(entry.dir,chapterName);await wait(()=>js(text=>window.__manaChapterEditorView?.state.doc.toString()===text,expected),'chapter not loaded');}
 async function newChat(){const before=await js(novelId=>sessionStorage.getItem(`mana-chat:${novelId}:active`),entry.id);await click('[aria-label="对话列表"]');await wait(()=>js(()=>[...document.querySelectorAll('button')].some(el=>el.textContent.trim()==='新对话')),'new chat missing');await clickText('新对话');await wait(()=>js(({novelId,before})=>sessionStorage.getItem(`mana-chat:${novelId}:active`)!==before&&!document.querySelector('[aria-label="关闭对话列表"]')&&!document.querySelector('[data-testid="codex-message-user"]')&&document.querySelector('[data-testid="codex-chat-panel"]')?.dataset.runState==='idle',{novelId:entry.id,before}),'new conversation not ready');}
 async function send(text){await wait(()=>js(()=>!document.querySelector('[data-testid="codex-input"]')?.disabled),'model not ready');await js(text=>{const input=document.querySelector('[data-testid="codex-input"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,text);input.dispatchEvent(new Event('input',{bubbles:true}));},text);await sleep(100);await click('button[aria-label="发送"]');}
 async function stateFor(text,priorIds){const matches=[...service.activeRuns.values(),...service.runRecords.values()].filter(run=>!priorIds.has(run.runId)&&run.novelId===entry.id&&run.requestText===text&&run.persistence==='chat');return matches.at(-1);}
 async function chatTask(text,decision,{concurrentEdit,sameConversation=false}={}){
  if(!sameConversation)await newChat();const priorIds=new Set(service.runRecords.keys());current.request=text;await send(text);let run;
  await wait(async()=>{run=await stateFor(text,priorIds);return !!run;},'UI task not started',60000);const runId=run.runId;current.runId=runId;
  let last;
  await wait(async()=>{last=await service.getRunState({runId});return !!last.confirmation||['completed','failed','interrupted'].includes(last.status);},'candidate/approval timed out',360000);
  if(decision!==null){current.state=await runs.get(runId);assert.ok(last.confirmation,'real native confirmation missing: '+last.error);await wait(()=>js(()=>!!document.querySelector('[data-testid="codex-confirmation-card"]')),'confirmation UI missing');current.frozen=await runs.get(runId);await shot(current.name+'-approval');
   if(concurrentEdit)await concurrentEdit(runId);
   await js(accept=>{const card=document.querySelector('[data-testid="codex-confirmation-card"]');const button=[...card.querySelectorAll('button')].find(el=>el.textContent.trim()===(accept?'确认写入':'拒绝'));if(!button)throw new Error('decision missing');button.click();},decision);
  }
  await wait(async()=>{last=await service.getRunState({runId});return ['completed','failed','interrupted'].includes(last.status);},'terminal UI task timed out',360000);
  current.state=await runs.get(runId);current.terminal=last.status;await wait(()=>js(()=>!document.querySelector('button[aria-label="停止"]')),'chat did not settle');await sleep(250);await shot(current.name+'-result');
  return current.state;
 }
 let originalDialog;
 try{
  console.log('TEST_PASS source-live-isolated-client-started');
  await fs.mkdir(authDir,{recursive:true,mode:0o700});await fs.copyFile(path.join(os.homedir(),'.codex/auth.json'),path.join(authDir,'auth.json'));await fs.chmod(path.join(authDir,'auth.json'),0o600);
  assert.equal((await service.accountStatus()).account?.type,'chatgpt');
  const config=require('../src/main/modelConfig'),discovered=await service.refreshSubscriptionModels();const connection=discovered.state.connections.find(item=>item.kind==='codexSubscription');const model=connection.models.find(item=>item.id===(process.env.MANA_SOURCE_LIVE_MODEL||service._subscriptionBootstrapRoute().model.id));assert.ok(model);
  await config.setActive({connectionId:connection.id,modelId:model.id,reasoningEffort:model.capabilities.reasoningEfforts.includes('medium')?'medium':null});evidence.model=(await config.activeRoute()).model.id;evidence.normalActiveRoute=true;
  entry=await novels.createNovel({title:'真实结局与长来源验收',dir:path.join(root,'ending-novel')});
  const original='阿青要找回祖母遗失的钥匙，打开家门并请求原谅。她走到旧船前，正要伸手探入船底，背后忽然响起脚步声。她回头，看见陌生人举起了刀。';
  await data.writeChapterWithMeta(entry.dir,chapterName,original,{title:'未完的钥匙'});await novels.openNovel(entry.id);await require('../src/main/store/appConfig').save({lastNovelId:entry.id,lastNovelDir:entry.dir});win.setSize(1440,1000);await reload();await openChapter();
  const request='请把当前章节改写为一篇有完整结局的短篇，五至八句话即可。阿青必须找回祖母遗失的钥匙、打开家门、得到祖母的原谅，化解陌生人的持刀威胁，明确收束所有主要冲突，不能停在悬念处。先展示差异让我确认，再保存到当前章节；保存后必须独立评阅完整结局，未评阅通过不要宣称任务完成。不要创建新章，不更新记忆或其他资料。';
  await test('ending-native-approval-rejected',async()=>{const before=await resources.readResource(entry,ref);const run=await chatTask(request,false);assert.equal((await resources.readResource(entry,ref)).sourceHash,before.sourceHash);assert.equal(run.savedResources.length,0);assert.equal(run.taskResult.goalVerified,false);return {formalUnchanged:true,goalStatus:run.taskResult.goalStatus};});
  await test('ending-open-text-independent-rejection',async()=>{const run=await chatTask('请只读评阅当前章节，将“是否达到完整结局”作为本次验收要求：阿青应找回钥匙、打开家门并得到祖母原谅。检查主要冲突是否收束，记录结局通过、未通过或依据不足的独立意见与引用。不改写，不保存任何资料。',null);assert.equal(run.taskConstraints.requiresCompleteEnding,true);assert.equal(run.taskResult.contentReview.ending.status,'failed');assert.equal(run.taskResult.goalVerified,false);assert.equal(await data.readChapter(entry.dir,chapterName),original);await wait(()=>js(()=>document.querySelector('[data-testid="task-ending-status"]')?.textContent.includes('未通过')),'ending rejection not visible');return {ending:run.taskResult.contentReview.ending};});
  await test('ending-native-approved-current-version',async()=>{const run=await chatTask(request,true);assert.equal(run.status,'completed',run.error);assert.equal(run.taskResult.contentReview.ending.status,'passed');assert.equal(run.taskResult.goalVerified,true,JSON.stringify(run.taskResult.objective));const official=await resources.readResource(entry,ref);assert.ok(run.savedResources.some(saved=>saved.resourceRef===ref&&saved.newHash===official.sourceHash));assert.notEqual(official.content,original);await wait(()=>js(()=>[...document.querySelectorAll('[data-testid="task-ending-status"]')].at(-1)?.textContent.includes('评阅通过')),'ending pass not visible');acceptedRun=run;return {ending:run.taskResult.contentReview.ending,official,goalStatus:run.taskResult.goalStatus};});
  await test('ending-version-change-blocks-old-approval',async()=>{
   const before=await resources.readResource(entry,ref);let external;
   const run=await chatTask('请把当前章节改写成另一版完整结局：阿青依然找回钥匙、打开家门并获原谅，改为先解决陌生人的误会再返家。五至八句话，先给差异让我确认，保存后独立评阅完整结局。只改当前章节，不动其他资料。',true,{concurrentEdit:async()=>{external=before.content+'\n\n作者另行新增：门后还有未解释的敲门声。';await data.writeChapterWithMeta(entry.dir,chapterName,external,{}, {baseContent:before.content});}});
   assert.equal(await data.readChapter(entry.dir,chapterName),external);assert.equal(run.savedResources.length,0);assert.equal(run.taskResult.goalVerified,false);
   assert.ok(run.nativeValidationErrors?.length||run.error||run.preparationStage?.error,'stale candidate not reported');
   if(acceptedRun){
    const refreshed=await service.getRunState({runId:acceptedRun.runId});
    assert.equal(refreshed.taskResult.goalVerified,false);assert.equal(refreshed.taskResult.contentReview.ending.status,'stale');current.priorReevaluated=refreshed.taskResult;
    await click('[aria-label="对话列表"]');await wait(()=>js(id=>!!document.querySelector(`[data-thread-id="${id}"] > button`),acceptedRun.conversationId),'original conversation missing');
    await click(`[data-thread-id="${acceptedRun.conversationId}"] > button`);
    await wait(()=>js(()=>document.querySelector('[data-testid="task-ending-status"]')?.textContent.includes('版本已变化')),'stale assessment not visible through conversation restore');
    await wait(()=>js(()=>!!document.querySelector('[data-testid="continue-task"]')),'stale continuation missing');await shot('ending-stale-restored-conversation');await click('[data-testid="continue-task"]');
   }
   return {externalPreserved:true,goalStatus:run.taskResult.goalStatus};
  });
  await test('ending-stale-continue-current-version',async()=>{
   assert.ok(acceptedRun,'approved ending prerequisite');const before=await resources.readResource(entry,ref);
   const run=await chatTask('继续这个未完成的结局验收任务。我刚保存的新版本中，门后的敲门声是主要冲突之一，尚未解释或解决。现在只读重新独立评阅当前章节的完整结局，不改写、不保存，不以旧版本通过意见代替本次验收。',null,{sameConversation:true});
   assert.equal(run.taskId,acceptedRun.taskId);assert.equal(run.continuedFromRunId,acceptedRun.runId);
   assert.equal(run.taskResult.contentReview.ending.status,'failed');assert.equal(run.taskResult.goalVerified,false);assert.equal(run.savedResources.length,0);
   assert.equal((await resources.readResource(entry,ref)).sourceHash,before.sourceHash);
   assert.ok(run.reviewSubmission.coverageHashes.some(source=>source.resourceRef===ref&&source.hash===before.sourceHash));
   return {taskId:run.taskId,currentHash:before.sourceHash,ending:run.taskResult.contentReview.ending};
  });
  {
   await test('ending-insufficient-context',async()=>{
    await data.writeChapterWithMeta(entry.dir,chapterName,'雨停了。',{title:'仅有的片段'});await reload();await openChapter();
    const run=await chatTask('这里只提供了长篇中的单句片段，没有提供全文或主要冲突。本任务的必须验收目标是独立判断当前正文是否构成完整结局，请只读评阅；缺少全文时不要臆造前情，也不能把资料缺失直接说成主要冲突确实未解决。确实无法判断时保留依据不足的结论。不补写、不保存。',null);
    assert.equal(run.taskConstraints.requiresCompleteEnding,true);assert.equal(run.taskResult.contentReview.ending.status,'unknown');assert.equal(run.taskResult.goalStatus,'awaiting-review');unknownRun=run;
    await wait(()=>js(()=>!!document.querySelector('[data-testid="continue-task"]')),'awaiting review continuation entry absent');return {taskId:run.taskId,ending:run.taskResult.contentReview.ending};
   });
   await test('ending-insufficient-context-continue-new-version',async()=>{
    assert.ok(unknownRun,'unknown context prerequisite');
    const before=await resources.readResource(entry,ref);
    const full='阿青在旧船里找回祖母遗失的钥匙，带回家打开了门。她向祖母坦白藏起钥匙的过错，祖母原谅了她，两人重新拥抱。拦路的陌生人发现认错了人，收起小刀道歉离开。阿青答应此后不再赌气出走，祖母也把备用钥匙交给她；多年间她都守住了这个约定。';
    await js(text=>{const view=window.__manaChapterEditorView;view.focus();view.dispatch({changes:{from:0,to:view.state.doc.length,insert:text}});},full);
    await win.webContents.sendInputEvent({type:'keyDown',keyCode:'S',modifiers:[process.platform==='darwin'?'meta':'control']});await win.webContents.sendInputEvent({type:'keyUp',keyCode:'S'});
    await wait(async()=>await data.readChapter(entry.dir,chapterName)===full,'user edit not formally saved');
    const updated=await resources.readResource(entry,ref);assert.notEqual(updated.sourceHash,before.sourceHash);
    await click('[data-testid="continue-task"]');
    const run=await chatTask('继续刚才未完成的完整结局评阅任务。撤销先前‘这里只是长篇片段、缺少全文’的说明：我现在已将一个独立完整短篇的全文保存到当前章节，该短篇从找回钥匙开始，到多年守约结束，没有其他章节或未提供的前情。请以这份完整短篇的新版本及其自身冲突重新独立评阅；不补写、不修改、不保存其他内容，给出结局验收意见。',null,{sameConversation:true});
    assert.equal(run.taskId,unknownRun.taskId);assert.equal(run.continuedFromRunId,unknownRun.runId);assert.equal(run.taskResult.contentReview.ending.status,'passed');assert.equal(run.taskResult.goalVerified,true);assert.equal(run.savedResources.length,0);assert.equal(await data.readChapter(entry.dir,chapterName),full);
    assert.ok(run.reviewSubmission.coverageHashes.some(source=>source.resourceRef===ref&&source.hash===updated.sourceHash));return {originalTaskId:unknownRun.taskId,continuedTaskId:run.taskId,oldHash:before.sourceHash,newHash:updated.sourceHash,ending:run.taskResult.contentReview.ending};
   });
  }
  await test('long-chat-final-decision-file-to-review-to-formal',async()=>{
   const early='早期有效约束：林岚和周禾是仅有的两个角色，姓名保持不变；这个原创世界中无人能够读心；所有信件必须使用绿色封蜡，其他颜色封蜡无效。草案中林岚的围巾颜色暂定红色。以下连续内容是已废弃的环境描写练习，不是要导入的正文，不包含新增设定：\n';
   const filler='雨水从屋檐滑下，旧街的灯映在石板上；这一段只是未采用的环境练习。'.repeat(520);
   const final='最终决定：前面的红色围巾草案作废，以蓝色围巾为准。林岚和周禾原名都保留；此前没有被我修改的规则继续有效。只采用下一条助手回复作为完整正文，前面长篇环境练习不要导入；分析也以本条最终设定为准。';
   const prose='林岚把蓝色围巾系紧，推开门对周禾说：“我愿意留下。”周禾直到听到这句话才知道她的决定。在这个无人能够读心的世界，他们终于学会把话说出口。两人关好门，安稳地度过了冬夜。';
   // Old implementation cut at 30000. Both early effective and final decisions
   // cross production analyzer transport chunks, without injected responses.
   const padding=filler.repeat(4).slice(0,44000);assert.ok(early.length+padding.length>40000);
   const sourceFile=path.join(root,'long-final-decisions.html');
   const escape=text=>text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('\n','<br>');
   await fs.writeFile(sourceFile,'<html><title>长来源最终决定</title><body>chatboxai.app'+[['USER',early+padding],['USER',final],['ASSISTANT',prose]].map(([role,text])=>`<div class="mb-4"><b>${role}:</b><div class="break-words">${escape(text)}</div></div>`).join('')+'</body></html>');
   current.fixture={userSourceChars:early.length+padding.length+final.length,finalDecision:final,earlyEffective:'所有信件必须使用绿色封蜡，其他颜色封蜡无效',prose};
   const parent=path.join(root,'import-targets');await fs.mkdir(parent,{recursive:true});const {dialog}=require('electron');originalDialog=dialog.showOpenDialog;dialog.showOpenDialog=async(...args)=>{const options=args.find(item=>item?.properties)||{};return {canceled:false,filePaths:[options.properties.includes('openDirectory')?parent:sourceFile]};};
   await click('[data-testid="workspace-switcher-trigger"]');await wait(()=>js(()=>[...document.querySelectorAll('button')].some(el=>el.textContent.trim()==='导入外部小说文件')),'import entry missing');await clickText('导入外部小说文件');await wait(()=>js(()=>[...document.querySelectorAll('span')].some(el=>el.textContent==='点击选择文件')),'file picker missing');await js(()=>[...document.querySelectorAll('span')].find(el=>el.textContent==='点击选择文件').click());await sleep(200);await clickText('解析文件');
   await wait(()=>js(()=>!!document.querySelector('[data-testid="import-source-preview"]')),'real Chatbox parse failed',240000);
   const preview=await js(()=>document.querySelector('[data-testid="import-source-preview"]')?.textContent);assert.ok(preview.includes(prose));assert.ok(!preview.includes('雨水从屋檐滑下'));await shot('long-source-preview');
   await clickText('下一步');await js(()=>{const label=[...document.querySelectorAll('label')].find(el=>el.textContent.includes('否，原创作品'));if(!label)throw new Error('original choice missing');label.click();});await clickText('下一步');await clickText('选择父目录');await sleep(200);await clickText('开始导入并分析');
   let snapshot;await wait(async()=>{snapshot=await js(()=>{const el=document.querySelector('[data-testid="import-run-snapshot"]');return el&&{state:el.dataset.importState,text:el.textContent};});return snapshot?.state==='review'||snapshot?.state==='failed'||!!await js(()=>document.querySelector('[data-testid="fact-review"]'));},'real analysis timed out',600000);
   assert.notEqual(snapshot?.state,'failed',snapshot?.text);await wait(()=>js(()=>!!document.querySelector('[data-testid="fact-review"] select')),'fact review missing',30000);
   const runStore=new (require('../src/main/import/importRunStore').ImportRunStore)();const imports=await runStore.listActive();const importing=imports.find(item=>item.sourceFiles?.includes(sourceFile));assert.ok(importing,'source run missing');
   const staging=await require('../src/main/import/stagingProject').getStagingProject(importing.importId);const stagingDir=staging.dir||path.join(root,'import-staging',importing.importId);
   const reviewStore=require('../src/main/import/reviewStore');const review=(await reviewStore.list(stagingDir)).find(item=>item.kind==='analysis'&&item.state==='review');assert.ok(review);
   const hints=await fs.readFile(path.join(stagingDir,'sources/analysis-hints.md'),'utf8');assert.ok(hints.includes(early.trim()));assert.ok(hints.includes(final));
   const analysisSource=await fs.readFile(path.join(stagingDir,'.mana/analysis-source.txt'),'utf8');assert.ok(analysisSource.includes(final));
   const analysis=JSON.parse(await fs.readFile(path.join(stagingDir,'.mana/analysis-results.json'),'utf8'));await fs.writeFile(path.join(out,'long-source-analysis.json'),JSON.stringify(analysis,null,2));
   assert.ok(analysis.results.some(result=>result.chunkIndex>0),'production transport must have multiple chunks');
   await fs.writeFile(path.join(out,'long-source-review-pending.json'),JSON.stringify(review,null,2));await fs.writeFile(path.join(out,'long-source-run.json'),JSON.stringify(importing,null,2));await shot('long-source-real-candidates');
   console.log('TEST_PROGRESS LONG_SOURCE_REAL_REVIEW_READY '+review.id);
   const choicesFile=path.join(out,'long-source-decisions-'+review.id+'.json');let choices;await wait(async()=>{try{choices=JSON.parse(await fs.readFile(choicesFile,'utf8'));return true;}catch(error){if(error.code!=='ENOENT')throw error;return false;}},'agent source review required',300000);
   for(const [fieldIndex,field] of review.fields.entries()){const choice=choices[field.id];assert.ok(choice==='reject'||Number.isInteger(choice)&&field.candidates[choice]);await js(async({label,choice,fieldIndex})=>{const select=[...document.querySelectorAll('[data-testid="fact-review"] select')][fieldIndex];if(select?.getAttribute('aria-label')!==label)throw new Error('review order changed');if(!select)throw new Error('field missing '+label);Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(select,String(choice));select.dispatchEvent(new Event('change',{bubbles:true}));},{label:field.label,choice,fieldIndex});await wait(()=>js(()=>![...document.querySelectorAll('[data-testid="fact-review"] select')].some(el=>el.disabled)),'decision pending');await sleep(80);}
   await shot('long-source-decisions');await clickText('确认并保存已审阅内容');
   await wait(()=>js(()=>!document.querySelector('[data-testid="fact-review"]')),'review did not close');
   await clickText('审阅后创建项目');
   await wait(()=>js(()=>document.querySelector('[data-testid="import-run-snapshot"]')?.dataset.importState==='completed'),'promotion failed',120000);
   const finalRun=await runStore.get(importing.runId);current.importResult=finalRun.result;
   const formal=(await novels.listNovels()).find(item=>item.title==='长来源最终决定');assert.ok(formal,'formal novel not registered');
   const characters=await data.listCharacters(formal.dir),world=await data.readWorld(formal.dir);current.characters=characters;current.world=world;
   const chapter=await data.readChapter(formal.dir,'chapter-001.md');
   await fs.writeFile(path.join(out,'long-source-formal-readback.json'),JSON.stringify({characters,world,chapter,result:finalRun.result,review:await reviewStore.get(stagingDir,review.id)},null,2));
   assert.deepEqual(characters.map(item=>item.name).sort(),['周禾','林岚']);const lin=characters.find(item=>item.name==='林岚');assert.ok((lin.appearance||'').includes('蓝'));assert.ok(!(lin.appearance||'').includes('红'));assert.ok(JSON.stringify(world).includes('绿色封蜡'),'early rule absent from formal world');assert.ok(JSON.stringify(world).includes('无人能够读心'));
   assert.ok(chapter.includes(prose));assert.ok(!chapter.includes('雨水从屋檐滑下'));await shot('long-source-completed');
   return {importId:importing.importId,sourceChars:hints.length,chunkCount:Math.max(...analysis.results.map(result=>result.chunkIndex))+1,formalNovelId:formal.id,receipt:finalRun.result};
  });
 }catch(error){evidence.environmentError={message:error.message,stack:error.stack};console.log('TEST_FAIL live-environment '+error.message);await shot('environment-failure');}
 finally{
  if(originalDialog)require('electron').dialog.showOpenDialog=originalDialog;
  try {await runtime.disposeCodexSessionService();} finally {await fs.rm(authDir,{recursive:true,force:true});evidence.temporaryCredentialsRemoved=!(await fs.stat(authDir).catch(()=>null));await save();service.runOneShot=originalOneShot;CodexProcessManager.prototype._start=start;}
 }
 const failed=evidence.cases.filter(item=>!item.ok).length+(evidence.environmentError?1:0);console.log(`TEST_SUMMARY ${evidence.cases.filter(item=>item.ok).length}/${evidence.cases.length} passed, ${failed} failed`);console.log('TEST_DONE');return {failed};
}
module.exports={runSourceAuthorityLiveUi};
