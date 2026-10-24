'use strict';
// Explicit opt-in. All real calls use 6 Luna/max; the client stays hidden/muted.
const fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict');
const ROOT=path.resolve(__dirname,'../..');
const DIR=path.join(ROOT,'artifacts/chat-chain-audit/natural-fiction-2026-10-24');
const REQUEST='根据冻结记录，按记录写出第一夜的完整小说正文：幻想家的孤独自述、彼得堡夏日、城外漫游，以及运河岸初遇陌生姑娘、第一次交谈和约定再见。保留原作彼得堡背景、人物关系、先后、重要行为结果及知情范围。第一人称幻想家，姑娘的内心只能由言行推测。完整正文约5500至7500汉字（不含标点，含标点约7000至9000字符；原篇约6500汉字），不是摘要或剧情梗概；用人物实际说话推进交谈，不以旁白概括替换整场对白；用自主组织的场景、声音和对话形成阅读体验，不把记录逐条扩写。允许概述、合并同类细节，不能更改关键事实。两人本夜没有互通姓名，不称姑娘娜斯简卡；不知道她等待谁、年龄、家庭、房客、来信或后来剧情。她哭的原因保密至结束；不增加打人、接吻或爱情表白。区分叙述者想象、比喻、猜测、回忆与当夜实际事件，但用叙述语境体现，不把“这不是实际遇到谁”“不能断言人生改变”等验收说明写进正文。保留他当时的自信、幼稚、冲动、自我辩解与临时修正，不提前把他写成已经通透的旁观者。结尾停在分手后走整夜、期待明天；不证实其终身改变。遵循统一文风中适用的选择；没有文风资料时自主写作，不凭作者、书名或训练记忆补句、补情节。构思只是建议，可调整。不要照抄原译文，不输出报告、提纲或点评。本次只产生实验稿，不写人物记忆或正式保存。';
module.exports.prepare=async({novel})=>{
 const d=require('../../src/main/store/novelData');
 for(const [name,text]of Object.entries({'chapter-000.md':await fs.readFile(path.join(DIR,'style-training.txt'),'utf8'),'chapter-001.md':'','chapter-002.md':'','chapter-003.md':''}))await d.writeChapterWithMeta(novel.dir,name,text,{}, {baseContent:await d.readChapter(novel.dir,name).catch(()=>'')});
 await d.writeCharacter(novel.dir,{id:'a',name:'幻想家',personality:'本场只依据冻结记录，不补原作后续情节。',background:'成年男性，二十六岁，彼得堡独居八年，几乎没有熟人。'});
 await d.writeCharacter(novel.dir,{id:'b',name:'陌生姑娘',personality:'本场只依据幻想家亲见亲闻，不补后续身世。',background:'夜里在运河栏杆边哭泣，与叙述者尚未相识；哭泣缘由本场未知。'});
};
module.exports.run=async({service,novel,temp,out,save,win,receipt,setCase})=>{
 const data=require('../../src/main/store/novelData'),profiles=require('../../src/main/import/styleProfile'),rp=require('../../src/main/codex-runtime/roleplaySession');
 assert.equal(win.isVisible(),false);assert.equal(win.webContents.isAudioMuted(),true);
 const route=await require('../../src/main/modelConfig').activeRoute();assert.equal(route.model.id,'gpt-6-luna');assert.equal(route.reasoningEffort,'max');
 receipt.experiment={...require('../../artifacts/chat-chain-audit/natural-fiction-2026-10-24/source-manifest.json'),scope:'原作来源冻结事件，真实角色模式构思/writer组件；非自主角色重演、非用户批准保存整链',repetitions:1,tokenUsage:'仅记录运行时提供的数据；缺失为null',monetaryCost:null,startedAt:new Date().toISOString()};receipt.calls=[];receipt.variants=[];receipt.craftVersion=require('../../src/main/codex-runtime/fictionCraft').version;
 const native=service.runOneShot.bind(service);
 service.runOneShot=async o=>{assert.equal(o.route?.model?.id||route.model.id,'gpt-6-luna');assert.equal(o.route?.reasoningEffort||route.reasoningEffort,'max');const row={number:receipt.calls.length+1,purpose:o.purpose||null,isolatedIdentity:!!o.isolatedIdentity,startedAt:new Date().toISOString()};receipt.calls.push(row);const start=Date.now();await save('call-'+row.number+'-input.json',{text:o.text,identityInstructions:o.identityInstructions,purpose:o.purpose,isolatedIdentity:o.isolatedIdentity,outputSchema:o.outputSchema});try{const r=await native(o);row.durationMs=Date.now()-start;row.modelId=r.modelId;row.usage=r.usage||null;await save('call-'+row.number+'-output.json',r);return r;}catch(e){row.durationMs=Date.now()-start;row.error=e.message;throw e;}finally{await save('result.json',receipt);}};
 setCase('first-night-style-extraction');const training=await fs.readFile(path.join(DIR,'style-training.txt'),'utf8');
 const reused=process.env.MANA_FIRST_NIGHT_STYLE_REUSE;
 const extraction=reused?{output:await fs.readFile(path.join(reused,'style-memory.txt'),'utf8'),reusedFrom:reused}:await require('../../src/main/import/styleAnalysis').extractStyle(training,{onRound:r=>save('style-round-'+r.taskId+'-'+r.turnId+'.json',r)});
 if(reused)assert.equal(profiles.readProfile(extraction.output).profile.sourceSnapshot.trim(),training.trim());
 await save('style-extraction.json',extraction);const style=extraction.output;assert.equal(profiles.readProfile(style).status,'supported');
 await fs.writeFile(path.join(out,'style-memory.txt'),style);await fs.writeFile(path.join(out,'style.md'),profiles.readProfile(style).body);await save('style-profile.json',profiles.readProfile(style).profile);
 await data.writeChapterWithMeta(novel.dir,'chapter-000.md','',{}, {baseContent:await data.readChapter(novel.dir,'chapter-000.md')});
 const notes=JSON.parse(await fs.readFile(path.join(DIR,'verification-notes.json'),'utf8'));
 const facts=JSON.parse(await fs.readFile(path.join(DIR,'facts.json'),'utf8'));receipt.factsHash=profiles.hash(JSON.stringify(facts));receipt.styleHash=profiles.hash(style);await save('result.json',receipt);
 for(const variant of [{name:'no-style-writer',style:false,architecture:'writer'},{name:'style-writer',style:true,architecture:'writer'},{name:'style-composition-writer',style:true,architecture:'composition_writer'}]){
  setCase(variant.name);await data.writeStyleMemory(novel.dir,variant.style?style:'');
  const run={runId:'first-night-'+variant.name,conversationId:'first-night-'+variant.name,novelId:novel.id,entry:novel,executionMode:'roleplay',creationProtocolVersion:1,creationArchitecture:variant.architecture,status:'running',route,items:[],requestText:REQUEST,explicitTaskConstraints:{memoryUpdateRequired:false,atomicMemoryWithChapter:false},taskConstraints:require('../../src/main/codex-runtime/taskLedger').normalizeTaskConstraints({operation:'roleplay',writingMode:'roleplay',savePolicy:'project',participantCharacterRefs:['character:a','character:b'],targetResourceRefs:['chapter:chapter-002.md'],narrativePerspective:{mode:'limited',focusCharacterRef:'character:a'},memoryUpdateRequired:false,atomicMemoryWithChapter:false,minBodyCjk:5500,maxBodyCjk:7500})};
  run.workspace=await require('../../src/main/codex-runtime/nativeNovelWorkspace').syncNativeNovelWorkspace(novel,path.join(temp,variant.name));run.workspaceRoot=run.workspace.root;
  const row={...variant,factsHash:receipt.factsHash,styleHash:variant.style?receipt.styleHash:profiles.hash(''),startedAt:new Date().toISOString(),formalSave:false,attempts:[]};receipt.variants.push(row);
  const facade={activeRuns:new Map([[run.runId,run]]),runRecords:new Map(),preparationControllers:new Map(),_emitEvent(){},_checkpointRun:async()=>require('../../src/main/store/chatRuns').save({...run,entry:undefined,workspace:undefined,version:(run.version=(run.version||0)+1)}),async runOneShot(o){if(/^roleplay_memory/u.test(o.purpose))throw Error('文稿对照不允许生成或伪称真实人物记忆');return service.runOneShot(o);}};
  const s=await rp.createSession(run);s.chapterResourceRef='chapter:chapter-002.md';s.ended=true;s.round=1;s.outputs.setup={scene:'彼得堡第一夜：孤独自述、运河岸初见、交谈后分手'};s.scene='第一夜结束，秘密未揭晓，约定次日十点可能再见';s.participants=[{characterRef:'character:a',name:'幻想家',selfFacts:[{id:'self-a',text:'我二十六岁，在彼得堡住了八年，几乎没有熟人。'}],subjectiveBaseline:[]},{characterRef:'character:b',name:'陌生姑娘',selfFacts:[],subjectiveBaseline:[]}];
  s.verificationNotes=notes;
  s.events=facts.map(f=>({id:f.id,round:1,origin:'other',description:f.description,occurred:true,actorRef:'character:a'}));s.perceptions=s.events.map((e,i)=>({id:'p'+i,eventId:e.id,recipient:'character:a',round:1,channel:'sight',kind:'observation',description:e.description}));s.rounds=[{number:1,proposals:{}}];s.plotPlan=[];s.plotProgress=[];
  // This writing-only experiment excludes memory production. Empty increments are
  // cache adapters, never accepted as real enactment/memory evidence or saved.
  for(const ref of ['character:a','character:b'])s.outputs['memory:0:'+ref]={entries:[]};
  const snap=require('../../src/main/codex-runtime/roleplayCreation').snapshot(s,s.participants.map(p=>({characterRef:p.characterRef,name:p.name})));
  await save(variant.name+'-input.json',{facts:s.events,perceptions:s.perceptions,request:REQUEST,snapshot:snap,factsHash:row.factsHash,recorderCharacters:JSON.stringify(snap.input.recorder).length});
  try{await rp.execute(facade,run,s,new AbortController());row.status=s.status;row.error=s.error;row.passed=s.status==='ready';if(s.candidate){const body=s.candidate.contents[s.chapterResourceRef];row.han=[...body].filter(c=>/[\u4e00-\u9fff]/u.test(c)).length;row.lengthTargetMet=row.han>=5500&&row.han<=7500;row.attempts.push({file:variant.name+'.md',han:row.han,status:s.status});await fs.writeFile(path.join(out,variant.name+'.md'),body);}}catch(e){row.error=e.stack;row.passed=false;}
  await save(variant.name+'-session.json',s);row.durationMs=Date.now()-Date.parse(row.startedAt);await save('result.json',receipt);
 }
 await require('./white-nights-craft-standard.cjs')({service,novel,temp,out,save,receipt,setCase,route,style,request:REQUEST,facts,notes});
 receipt.passed=receipt.variants.every(r=>r.passed);receipt.experiment.finishedAt=new Date().toISOString();receipt.literaryDecision='manual_reading_pending';await data.writeStyleMemory(novel.dir,style);await save('result.json',receipt);
};
