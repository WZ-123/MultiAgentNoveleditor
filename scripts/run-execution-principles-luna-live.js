'use strict';
// Opt-in real-model QA. Never show, focus or activate the test client.
const {spawn}=require('node:child_process');
const path=require('node:path');
const root=path.resolve(__dirname,'..');
if(!process.env.MANA_LUNA_CODEX_BINARY||!process.env.MANA_LUNA_CODE_MODE_HOST){
 console.error('Set MANA_LUNA_CODEX_BINARY and MANA_LUNA_CODE_MODE_HOST to an installed matching runtime. This test does not download or replace the bundled runtime.');
 process.exitCode=1;
}else{
 const executable=path.join(root,'node_modules/electron/dist',process.platform==='darwin'?'Electron.app/Contents/MacOS/Electron':process.platform==='win32'?'electron.exe':'electron');
 const child=spawn(executable,['test/execution-principles-luna-live.cjs','--mute-audio'],{cwd:root,env:{...process.env,ELECTRON_RUN_AS_NODE:undefined,MANA_DISABLE_AUDIO:'1'},stdio:'inherit',windowsHide:true});
 const timer=setTimeout(()=>{console.error('Luna live UI observation limit reached');child.kill();},3000000);
 child.on('error',error=>{clearTimeout(timer);console.error(error.message);process.exitCode=1;});
 child.on('exit',code=>{clearTimeout(timer);process.exitCode=code??1;});
}
