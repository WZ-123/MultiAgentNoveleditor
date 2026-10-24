'use strict';
// This is a bounded QA continuation driver for actual round-limit checkpoints.
// It never repairs actors, changes facts, bypasses review, or injects source rows.
const fs=require('node:fs/promises'),path=require('node:path'),{spawn}=require('node:child_process');
const ROOT=path.resolve(__dirname,'..'),OUT=process.env.MANA_ACTUAL_SERIES_ROOT||path.join(ROOT,'artifacts/chat-chain-audit/white-nights-auto-actual-2026-10-24');
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const status={kind:'bounded actual checkpoint QA continuation',maxGlobalRounds:Number(process.env.MANA_ACTUAL_MAX_BATCH||4)*12,current:'batch-'+(process.env.MANA_ACTUAL_START_BATCH||2),startedAt:new Date().toISOString(),finished:false};
async function save(){const file=path.join(OUT,'series-status.json');await fs.writeFile(file+'.tmp',JSON.stringify(status,null,2));await fs.rename(file+'.tmp',file);}
async function read(file){try{return JSON.parse(await fs.readFile(file,'utf8'));}catch(e){if(e.code==='ENOENT'||e instanceof SyntaxError)return null;throw e;}}
async function finished(directory){for(;;){const r=await read(path.join(directory,'result.json'));status.lastCall=r?.calls?.at(-1)?.purpose||null;status.currentCalls=r?.calls?.length||0;await save();if(r?.temporaryDataRemoved&&(r.experiment?.finishedAt||r.error))return r;await pause(5000);}}
async function run(next,previous){
 const dir=path.join(OUT,next);try{await fs.access(path.join(dir,'result.json'));throw Error('refuse to overwrite existing '+next);}catch(e){if(e.code!=='ENOENT')throw e;}
 const log=await fs.open(path.join(OUT,next+'.log'),'wx');
 const env={...process.env,MANA_LUNA_WHITE_NIGHTS_FIRST_NIGHT:'1',MANA_LUNA_ACTUAL_AUTO:'1',MANA_ACTUAL_LOCAL_CONTINUE:'',MANA_ACTUAL_RESUME_DIR:previous,MANA_LUNA_RESTORE_PROJECT:path.join(previous,'source-project-snapshot'),MANA_LUNA_EVIDENCE_DIR:dir};
 try{await new Promise((resolve,reject)=>{const c=spawn(process.execPath,['scripts/run-execution-principles-luna-live.js'],{cwd:ROOT,env,stdio:['ignore',log.fd,log.fd],windowsHide:true});c.on('error',reject);c.on('exit',code=>{status.previousExitCode=code;resolve();});});}finally{await log.close();}
}
(async()=>{
 const first=Number(process.env.MANA_ACTUAL_START_BATCH||2),last=Number(process.env.MANA_ACTUAL_MAX_BATCH||4);
 let current=path.join(OUT,'batch-'+first);
 for(let n=first;n<=last;n++){
  status.current=path.basename(current);await save();const r=await finished(current);
  if(r.passed){status.finished=true;status.result='completed';break;}
  const s=await read(path.join(current,'session.json'));
  const onlyRoundLimit=s?.theatres?.length&&s.theatres.every(t=>t.status==='fragment_ready'||t.session.status==='paused'&&!t.session.needsReplay&&/^已完成12轮，场景尚未结束/u.test(t.session.error||''));
  if(!onlyRoundLimit||n===last){status.finished=true;status.result=onlyRoundLimit?'round_budget_checkpoint':'stopped_on_actual_failure';status.error=r.error;break;}
  const next='batch-'+(n+1);status.next=next;await save();await run(next,current);current=path.join(OUT,next);
 }
 status.finishedAt=new Date().toISOString();await save();
})().catch(async error=>{status.finished=true;status.result='driver_error';status.error=error.stack;await save();process.exitCode=1;});
