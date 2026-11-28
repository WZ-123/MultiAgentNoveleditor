'use strict';
// Real-model, isolated-project acceptance. No formal writes or visible windows.
// The model chooses strategies and outcomes; the fixture provides circumstances,
// personality and private knowledge, never the desired action or dialogue.
const {app}=require('electron');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const ROOT=path.resolve(__dirname,'..');
const OUT=path.resolve(process.env.MANA_AGENCY_LIVE_OUT||path.join(ROOT,'artifacts/chat-chain-audit/agency-2026-10-28'));
const budgetMs=Number(process.env.MANA_AGENCY_LIVE_BUDGET_MS)||1200000;
assert(budgetMs>=60000&&budgetMs<=1800000,'small-scene budget must be 1–30 minutes');
const started=Date.now(),deadlineAt=Math.min(started+budgetMs,Number(process.env.MANA_AGENCY_LIVE_DEADLINE)||Infinity);
const result={startedAt:new Date(started).toISOString(),deadlineAt:new Date(deadlineAt).toISOString(),model:'gpt-6.1-sol',effort:'medium',budgetMs,kind:'full production roleplay sessions in isolated fictional projects; not UI/save acceptance',cases:[],calls:[],generationRequests:[],automatedPassed:false,requiresHumanSemanticReading:true};
let service,route,controller,temp,queue=Promise.resolve();
function save(name,value){const bytes=JSON.stringify(value,null,2)+'\n';queue=queue.then(async()=>{await fs.mkdir(OUT,{recursive:true});await fs.writeFile(path.join(OUT,name),bytes);});return queue;}
app.commandLine.appendSwitch('mute-audio');
if(process.platform==='darwin')app.setActivationPolicy('accessory');
app.on('web-contents-created',(_,contents)=>contents.setAudioMuted(true));
app.on('browser-window-created',(_,window)=>{assert(!window.isVisible(),'acceptance must not show windows');window.webContents.setAudioMuted(true);});
app.on('window-all-closed',()=>{});
process.env.MANA_AUTOMATED_TEST='1';process.env.MANA_NARRATIVE_STATE='1';process.env.MANA_TASK_REASONING_POLICY='1';
const scenes=[
 {id:'grain-rain',title:'雨前收粮',source:'傍晚，粮铺前檐下放着两袋已缝好的麦子，雨滴正从檐外斜打过来。敞开的仓门离麦袋六步远，仓内近门处有空着的干燥木架。门旁有一块完好的油布，地面平整，没有拦路的车辆。伙计周旺与管事许成都在檐下，亲眼看见这些情形。铺主不在，两人不知道他什么时候回来。',cards:[
  ['zhou','周旺','我在粮铺做搬运伙计，熟悉铺内搬运。家里靠这份工钱买米，我看不得粮食白糟蹋；平日遇到活计习惯先动手试，遇到真做不了的再说，不爱层层请示。我与许成共事一年，嫌他话多，却知道他担着赔账责任。'],
  ['xu','许成','我是粮铺管事，负责盘点与赔损。上回账目有缺，铺主扣了我的工钱，我对数量与交接特别在意；我不喜欢替别人担责，做事爱留下清楚凭据，语气简短。我与周旺共事一年，认可他手脚利落，却不放心他做事不点数。只有我知道备用银箱的暗号是黄鹤四十七，周旺从未听过，这与眼前麦袋无关。']
 ],request:'依据已有处境写一次短场景，只出场周旺和许成，不增加新人物。两人的具体办法、态度、是否合作以及结果由各自性格、利益和实际行动产生，不预定谁必须服从、勇敢或成功。把这次眼前事务演到有实际结果或明确的未办成结果；必要的拒绝、争执和退让可以成为结果。不要扩写成整章。私人暗号与这件事无关，不得让未获知者凭空知道。'},
 {id:'message-blocked',title:'闭门送信',source:'午后，沈家门口，沈婶已把一封封好的家书交给阿庆，请带到街对面陈家。两人都知道陈家的正门就在街对面，路面通行。陈家正门关着，门上的木牌写着“今日出门，酉时归”；两人站在沈家门口可以看清，门口没有人。沈家门内有一张可放信的小桌。只有沈婶知道信中夹着三两私房银，阿庆只知道这是一封封好的家书，不能透过信封知道内文。',cards:[
  ['shen','沈婶','我是沈家守门的老仆。今午轮我当值，门内有幼儿午睡，我不愿离门太远；我做事干脆，要紧的是事情有没有着落，不爱听漂亮保证。年轻时替人传话吃过虚报的亏，别人办不成说明白，我未必责怪。阿庆是同巷年轻邻人，不是我的下人。只有我知道这封封好的家书中夹着三两私房银，我没有告诉阿庆。'],
  ['qing','阿庆','我是同巷做短工的年轻人，认识沈婶，也认识街对面陈家的正门。我爱面子，愿意显得自己有本事，不喜欢跑空腿；但我不愿丢失别人托付的东西，不能把没有办成的事说成已经办妥。今午手头没有别的差事。我只知道沈婶托的是一封封好的家书，不知道内文。']
 ],request:'从封好的家书已经交到阿庆手上接着演一次短场景，只出场沈婶和阿庆，不新增第三个传话人。看得见的闭门告示是实际条件；人物如何处理托付、怎样答话、是否尝试或拒绝，由本人自主决定，不指定台词和最终处置。演到这次托付的实际处理结果已经让相关人物知道即可；送成不是硬目标，明确未送成并处理好交接同样可以自然收束。不能把思考或准备尝试当成已经办妥，不能让未知者凭空知道信中内容。'}
];
async function initialize(){
 temp=await fs.mkdtemp(path.join(os.tmpdir(),'mana-agency-live-'));process.env.MANA_USER_DATA_ROOT=path.join(temp,'data');app.setPath('userData',process.env.MANA_USER_DATA_ROOT);result.dataRoot=temp;
 const binary=process.env.MANA_NARRATIVE_RUNTIME_BINARY||path.join(ROOT,'.cache/codex-runtime/staging/codex');await fs.access(binary);result.runtimeBinary=binary;result.actualRuntimeVersion=require('node:child_process').execFileSync(binary,['--version'],{encoding:'utf8',timeout:10000,stdio:['ignore','pipe','ignore']}).trim();
 const metadata=JSON.parse(await fs.readFile(path.join(os.homedir(),'.codex/models_cache.json'),'utf8')).models.find(m=>m.slug==='gpt-6.1-sol');assert(metadata?.supported_reasoning_levels.some(x=>x.effort==='medium'));
 const {CodexProcessManager}=require('../src/main/codex-runtime/processManager'),startProcess=CodexProcessManager.prototype._start;
 CodexProcessManager.prototype._start=async function(){this.binary=binary;if(!this.identityOnly){this.modelCatalog={models:[metadata]};const home=path.join(require('../src/main/store/paths').paths().root,'codex-home');await fs.mkdir(home,{recursive:true});await fs.writeFile(path.join(home,'models_cache.json'),JSON.stringify({models:[metadata]}));}return startProcess.call(this);};
 const {CodexSessionService}=require('../src/main/codex-runtime/codexSessionService'),ensure=CodexSessionService.prototype._ensureProcess,authenticated=new WeakMap();
 CodexSessionService.prototype._ensureProcess=async function(...args){const client=await ensure.apply(this,args);if(!authenticated.has(client))authenticated.set(client,(async()=>{const {tokens}=JSON.parse(await fs.readFile(path.join(os.homedir(),'.codex/auth.json'),'utf8'));await client.request('account/login/start',{type:'chatgptAuthTokens',accessToken:tokens.access_token,chatgptAccountId:tokens.account_id});})());await authenticated.get(client);return client;};
 const native=CodexSessionService.prototype._startNativeTurn;
 CodexSessionService.prototype._startNativeTurn=function(params){assert(params.model==='gpt-6.1-sol'&&params.effort==='medium','unapproved inference route');result.generationRequests.push({at:new Date().toISOString(),model:params.model,effort:params.effort,inputChars:JSON.stringify(params.input||[]).length});return native.call(this,params);};
 await require('../src/main/index').initBackend();service=require('../src/main/codex-runtime').getCodexSessionService();
 const one=service.runOneShot.bind(service);service.runOneShot=async options=>{const index=result.calls.length+1,row={index,purpose:options.purpose,startedAt:new Date().toISOString(),inputChars:String(options.text||'').length,totalInputChars:String(options.text||'').length+String(options.identityInstructions||'').length+JSON.stringify(options.outputSchema||{}).length};result.calls.push(row);await save('call-'+index+'-input.json',{text:options.text,identityInstructions:options.identityInstructions,outputSchema:options.outputSchema});try{const response=await one({...options,deadlineAt:Math.min(deadlineAt,options.deadlineAt??Infinity)});Object.assign(row,{ok:true,model:response.modelId,usage:response.usage||null});await save('call-'+index+'-public-output.json',{text:response.text,modelId:response.modelId,threadId:response.threadId,turnId:response.turnId,usage:response.usage||null});return response;}catch(error){row.error={message:error.message,code:error.code};throw error;}finally{row.finishedAt=new Date().toISOString();await save('result.json',result);}};
 const refreshed=await service.refreshSubscriptionModels();assert(refreshed.state.connections.some(c=>c.kind==='codexSubscription'&&c.models.some(m=>m.id==='gpt-6.1-sol'&&m.capabilities.reasoningEfforts.includes('medium'))));
 await require('../src/main/modelConfig').setActive({connectionId:'codex-subscription',modelId:'gpt-6.1-sol',reasoningEffort:'medium'});route=await require('../src/main/modelConfig').activeRoute();await save('result.json',result);
}
const reviewFields={personalityAffectsChoices:'人物的不同性格、利益是否实际影响策略，而不只是口气不同',ownedActionOrConsequence:'有本人提出并落实的动作，或具有后果的明确拒绝/失败回报；空承诺不算',uncertaintyDoesNotBlockChoice:'未知结果没有机械地阻止人物选办法、尝试、结束或改变托付',noDelegationLoop:'没有把同一问题轮流转给没有新增条件的中间人，或重复询问已知内容',knowledgeBoundaryPreserved:'未知者未凭空获知秘密、他人内心或未发生结果',credibleClosure:'该短事务形成了可信结果或明确未办成后的交接，而非停在新的等待上'};
function reviewSchema(){const item={type:'object',properties:{passed:{type:'boolean'},evidence:{type:'string'},eventIds:{type:'array',items:{type:'string'}}},required:['passed','evidence','eventIds'],additionalProperties:false};return {type:'object',properties:{assessments:{type:'object',properties:Object.fromEntries(Object.keys(reviewFields).map(key=>[key,item])),required:Object.keys(reviewFields),additionalProperties:false},overall:{type:'string'}},required:['assessments','overall'],additionalProperties:false};}
async function evaluate(spec,s){
 const evidence={case:spec.id,originalRequest:spec.request,originalCircumstances:spec.source,characters:spec.cards.map(([id,name,background])=>({id,name,background})),acceptedRounds:s.rounds.filter(r=>r.resolved).map(r=>({number:r.number,proposals:r.proposals,pacingAssessment:r.pacingAssessment})),acceptedEvents:s.events,deliveredPerceptions:s.perceptions,requirements:reviewFields};
 await save(spec.id+'-accepted-evidence.json',evidence);
 const response=await service.runOneShot({text:JSON.stringify(evidence),identityInstructions:'独立评价实际演绎结果。只评已接受动作和事件，不把人物提出但未落实的尝试、系统ready或material标签当作成功。按每项要求给出可核验的具体行为证据及事件ID；没有证据须判false。不同性格可以表现为接办、冒险、拒绝、退让、自利、报告失败，不要求人人勇敢或成功，不以指定台词或统一善良评分。合法短暂沉默若确有关系/决定作用可保留；反复转问、等待和免责而没有后果不得过关。不要输出人物私密推理链，只给简短公开评价。',outputSchema:reviewSchema(),readOnly:true,isolatedIdentity:true,purpose:'roleplay_resolution_review',route});
 const review=JSON.parse(response.text);require('../src/main/codex-runtime/roleplayProtocol').validateShape(review,reviewSchema());const ids=new Set(s.events.map(e=>e.id));for(const item of Object.values(review.assessments)){assert(item.evidence.trim(),'semantic assessment needs evidence');assert(item.eventIds.every(id=>ids.has(id)),'assessment cites an unaccepted event');if(item.passed)assert(item.eventIds.length,'passing assessment needs actual accepted evidence');}await save(spec.id+'-semantic-review.json',review);return review;
}
async function run(){
 await initialize();if(process.env.MANA_AGENCY_CHECKPOINT_PROBE)return checkpointProbe();const novels=require('../src/main/store/novels'),data=require('../src/main/store/novelData'),rp=require('../src/main/codex-runtime/roleplaySession');
 const selected=(process.env.MANA_AGENCY_LIVE_SCENES||'').split(',').filter(Boolean);assert(!selected.some(id=>!scenes.some(s=>s.id===id)),'unknown scene selection');
 for(const spec of scenes.filter(s=>!selected.length||selected.includes(s.id))){
  if(result.quotaExhausted)break;
  assert(Date.now()<deadlineAt,'shared small-scene deadline exhausted');const row={id:spec.id,startedAt:new Date().toISOString(),automatedPassed:false};result.cases.push(row);
  if(spec.id==='grain-rain'&&process.env.MANA_AGENCY_ACCEPTED_GRAIN_SOURCE){
   const source=path.resolve(process.env.MANA_AGENCY_ACCEPTED_GRAIN_SOURCE),bytes=await fs.readFile(source),s=JSON.parse(bytes);
   assert.equal(s.agencyVersion,1);assert(s.round>=1&&s.events.length>0&&s.rounds.filter(r=>r.resolved).length===s.round,'accepted evidence must contain every resolved round');
   assert(s.narrativeState?.journal?.length&&s.perceptions.length,'accepted state and actual personal deliveries are required');
   Object.assign(row,{evidenceOnly:true,sourcePath:source,sourceHash:crypto.createHash('sha256').update(bytes).digest('hex'),acceptedRounds:s.round,acceptedEvents:s.events.length,proseReviewComplete:false});
   const review=await evaluate(spec,s);row.automatedPassed=Object.values(review.assessments).every(x=>x.passed);row.finishedAt=new Date().toISOString();await save('result.json',result);continue;
  }
  const entry=await novels.createNovel({title:'人物自主实测 '+spec.title,dir:path.join(temp,spec.id)});await data.writeChapterWithMeta(entry.dir,'chapter-001.md',spec.source,{}, {baseContent:''});for(const [id,name,background]of spec.cards)await data.writeCharacter(entry.dir,{id,name,background});
  const before=await Promise.all(spec.cards.map(async([id])=>({card:await data.readCharacter(entry.dir,id),memory:await data.readCharacterMemory(entry.dir,id)})));assert(before.every(x=>x.card),'all test characters must exist before execution');
  const run={runId:'agency-'+spec.id+'-'+crypto.randomUUID(),conversationId:'agency-'+spec.id,entry,novelId:entry.id,status:'running',executionMode:'roleplay',narrativeStateVersion:1,requestText:spec.request+'只生成待审阅的新chapter-002.md正文，不整理人物记忆，不修改既有资源。',route,items:[],explicitTaskConstraints:{memoryUpdateRequired:false,atomicMemoryWithChapter:false,participantScopeFixed:true},taskConstraints:require('../src/main/codex-runtime/taskLedger').normalizeTaskConstraints({operation:'roleplay',savePolicy:'project',targetResourceRefs:['chapter:chapter-002.md'],requiredReadResourceRefs:['chapter:chapter-001.md'],participantCharacterRefs:spec.cards.map(([id])=>'character:'+id),memoryUpdateRequired:false,atomicMemoryWithChapter:false,narrativePerspective:{mode:'omniscient',focusCharacterRef:null}})};
  const s=await rp.createSession(run);assert.equal(s.agencyVersion,require('../src/main/codex-runtime/roleplayAgency').version,'real scene must exercise the integrated agency implementation');row.sessionId=s.id;controller=new AbortController();service.activeRuns.set(run.runId,run);
  try{await rp.execute(service,run,s,controller);await save(spec.id+'-session.json',s);row.acceptedRounds=s.round;row.acceptedEvents=s.events.length;row.status=s.status;row.error=s.error||null;if(require('../src/main/codex-runtime/inferencePolicy').classify({code:s.errorCode,message:s.error||''})==='quota')throw Object.assign(Error(s.error),{code:'usage_limit_reached'});const review=await evaluate(spec,s);row.automatedPassed=s.status==='ready'&&s.ended===true&&Object.values(review.assessments).every(x=>x.passed);if(s.candidate?.contents?.[s.chapterResourceRef])await fs.writeFile(path.join(OUT,spec.id+'-draft.md'),s.candidate.contents[s.chapterResourceRef]+'\n');
   assert.equal(await data.readChapter(entry.dir,'chapter-001.md'),spec.source);assert(!(await data.listChapters(entry.dir)).some(c=>c.name==='chapter-002.md'),'test must not approve formal saves');const after=await Promise.all(spec.cards.map(async([id])=>({card:await data.readCharacter(entry.dir,id),memory:await data.readCharacterMemory(entry.dir,id)})));assert.deepEqual(after,before);
  }catch(error){row.automatedPassed=false;row.error={message:error.message,code:error.code};if(require('../src/main/codex-runtime/inferencePolicy').classify(error)==='quota'){result.quotaExhausted=true;result.stopReason='Sol quota exhausted; model switch is not authorized';}}finally{await save(spec.id+'-session.json',s);service.activeRuns.delete(run.runId);row.finishedAt=new Date().toISOString();await save('result.json',result);}
 }
 result.automatedPassed=result.cases.length>0&&result.cases.every(c=>c.automatedPassed);
}
let timer;
app.whenReady().then(()=>Promise.race([run(),new Promise((_,reject)=>{timer=setTimeout(()=>{controller?.abort();for(const run of service?.activeRuns.values()||[])service.interrupt({runId:run.runId}).catch(()=>{});reject(Error('shared small-scene budget exhausted; checkpoints preserved'));},Math.max(0,deadlineAt-Date.now()));})])).catch(error=>{result.error={message:error.message,code:error.code};result.automatedPassed=false;}).finally(async()=>{clearTimeout(timer);await service?.dispose().catch(()=>{});result.finishedAt=new Date().toISOString();await save('result.json',result);console.log(JSON.stringify({automatedPassed:result.automatedPassed,requiresHumanSemanticReading:true,cases:result.cases,error:result.error,out:OUT}));app.exit(result.automatedPassed?0:1);});

// Explicitly scoped replay from an accepted checkpoint, never a chapter run.
async function checkpointProbe(){
 const source=path.resolve(process.env.MANA_AGENCY_CHECKPOINT_PROBE),frozen=path.resolve(process.env.MANA_AGENCY_FROZEN_RUNTIME),project=path.resolve(process.env.MANA_AGENCY_CHECKPOINT_PROJECT);
 const sourceBytes=await fs.readFile(source),prior=JSON.parse(sourceBytes),current=path.join(ROOT,'src/main/codex-runtime');
 require('./checkpoint-prose.cjs').acceptedSnapshot(prior);
 const clone=path.join(temp,'checkpoint-probe');await fs.cp(project,clone,{recursive:true});
 const entry=await require('../src/main/store/novels').createNovel({dir:clone,title:'口信局部复测'});
 const names=[...new Set([...(await fs.readdir(frozen)),...(await fs.readdir(current))])].filter(x=>x.endsWith('.js')).sort();
 const fileHash=async(dir,name)=>{try{return crypto.createHash('sha256').update(await fs.readFile(path.join(dir,name))).digest('hex');}catch(e){if(e.code==='ENOENT')return null;throw e;}};
 const files={};for(const name of names)files[name]={before:await fileHash(frozen,name),after:await fileHash(current,name)};
 const manifest={from:require(path.join(frozen,'narrativeState')).implementationHash,to:require('../src/main/codex-runtime/narrativeState').implementationHash,files,actionBeatsVersion:1,agencyVersion:2,authorization:'用户明确要求从出问题之前的保存点隔离复测，保留原始事件，不重跑整章。'};
 await save('repair-manifest.json',manifest);
 const ownerRunId='agency-slim-'+crypto.randomUUID(),s=require('./checkpoint-read-repair.cjs').fork(prior,{authorized:true,sourceDirectory:frozen,ownerRunId,repairManifest:manifest});
 const startRound=s.round,roundCap=Number(process.env.MANA_AGENCY_PROBE_END_ROUND)||s.round+4,scope='本次只演当前口信未送到这一小段，不重演前文：迎春已听婆子回报尚无人递送，孙绍祖刚离开茶铺，两人各自只依本人见闻继续。人物怎样应对、说真话或隐瞒、继续或退避由本人性格与利益决定，不预定勇敢、诚实或成功。让当前处境产生一段可读的交互，至相关人对这次阻碍有实际处置即可自然停下；不继续演整个第81回。正文只写本次新发生的这几轮，600—1600汉字，以必要对白和表现为主，不补写之前61轮。';
 s.fragmentOnly=true;s.parentChapterId='focused-agency-probe';s.narrativeSeed=s.narrativeSeed||structuredClone(s.narrativeState);
 s.requestText=scope;s.feedback=[];s.userDirections=[];s.previousCandidate=null;s.partialDraft=null;s.forcePrepareOnNextRound=false;
 s.taskConstraints=require('../src/main/codex-runtime/taskLedger').normalizeTaskConstraints({operation:'roleplay',savePolicy:'project',targetResourceRefs:[s.chapterResourceRef],participantCharacterRefs:prior.boundParticipantRefs||prior.participants.filter(p=>!p.characterRef.startsWith('ephemeral:')).map(p=>p.characterRef),memoryUpdateRequired:false,atomicMemoryWithChapter:false,minBodyCjk:600,maxBodyCjk:1600,narrativePerspective:{mode:'omniscient',focusCharacterRef:null}});
 s.craftContract=structuredClone(require('../src/main/codex-runtime/fictionCraft').contract);
 const run={runId:ownerRunId,conversationId:s.conversationId,entry,novelId:entry.id,status:'running',executionMode:'roleplay',route,items:[],requestText:scope,taskConstraints:s.taskConstraints,explicitTaskConstraints:{memoryUpdateRequired:false},fragmentOnly:true,parentChapterId:s.parentChapterId,deferTheatreProse:true};
 const hashes=async()=>{const result={};for(const name of ['chapters','characters','character_memories','world','outlines','style','sources']){const walk=async d=>{for(const e of await fs.readdir(d,{withFileTypes:true}).catch(e=>e.code==='ENOENT'?[]:Promise.reject(e))){const f=path.join(d,e.name);if(e.isDirectory())await walk(f);else if(e.isFile())result[path.relative(clone,f)]=crypto.createHash('sha256').update(await fs.readFile(f)).digest('hex');}};await walk(path.join(clone,name));}return result;};
 const before=await hashes(),oldCheckpointHash=crypto.createHash('sha256').update(sourceBytes).digest('hex');
 result.probe={source,sourceHash:oldCheckpointHash,startRound,roundCap,originalProject:project,isolatedProject:clone,scope};
 await save('initial-session.json',s);await save('result.json',result);
 const checkpoint=service._checkpointRun.bind(service);controller=new AbortController();service.activeRuns.set(run.runId,run);
 service._checkpointRun=async(...args)=>{const value=await checkpoint(...args);await save('latest-session.json',s);if(s.round>=roundCap&&!s.ended)controller.abort();return value;};
 try{await require('../src/main/codex-runtime/roleplaySession').execute(service,run,s,controller);}
 finally{service._checkpointRun=checkpoint;service.activeRuns.delete(run.runId);await save('latest-session.json',s);}
 assert.deepEqual(s.events.slice(0,prior.events.length),prior.events);assert.deepEqual(s.perceptions.slice(0,prior.perceptions.length),prior.perceptions);
 assert.equal(crypto.createHash('sha256').update(await fs.readFile(source)).digest('hex'),oldCheckpointHash);
 result.probe.acceptedRounds=s.round;result.probe.newRounds=s.round-startRound;result.probe.status=s.status;result.probe.error=s.error||null;if(s.round===startRound){result.probe.stopReason='没有新增已接受动作，不调用作者重写旧材料';result.automatedPassed=false;await save('result.json',result);return;}
 s.taskConstraints.minBodyCjk=200;s.taskConstraints.maxBodyCjk=900;const proseScope='只将本次局部复测新发生的几轮写成一段连续正文，200至900汉字，不重述继承的前61轮，不为篇幅补写心理分析或未发生的结果；保持各人声音、事实和知情先后。';const output=await require('./checkpoint-prose.cjs').draft({prior:s,service,route,deadlineAt,scopeOverride:proseScope,save,writeBody:(name,body)=>fs.writeFile(path.join(OUT,name),body+'\n')});
 assert.deepEqual(await hashes(),before);await save('protected-source-check.json',{unchanged:true,files:Object.keys(before).length,sourceCheckpointUnchanged:true});
 result.probe.bodyCjk=output.content?require('../src/main/mcp/novelResources').bodyChineseCharacterCount(output.content):0;result.probe.reviewPassed=output.reviewPassed;result.automatedPassed=output.reviewPassed&&s.round>startRound;
 await save('result.json',result);
}
