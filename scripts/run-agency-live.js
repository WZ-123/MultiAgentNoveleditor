'use strict';
const {spawn}=require('node:child_process'),path=require('node:path');
const root=path.resolve(__dirname,'..');
const electron=path.join(root,'node_modules/electron/dist',process.platform==='darwin'?'Electron.app/Contents/MacOS/Electron':process.platform==='win32'?'electron.exe':'electron');
const budgetMs=Number(process.env.MANA_AGENCY_LIVE_BUDGET_MS)||1200000;
if(budgetMs<60000||budgetMs>1800000)throw Error('Small-scene budget must be between 1 and 30 minutes.');
const child=spawn(electron,['test/agency-live.cjs','--mute-audio'],{cwd:root,env:{...process.env,MANA_AGENCY_LIVE_DEADLINE:String(Math.min(Date.now()+budgetMs,Number(process.env.MANA_AGENCY_LIVE_DEADLINE)||Infinity)),MANA_DISABLE_AUDIO:'1',ELECTRON_RUN_AS_NODE:undefined},stdio:'inherit',windowsHide:true});
child.on('error',error=>{console.error(error.message);process.exitCode=1;});child.on('exit',code=>{process.exitCode=code??1;});
