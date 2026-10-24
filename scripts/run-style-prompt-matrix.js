'use strict';
const fs=require('node:fs'),{spawn}=require('node:child_process');
const first=JSON.parse(fs.readFileSync('artifacts/style-imitation-audit/prompt-ab-2026-10-23/deepseek-flash-aq/experiment.json','utf8'));
if(first.status!=='completed')throw Error('Inspect the first AQ pair before the remaining matrix');
const cases=[['deepseek-flash','mystery'],['k3','mystery'],['deepseek-flash','qing'],['k3','qing'],['deepseek-flash','alice'],['deepseek-flash','austen']];
let next=0,failed=0;
async function worker(){while(next<cases.length){const args=cases[next++];const code=await new Promise((resolve,reject)=>{const child=spawn(process.execPath,['scripts/run-style-prompt-pair.js',...args],{stdio:'inherit',env:process.env});child.on('exit',resolve);child.on('error',reject);});if(code!==0)failed++;}}
Promise.all([worker(),worker()]).then(()=>{console.log(JSON.stringify({matrixFinished:true,pairs:cases.length,failed}));process.exitCode=failed?1:0;}).catch(e=>{console.error(e.message);process.exitCode=1;});
