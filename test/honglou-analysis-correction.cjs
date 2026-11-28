'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function prepareEntry({base,novels,save}){
 const imported=JSON.parse(await fs.readFile(path.join(base,'import80-recheck/result.json'),'utf8'));assert(imported.passed&&imported.formalProject);
 const entry=await novels.importExistingNovel(imported.formalProject,{allowMove:false});await novels.openNovel(entry.id);await require('../src/main/store/appConfig').save({lastNovelId:entry.id,lastNovelDir:entry.dir});await save('project-binding.json',{id:entry.id,dir:entry.dir,kind:'actual formal first-80 import; no seeded characters or events'});return entry;
}
async function run({stage,entry,service,ui,shot,save,out,result}){
 const request=stage==='correct-timeline'?`继续完成前80回资料修正。此前四张卡和大纲已保存，时间线因工具镜像错误未能进入候选；现在请重新从实际项目工具读取原文和四条既有事件，完成修正：林如海病重时送黛玉赴扬州和死亡先后（第12、14回）；宝玉祭金钏地点（第43回）；梦见甄宝玉与拜访甄夫人的先后（第56、57回）；探春在抄检时允许、反对搜索的对象（第74回）。保留57条原时间线的其他事件和身份，不新增删减事件。另将赵国基与赵姨娘的关系写清为不推断长幼的手足关系，避免“兄弟关系”被误解为两人都是男性，只据第55回。只修改上述四条时间线与这一关系措辞，不改原著章节、其他人物或文风，不整理记忆。只以前80回为资料源，实际原文决定结论。完成独立候选审查后展示真实差异，等待本次原生批准。`:`请只以前80回原文为依据，核对并修正本项目刚导入的资料。先实际读取相关原回和现有资料，保留其他有效信息、原作正文和来源记录；不整理人物记忆，不改文风，不写新的故事。
需要修正的范围：
1. 刘姥姥年龄：回查第39回的自述，写清原回时点，不能把它无依据外推为第80回的绝对年龄。
2. 贾敏背景：回查第3回癞头和尚的话，区分和尚的建议与父母实际采纳、执行的事情。
3. 赵国基角色和与赵姨娘的关系：回查第55回，不凭“兄弟”自行判定长幼，保留死讯的实际章回。
4. 神瑛侍者与绛珠的关系：回查第1回，分清施与、接受灌溉的方向。
5. 大纲第10回：究竟是谁实际到宁府理论，不把金荣母亲和姑母混为一人；人物关系小节如把探春等女儿统称为“儿子”，也请据第2、3回更正。
6. 时间线：核对林如海病重时送黛玉赴扬州和其死亡的先后（第12、14回）；宝玉祭金钏的实际地点（第43回）；甄宝玉梦境与拜访甄夫人的先后（第56、57回）；探春在抄检时究竟允许搜索什么、反对搜索什么（第74回）。只修正这四条既有事件，不删其余时间线。
有些上述字段在导入审阅时已拒绝而留空，请按原文补回。所有问题都只是核对要求，结论由原文决定；不使用后40回或外部小说记忆补事实。只修改这四张卡、大纲和上述四条时间线，保留其他字段及身份。完成独立候选审查后展示实际差异，等待本次测试的原生批准。`;
 const actualRequest=stage==='correct-coverage'?process.env.MANA_HONGLOU_COVERAGE_REQUEST:stage==='correct-timeline'?request+'\n请分别修正四条既有事件本身，不要重写整份时间线。额外核对：第57回“细问，果有一宝玉”是否足以证明两位宝玉实际见面？请区分确认存在与见面，不自行扩写。林黛玉后来是否已经返京，也请实际回查第16回；不能仅因第14回尚是预计，就删除后来已有原文确认的事实。以上都是核对问题，实际结论由原文决定。':request;
 result.request=actualRequest;result.formalProject=entry.dir;result.novelId=entry.id;result.requestAuthor='authorized QA review, not a quotation of the human';await save('request.json',{request:actualRequest});
 assert(actualRequest&&typeof actualRequest==='string');const before=new Set([...service.runRecords.keys(),...(await require('../src/main/store/chatRuns').list()).map(r=>r.runId)]);await ui(`const m=document.querySelector('[data-testid="chat-writing-mode"]');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(m,'ordinary');m.dispatchEvent(new Event('change',{bubbles:true}));const e=document.querySelector('[data-testid="codex-input"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,${JSON.stringify(actualRequest)});e.dispatchEvent(new Event('input',{bubbles:true}));await wait(()=>!document.querySelector('button[aria-label="发送"]').disabled,'send');document.querySelector('button[aria-label="发送"]').click();`);
 let id,pending,record;const started=Date.now();
 while(Date.now()-started<3600000){id||=[...service.runRecords.keys()].find(k=>!before.has(k));if(id){record=await service.getRunState({runId:id});result.runId=id;result.status=record?.status;await save('run-state.json',record);await save('result.json',result);pending=[...service.pendingConfirmations.entries()].find(([,p])=>p.run.runId===id);if(pending)break;if(['failed','interrupted','completed'].includes(record?.status)&&!service.activeRuns.has(id))throw new Error('correction ended before actual approval: '+JSON.stringify(record.error||record.taskResult));}await sleep(2000);}
 assert(pending,'no actual correction candidate');const allowed=new Set(['character:liu-laolao','character:p31','character:zhao-guoji','character:shenying-shizhe']);
 if(stage==='correct-coverage')assert.equal(pending[1].nativeChanges.length,1);for(const c of pending[1].nativeChanges)assert(stage==='correct-coverage'?c.resourceRef.startsWith('character:'):allowed.has(c.resourceRef)||c.resourceRef.startsWith('outline:')||c.resourceRef.startsWith('timeline:')||c.resourceRef.startsWith('timeline-event:'),'unexpected correction target '+c.resourceRef);
 await save('approval-candidate.json',{confirmationId:pending[0],changes:pending[1].nativeChanges,evidence:pending[1].evidence});await shot('awaiting-approval');result.awaitingReview=true;await save('result.json',result);console.log('HONGLOU_CORRECTION_REVIEW_READY '+out);
 let decision;while(!decision){try{decision=JSON.parse(await fs.readFile(path.join(out,'approval-decision.json'),'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}if(!decision)await sleep(1000);}
 assert.equal(decision.confirmationId,pending[0]);assert.equal(decision.reviewed,true);assert.equal(decision.action,'approve');await ui(`const card=await wait(()=>document.querySelector('[data-testid="codex-confirmation-card"]'),'card');await wait(()=>[...card.querySelectorAll('button')].find(b=>b.innerText.includes('确认写入')&&!b.disabled),'approve').then(b=>b.click());`);
 while(service.activeRuns.has(id))await sleep(500);record=await service.getRunState({runId:id});await save('final-run.json',record);assert.equal(record.savedResources.length,pending[1].nativeChanges.length);
 const readbacks=[];for(const c of pending[1].nativeChanges)readbacks.push(await require('../src/main/mcp/novelResources').readResource(entry,c.resourceRef));await save('formal-readback.json',readbacks);await ui('location.reload();');await ui(`await wait(()=>document.querySelector('[data-testid="codex-input"]')&&!document.querySelector('[data-testid="codex-input"]').disabled,'reloaded');`);
 for(const r of readbacks)assert.equal((await require('../src/main/mcp/novelResources').readResource(entry,r.resourceRef)).content,r.content);await shot('reloaded');result.awaitingReview=false;result.formalReadback=true;result.passed=true;
}
module.exports={prepareEntry,run};
