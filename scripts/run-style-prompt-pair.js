'use strict';
// A fresh old/new author pair; collection, synopsis, identity, and method stay fixed.
// One draw per condition. Never resume a failed draw or silently change models.
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const assert=require('node:assert/strict'),crypto=require('node:crypto');
const base=path.resolve('artifacts/style-imitation-audit');
const out=path.join(base,'prompt-ab-2026-10-23');
const cases=[
 ['deepseek-flash','aq','plot-repair'],
 ['deepseek-flash','mystery','improved'],
 ['deepseek-flash','qing','improved'],
 ['deepseek-flash','alice','improved'],
 ['deepseek-flash','austen','improved'],
 ['k3','mystery','final'],
 ['k3','qing','final'],
];
const identity='你是小说写作agent。本轮资料已经由宿主读取。根据情节写成完整正文，遵循给定文风资料中可迁移的表达特征，保持独立措辞。不要识别或模仿某位在世作者，不复现已知作品的原句。仅输出正文，不输出分析、计划或说明。';
const method='把文风建议用于本章信息出现的先后、叙述距离、人物判断和句段节奏；根据实际场景选择，不逐项展示文风术语。完成后自行核对情节完整性和语言是否前后一致。';
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
async function main(){
 const [modelId,sample]=process.argv.slice(2),index=cases.findIndex(x=>x[0]===modelId&&x[1]===sample);
 assert(index>=0,'only explicitly authorized model/sample pairs');
 const sourceId=cases[index].join('-'),dir=path.join(out,`${modelId}-${sample}`);
 let receipt;
 if(process.argv[4]==='--resume-probe'){
  receipt=JSON.parse(await fs.readFile(path.join(dir,'experiment.json'),'utf8'));
  assert.equal(receipt.status,'failed');assert.equal(receipt.runs.length,0,'never redraw an author');
  assert(receipt.error?.includes('模型验证超时'),'only retry the pre-author connection timeout');assert(!receipt.probeRetry,'at most one probe recovery');
  receipt.priorProbeFailure={error:receipt.error,finishedAt:receipt.finishedAt};receipt.probeRetry=true;delete receipt.error;receipt.status='running';
 }else{
  await fs.mkdir(dir); // Existing evidence cannot be overwritten or resampled.
  receipt={id:path.basename(dir),sourceId,startedAt:new Date().toISOString(),status:'running',calls:[],conditions:{noNewExamples:true,noNewCollection:true,noHeldOutTarget:true,changedField:'writingInstructions'},runs:[]};
 }
 const save=()=>fs.writeFile(path.join(dir,'experiment.json'),JSON.stringify(receipt,null,2)+'\n');
 await save();
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),'mana-style-prompt-ab-'));
 process.env.MANA_USER_DATA_ROOT=temp;process.env.MANA_AUTOMATED_TEST='1';
 const service=require('../src/main/codex-runtime').getCodexSessionService();service.oneShotTimeoutMs=600000;
 try{
  const style=await fs.readFile(path.join(base,sourceId,'style.md'),'utf8');
  let plot;try{plot=await fs.readFile(path.join(base,sourceId,'plot.txt'),'utf8');}catch(e){if(e.code!=='ENOENT')throw e;plot=await fs.readFile(path.join(base,'sources',sample+'-plot.txt'),'utf8');}
  const oldSkill=await fs.readFile(path.join(out,'writer-old.md'),'utf8'),newSkill=await fs.readFile(path.join(out,'writer-new.md'),'utf8');
  assert.notEqual(oldSkill,newSkill);assert.equal(newSkill,await fs.readFile('resources/codex-skills/mana-fiction-writing/SKILL.md','utf8'),'new snapshot must match production');
  const common={plot,style,request:['alice','austen'].includes(sample)?'Write the scene in English, 1600–2200 words.':'用中文写成完整场景，1800—2400字。',method};
  receipt.inputHashes={style:hash(style),plot:hash(plot),identity:hash(identity),common:hash(JSON.stringify(common)),old:hash(oldSkill),new:hash(newSkill)};
  await fs.writeFile(path.join(dir,'style.md'),style);await fs.writeFile(path.join(dir,'plot.txt'),plot);await fs.writeFile(path.join(dir,'identity.txt'),identity);
  for(const [label,writingInstructions] of [['old',oldSkill],['new',newSkill]])await fs.writeFile(path.join(dir,label+'-input.json'),JSON.stringify({writingInstructions,...common},null,2)+'\n');
  const sourceRoot=path.join(os.homedir(),'Library/Application Support/MultiAgentNovelAssistant-dev/MultiAgentNovelAssistant');
  const config=JSON.parse(await fs.readFile(path.join(sourceRoot,'model-config.json'),'utf8'));
  const conn=config.connections.find(c=>c.kind==='api'&&c.models.some(m=>m.id===modelId));assert(conn);
  const declared=conn.models.find(m=>m.id===modelId),cred=config.credentials.find(c=>c.id===conn.credentialId);
  const secrets=JSON.parse(await fs.readFile(path.join(sourceRoot,'secrets.json'),'utf8')),record=secrets.records[cred.secretRef];assert.equal(record.plain,true);assert(record.value);
  const mc=require('../src/main/modelConfig');await mc.saveCredential({id:'style-ab',apiKey:record.value});await mc.saveConnection({...conn,id:'style-ab',credentialId:'style-ab',models:[declared]});
  for(const mode of ['responses','tools']){receipt.calls.push({kind:'connection-probe',mode,at:new Date().toISOString()});await save();await service.verifyModel({connectionId:'style-ab',modelId,mode});}
  await mc.setActive({connectionId:'style-ab',modelId,reasoningEffort:modelId==='deepseek-flash'?'max':null});
  const route=await service._highestChatRoute();assert.equal(route.model.id,modelId);assert.equal(route.connection.kind,'api');
  receipt.route={model:route.model.id,baseUrl:route.connection.baseUrl,reasoningEffort:route.reasoningEffort};
  receipt.order=index%2?['new','old']:['old','new'];await save();
  for(const label of receipt.order){
   const text=JSON.stringify({writingInstructions:label==='old'?oldSkill:newSkill,...common});
   const run={condition:label,startedAt:new Date().toISOString(),status:'running'};receipt.runs.push(run);receipt.calls.push({kind:'style_acceptance_author',condition:label,startedAt:run.startedAt});await save();
   try{
    const written=await service.runOneShot({route,readOnly:true,purpose:'style_acceptance_author',identityInstructions:identity,text});
    assert.equal(written.modelId,modelId);assert(!(written.items||[]).some(i=>['commandExecution','mcpToolCall'].includes(i.type)),'author must not tool-read originals');
    await fs.writeFile(path.join(dir,label+'-prose.md'),written.text);
    await fs.writeFile(path.join(dir,label+'-response.json'),JSON.stringify({threadId:written.threadId,turnId:written.turnId,items:written.items},null,2)+'\n');
    run.threadId=written.threadId;run.sha256=hash(written.text);run.metrics={characters:written.text.length,cjk:[...written.text.matchAll(/[\u3400-\u9fff]/gu)].length,englishWords:[...written.text.matchAll(/[A-Za-z]+(?:[’'][A-Za-z]+)?/gu)].length};run.status='completed';
   }catch(e){run.status='failed';run.error=e.message;}
   run.finishedAt=new Date().toISOString();await save();console.log(JSON.stringify({pair:receipt.id,...run}));
  }
  receipt.status=receipt.runs.every(r=>r.status==='completed')?'completed':'failed';
 }catch(e){receipt.status='failed';receipt.error=e.stack;console.error(e.message);}
 finally{receipt.finishedAt=new Date().toISOString();await save();await service.dispose();await fs.rm(temp,{recursive:true,force:true});}
 if(receipt.status!=='completed')process.exitCode=1;
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
