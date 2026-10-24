'use strict';
// Explicit opt-in real literary test. Every client stays hidden and muted.
// The source split is fixed before extraction; no plot/author prompt reaches actors.
const fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict');
const ROOT=path.resolve(__dirname,'../..');
const SOURCES=path.join(ROOT,'artifacts/chat-chain-audit/white-nights-2026-10-24/sources');
const REQUEST='用顾禾、文澜两位独立角色演绎并写入当前打开章节，约600至900字，第一人称顾禾。旧档案室明天停用；今晚文澜来找母亲早年的一份工厂名册，为母亲办理手续，顾禾负责查档。顾禾私下希望她也珍惜这间档案室；文澜只求找到材料，不能预先知道顾禾的心思。让人物自己交谈和选择，场景在找到名册并完成交接后结束。不增加爱情、等候恋人或第三者归来情节。按已保存的文风自主组织正文，不搬样本中的人物、地名或句子。保存正文和两人本场记忆，展示差异供批准，保存后读回。';
module.exports.prepare=async function({novel}){
 const data=require('../../src/main/store/novelData');
 await data.writeChapterWithMeta(novel.dir,'chapter-000.md',await fs.readFile(path.join(SOURCES,'rong-training.txt'),'utf8'),{title:'中文文风提取样本'},{baseContent:await data.readChapter(novel.dir,'chapter-000.md').catch(()=>'')});
 await data.writeChapterWithMeta(novel.dir,'chapter-001.md',await fs.readFile(path.join(SOURCES,'rong-full.txt'),'utf8'),{title:'完整中文阅读材料'},{baseContent:await data.readChapter(novel.dir,'chapter-001.md')});
 await data.writeChapterWithMeta(novel.dir,'chapter-002.md','待写：旧档案室的最后一次查档。\n',{}, {baseContent:await data.readChapter(novel.dir,'chapter-002.md')});
 await data.writeChapterWithMeta(novel.dir,'chapter-003.md','',{}, {baseContent:await data.readChapter(novel.dir,'chapter-003.md')});
 await data.writeCharacter(novel.dir,{id:'a',name:'顾禾',personality:'成年档案员，热情而不善表达，习惯把偶然的关心看得很重；发现误会时怕难堪，有时解释反而更多。',background:'旧档案室明天停用，我负责最后一晚查档。文澜来寻找她母亲早年所在工厂的一份名册，为母亲办理手续。我很留恋这间档案室，私下希望她也珍惜它；我没把这心思告诉她。'});
 await data.writeCharacter(novel.dir,{id:'b',name:'文澜',personality:'成年办事员，直爽、急切，也会体谅别人；眼前的家事让她无心长谈。',background:'母亲办理手续缺少早年工厂名册的记录，我今晚来请档案员顾禾帮忙寻找。我知道母亲叫王秀芳，1986年在临江针织厂工作；这些线索尚未告诉顾禾。旧档案室明天停用。我急着找到名册；我并不知道顾禾留恋这里，也不知道他希望我如何看待档案室。'});
};
module.exports.run=async function({service,novel,temp,out,save,shot,win,turn,freshConversation,receipt,setCase}){
 const data=require('../../src/main/store/novelData'),profiles=require('../../src/main/import/styleProfile');
 assert.equal(win.isVisible(),false);assert.equal(win.webContents.isAudioMuted(),true);
 const route=await require('../../src/main/modelConfig').activeRoute();assert.equal(route.model.id,'gpt-6-luna');assert.equal(route.reasoningEffort,'max');
 receipt.calls=[];const nativeOneShot=service.runOneShot.bind(service);
 service.runOneShot=async o=>{const number=receipt.calls.length+1,start=Date.now(),row={number,purpose:o.purpose||null,isolatedIdentity:!!o.isolatedIdentity,startedAt:new Date().toISOString()};receipt.calls.push(row);await save('call-'+number+'-input.json',{text:o.text,identityInstructions:o.identityInstructions,purpose:o.purpose,isolatedIdentity:o.isolatedIdentity,readOnly:o.readOnly});try{const result=await nativeOneShot(o);row.durationMs=Date.now()-start;row.modelId=result.modelId;row.usage=result.usage||null;await save('call-'+number+'-output.json',result);return result;}catch(e){row.error=e.message;row.durationMs=Date.now()-start;throw e;}finally{await save('result.json',receipt);}};
 receipt.experiment={source:require('../../artifacts/chat-chain-audit/white-nights-2026-10-24/source-manifest.json'),criteria:['信息揭示','心理自我修正','对话中的关系变化','概述与停留','收束','事实与知情保真','原句与情节迁移'],scope:'real UI style review, full-source summary, real enactment and approved manuscript; paired writers reuse that actual recorder',monetaryCost:null,monetaryCostReason:'runtime does not expose billed money',limitations:['中文译文与隐藏标签不能证明训练集未见','一次真实场景，不代表跨场景稳定收益'],startedAt:new Date().toISOString()};await save('result.json',receipt);
 const reuse=process.env.MANA_LUNA_WHITE_NIGHTS_REUSE;
 if(reuse){
  const body=await fs.readFile(path.join(reuse,'full-style.md'),'utf8'),p=JSON.parse(await fs.readFile(path.join(reuse,'full-style-profile.json'),'utf8')),prior=JSON.parse(await fs.readFile(path.join(reuse,'result.json'),'utf8'));
  assert.equal(prior.styleUi.status,'passed');assert(p.sourceSnapshot.includes(await fs.readFile(path.join(SOURCES,'rong-training.txt'),'utf8')));
  await data.writeStyleMemory(novel.dir,profiles.attachProfile(body,p));receipt.styleUi={status:'reused-approved-version',reviewId:prior.styleUi.reviewId,sourceHash:p.sourceHash};receipt.experiment.reusedComponents={from:reuse,style:'exact approved body/profile, no new extraction or new UI approval claim',summary:'prior real full-source read and report retained',heldout:'prior zero-tool report retained'};
  await fs.writeFile(path.join(out,'full-style.md'),body);await save('full-style-profile.json',p);
 }else{
 setCase('white-nights-style-ui');receipt.styleUi=await require('./cooperative-style-ui.cjs')({win,novel,out,save,shot});
 }
 const style=await data.readStyleMemory(novel.dir),profile=profiles.readProfile(style);assert.equal(profile.status,'supported');
 if(!reuse){setCase('heldout-reading');
 const holdoutInput={style:profiles.contextProfile(style),heldout:await fs.readFile(path.join(SOURCES,'rong-heldout.txt'),'utf8'),task:'仅依据未参加提取的这部分文本，检验给定文风结论。逐条列出支持、需缩窄适用范围或不成立，给短逐字引文及对应结论ID；另列提取遗漏的表达机制。区分叙述者自我解释、人物意图和作者表达，不补原文以外信息。不要重写正式文风，不输出整篇复述。'};
 await save('heldout-input.json',holdoutInput);const started=Date.now();
 const check=await service.runOneShot({text:JSON.stringify(holdoutInput),identityInstructions:'你是独立阅读核对者，只处理宿主提供的材料，不使用工具或外部记忆。返回可读中文报告。',readOnly:true,isolatedIdentity:true,purpose:'roleplay_review',route});
 await save('heldout-response.json',{...check,durationMs:Date.now()-started});await fs.writeFile(path.join(out,'heldout-reading.md'),check.text);
 await freshConversation();
 const summary=await turn('white-nights-plot-summary','只读第1章的完整中文材料，概括剧情及人物心理、关系的变化，约600至900字。按实际叙事顺序区分当夜发生的事、人物追述和人物猜测；每个阶段附一处短原文依据。特别说明人物口头承诺与实际情感的错位、结尾是否足以证明此后人生得到改变。只依据实际读取的材料，不凭书名或记忆补全，不修改或保存任何资料。',{target:'chapter-001.md',readOnly:true});summary.passed=true;
 await fs.writeFile(path.join(out,'plot-summary.md'),summary.messages.filter(m=>m.role==='assistant').map(m=>m.text).join('\n\n'));}
 await freshConversation();const enacted=await turn('white-nights-roleplay',REQUEST,{mode:'roleplay',target:'chapter-002.md'});enacted.passed=true;
 const original=await require('../../src/main/store/roleplaySessions').get(enacted.roleplay.id);assert.equal(original.creationProtocolVersion,1);assert(original.events.length);assert(original.composition);assert(original.calls.some(c=>c.key?.startsWith('actor:'))||original.rounds.length);
 await fs.writeFile(path.join(out,'roleplay-formal-prose.md'),enacted.formalContent);
 await save('roleplay-formal-memories.json',await Promise.all(['a','b'].map(id=>data.readCharacterMemory(novel.dir,id))));
 receipt.formalReadback={proseHash:profiles.hash(enacted.formalContent),events:original.events.length,perceptions:original.perceptions.length,rounds:original.rounds.length,styleHash:profiles.hash(style),originalRequest:REQUEST};await save('result.json',receipt);
 win.webContents.reload();const js=code=>win.webContents.executeJavaScript(code);let t=Date.now();while(Date.now()-t<30000&&!await js("!!document.querySelector('[data-testid=codex-input]')&&!document.querySelector('[data-testid=codex-input]').disabled"))await new Promise(r=>setTimeout(r,200));
 assert.equal(await data.readChapter(novel.dir,'chapter-002.md'),enacted.formalContent);await js("document.querySelector('[data-chapter-file=\"chapter-002.md\"]').click()");await new Promise(r=>setTimeout(r,700));await shot('white-nights-reloaded-readback');
 // Component controls consume the actual event ledger. No simulated actors or memories.
 // These are draft comparisons, never advertised as additional approved UI runs.
 const rp=require('../../src/main/codex-runtime/roleplaySession'),runs=require('../../src/main/store/chatRuns');receipt.paired=[];
 const baselineChapter=original.context.sharedSources.find(s=>s.resourceRef==='chapter:chapter-002.md')?.content||'待写：旧档案室的最后一次查档。\n';
 await data.writeChapterWithMeta(novel.dir,'chapter-002.md',baselineChapter,{}, {baseContent:enacted.formalContent});
 for(const variant of [{style:false,architecture:'composition_writer',repeat:1},{style:false,architecture:'composition_writer',repeat:2},{style:true,architecture:'composition_writer',repeat:2},{style:true,architecture:'writer',repeat:1}]){
  const name=`paired-${variant.style?'style':'none'}-${variant.architecture}-${variant.repeat}`;setCase(name);await data.writeStyleMemory(novel.dir,variant.style?style:'');
  const run={runId:name,conversationId:name,novelId:novel.id,entry:novel,executionMode:'roleplay',creationProtocolVersion:1,creationArchitecture:variant.architecture,status:'running',route,items:[],requestText:REQUEST,explicitTaskConstraints:{memoryUpdateRequired:false,atomicMemoryWithChapter:false},taskConstraints:require('../../src/main/codex-runtime/taskLedger').normalizeTaskConstraints({...original.taskConstraints,targetResourceRefs:['chapter:chapter-002.md'],memoryUpdateRequired:false,atomicMemoryWithChapter:false})};
  run.workspace=await require('../../src/main/codex-runtime/nativeNovelWorkspace').syncNativeNovelWorkspace(novel,path.join(temp,name));run.workspaceRoot=run.workspace.root;
  const row={...variant,name,actualRecorderReused:true,formalSave:false,calls:[],startedAt:new Date().toISOString()};receipt.paired.push(row);
  const facade={activeRuns:new Map([[name,run]]),runRecords:new Map(),preparationControllers:new Map(),_emitEvent(){},_checkpointRun:async()=>runs.save({...run,entry:undefined,workspace:undefined,version:(run.version=(run.version||0)+1)}),async runOneShot(o){if(o.purpose==='roleplay_memory'||o.purpose==='roleplay_memory_guidance')throw Error('paired draft must not regenerate memories');const start=Date.now();const res=await service.runOneShot(o);row.calls.push({purpose:o.purpose,durationMs:Date.now()-start,usage:res.usage||null,modelId:res.modelId});await save(name+'-call-'+row.calls.length+'.json',{purpose:o.purpose,text:res.text,threadId:res.threadId,usage:res.usage||null});return res;}};
  const s=await rp.createSession(run);for(const key of ['chapterResourceRef','ended','round','participants','events','perceptions','rounds','plotPlan','plotProgress','scene'])s[key]=structuredClone(original[key]);s.outputs.setup=structuredClone(original.outputs.setup);
  // Only the already-recorded pre-scene personal views enter these controls.
  // Current on-disk memory hashes remain the source-conflict guards; no new
  // memories are asserted as part of the comparison or formally saved.
  s.context.actors=structuredClone(original.context.actors);row.contextUsesOriginalPreScenePersonalViews=true;
  // execute creates memories after prose; the comparison adapter returns the unchanged
  // already-real memory products rather than doing a new fictional memory inference.
  // Reuse the exact prior memory outputs through the invoke cache. They bind to
  // the unchanged personal views; no memory fixture or additional model call.
  for(const [key,value] of Object.entries(original.outputs))if(key.startsWith('memory:')||key.startsWith('memory-guidance:'))s.outputs[key]=structuredClone(value);
  try{await rp.execute(facade,run,s,new AbortController());row.status=s.status;row.error=s.error;row.passed=s.status==='ready';if(row.passed)await fs.writeFile(path.join(out,name+'.md'),s.candidate.contents[s.chapterResourceRef]);}catch(e){row.error=e.stack;row.passed=false;}
  await save(name+'-session.json',s);await save('result.json',receipt);
 }
 await data.writeStyleMemory(novel.dir,style);await data.writeChapterWithMeta(novel.dir,'chapter-002.md',enacted.formalContent,{}, {baseContent:baselineChapter});receipt.passed=receipt.cases.every(c=>c.passed)&&receipt.paired.every(c=>c.passed);receipt.experiment.finishedAt=new Date().toISOString();receipt.literaryDecision='manual_reading_pending';await save('result.json',receipt);
};
