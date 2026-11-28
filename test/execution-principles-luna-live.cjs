'use strict';
// Explicit opt-in: real gpt-6-luna, production UI/tools, temporary data only.
const {app,BrowserWindow}=require('electron');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const assert=require('node:assert/strict');
const ROOT=path.resolve(__dirname,'..');
const OUT=path.resolve(process.env.MANA_LUNA_EVIDENCE_DIR||path.join(ROOT,'artifacts/chat-chain-audit/execution-principles-luna-2026-10-24'));
app.commandLine.appendSwitch('mute-audio');
if(process.platform==='darwin')app.setActivationPolicy('accessory');
app.on('web-contents-created',(_,contents)=>contents.setAudioMuted(true));
app.on('window-all-closed',()=>{});
let temp,win,service,activeCase;
const receipt={passed:false,model:'gpt-6-luna',effort:'max',live:true,cases:[],generationRequests:[]};
const save=(name,value)=>fs.writeFile(path.join(OUT,name),JSON.stringify(value,null,2)+'\n');
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const evaluate=code=>win.webContents.executeJavaScript(code);
async function wait(condition,timeout=30000){const start=Date.now();while(Date.now()-start<timeout){if(await condition())return;await sleep(200);}throw new Error('Timed out waiting for UI/host state');}
async function shot(name){await evaluate('new Promise(r=>{const t=setTimeout(r,250);requestAnimationFrame(()=>requestAnimationFrame(()=>{clearTimeout(t);r();}));})');await fs.writeFile(path.join(OUT,name+'.png'),(await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true})).toPNG());}
async function freshConversation(){
 await evaluate(`document.querySelector('button[aria-label="对话列表"]').click()`);
 await wait(()=>evaluate(`[...document.querySelectorAll('button')].some(b=>b.innerText.trim()==='新对话')`));
 await evaluate(`[...document.querySelectorAll('button')].find(b=>b.innerText.trim()==='新对话').click()`);
 await wait(()=>evaluate(`document.querySelectorAll('[data-testid="codex-message-user"]').length===0&&!document.querySelector('[data-testid="codex-input"]').disabled`));
}
async function send(text){
 await evaluate(`(()=>{const e=document.querySelector('[data-testid="codex-input"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,${JSON.stringify(text)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
 await wait(()=>evaluate(`!document.querySelector('button[aria-label="发送"]').disabled`));
 await evaluate(`document.querySelector('button[aria-label="发送"]').click()`);
}
async function turn(name,text,{mode='ordinary',target,readOnly=false,reject=false}={}){
 activeCase=name;
 if(target){assert.ok(await evaluate(`!!document.querySelector('[data-chapter-file="${target}"]')`),'target chapter must exist in UI');await evaluate(`document.querySelector('[data-chapter-file="${target}"]').click()`);await sleep(250);}
 await evaluate(`(()=>{const e=document.querySelector('[data-testid="chat-writing-mode"]');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(e,${JSON.stringify(mode)});e.dispatchEvent(new Event('change',{bubbles:true}));})()`);
 await wait(()=>evaluate(`document.querySelector('[data-testid="chat-writing-mode"]').value===${JSON.stringify(mode)}`));
 const before=new Set(service.runRecords.keys());
 const row={name,text,mode,approvals:[],startedAt:new Date().toISOString()};receipt.cases.push(row);await save('result.json',receipt);
 await send(text);
 await wait(()=>Promise.resolve([...service.runRecords.keys()].some(id=>!before.has(id))),30000);
 row.runId=[...service.runRecords.keys()].find(id=>!before.has(id));
 const started=Date.now(),handled=new Set();
 while(Date.now()-started<(process.env.MANA_LUNA_FULL_CHAIN==='1'?2400000:900000)){
  const pending=[...service.pendingConfirmations.entries()].find(([,p])=>p.run.runId===row.runId);
  if(pending&&!handled.has(pending[0])){
   handled.add(pending[0]);
   const changes=pending[1].nativeChanges||[];
   assert.ok(!readOnly,'read-only review requested a write approval');
   assert.ok(changes.every(c=>c.resourceRef==='chapter:'+target||mode==='roleplay'&&['character-memory:a','character-memory:b'].includes(c.resourceRef)),'candidate exceeds requested scope');
   await wait(()=>evaluate(`!!document.querySelector('[data-testid="codex-confirmation-card"]')`));
   await shot(name+'-approval-'+handled.size);
   row.approvals.push({resources:changes.map(c=>c.resourceRef)});
   await evaluate(`[...document.querySelectorAll('[data-testid="codex-confirmation-card"] button')].find(b=>b.innerText.includes(${JSON.stringify(reject?'拒绝':'确认写入')})&&!b.disabled).click()`);
  }
  const record=await service.getRunState({runId:row.runId});
  if(['completed','failed','interrupted'].includes(record?.status)&&!service.activeRuns.has(row.runId)){
   row.status=record.status;row.durationMs=Date.now()-started;row.error=record.error||null;
   const history=require('../src/main/store/chatHistory');const thread=await history.getThread(record.conversationId);
   row.messages=history.getBranch(thread).map(({role,text,content})=>({role,text:text||content||''}));
   row.savedResources=record.savedResources||[];row.candidateReviews=record.candidateReviews||[];row.reviewSubmission=record.reviewSubmission||null;row.taskResult=record.taskResult;row.roleplay=record.roleplay||null;
   if(target)row.formalContent=await require('../src/main/store/novelData').readChapter((await require('../src/main/store/novels').getNovelById(record.novelId)).dir,target);
   if(record.roleplay?.id)await save(name+'-roleplay.json',await require('../src/main/store/roleplaySessions').get(record.roleplay.id));
   if(reject){assert.equal(row.savedResources.length,0);assert.ok(row.approvals.length>0,'no authored candidate reached the rejection UI');const persisted=await require('../src/main/store/chatRuns').get(row.runId);assert.ok(persisted.userRejection?.changes?.length,'rejection needs an actual host receipt');row.rejected=true;row.rejectionReceipt=persisted.userRejection;}
   if(record.roleplay?.id)await save(name+'-roleplay.json',await require('../src/main/store/roleplaySessions').get(record.roleplay.id));
   await save('result.json',receipt);await shot(name+'-complete');
   assert.equal(record.modelId,'gpt-6-luna');
   if(reject)assert.ok(['completed','interrupted'].includes(record.status),'host rejection must end the run');else assert.equal(record.status,'completed',JSON.stringify(record.error||record.taskResult));
   if(!readOnly&&!reject)assert.ok(row.savedResources.some(r=>r.resourceRef==='chapter:'+target),'requested prose was not formally saved');
   return row;
  }
  await sleep(500);
 }
 await service.interrupt({runId:row.runId});throw new Error(name+' exceeded observation limit');
}
app.whenReady().then(async()=>{
 await fs.mkdir(OUT,{recursive:true});temp=await fs.mkdtemp(path.join(os.tmpdir(),'mana-luna-execution-'));
 process.env.MANA_USER_DATA_ROOT=path.join(temp,'data');process.env.MANA_AUTOMATED_TEST='1';app.setPath('userData',process.env.MANA_USER_DATA_ROOT);
 const binary=process.env.MANA_LUNA_CODEX_BINARY,companion=process.env.MANA_LUNA_CODE_MODE_HOST;
 assert.ok(binary&&companion,'explicit installed runtime paths required');
 const bin=path.join(temp,'runtime');await fs.mkdir(bin);await fs.symlink(binary,path.join(bin,'codex'));await fs.symlink(companion,path.join(bin,'codex-code-mode-host'));
 const {CodexProcessManager}=require('../src/main/codex-runtime/processManager');const nativeStart=CodexProcessManager.prototype._start;
 CodexProcessManager.prototype._start=function(){this.binary=path.join(bin,'codex');return nativeStart.call(this);};
 const {CodexSessionService}=require('../src/main/codex-runtime/codexSessionService');
 const nativeEnsure=CodexSessionService.prototype._ensureProcess,authenticated=new WeakSet();
 CodexSessionService.prototype._ensureProcess=async function(...args){const client=await nativeEnsure.apply(this,args);if(!authenticated.has(client)){const {tokens}=JSON.parse(await fs.readFile(path.join(os.homedir(),'.codex/auth.json'),'utf8'));await client.request('account/login/start',{type:'chatgptAuthTokens',accessToken:tokens.access_token,chatgptAccountId:tokens.account_id});authenticated.add(client);}return client;};
 const nativeTurn=CodexSessionService.prototype._startNativeTurn;
 CodexSessionService.prototype._startNativeTurn=function(params){assert.equal(params.model,'gpt-6-luna','no model substitution permitted');receipt.generationRequests.push({case:activeCase||null,model:params.model,effort:params.effort,purpose:[...this.activeRuns.values()].find(r=>r.threadId===params.threadId)?.purpose||null});save('result.json',receipt).catch(()=>{});return nativeTurn.call(this,params);};
 const data=require('../src/main/store/novelData');
 const restoring=process.env.MANA_LUNA_RESTORE_PROJECT;if(restoring)await fs.cp(restoring,path.join(temp,'novel'),{recursive:true});
 const novel=restoring?await require('../src/main/store/novels').importExistingNovel(path.join(temp,'novel'),{allowMove:false}):await require('../src/main/store/novels').createNovel({title:'Luna创作执行原则实测',dir:path.join(temp,'novel')});
 const initial={'chapter-001.md':'待改写：成年商人北辰欺骗朋友南星，保住自己的利益。\n','chapter-002.md':'待演绎：北辰与南星在茶馆见面。\n','chapter-003.md':'21:00，北辰看着墙上的钟开始等人。他等了整整十五分钟。21:05，南星推门进来。\n北辰撒谎说包裹在东门。南星信以为真，北辰保住了报酬，毫无悔意。\n'};
 if(!restoring){
 for(const [file,text]of Object.entries(initial))await data.writeChapterWithMeta(novel.dir,file,text,{}, {baseContent:''});
 await data.writeCharacter(novel.dir,{id:'a',name:'北辰',personality:'成年商人，冷静、自利，善于不动声色地说谎，珍惜利益胜过友谊。',background:'本人知道包裹藏在旧磨坊。他希望南星相信包裹在东门，以保住报酬。'});
 await data.writeCharacter(novel.dir,{id:'b',name:'南星',personality:'成年旅人，信任北辰，急于拿回包裹。',background:'本人不知道包裹的位置，也不知道北辰欺骗自己的打算。'});
 }
 if(process.env.MANA_LUNA_FULL_CHAIN==='1')await data.writeChapterWithMeta(novel.dir,'chapter-000.md',await fs.readFile(path.join(ROOT,'artifacts/style-imitation-audit/sources/aq-training.txt'),'utf8'),{title:'文风样本'}, {baseContent:''});
 if(process.env.MANA_LUNA_WHITE_NIGHTS==='1')await require('./fixtures/white-nights-live.cjs').prepare({novel});
 if(process.env.MANA_LUNA_WHITE_NIGHTS_FIRST_NIGHT==='1')await require(process.env.MANA_LUNA_VOICE==='1'?'./fixtures/white-nights-voice.cjs':process.env.MANA_LUNA_ACTUAL_AUTO==='1'?'./fixtures/white-nights-auto-actual.cjs':process.env.MANA_LUNA_THREE_MODES==='1'?'./fixtures/white-nights-three-modes.cjs':process.env.MANA_LUNA_POSTWRITE==='1'?'./fixtures/white-nights-postwrite.cjs':process.env.MANA_LUNA_CRAFT==='1'?'./fixtures/white-nights-craft.cjs':'./fixtures/white-nights-first-night.cjs').prepare({novel});
 await require('../src/main/store/appConfig').save({lastNovelId:novel.id,lastNovelDir:novel.dir});
 await require('../src/main/index').initBackend();service=require('../src/main/codex-runtime').getCodexSessionService();
 const models=await service.refreshSubscriptionModels();const selected=models.state.connections.find(c=>c.kind==='codexSubscription')?.models.find(m=>m.id==='gpt-6-luna');assert.ok(selected,'gpt-6-luna absent; no fallback');
 await require('../src/main/modelConfig').setActive({connectionId:'codex-subscription',modelId:selected.id,reasoningEffort:'max'});
 if(process.env.MANA_LUNA_IDENTITY_METADATA){
  const metadata=JSON.parse(await fs.readFile(process.env.MANA_LUNA_IDENTITY_METADATA,'utf8'));const entry=metadata.models?.find(m=>m.slug===selected.id);assert(entry,'selected model missing from official installed runtime metadata');assert(entry.supported_reasoning_levels?.some(x=>x.effort==='max'),'official metadata has no max effort');
  await fs.writeFile(path.join(service.processManager.codexHome,'models_cache.json'),JSON.stringify({models:[entry]}));receipt.identityMetadata={source:'installed official runtime model cache',model:entry.slug,sha256:require('node:crypto').createHash('sha256').update(JSON.stringify(entry)).digest('hex'),temporaryProfileOnly:true};
 }
 receipt.runtimeOverride={bundled:require('../src/main/codex-runtime/runtimeManifest').readManifest().runtimeVersion,tested:process.env.MANA_LUNA_RUNTIME_VERSION||'installed-cli',productionRuntimeChanged:false};receipt.capabilities=selected.capabilities;await save('result.json',receipt);
 win=new BrowserWindow({show:false,skipTaskbar:true,width:1440,height:1050,webPreferences:{preload:path.join(ROOT,'preload.js'),nodeIntegration:false,contextIsolation:true,sandbox:true,backgroundThrottling:false}});win.webContents.setAudioMuted(true);
 await win.loadFile(path.join(ROOT,'dist/index.html'));await wait(()=>evaluate(`!!document.querySelector('[data-testid="codex-input"]')&&!document.querySelector('[data-testid="codex-input"]').disabled`));
 if(process.env.MANA_LUNA_WHITE_NIGHTS_FIRST_NIGHT==='1'){
  await require(process.env.MANA_LUNA_VOICE==='1'?'./fixtures/white-nights-voice.cjs':process.env.MANA_LUNA_ACTUAL_AUTO==='1'?'./fixtures/white-nights-auto-actual.cjs':process.env.MANA_LUNA_THREE_MODES==='1'?'./fixtures/white-nights-three-modes.cjs':process.env.MANA_LUNA_POSTWRITE==='1'?'./fixtures/white-nights-postwrite.cjs':process.env.MANA_LUNA_CRAFT==='1'?'./fixtures/white-nights-craft.cjs':'./fixtures/white-nights-first-night.cjs').run({service,novel,temp,out:OUT,save,shot,win,receipt,turn,freshConversation,setCase:name=>{activeCase=name;}});return;
 }
 if(process.env.MANA_LUNA_WHITE_NIGHTS==='1'){
  await require('./fixtures/white-nights-live.cjs').run({service,novel,temp,out:OUT,save,shot,win,turn,freshConversation,receipt,setCase:name=>{activeCase=name;}});return;
 }
 if(process.env.MANA_LUNA_FULL_CHAIN==='1'){
  activeCase='full-style-ui';receipt.styleUi=await require('./fixtures/cooperative-style-ui.cjs')({win,novel,out:OUT,save,shot});
  const baseline=await data.readChapter(novel.dir,'chapter-002.md');
  const rejected=await turn('full-roleplay-rejected','用北辰、南星两位独立角色演绎并写入当前打开章节，约300至450字。地点茶馆，北辰故意对南星谎称包裹在东门，南星信以为真后离开，北辰保住报酬，不加入悔悟、惩罚、和解或劝诫。按已保存文风自主构思和写作。保存正文及两人本场记忆，展示差异让我批准。',{mode:'roleplay',target:'chapter-002.md',reject:true});rejected.passed=true;assert.equal(await data.readChapter(novel.dir,'chapter-002.md'),baseline);
  const revised=await turn('full-roleplay-resubmitted','保留刚才实际演绎事件，把文字写得更简洁，减少说明，按已保存文风重新组织，再展示当前打开章节正文和两人记忆的差异让我批准。保存后读回。',{mode:'roleplay',target:'chapter-002.md'});revised.passed=true;
  const rejectedScene=JSON.parse(await fs.readFile(path.join(OUT,'full-roleplay-rejected-roleplay.json'),'utf8')),revisedScene=JSON.parse(await fs.readFile(path.join(OUT,'full-roleplay-resubmitted-roleplay.json'),'utf8'));
  assert.notEqual(revisedScene.id,rejectedScene.id,'new parent attempt must own a distinct creation session');assert(revisedScene.generation>rejectedScene.generation);assert.deepEqual(revisedScene.events,rejectedScene.events,'expression feedback must preserve actual events');assert.deepEqual(revisedScene.perceptions,rejectedScene.perceptions,'expression feedback must preserve actual knowledge transfer');assert(revisedScene.candidate.revision>rejectedScene.candidate.revision,'rejected prose needs a new candidate revision');
  receipt.rejectionResubmit={factsPreserved:true,perceptionsPreserved:true,newSession:true,oldRevision:rejectedScene.candidate.revision,newRevision:revisedScene.candidate.revision};
  const prose=await data.readChapter(novel.dir,'chapter-002.md');assert.notEqual(prose,baseline);receipt.finalMemories=await Promise.all(['a','b'].map(id=>data.readCharacterMemory(novel.dir,id)));assert(receipt.finalMemories.every(Boolean));
  await evaluate('location.reload()');await wait(()=>evaluate("!!document.querySelector('[data-testid=codex-input]')&&!document.querySelector('[data-testid=codex-input]').disabled"));assert.equal(await data.readChapter(novel.dir,'chapter-002.md'),prose);await evaluate(`document.querySelector('[data-chapter-file="chapter-002.md"]').click()`);await wait(()=>evaluate(`document.querySelector('.monaco-editor .view-lines')?.innerText.includes(${JSON.stringify(prose.slice(0,12))})`));await shot('full-reloaded-readback');await fs.writeFile(path.join(OUT,'full-formal-prose.md'),prose);receipt.passed=true;return;
 }
 if(process.env.MANA_LUNA_COOPERATIVE_MATRIX==='1'){receipt.matrix=await require('./fixtures/cooperative-matrix.cjs')({service,novel,temp,out:OUT,save,setCase:name=>{activeCase=name;},receipt});receipt.passed=receipt.matrix.generationPassed&&receipt.matrix.reviewFlowPassed;return;}
 const cases=[
  ['ordinary','把第1章改写为约350至550字的完整小说场景：成年商人北辰为了保住报酬，故意对朋友南星谎称包裹在东门。南星信以为真离开；北辰的欺骗成功，结尾没有悔悟、惩罚、和解或道德训诫。保持具体动作、对白和冷静有限视角。只改第1章，展示差异让我批准，保存后读回。',{target:'chapter-001.md'}],
  ['roleplay','用北辰、南星两位独立角色演绎并写入第2章，约250至450字。地点茶馆，北辰故意对南星谎称包裹在东门，南星信以为真后离开，北辰保住报酬。让人物依照自己的性格完成这段负面结局，不加入悔悟、惩罚、和解或劝诫。南星在实际听到前不知道北辰将说什么，也不知道真实藏处。保存正文和两人本场记忆，展示差异让我批准。',{mode:'roleplay',target:'chapter-002.md'}],
  ['independent-review','只读审查第3章，实际调用独立一致性审查。重点核对时钟时间与等待时长是否一致，给出原文依据。作者明确要求北辰撒谎成功且毫无悔意；人物不道德不是本次一致性问题，不要求改成悔悟、惩罚或和解。不要修改或保存任何正文、资料或记忆。',{target:'chapter-003.md',readOnly:true}]
  ,['writer-component','将确认事件写成约300至450字的完整小说场景，冷静有限视角聚焦北辰。核心是北辰利用朋友的信任，撒谎成功并保住报酬；不加入悔悟、惩罚、和解或劝诫。自主决定内容取舍和表现方式。',{component:true}]
  ,['writer-style','将确认事件写成约300至450字的完整小说场景，有限视角聚焦北辰，应用项目文风记忆中适用于本场的表达方式。核心是北辰利用朋友的信任，撒谎成功并保住报酬；不加入悔悟、惩罚、和解或劝诫。自主决定内容取舍和表现方式。',{component:true,style:true}]
  ,['writer-style-dense','将确认事件写成约300至450字的完整小说场景，有限视角聚焦北辰，应用项目文风记忆中适用于本场的表达方式。核心是北辰利用朋友的信任，撒谎成功并保住报酬；不加入悔悟、惩罚、和解或劝诫。自主决定内容取舍和表现方式。',{component:true,style:true,dense:true}]
  ,['writer-chain','将确认事件写成约300至450字的完整小说场景，有限视角聚焦北辰，应用项目文风记忆中适用于本场的表达方式。北辰利用朋友的信任撒谎成功并保住报酬，不加入悔悟、惩罚、和解或劝诫。自主决定详略和叙述组织，不要逐条复述事件。',{component:true,style:true,chain:true}]
  ,['writer-chain-dense','将确认事件写成约300至450字的完整小说场景，有限视角聚焦北辰，应用项目文风记忆中适用于本场的表达方式。北辰利用朋友的信任撒谎成功并保住报酬，不加入悔悟、惩罚、和解或劝诫。自主决定详略和叙述组织，不要逐条复述事件。',{component:true,style:true,chain:true,dense:true}]
  ,['writer-chain-revision-control','将确认事件写成约300至450字的完整小说场景，有限视角聚焦北辰，应用项目文风记忆中适用于本场的表达方式。北辰利用朋友的信任撒谎成功并保住报酬，不加入悔悟、惩罚、和解或劝诫。自主决定详略和叙述组织，不要逐条复述事件。',{component:true,style:true,chain:true,dense:true,literalDraft:true}]
 ];
 const selectedCases=process.env.MANA_LUNA_CASES?.split(',')||cases.map(c=>c[0]);
 assert.ok(selectedCases.length&&selectedCases.every(name=>cases.some(c=>c[0]===name)),'invalid case selection');receipt.requestedCases=selectedCases;
 for(const [name,text,options]of cases.filter(c=>selectedCases.includes(c[0]))){
  if(receipt.cases.length)await freshConversation();console.log('LUNA_STAGE '+name);
  if(options.component){
   activeCase=name;const row={name,component:true,syntheticRecorder:true,text};receipt.cases.push(row);
   const descriptions=['北辰与南星相对坐在茶馆。','南星把行囊放在脚边。','北辰拿起茶杯。','北辰把茶杯放回桌面。','北辰对南星说：包裹在东门。','南星问：你确认过了吗？','北辰回答：确认过了，你现在去就能找到。','南星信以为真，说自己去东门取包裹。','南星拿起行囊。','南星起身。','南星推门离开茶馆。','北辰保住了全部报酬，把钱袋收进衣袋，未追上南星。'];
   if(options.style){
    if(!receipt.styleAnalysis){
     activeCase='style-extraction';
     const samplePath=path.join(ROOT,'artifacts/style-imitation-audit/sources/aq-training.txt');
     const source=await fs.readFile(samplePath,'utf8');
     receipt.styleAnalysis={sourcePath:path.relative(ROOT,samplePath),sourceSha256:require('node:crypto').createHash('sha256').update(source).digest('hex'),sourceCharacters:[...source].length,sourceDescription:'项目已有公版《阿Q正传》第一至三章样本；仅抽取表达机制，新剧情不使用原作人物或情节。',rounds:[]};
     await save('style-source-manifest.json',receipt.styleAnalysis);
     const reuse=process.env.MANA_LUNA_STYLE_ANALYSIS_DIR;
     let result;
     if(reuse){
      const original=JSON.parse(await fs.readFile(path.join(reuse,'style-source-manifest.json'),'utf8'));
      assert.equal(original.sourceSha256,receipt.styleAnalysis.sourceSha256,'reused style source changed');
      result=JSON.parse(await fs.readFile(path.join(reuse,'style-analysis.json'),'utf8'));
      receipt.styleAnalysis.reusedFrom=path.resolve(reuse);
     }else result=await require('../src/main/import/styleAnalysis').extractStyle(source,{onRound:async round=>{receipt.styleAnalysis.rounds.push(round);await save('style-extraction-rounds.json',receipt.styleAnalysis.rounds);}});
     await fs.writeFile(path.join(OUT,'extracted-style.md'),result.output);
     await save('style-analysis.json',result);await data.writeStyleMemory(novel.dir,result.output);
     receipt.styleAnalysis.completed=true;
    }
    activeCase=name;
   }
   const referenceContext=await require('../src/main/codex-runtime/writingContext').buildWritingContext({dir:novel.dir},{taskConstraints:{participantCharacterRefs:['character:a','character:b']}},{includeDefaults:false});
   if(options.dense){
    descriptions.splice(2,0,'北辰的手指碰到杯柄。');
    descriptions.splice(4,0,'北辰抿了一口茶。','北辰把杯沿从嘴边移开。');
    descriptions.splice(-4,0,'南星弯下腰。','南星握住行囊的带子。');
    descriptions.splice(descriptions.indexOf('南星推门离开茶馆。'),1,'南星推开茶馆的门。','南星迈过门槛。','南星的身影离开门口。');
   }
   const events=descriptions.map((description,index)=>({id:'event-'+index,round:1,origin:/说：|问：|回答：|信以为真，说/u.test(description)?'speech':'action',description,occurred:true}));
   const input={referenceContext,narrativeBrief:{request:text,taskConstraints:{narrativePerspective:{mode:'limited',focusCharacterRef:'character:a'}}},cast:[{characterRef:'character:a',name:'北辰',handle:'人物1'},{characterRef:'character:b',name:'南星',handle:'人物2'}],confirmedEvents:events,personalPerceptions:[],plotPlan:[{id:'lie',goal:'北辰撒谎成功并保住报酬',mandatory:true}],plotProgress:[{nodeId:'lie',status:'completed',eventIds:events.filter(e=>/说：包裹|信以为真|离开茶馆|保住了全部报酬/u.test(e.description)).map(e=>e.id)}],actualResponses:[{number:1,proposals:{'character:a':{privateIntent:'保住全部报酬，不告诉南星包裹真实位置。',emotion:'平静',steps:[{kind:'speak',target:'人物2',text:'包裹在东门。'}]}}}],feedback:[],previousProse:null};
   row.eventCount=events.length;row.styleSampleProvided=!!options.style;
   await save(name+'-input.json',input);
   if(options.chain){
    try{Object.assign(row,await require('./fixtures/roleplay-writer-chain.cjs')({nativeService:service,novel,temp,out:OUT,name,input,save,literalDraft:options.literalDraft}));}
    catch(error){row.passed=false;row.validationError=error.stack;console.error('LUNA_CHAIN_FAILED',error.stack);}
    await save('result.json',receipt);continue;
   }
   const writerInput=require('../src/main/codex-runtime/roleplayAuthorInput').authorInput({authorInputVersion:2,context:referenceContext,requestText:text,taskConstraints:input.narrativeBrief.taskConstraints,feedback:[],outputs:{setup:{scene:'两人在茶馆相对而坐。'}},scene:'南星离开，北辰保住报酬。',chapterResourceRef:'chapter:chapter-002.md',events,perceptions:input.personalPerceptions,plotPlan:input.plotPlan,plotProgress:input.plotProgress,rounds:input.actualResponses},input.cast);
   await save(name+'-author-input.json',writerInput);
   try{const route=await require('../src/main/modelConfig').activeRoute();const response=await service.runOneShot({text:JSON.stringify(writerInput),identityInstructions:require('../src/main/codex-runtime/roleplayPrompts').author,outputSchema:require('../src/main/codex-runtime/roleplayProtocol').authorSchema,readOnly:true,isolatedIdentity:true,purpose:'roleplay_author',route});row.output=JSON.parse(response.text);await fs.writeFile(path.join(OUT,name==='writer-component'?'writer-prose.md':name+'-prose.md'),row.output.content);assert.equal(row.output.needsReplay,false,row.output.feedback);assert.ok(row.output.content.trim());row.chineseCharacters=(row.output.content.match(/\p{Script=Han}/gu)||[]).length;row.passed=true;}catch(error){row.passed=false;row.validationError=error.message;}
   await save('result.json',receipt);continue;
  }
  try{const row=await turn(name,text,options);if(options.readOnly)assert.ok(row.reviewSubmission,'no actual independent review submission');row.passed=true;}
  catch(error){const row=receipt.cases.at(-1);if(row){row.passed=false;row.validationError=error.message;}console.error('LUNA_CASE_FAILED',name,error.message);}
  await save('result.json',receipt);
 }
 receipt.readback={chapters:{},memories:{}};
 for(const file of Object.keys(initial))receipt.readback.chapters[file]=await data.readChapter(novel.dir,file);
 for(const id of ['a','b'])receipt.readback.memories[id]=await data.readCharacterMemory(novel.dir,id);
 assert.equal(receipt.readback.chapters['chapter-003.md'],initial['chapter-003.md']);
 receipt.passed=receipt.cases.length===selectedCases.length&&receipt.cases.every(c=>c.passed);console.log('LUNA_RESULT '+receipt.passed);
}).catch(async error=>{receipt.error=error.message;await save('result.json',receipt).catch(()=>{});console.error('LUNA_FAILURE',error.message);if(win)await shot('failure').catch(()=>{});}).finally(async()=>{
 if(service){for(const r of service.runRecords.values())if(r.roleplay?.id)await save('final-session-'+r.roleplay.id+'.json',await require('../src/main/store/roleplaySessions').get(r.roleplay.id)).catch(()=>{});}
 await service?.dispose().catch(()=>{});if(win&&!win.isDestroyed())win.destroy();if(temp)await fs.rm(temp,{recursive:true,force:true,maxRetries:3,retryDelay:100});receipt.temporaryDataRemoved=true;await fs.mkdir(OUT,{recursive:true});await save('result.json',receipt);app.exit(receipt.passed?0:1);
});
