'use strict';
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {runManagedCase}=require('./electron-test-runner');
async function main(){
 const root=path.resolve(__dirname,'..'),live=process.argv.includes('--live');
 const shared=await fs.mkdtemp(path.join(os.tmpdir(),'mana-resource-session-'));
 const out=path.resolve(process.env.MANA_RESOURCE_SESSION_OUT||path.join(root,'artifacts/chat-chain-audit/resource-session-tools-2026-10-24',live?'live':'local'));
 await fs.mkdir(out,{recursive:true});
 const executable=path.join(root,'node_modules/electron/dist',process.platform==='darwin'?'Electron.app/Contents/MacOS/Electron':process.platform==='win32'?'electron.exe':'electron');
 const receipt={passed:false,live,phases:[]};
 try{
  for(const phase of ['seed','restore']){
   const result=await runManagedCase({label:'resource-session-'+phase,executable,args:['test/resource-session-tools-ui.cjs','--mute-audio',...(live?['--live']:[])],userDataRoot:path.join(shared,'data'),artifactRoot:out,startupTimeoutMs:300000,testTimeoutMs:1800000,keepUserDataOnFailure:false,env:{MANA_RESOURCE_SESSION_SHARED:shared,MANA_RESOURCE_SESSION_PHASE:phase,MANA_RESOURCE_SESSION_OUT:out,MANA_DISABLE_AUDIO:'1'}});
   await fs.writeFile(path.join(out,phase+'-runner.json'),JSON.stringify(result,null,2));
   if(result.status!=='passed')throw new Error(phase+' failed: '+result.message);
   const detail=JSON.parse(await fs.readFile(path.join(out,phase,'result.json'),'utf8'));
   if(!detail.passed)throw new Error(phase+' did not pass');receipt.phases.push(detail);
  }
  if(receipt.phases[0].pid===receipt.phases[1].pid)throw new Error('restore must use an independent Electron process');
  receipt.cases=receipt.phases.flatMap(p=>p.cases);receipt.runs=receipt.phases.flatMap(p=>p.runs);receipt.passed=true;
 }catch(error){receipt.error=error.stack;process.exitCode=1;}
 finally{
  try{await fs.rm(shared,{recursive:true,force:true,maxRetries:5,retryDelay:150});receipt.temporaryDataRemoved=true;}
  catch(error){receipt.passed=false;receipt.cleanupError=error.stack;process.exitCode=1;}
  await fs.writeFile(path.join(out,'result.json'),JSON.stringify(receipt,null,2));console.log('RESOURCE_SESSION_RESULT '+receipt.passed);
 }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
