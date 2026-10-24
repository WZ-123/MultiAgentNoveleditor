'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),http=require('node:http');
const {restrictedEnvironment}=require('../src/main/codex-runtime/processManager');
async function main(){
 const saved=Object.fromEntries(['HTTP_PROXY','HTTPS_PROXY','NO_PROXY','no_proxy'].map(k=>[k,process.env[k]]));let proxy,fake,service,root;
 try{
  delete process.env.NO_PROXY;delete process.env.no_proxy;
  const defaults=restrictedEnvironment();for(const entry of ['localhost','127.0.0.1','::1'])assert.ok(defaults.NO_PROXY?.split(',').includes(entry),'mandatory loopback bypass: '+entry);
  process.env.NO_PROXY='intranet.example,127.0.0.1';process.env.no_proxy='other.example';process.env.HTTP_PROXY='http://external-proxy.example:8080';
  const merged=restrictedEnvironment({NO_PROXY:'explicit.example'});for(const entry of ['localhost','127.0.0.1','::1','intranet.example','explicit.example','other.example'])assert.ok(merged.NO_PROXY.split(',').includes(entry));assert.equal(merged.HTTP_PROXY,process.env.HTTP_PROXY);assert.equal(merged.NO_PROXY,merged.no_proxy);
  console.log('PASS loopback-proxy required local bypass preserves external proxy and explicit/user exclusions');
  let proxyRequests=0;proxy=http.createServer((req,res)=>{proxyRequests++;res.writeHead(502,{'content-type':'application/json'});res.end(JSON.stringify({error:{message:'MANA_FORBIDDEN_LOOPBACK_PROXY'}}));});await new Promise(r=>proxy.listen(0,'127.0.0.1',r));
  process.env.HTTP_PROXY=process.env.HTTPS_PROXY='http://127.0.0.1:'+proxy.address().port;delete process.env.NO_PROXY;delete process.env.no_proxy;
  root=await fs.mkdtemp(path.join(os.tmpdir(),'mana-loopback-proxy-'));process.env.MANA_USER_DATA_ROOT=path.join(root,'data');
  fake=await require('./fixtures/fake-responses-server').createFakeResponsesServer({respond(body){const text=JSON.stringify(body.input);if(text.includes('Call the connection_probe tool exactly once'))return (body.input||[]).some(i=>i.type==='function_call_output')?{text:'true'}:{namespace:'mcp__novel_tools',toolName:'connection_probe',arguments:{}};return {text:'MANA_RESPONSES_OK'};}});
  const config=require('../src/main/modelConfig');await config.saveCredential({id:'fixture',apiKey:'synthetic-proxy-key'});await config.saveConnection({id:'fixture',name:'Local proxy routing test',credentialId:'fixture',baseUrl:fake.origin,templateId:'deepseek',auth:{mode:'bearer'},discovery:{status:'manual'},models:[{id:'deepseek-flash',name:'Fixture'}]});
  service=new(require('../src/main/codex-runtime/codexSessionService').CodexSessionService)();for(const mode of ['responses','tools'])await service.verifyModel({connectionId:'fixture',modelId:'deepseek-flash',mode});
  assert.ok(fake.requests.length>=3);assert.equal(proxyRequests,0,'native requests to the local bridge must never hit an external proxy');console.log('PASS loopback-proxy real App Server text and MCP probe reach fixture directly despite a rejecting proxy');
 }finally{await service?.dispose();await fake?.close();if(proxy)await new Promise(r=>proxy.close(r));if(root)await fs.rm(root,{recursive:true,force:true});for(const [k,v]of Object.entries(saved))if(v===undefined)delete process.env[k];else process.env[k]=v;}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
