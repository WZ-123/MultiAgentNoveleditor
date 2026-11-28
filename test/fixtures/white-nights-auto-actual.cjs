'use strict';
const { currentSources } = require('../../src/main/codex-runtime/roleplaySources');
// Real production automatic orchestration. Never populate events, perceptions,
// setup, plans, actor proposals or memory outputs from archived source records.
const fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict');
const PREVIOUS=path.resolve(__dirname,'../../artifacts/chat-chain-audit/three-writing-modes-2026-10-24');
module.exports.prepare=async({novel})=>{if(process.env.MANA_ACTUAL_RESUME_DIR)return;const data=require('../../src/main/store/novelData');for(const file of ['chapter-000.md','chapter-001.md','chapter-002.md','chapter-003.md'])await data.writeChapterWithMeta(novel.dir,file,'',{}, {baseContent:await data.readChapter(novel.dir,file).catch(()=>'')});};
module.exports.run=async({service,novel,temp,out,save,win,receipt,setCase})=>{
 assert(!win.isVisible());assert(win.webContents.isAudioMuted());
 const data=require('../../src/main/store/novelData'),runs=require('../../src/main/store/chatRuns'),rp=require('../../src/main/codex-runtime/roleplaySession'),creation=require('../../src/main/codex-runtime/roleplayCreation');
 const route=await require('../../src/main/modelConfig').activeRoute();assert.equal(route.connection.kind,'codexSubscription');assert.equal(route.model.id,'gpt-6-luna');assert.equal(route.reasoningEffort,'max');
 const request=await fs.readFile(path.join(PREVIOUS,'live/request.txt'),'utf8'),style=await fs.readFile(path.join(PREVIOUS,'live/style-memory.txt'),'utf8');
 const facts=JSON.parse(await fs.readFile(path.join(PREVIOUS,'live/facts.json'),'utf8')),prior=JSON.parse(await fs.readFile(path.join(PREVIOUS,'live-auto-append-verified/result.json'),'utf8'));
 assert.equal(creation.digest(request),prior.experiment.requestHash);assert.equal(creation.digest(style),prior.experiment.styleHash);assert.equal(creation.digest(facts),prior.experiment.factsHash);
 if(!process.env.MANA_ACTUAL_RESUME_DIR){await data.writeStyleMemory(novel.dir,style);await data.writeChapterWithMeta(novel.dir,'chapter-000.md','',{}, {baseContent:await data.readChapter(novel.dir,'chapter-000.md')});}
 await fs.writeFile(path.join(out,'request.txt'),request);await fs.writeFile(path.join(out,'style-memory.txt'),style);await save('source-synopsis.json',facts);
 receipt.calls=[];receipt.experiment={scope:'真实生产自动模式：场景判断、标准片段、独立角色真实响应和裁定、角色片段writer、全文统一后处理；非冻结记录回放，非UI批准保存测试',injectedRecords:false,requestHash:creation.digest(request),styleHash:creation.digest(style),factsHash:creation.digest(facts),startedAt:new Date().toISOString(),monetaryCost:null};
 const native=service.runOneShot.bind(service);
 service.runOneShot=async o=>{
  assert.equal(o.route.model.id,'gpt-6-luna');assert.equal(o.route.reasoningEffort,'max');
  const row={number:receipt.calls.length+1,purpose:o.purpose,isolatedIdentity:!!o.isolatedIdentity,readOnly:!!o.readOnly,startedAt:new Date().toISOString(),identityTurns:[]};receipt.calls.push(row);
  await save('call-'+row.number+'-input.json',{text:o.text,identityInstructions:o.identityInstructions,outputSchema:o.outputSchema,purpose:o.purpose,isolatedIdentity:o.isolatedIdentity});
  let turns=0;const identityDialogue=o.identityDialogue?async response=>{await save('call-'+row.number+'-identity-turn-'+(++turns)+'.json',response);try{const feedback=await o.identityDialogue(response);row.identityTurns.push({turn:turns,feedback});return feedback;}catch(error){row.identityTurns.push({turn:turns,error:error.stack});throw error;}finally{await save('result.json',receipt);}}:undefined;
  const start=Date.now();try{const result=await native({...o,onStarted:async execution=>{row.execution=execution;await save('result.json',receipt);await o.onStarted?.(execution);},...(identityDialogue?{identityDialogue}: {})});row.modelId=result.modelId;row.usage=result.usage||null;await save('call-'+row.number+'-output.json',result);return result;}catch(error){row.error=error.stack;throw error;}finally{row.durationMs=Date.now()-start;await save('result.json',receipt);}
 };
 // These are actual source-derived character-analysis outputs, not canned
 // cards/setup or event fixtures. They contain no pre-enacted conversation.
 if(!process.env.MANA_ACTUAL_RESUME_DIR){
 setCase('source-character-analysis');receipt.activeCase='source-character-analysis';
 const object=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false}),str={type:'string'};
 const characterSchema=object({characters:{type:'array',minItems:2,maxItems:2,items:object({id:{type:'string',enum:['a','b']},name:{type:'string',enum:['幻想家','陌生姑娘']},personality:str,background:str,speechTendencies:str,evidence:{type:'array',minItems:1,items:object({claim:str,quote:str})}})}});
 const reusedCharacters=process.env.MANA_ACTUAL_CHARACTER_REUSE?JSON.parse(await fs.readFile(process.env.MANA_ACTUAL_CHARACTER_REUSE,'utf8')):null;if(reusedCharacters)assert.equal(reusedCharacters.sourceHash,creation.digest(facts));
 const analysis=reusedCharacters?{text:JSON.stringify({characters:reusedCharacters.characters})}:await service.runOneShot({text:'从这份同一章梗概提取两人的开场角色资料，供真实独立身份演绎使用，不生成演绎事件、角色台词、剧情节点或回合。a幻想家，b陌生姑娘。仅描述运河初见之前的既有身份、性格倾向、说话倾向；可从后续表现理解性格，但不能将后续相遇、援助、谈话内容或约定当作开场已知事实。二人互不相识。幻想家不知姑娘姓名、身世、哭泣缘由；不得补出姑娘年龄、家庭、恋人、房客或来信。未知保留未知，不能凭训练记忆补全。每项依据quote为梗概中的连续逐字原文，不添加引号编号说明。personality/background/speechTendencies写人物资料，不写“依据冻结记录”之类测试指令。只返回角色资料JSON。\n梗概：'+facts.map(f=>'['+f.id+'] '+f.description).join('\n'),outputSchema:characterSchema,readOnly:true,isolatedIdentity:true,purpose:'source_character_analysis',route});
 const characters=JSON.parse(analysis.text).characters;assert.deepEqual(characters.map(c=>c.id).sort(),['a','b']);
 for(const c of characters){assert.equal(c.name,c.id==='a'?'幻想家':'陌生姑娘');for(const e of c.evidence)assert(facts.some(f=>f.description.includes(e.quote)),'character source quote absent');await data.writeCharacter(novel.dir,{id:c.id,name:c.name,personality:c.personality,background:c.background,bio:c.speechTendencies,attributes:{source:'same chapter synopsis',sourceHash:creation.digest(facts),evidence:c.evidence}});}
 await save('source-character-analysis.json',{characters,sourceHash:creation.digest(facts),...(reusedCharacters?{reusedFrom:process.env.MANA_ACTUAL_CHARACTER_REUSE,origin:'prior actual 6 Luna source analysis; no actor outputs reused'}:{}),reviewStatus:'temporary experiment only; not formally approved or saved to user novel'});
 }
 const name='actual-auto-first-night';setCase(name);receipt.activeCase=name;
 const run={runId:name,conversationId:name,novelId:novel.id,entry:novel,status:'running',executionMode:'auto_roleplay',creationProtocolVersion:1,route,items:[],requestText:request,taskRequestText:request,editorContext:{resourceRef:'chapter:chapter-002.md'},explicitTaskConstraints:{memoryUpdateRequired:false,atomicMemoryWithChapter:false},taskConstraints:require('../../src/main/codex-runtime/taskLedger').normalizeTaskConstraints({operation:'roleplay',writingMode:'roleplay',savePolicy:'project',participantCharacterRefs:['character:a','character:b'],targetResourceRefs:['chapter:chapter-002.md'],narrativePerspective:{mode:'limited',focusCharacterRef:'character:a'},memoryUpdateRequired:false,atomicMemoryWithChapter:false,reviewRequired:true,repairRequired:true})};
 run.workspace=await require('../../src/main/codex-runtime/nativeNovelWorkspace').syncNativeNovelWorkspace(novel,path.join(temp,name));run.workspaceRoot=run.workspace.root;
 const resumedFrom=process.env.MANA_ACTUAL_RESUME_DIR?path.resolve(process.env.MANA_ACTUAL_RESUME_DIR):null;
 const s=resumedFrom?JSON.parse(await fs.readFile(path.join(resumedFrom,'session.json'),'utf8')):await rp.createSession(run);
 if(resumedFrom){
  const previous=JSON.parse(await fs.readFile(path.join(resumedFrom,'result.json'),'utf8'));assert.equal(previous.experiment.injectedRecords,false);assert.equal(previous.experiment.requestHash,creation.digest(request));assert.equal(s.novelId,novel.id);assert.equal(s.ownerRunId,name);
  assert(s.theatres?.length);assert(s.theatres.every(t=>t.status==='fragment_ready'||['paused','failed'].includes(t.session.status)&&(!t.session.needsReplay&&/^已完成12轮，场景尚未结束/u.test(t.session.error||'')||process.env.MANA_ACTUAL_LOCAL_CONTINUE==='1'&&(t.session.errorCode==='roleplay_direction_invalid'&&!t.session.rounds.at(-1)?.prepared||t.session.needsReplay&&t.session.replayFromRound===t.session.round+1&&t.session.rounds.at(-1)?.resolutionReviews?.at(-1)?.issues?.every(i=>i.owner==='actor')))),'resume needs a normal checkpoint or explicit current-proposal correction authorization');
  assert(await currentSources(s,novel),'actual source snapshot changed');receipt.experiment.resumedFrom=resumedFrom;receipt.experiment.resumedSessionHash=creation.digest(s);receipt.experiment.continuation=process.env.MANA_ACTUAL_LOCAL_CONTINUE==='1'?'User-authorized local actor correction from actual paused checkpoint; not source-record replay':'QA continuation of actual round-limit checkpoint; not source-record replay or human UI receipt';
 }else{assert.equal(s.events.length,0);assert.equal(s.perceptions.length,0);assert.equal(s.rounds.length,0);assert.equal(s.outputs.setup,undefined);assert.equal(s.automaticPlan,undefined);}
 await save('initial-session.json',s);
 const host={activeRuns:new Map([[name,run]]),runRecords:new Map(),preparationControllers:new Map(),_emitEvent(){},_syncDeclaredRequirements:async()=>{},_checkpointRun:async()=>{await runs.save({...run,entry:undefined,workspace:undefined,version:(run.version=(run.version||0)+1)});await save('checkpoint.json',s);},runOneShot:service.runOneShot.bind(service)};
 const controller=new AbortController();
 try{await rp.execute(host,run,s,controller);}catch(error){receipt.error=error.stack;}
 receipt.status=s.status;receipt.phase=s.phase;receipt.error=s.error||receipt.error||null;receipt.errorCode=s.errorCode||null;receipt.theatres=(s.theatres||[]).map(t=>({id:t.id,status:t.status,round:t.session.round,error:t.session.error,errorCode:t.session.errorCode,actorCalls:t.session.calls.filter(c=>c.key.startsWith('actor:')).length}));receipt.postwrite=s.postwrite||null;
 await fs.cp(novel.dir,path.join(out,'source-project-snapshot'),{recursive:true});
 await save('session.json',s);await save('run.json',{...run,entry:undefined,workspace:undefined});
 for(const [i,part]of(s.passageParts||[]).entries())await fs.writeFile(path.join(out,'part-'+i+'-'+part.kind+'.md'),part.content);
 if(s.automaticDraft)await fs.writeFile(path.join(out,'assembled-initial.md'),s.automaticDraft);
 if(s.postwrite?.revisions?.[0]?.previousContent)await fs.writeFile(path.join(out,'initial.md'),s.postwrite.revisions[0].previousContent);
 for(const [i,v]of(s.postwrite?.revisions||[]).entries())await fs.writeFile(path.join(out,'revision-'+(i+1)+'.md'),v.content);
 if(s.postwrite?.content)await fs.writeFile(path.join(out,'postwrite-current.md'),s.postwrite.content);
 if(s.status==='ready')await fs.writeFile(path.join(out,'final.md'),s.candidate.contents[s.chapterResourceRef]);
 for(const call of receipt.calls)if(!call.error&&['automatic_standard_part','roleplay_author','writing_revision'].includes(call.purpose)){const v=JSON.parse(JSON.parse(await fs.readFile(path.join(out,'call-'+call.number+'-output.json'),'utf8')).text);const body=v.appendText||v.content||v.changes?.find(c=>c.resourceRef==='chapter:chapter-002.md')?.content;if(body)await fs.writeFile(path.join(out,'prose-call-'+call.number+'.md'),body);}
 receipt.formalSave=false;assert.equal(await data.readChapter(novel.dir,'chapter-002.md'),'');
 receipt.passed=s.status==='ready'&&s.postwrite?.phase==='completed'&&receipt.theatres.every(t=>t.status==='fragment_ready'&&t.actorCalls>0);receipt.experiment.finishedAt=new Date().toISOString();await save('result.json',receipt);
};
