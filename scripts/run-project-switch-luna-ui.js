'use strict';
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {runManagedCase}=require('./electron-test-runner');
async function main(){
 const root=path.resolve(__dirname,'..'),live=true,provider=process.env.MANA_HTTP_PROVIDER||null;
 if(!provider&&(!process.env.MANA_LUNA_CODEX_BINARY||!process.env.MANA_LUNA_CODE_MODE_HOST))throw new Error('Explicit installed Luna runtime paths required; no fallback');
 const shared=await fs.mkdtemp(path.join(os.tmpdir(),'mana-project-switch-luna-'));
 const out=path.resolve(process.env.MANA_PROJECT_LUNA_OUT||path.join(root,'artifacts/chat-chain-audit/project-switch-luna-tools-2026-10-24','live'));
 await fs.mkdir(out,{recursive:true});
 const executable=path.join(root,'node_modules/electron/dist',process.platform==='darwin'?'Electron.app/Contents/MacOS/Electron':process.platform==='win32'?'electron.exe':'electron');
 const receipt={passed:false,live,phases:[]};
 try{
  for(const phase of ['seed','restore']){
   const result=await runManagedCase({label:'project-switch-luna-'+phase,executable,args:['test/project-switch-luna-ui.cjs','--mute-audio',...(live?['--live']:[])],userDataRoot:path.join(shared,'data'),artifactRoot:out,startupTimeoutMs:300000,testTimeoutMs:1800000,keepUserDataOnFailure:false,env:{MANA_PROJECT_LUNA_SHARED:shared,MANA_PROJECT_LUNA_PHASE:phase,MANA_PROJECT_LUNA_OUT:out,MANA_DISABLE_AUDIO:'1'}});
   await fs.writeFile(path.join(out,phase+'-runner.json'),JSON.stringify(result,null,2));
   const detail=await fs.readFile(path.join(out,phase,'result.json'),'utf8').then(JSON.parse).catch(()=>null);
   if(detail)receipt.phases.push(detail);
   if(result.status!=='passed')throw new Error(phase+' failed: '+result.message);
   if(!detail?.passed)throw new Error(phase+' did not pass');
  }
  if(receipt.phases[0].pid===receipt.phases[1].pid)throw new Error('restore must use an independent Electron process');
  receipt.cases=receipt.phases.flatMap(p=>p.cases);receipt.runs=receipt.phases.flatMap(p=>p.runs);receipt.passed=true;
 }catch(error){receipt.error=error.stack;process.exitCode=1;}
 finally{
  receipt.cases=receipt.phases.flatMap(p=>p.cases||[]);receipt.runs=receipt.phases.flatMap(p=>p.runs||[]);
  try{await fs.rm(shared,{recursive:true,force:true,maxRetries:5,retryDelay:150});receipt.temporaryDataRemoved=true;for(const suffix of ['',':identity']){const id=crypto.createHash('sha256').update(path.resolve(shared,'data')+suffix).digest('hex').slice(0,16);await fs.rm(path.join(os.tmpdir(),'mana-codex-runtime',id),{recursive:true,force:true,maxRetries:5,retryDelay:150});}receipt.runtimeSandboxRemoved=true;}
  catch(error){receipt.passed=false;receipt.cleanupError=error.stack;process.exitCode=1;}
  await fs.writeFile(path.join(out,'result.json'),JSON.stringify(receipt,null,2));console.log('PROJECT_LUNA_RESULT '+receipt.passed);
 }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
