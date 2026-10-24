'use strict';
const {spawn}=require('node:child_process');
const path=require('node:path');
const root=path.resolve(__dirname,'..');
const executable=process.platform==='darwin'?path.join(root,'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'):path.join(root,'node_modules/electron/dist',process.platform==='win32'?'electron.exe':'electron');
const child=spawn(executable,['test/roleplay-ui.cjs','--mute-audio',...process.argv.slice(2)],{cwd:root,env:{...process.env,ELECTRON_RUN_AS_NODE:undefined,MANA_DISABLE_AUDIO:'1'},stdio:'inherit'});
const timer=setTimeout(()=>{console.error('Roleplay UI timeout');child.kill();},process.argv.includes('--live')?2400000:600000);
child.on('exit',code=>{clearTimeout(timer);process.exitCode=code??1;});child.on('error',error=>{clearTimeout(timer);console.error(error.message);process.exitCode=1;});
