'use strict';
// Each experiment is an extraction + evidence verification + independent writing.
// Persistent ledger caps experiments AND records every one-shot invocation.
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const out=path.resolve('artifacts/style-imitation-audit');
async function main(){
 const modelId=process.env.MANA_STYLE_MODEL;assert.ok(['k3','deepseek-flash'].includes(modelId),'explicit authorized model required');
 const sample=process.env.MANA_STYLE_SAMPLE||'aq',variant=process.env.MANA_STYLE_VARIANT||'baseline';assert.ok(['aq','mystery','qing','alice','austen'].includes(sample),'known sample required');assert.ok(['baseline','improved','final','plot-repair'].includes(variant),'known variant required');
 const runId=`${modelId}-${sample}-${variant}`;const dir=path.join(out,runId);await fs.mkdir(out,{recursive:true});
 const authorOnly=process.env.MANA_STYLE_AUTHOR_ONLY==='1';let experiment;
 if(authorOnly){try{experiment=JSON.parse(await fs.readFile(path.join(dir,'experiment.json'),'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;const ledger=JSON.parse(await fs.readFile(path.join(out,modelId+'-ledger.json'),'utf8'));experiment=ledger.experiments.find(x=>x.id===runId);}assert.ok(experiment&&experiment.status==='failed','resume only a recorded failed experiment');assert.ok(experiment.calls.at(-1)?.error?.includes('独立身份工具契约'),'only resume the harness-local author preflight failure');experiment.priorFailure=experiment.error;delete experiment.error;experiment.status='resuming-author';}
 else {const unlock=await require('proper-lockfile').lock(out,{retries:{retries:20,minTimeout:100,maxTimeout:200}});try{const names=await fs.readdir(out);assert.ok(names.filter(n=>n.startsWith(modelId+'-')&&!n.endsWith('.json')).length<10,'budget exhausted');await fs.mkdir(dir);}finally{await unlock();}experiment={id:runId,sample,variant,startedAt:new Date().toISOString(),calls:[]};}
 const save=()=>fs.writeFile(path.join(dir,'experiment.json'),JSON.stringify(experiment,null,2));await save();
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),'mana-style-live-'));process.env.MANA_USER_DATA_ROOT=temp;process.env.MANA_AUTOMATED_TEST='1';
 const service=require('../src/main/codex-runtime').getCodexSessionService();service.oneShotTimeoutMs=600000;
 try{
 const sourceRoot=path.join(os.homedir(),'Library/Application Support/MultiAgentNovelAssistant-dev/MultiAgentNovelAssistant');
 const config=JSON.parse(await fs.readFile(path.join(sourceRoot,'model-config.json'),'utf8'));
 const conn=config.connections.find(c=>c.kind==='api'&&c.models.some(m=>m.id===modelId));assert.ok(conn);const declared=conn.models.find(m=>m.id===modelId);
 const cred=config.credentials.find(c=>c.id===conn.credentialId),secrets=JSON.parse(await fs.readFile(path.join(sourceRoot,'secrets.json'),'utf8'));const record=secrets.records[cred.secretRef];assert.equal(record.plain,true);assert.ok(record.value);
 const mc=require('../src/main/modelConfig');await mc.saveCredential({id:'style',apiKey:record.value});await mc.saveConnection({...conn,id:'style',credentialId:'style',models:[declared]});
 // Real probes, charged and logged separately from literary experiments.
 for(const mode of ['responses','tools']){experiment.calls.push({kind:'connection-probe',mode});await save();await service.verifyModel({connectionId:'style',modelId,mode});}
 await mc.setActive({connectionId:'style',modelId,reasoningEffort:modelId==='deepseek-flash'?'max':null});const route=await service._highestChatRoute();assert.equal(route.model.id,modelId);assert.equal(route.connection.kind,'api');experiment.route={model:route.model.id,baseUrl:route.connection.baseUrl,reasoningEffort:route.reasoningEffort};await save();
 const original=service.runOneShot.bind(service);service.runOneShot=async opts=>{assert.equal((opts.route||route).model.id,modelId);const call={kind:opts.purpose||'one-shot',startedAt:new Date().toISOString()};experiment.calls.push(call);await save();try{const r=await original({...opts,route});call.threadId=r.threadId;call.completedAt=new Date().toISOString();await save();return r;}catch(e){call.error=e.message;await save();throw e;}};
 const training=await fs.readFile(path.join(out,'sources',sample+'-training.txt'),'utf8'),plot=await fs.readFile(path.join(out,'sources',sample+'-plot.txt'),'utf8');
 const sa=require('../src/main/import/styleAnalysis');experiment.analysisInstruction ||= variant==='baseline'?sa.BASELINE_INSTRUCTION:sa.STYLE_INSTRUCTION;experiment.protocol ||= authorOnly?{version:null,notes:'首轮提取时未记录协议快照；恢复作者不能用当前协议为历史采集背书。'}:require('../src/main/import/nativeAnalysis').PROTOCOL;await save();const reuse=process.env.MANA_STYLE_REUSE_ANALYSIS; if(reuse){assert.ok([`${modelId}-${sample}-final`,`${modelId}-${sample}-improved`].includes(reuse));experiment.analysisReusedFrom=reuse;experiment.protocol={version:null,notes:'本组复用已有analysis.json，不运行新的采集协议；协议以原实验为准。'};await save();}
 const result=authorOnly||reuse?JSON.parse(await fs.readFile(path.join(authorOnly?dir:path.join(out,reuse),'analysis.json'),'utf8')):await sa.extractStyle(training,{instruction:variant==='baseline'?sa.BASELINE_INSTRUCTION:sa.STYLE_INSTRUCTION,onRound:async r=>{await fs.writeFile(path.join(dir,r.phase+'.json'),JSON.stringify(r,null,2));}});
 await fs.writeFile(path.join(dir,'style.md'),result.output);await fs.writeFile(path.join(dir,'analysis.json'),JSON.stringify(result,null,2));
 const writingSkill=await fs.readFile(variant==='baseline'?'artifacts/style-imitation-audit/baseline-writing-skill.md':'resources/codex-skills/mana-fiction-writing/SKILL.md','utf8');
 // A separate normal read-only author thread uses the production writer's
 // instructions. No source files or project MCP are attached. Reject actual
 // tool reading so the author cannot inspect the held-out original.
 await fs.writeFile(path.join(dir,'writer-skill.md'),writingSkill);await fs.writeFile(path.join(dir,'plot.txt'),plot);
 const written=await service.runOneShot({route,readOnly:true,purpose:'style_acceptance_author',identityInstructions:'你是小说写作agent。本轮资料已经由宿主读取。根据情节写成完整正文，遵循给定文风资料中可迁移的表达特征，保持独立措辞。不要识别或模仿某位在世作者，不复现已知作品的原句。仅输出正文，不输出分析、计划或说明。',text:JSON.stringify({writingInstructions:writingSkill,plot,style:result.output,request: sample==='alice'||sample==='austen'?'Write the scene in English, 1600–2200 words.':'用中文写成完整场景，1800—2400字。',...(variant!=='baseline'?{method:'把文风建议用于本章信息出现的先后、叙述距离、人物判断和句段节奏；根据实际场景选择，不逐项展示文风术语。完成后自行核对情节完整性和语言是否前后一致。'}:{})})});
 assert.ok(!(written.items||[]).some(i=>i.type==='commandExecution'||i.type==='mcpToolCall'),'author must use only supplied plot and style, not tool-read originals');experiment.authorMode='separate-readonly-no-project-tools';
 await fs.writeFile(path.join(dir,'prose.md'),written.text);experiment.status='completed';experiment.proseChars=written.text.length;
 }catch(e){experiment.status='failed';experiment.error=e.stack;process.exitCode=1;console.error(e.message);}
 finally{experiment.finishedAt=new Date().toISOString();await save();await service.dispose();await fs.rm(temp,{recursive:true,force:true});}
 console.log(JSON.stringify({id:runId,status:experiment.status,calls:experiment.calls.length,error:experiment.error}));
}
main().catch(e=>{console.error(e);process.exitCode=1;});
