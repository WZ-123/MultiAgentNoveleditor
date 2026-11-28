'use strict';
const {spawn}=require('node:child_process'),path=require('node:path');
const fs=require('node:fs');
const root=path.resolve(__dirname,'..');
if(!process.env.MANA_LUNA_CODEX_BINARY||!process.env.MANA_LUNA_CODE_MODE_HOST)throw new Error('explicit installed runtime paths required');
const executable=path.join(root,'node_modules/electron/dist',process.platform==='darwin'?'Electron.app/Contents/MacOS/Electron':process.platform==='win32'?'electron.exe':'electron');
function launch(retried=false,extra={}){
 const resultPath=path.join(root,'artifacts/chat-chain-audit/honglou-autonomy-2026-10-25',process.env.MANA_HONGLOU_STAGE||'import80','result.json');
 let previousGenerations=0;
 if((extra.MANA_HONGLOU_RESUME_RESULT||process.env.MANA_HONGLOU_RESUME_RESULT)==='1'){
  try{previousGenerations=JSON.parse(fs.readFileSync(resultPath,'utf8')).generationRequests?.length||0;}catch{}
 }
 const child=spawn(executable,['test/honglou-native-live.cjs','--mute-audio'],{cwd:root,env:{...process.env,...extra,ELECTRON_RUN_AS_NODE:undefined,MANA_DISABLE_AUDIO:'1'},stdio:'inherit',windowsHide:true});
 child.on('error',e=>{console.error(e);process.exitCode=1;});
 child.on('exit',code=>{
  if(code&&!retried){
   try{
    const result=JSON.parse(fs.readFileSync(resultPath,'utf8'));
    if(result.error?.message==='Codex App Server request timed out: account/read'&&(result.generationRequests?.length||0)===previousGenerations){
     console.log('Retrying one zero-generation account startup; original failure retained in resumeLaunches.');
     launch(true,{MANA_HONGLOU_RESUME_RESULT:'1',MANA_HONGLOU_DATA:result.dataRoot});return;
    }
   }catch{}
  }
  process.exitCode=code??1;
 });
}
launch();
