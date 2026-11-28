'use strict';
const {spawn}=require('node:child_process'),path=require('node:path');
const root=path.resolve(__dirname,'..'),stage=process.argv[2];
if(!['semantic','scenes','chapter','telemetry','checkpoint_prose','checkpoint_continue'].includes(stage))throw Error('Explicit live stage required: semantic, scenes, chapter or telemetry. Uses Kimi Pro low/high with quota-only Sol fallback, or explicitly selected MANA_NARRATIVE_LIVE_MODEL=gpt-6.1-sol/medium.');
const electron=path.join(root,'node_modules/electron/dist',process.platform==='darwin'?'Electron.app/Contents/MacOS/Electron':process.platform==='win32'?'electron.exe':'electron');
const budgetMs=Number(process.env.MANA_NARRATIVE_CHAPTER_BUDGET_MS)||2700000;if(![2700000,5400000].includes(budgetMs)||budgetMs>2700000&&!process.env.MANA_NARRATIVE_BUDGET_AUTHORIZATION)throw Error('A 90 minute chapter run requires an explicit human budget authorization; default remains 45 minutes.');
const budgetStart=Date.now(),chapterBudget=['chapter','checkpoint_prose','checkpoint_continue'].includes(stage)?{MANA_NARRATIVE_CHAPTER_STARTED_AT:process.env.MANA_NARRATIVE_CHAPTER_STARTED_AT||new Date(budgetStart).toISOString(),MANA_NARRATIVE_CHAPTER_DEADLINE:String(Math.min(budgetStart+budgetMs,Number(process.env.MANA_NARRATIVE_CHAPTER_DEADLINE)||Infinity))}:{};
const child=spawn(electron,['test/narrative-live.cjs','--mute-audio'],{cwd:root,env:{...process.env,...chapterBudget,MANA_NARRATIVE_LIVE_STAGE:stage,MANA_DISABLE_AUDIO:'1',ELECTRON_RUN_AS_NODE:undefined},stdio:'inherit',windowsHide:true});
child.on('error',e=>{console.error(e);process.exitCode=1;});child.on('exit',code=>{process.exitCode=code??1;});
