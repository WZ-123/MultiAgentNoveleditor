'use strict';
const {spawn}=require('node:child_process');
// Fixed matrix, two simultaneous API experiments; no model substitutions.
const cases=['mystery','qing','alice','austen'].flatMap(sample=>['deepseek-flash','k3'].map(model=>({sample,model})));
let next=0,failed=0;
async function worker(){while(next<cases.length){const {sample,model}=cases[next++];const code=await new Promise((resolve,reject)=>{const child=spawn(process.execPath,['scripts/check-style-imitation-live.js'],{env:{...process.env,MANA_STYLE_MODEL:model,MANA_STYLE_SAMPLE:sample,MANA_STYLE_VARIANT:'improved'},stdio:'inherit'});child.on('exit',resolve);child.on('error',reject);});if(code!==0)failed++;}}
Promise.all([worker(),worker()]).then(()=>{console.log(JSON.stringify({matrixFinished:true,failed,total:cases.length}));process.exitCode=failed?1:0;}).catch(e=>{console.error(e);process.exitCode=1;});
