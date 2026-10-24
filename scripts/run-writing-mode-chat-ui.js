'use strict';
const {spawn}=require('node:child_process');
const path=require('node:path');
const root=path.resolve(__dirname,'..');
const binary=path.join(root,'node_modules/electron/dist',process.platform==='darwin'?'Electron.app/Contents/MacOS/Electron':process.platform==='win32'?'electron.exe':'electron');
const child=spawn(binary,['test/writing-mode-chat-ui.cjs','--mute-audio',...process.argv.slice(2)],{cwd:root,env:{...process.env,ELECTRON_RUN_AS_NODE:undefined,MANA_DISABLE_AUDIO:'1'},stdio:'inherit'});
const timer=setTimeout(()=>child.kill(),process.argv.includes('--live')?1200000:600000);
child.on('exit',code=>{clearTimeout(timer);process.exitCode=code??1;});child.on('error',error=>{clearTimeout(timer);console.error(error);process.exitCode=1;});
