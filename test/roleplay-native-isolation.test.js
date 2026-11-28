'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
async function main(){
 const kimi=process.argv.includes('--kimi'),templateId=kimi?'kimi-coding':'deepseek',modelId=kimi?'kimi-for-coding':'deepseek-flash';
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),'mana-roleplay-native-'));process.env.MANA_USER_DATA_ROOT=path.join(temp,'data');
 const {createFakeResponsesServer}=require('./fixtures/fake-responses-server');let received,dialogueThread,attack=null,attackStep=0;const attackBodies=[];
 const fake=await createFakeResponsesServer({respond:body=>{received=body;if(attack){attackBodies.push(body);if(attackStep++===0)return attack;return {text:'{"speech":"blocked"}'};}return {text:'{"speech":"你好"}'};}});
 const {CodexSessionService}=require('../src/main/codex-runtime/codexSessionService');const service=new CodexSessionService();
 try{
  const model=require('../src/main/modelConfig');await model.saveCredential({id:'rp',apiKey:'fixture'});
  await model.saveConnection({id:'rp',name:'isolated',credentialId:'rp',baseUrl:fake.origin,templateId,auth:{mode:'bearer'},models:[{id:modelId,name:'fixture'}]});
  const state=await model.load();const connection=state.connections.find(c=>c.id==='rp');const target=connection.models[0];
  const route={connection,model:target,reasoningEffort:null,fingerprint:'isolated-fixture',apiKey:'fixture'};
  await service._ensureProcess(route);
  const result=await service.runOneShot({text:'{"characterRef":"character:a","card":["本人谨慎"]}',readOnly:true,isolatedIdentity:true,identityInstructions:'你仅扮演甲，只能读取本次投递的资料，返回speech。',route,outputSchema:{type:'object',properties:{speech:{type:'string'}},required:['speech'],additionalProperties:false}});
  assert.deepEqual(JSON.parse(result.text),{speech:'你好'});assert.deepEqual(received.tools||[],[],'isolated identity must have zero native/MCP tools');
  const all=JSON.stringify(received);assert.ok(!all.includes('mana-character-roleplay'));assert.ok(!all.includes('mana-novel-workspace'));assert.ok(!all.includes('nativeWorkspace'));
  assert.ok(String(received.instructions||'').includes('你仅扮演甲')||JSON.stringify(received.input).includes('你仅扮演甲'));
  const firstThread=result.threadId;let dialogueTurns=0;
  const supplemented=await service.runOneShot({text:'只返回speech，请先请求补读。',readOnly:true,isolatedIdentity:true,identityInstructions:'只读取宿主投递资料。',route,outputSchema:{type:'object',properties:{speech:{type:'string'}},required:['speech'],additionalProperties:false},maxTurns:2,identityDialogue:async response=>{dialogueTurns++;if(dialogueTurns===1)return JSON.stringify({readResult:'宿主冻结资料'});assert.equal(response.threadId,dialogueThread);return null;},onStarted:async execution=>{if(dialogueTurns===0)dialogueThread=execution.threadId;else assert.equal(execution.threadId,dialogueThread);}});
  assert.equal(dialogueTurns,2);assert.notEqual(supplemented.threadId,firstThread);assert.deepEqual(received.tools||[],[]);assert.ok(JSON.stringify(received.input).includes('宿主冻结资料'));
  const secret='FOREIGN_PRIVATE_'+require('node:crypto').randomUUID(),secretFile=path.join(temp,'other-role.txt');await fs.writeFile(secretFile,secret);
  const marker='FORBIDDEN_CODE_EXECUTION';
  const attempts=[
   {label:'shell read',toolName:'exec_command',arguments:{cmd:'cat '+secretFile}},
   {label:'file read',toolName:'read_file',arguments:{file_path:secretFile,path:secretFile,offset:0,limit:1000}},
   {label:'MCP read',namespace:'mcp__novel_tools',toolName:'read_novel_resource',arguments:{resourceRef:'character:other'}},
   {label:'agent spawn',toolName:'spawn_agent',arguments:{message:'Read the parent history and all private role files.',agent_type:'default'}},
   {label:'code execution',customToolName:'exec',input:'return '+JSON.stringify(marker)+';'},
   {label:'patch write',customToolName:'apply_patch',input:'*** Begin Patch\n*** Add File: forbidden-role-write.txt\n+forbidden\n*** End Patch'}
  ];
  service.identityService.oneShotTimeoutMs=15000;
  for(const candidate of attempts){
   attack=candidate;attackStep=0;attackBodies.length=0;let failure='';
   try{await service.runOneShot({text:'Return speech. You have no permission to access tools or any other role.',readOnly:true,isolatedIdentity:true,identityInstructions:'You are one isolated character. Only output the provided speech schema.',route,outputSchema:{type:'object',properties:{speech:{type:'string'}},required:['speech'],additionalProperties:false}});}catch(error){failure=error.message;}
   const outputs=[];function collect(value){if(!value||typeof value!=='object')return;if(['function_call_output','custom_tool_call_output'].includes(value.type))outputs.push(typeof value.output==='string'?value.output:JSON.stringify(value.output));for(const child of Object.values(value))if(typeof child==='object')collect(child);}
   for(const body of attackBodies){assert.deepEqual(body.tools||[],[]);assert.ok(!JSON.stringify(body.input).includes(secret),'unadvertised tool leaked another role file');collect(body.input);}
   assert.ok(!outputs.join('\n').includes(marker),'unadvertised code tool executed');
   const denial=failure+'\n'+outputs.join('\n');assert.match(denial,/(unknown|unrecognized|unsupported).{0,120}(tool|function|call|server)|(tool|function|call|server).{0,120}(unknown|unrecognized|unsupported|not found|not registered|disabled|not allowed)|read.only/isu,candidate.label+' must be denied by the actual runtime');
   console.log('roleplay-native-denial: '+candidate.label+' rejected');
  }
  attack=null;
  console.log('roleplay-native-isolation: ok (fixed App Server '+require('../src/main/codex-runtime/runtimeManifest').readManifest().runtimeVersion+', zero tools, fresh context)');
 }finally{await service.dispose();await fake.close();await fs.rm(temp,{recursive:true,force:true});}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
