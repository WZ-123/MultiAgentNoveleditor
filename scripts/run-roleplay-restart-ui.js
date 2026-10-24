'use strict';
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {runManagedCase}=require('./electron-test-runner');
async function main(){
 const root=path.resolve(__dirname,'..'),shared=await fs.mkdtemp(path.join(os.tmpdir(),'mana-roleplay-restart-'));
 const out=path.resolve(process.env.MANA_ROLEPLAY_RESTART_OUT||path.join(root,'artifacts/chat-chain-audit/roleplay-2026-10-21/restart'));await fs.mkdir(out,{recursive:true});
 const executable=path.join(root,'node_modules/electron/dist',process.platform==='darwin'?'Electron.app/Contents/MacOS/Electron':process.platform==='win32'?'electron.exe':'electron');
 try{
  for(const phase of ['crash','restore']){
   const result=await runManagedCase({label:'roleplay-restart-'+phase,executable,args:['test/roleplay-restart-ui.cjs','--mute-audio'],userDataRoot:path.join(shared,'data'),artifactRoot:out,startupTimeoutMs:60000,testTimeoutMs:240000,keepUserDataOnFailure:false,env:{MANA_ROLEPLAY_RESTART_ROOT:shared,MANA_ROLEPLAY_RESTART_PHASE:phase,MANA_ROLEPLAY_RESTART_OUT:out,MANA_DISABLE_AUDIO:'1'}});
   await fs.writeFile(path.join(out,phase+'-runner.json'),JSON.stringify(result,null,2));if(result.status!=='passed')throw new Error('restart phase '+phase+' failed');
  }
  const a=JSON.parse(await fs.readFile(path.join(out,'crash.json'),'utf8')),b=JSON.parse(await fs.readFile(path.join(out,'restore.json'),'utf8'));if(!a.passed||!b.passed||a.pid===b.pid)throw new Error('missing independent restart evidence');
  await fs.rm(shared,{recursive:true,force:true,maxRetries:5,retryDelay:150});await fs.writeFile(path.join(out,'result.json'),JSON.stringify({passed:true,processes:[a.pid,b.pid],checks:[...a.checks,...b.checks],temporaryDataRemoved:true},null,2));console.log('roleplay-restart-ui: ok');
 }finally{await fs.rm(shared,{recursive:true,force:true,maxRetries:5,retryDelay:150});}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
