'use strict';
// Test-only loopback transport records actual sampler fields sent to official API.
// Production settings and credentials are never edited; one draw per scheduled slot.
const fs=require('node:fs/promises'),syncFs=require('node:fs'),path=require('node:path'),os=require('node:os');
const http=require('node:http'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const root=path.resolve('artifacts/style-imitation-audit');
const sample=process.argv[2]||'aq';assert(['aq','qing'].includes(sample),'only fixed authorized samples');
assert(process.argv.includes('--top-p-only'),'User now requires thinking; historical temperature invocations are disabled');
const isolated=true;
const out=path.join(root,'top-p-2026-10-23',...(sample==='aq'?[]:['qing']));
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
const conditions={
 'max-p100':{effort:'max',top_p:1},
 'max-p095':{effort:'max',top_p:0.95},
 'max-p0975':{effort:'max',top_p:0.975},
};
// Reuse the already generated, tool-isolated max samples. Add the midpoint and
// one AQ repetition per p; never redraw the same condition/repetition slot.
const schedule=sample==='aq'?['max-p0975','max-p100','max-p095','max-p0975']:['max-p0975'];
async function main(){
 await fs.mkdir(out); // Never overwrite a billed experiment.
 const receipt={status:'running',startedAt:new Date().toISOString(),model:'deepseek-flash',sample,isolated,conditions,schedule,requests:[],draws:[],probes:[],source:`prompt-ab-2026-10-23/deepseek-flash-${sample}/new-input.json`};
 const save=()=>syncFs.writeFileSync(path.join(out,'experiment.json'),JSON.stringify(receipt,null,2)+'\n');save();
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),'mana-style-sampling-'));process.env.MANA_USER_DATA_ROOT=temp;process.env.MANA_AUTOMATED_TEST='1';
 const service=require('../src/main/codex-runtime').getCodexSessionService();service.oneShotTimeoutMs=600000;
 let proxy,current={id:'setup',effort:'max',top_p:1};const controllers=new Set();
 try{
  const pair=path.join(root,`prompt-ab-2026-10-23/deepseek-flash-${sample}`);
  const input=JSON.parse(await fs.readFile(path.join(pair,'new-input.json'),'utf8')),identity=await fs.readFile(path.join(pair,'identity.txt'),'utf8'),text=JSON.stringify(input);
  assert.equal(input.writingInstructions,await fs.readFile(path.join(root,'prompt-ab-2026-10-23/writer-new.md'),'utf8'));
  receipt.inputHashes={text:hash(text),identity:hash(identity),style:hash(input.style),plot:hash(input.plot)};
  await fs.writeFile(path.join(out,'input.json'),JSON.stringify(input,null,2)+'\n');await fs.writeFile(path.join(out,'identity.txt'),identity);save();
  const priorDir=path.join(root,'sampling-isolated-2026-10-23',...(sample==='aq'?[]:['qing']));
  const prior=JSON.parse(await fs.readFile(path.join(priorDir,'experiment.json'),'utf8'));assert.deepEqual(prior.inputHashes,receipt.inputHashes);
  for(const condition of ['max-p100','max-p095']){
   const original=prior.draws.find(d=>d.condition===condition&&d.repeat===1);assert(original?.sha256,'only reuse an existing returned model text');
   const prose=await fs.readFile(path.join(priorDir,original.id+'-prose.md'),'utf8');assert.equal(hash(prose),original.sha256);
   const requests=prior.requests.filter(r=>r.condition===original.id);assert(requests.length);assert(requests.every(r=>r.reasoning?.effort==='max'&&r.toolCount===0&&r.toolChoice==='none'&&!r.temperature));
   const last=requests.at(-1);assert.equal(last.terminal?.status,'completed');assert(!(last.terminal.outputTypes||[]).some(t=>['function_call','custom_tool_call'].includes(t)));
   let captureAudit={status:'exact',upstreamHash:last.terminal.textHash,nativeHash:hash(prose)};
   if(captureAudit.upstreamHash!==captureAudit.nativeHash){
    const positions=[];
    for(let i=0;i<prose.length;i++)if(prose.charCodeAt(i)>127)for(const n of [1,2,3])if(hash(prose.slice(0,i)+'\ufffd'.repeat(n)+prose.slice(i+1))===captureAudit.upstreamHash)positions.push({position:i,replacementCharacters:n});
    assert.equal(positions.length,1,'do not silently repair an unexplained transport mismatch');
    captureAudit={...captureAudit,status:'single-character-UTF8-capture-error-reproduced',...positions[0],note:'The old test logger decoded chunks separately. Native prose is unchanged; old assertion failure and hashes are retained.'};
   }
   await fs.copyFile(path.join(priorDir,original.id+'-prose.md'),path.join(out,original.id+'-prose.md'));
   await fs.copyFile(path.join(priorDir,original.id+'-wire-input.json'),path.join(out,original.id+'-wire-input.json'));
   receipt.draws.push({...original,status:'completed',sourceStatus:original.status,sourceError:original.error,reusedFrom:path.relative(root,priorDir),captureAudit});
   receipt.requests.push(...requests.map(r=>({...r,reusedFrom:path.relative(root,priorDir)})));save();
  }
  const sourceRoot=path.join(os.homedir(),'Library/Application Support/MultiAgentNovelAssistant-dev/MultiAgentNovelAssistant');
  const config=JSON.parse(await fs.readFile(path.join(sourceRoot,'model-config.json'),'utf8'));
  const conn=config.connections.find(c=>c.kind==='api'&&c.templateId==='deepseek'&&c.models.some(m=>m.id==='deepseek-flash'));assert(conn);
  const upstream=new URL(conn.baseUrl);assert.equal(upstream.hostname,'api.deepseek.com');assert.equal(upstream.protocol,'https:');
  const declared=conn.models.find(m=>m.id==='deepseek-flash'),cred=config.credentials.find(c=>c.id===conn.credentialId),secrets=JSON.parse(await fs.readFile(path.join(sourceRoot,'secrets.json'),'utf8')),record=secrets.records[cred.secretRef];assert.equal(record.plain,true);assert(record.value);
  proxy=http.createServer(async(req,res)=>{
   const controller=new AbortController();controllers.add(controller);const timeout=setTimeout(()=>controller.abort(),650000);
   res.on('close',()=>{if(!res.writableEnded)controller.abort();});
   let trace;
   try{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    assert.equal(body.model,'deepseek-flash','no upstream model replacement');
    assert(['/responses','/chat/completions'].includes(new URL(req.url,'http://localhost').pathname));
    const condition={...current};
    if(isolated){body.tools=[];body.tool_choice='none';delete body.parallel_tool_calls;}
    body.top_p=condition.top_p;
    delete body.temperature;assert.equal(condition.effort,'max');assert.equal(body.reasoning?.effort,'max');assert.notEqual(body.thinking?.type,'disabled');
    trace={condition:condition.id,at:new Date().toISOString(),endpoint:new URL(req.url,'http://localhost').pathname,model:body.model,reasoning:body.reasoning,thinking:body.thinking,top_p:body.top_p,temperature:body.temperature,max_output_tokens:body.max_output_tokens,max_tokens:body.max_tokens,toolCount:(body.tools||[]).length,toolChoice:body.tool_choice,inputHash:hash(JSON.stringify(body.input||body.messages)),instructionsHash:hash(body.instructions||''),payloadHash:hash(JSON.stringify(body))};
    receipt.requests.push(trace);save();
    if(isolated&&!condition.id.startsWith('probe-')&&receipt.requests.filter(r=>r.condition===condition.id).length===1){
     syncFs.writeFileSync(path.join(out,condition.id+'-wire-input.json'),JSON.stringify({instructions:body.instructions,input:body.input||body.messages},null,2)+'\n');
    }
    const target=new URL(req.url,upstream);assert.equal(target.hostname,'api.deepseek.com');
    const response=await fetch(target,{method:'POST',headers:{authorization:req.headers.authorization,'content-type':'application/json',accept:req.headers.accept||'text/event-stream'},body:JSON.stringify(body),signal:controller.signal});
    trace.status=response.status;trace.requestId=response.headers.get('x-request-id');save();
    res.writeHead(response.status,{'content-type':response.headers.get('content-type')||'application/json','cache-control':'no-cache'});
    let pending='';const decoder=new TextDecoder();
    for await(const chunk of response.body){
     res.write(chunk);pending+=decoder.decode(chunk,{stream:true});
     let eol;while((eol=pending.indexOf('\n'))>=0){const line=pending.slice(0,eol).trim();pending=pending.slice(eol+1);if(!line.startsWith('data: ')||line==='data: [DONE]')continue;
      try{const data=JSON.parse(line.slice(6));if(data.response&&['response.completed','response.incomplete','response.failed'].includes(data.type)){const output=data.response.output||[];trace.terminal={type:data.type,model:data.response.model,status:data.response.status,temperature:data.response.temperature,top_p:data.response.top_p,usage:data.response.usage,outputTypes:output.map(i=>i.type),textHash:hash(output.filter(i=>i.type==='message').flatMap(i=>(i.content||[]).filter(c=>c.type==='output_text').map(c=>c.text)).join(''))};}else if(data.usage)trace.usage=data.usage;}catch{}
     }
    }
    trace.finishedAt=new Date().toISOString();save();res.end();
   }catch(e){if(trace){trace.error=e.message;save();}if(!res.headersSent)res.writeHead(502,{'content-type':'application/json'});res.end(JSON.stringify({error:{message:'Sampling test transport failed',type:'test_transport'}}));}
   finally{clearTimeout(timeout);controllers.delete(controller);}
  });
  await new Promise(resolve=>proxy.listen(0,'127.0.0.1',resolve));
  const localUrl=`http://127.0.0.1:${proxy.address().port}`;
  const mc=require('../src/main/modelConfig');await mc.saveCredential({id:'sampling',apiKey:record.value});await mc.saveConnection({...conn,id:'sampling',credentialId:'sampling',baseUrl:localUrl,models:[declared]});
  // The user's restriction is enforced at routing and at actual upstream request.
  for(const effort of ['max']){
   current={id:'probe-'+effort,effort,top_p:1,temperature:1};const probe={effort,startedAt:new Date().toISOString()};receipt.probes.push(probe);save();
   await service.verifyModel({connectionId:'sampling',modelId:'deepseek-flash',mode:'responses',reasoningEffort:effort});probe.status='passed';save();
  }
  const counts=Object.fromEntries(receipt.draws.map(d=>[d.condition,d.repeat]));
  for(const id of schedule){
   const setting=conditions[id],repeat=counts[id]=(counts[id]||0)+1;current={id:`${id}-r${repeat}`,...setting};
   await mc.setActive({connectionId:'sampling',modelId:'deepseek-flash',reasoningEffort:setting.effort});
   // Use the explicitly selected, verified max route without model fallback.
   const route=await mc.activeRoute();assert.equal(route.reasoningEffort,setting.effort);assert.equal(route.model.id,'deepseek-flash');
   const draw={id:current.id,condition:id,repeat,startedAt:new Date().toISOString(),status:'running',requested:{...setting}};receipt.draws.push(draw);save();
   try{
    const written=await service.runOneShot({route,readOnly:true,purpose:'style_sampling_author',identityInstructions:identity,text});
    await fs.writeFile(path.join(out,draw.id+'-prose.md'),written.text);draw.threadId=written.threadId;draw.sha256=hash(written.text);draw.cjk=[...written.text.matchAll(/[\u3400-\u9fff]/gu)].length;
    assert.equal(written.modelId,'deepseek-flash');assert(!(written.items||[]).some(i=>['commandExecution','mcpToolCall'].includes(i.type)),'no author source reading');
    const actual=receipt.requests.filter(r=>r.condition===draw.id);assert(actual.length,'actual upstream sampler receipt required');assert(actual.every(r=>r.top_p===setting.top_p&&r.temperature===setting.temperature));
    if(isolated){assert(actual.every(r=>r.toolCount===0&&r.toolChoice==='none'));assert(actual.every(r=>!(r.terminal?.outputTypes||[]).some(t=>['function_call','custom_tool_call'].includes(t))),'no tool attempt even in upstream output');assert.equal(actual.at(-1).terminal?.textHash,hash(written.text),'native final text must equal actual upstream message text');}
    draw.status='completed';
   }catch(e){draw.status='failed';draw.error=e.message;}
   draw.finishedAt=new Date().toISOString();save();console.log(JSON.stringify(draw));
  }
  receipt.status=receipt.draws.every(d=>d.status==='completed')?'completed':'failed';
 }catch(e){receipt.status='failed';receipt.error=e.stack;console.error(e.message);process.exitCode=1;}
 finally{receipt.finishedAt=new Date().toISOString();save();await service.dispose();for(const c of controllers)c.abort();if(proxy){proxy.closeAllConnections();await new Promise(resolve=>proxy.close(resolve));}await fs.rm(temp,{recursive:true,force:true});}
 if(receipt.status!=='completed')process.exitCode=1;
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
