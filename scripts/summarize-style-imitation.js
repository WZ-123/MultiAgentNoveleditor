'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const base=path.resolve('artifacts/style-imitation-audit');
async function main(){const manifests=JSON.parse(await fs.readFile(path.join(base,'sources/manifest.json'),'utf8'));const experiments=[];
 for(const name of (await fs.readdir(base)).sort()){
  const model=name.startsWith('deepseek-flash-')?'deepseek-flash':name.startsWith('k3-')?'k3':null;if(!model)continue;const dir=path.join(base,name);if(!(await fs.stat(dir)).isDirectory())continue;
  let row;try{row=JSON.parse(await fs.readFile(path.join(dir,'experiment.json'),'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;const ledger=JSON.parse(await fs.readFile(path.join(base,model+'-ledger.json'),'utf8'));row=ledger.experiments.find(r=>r.id===name);}
  const item={...row,model};if(!item.status)item.status='running';
  try{const prose=await fs.readFile(path.join(dir,'prose.md'),'utf8');item.metrics={chars:prose.length,cjk:[...prose.matchAll(/[\u3400-\u9fff]/gu)].length,englishWords:[...prose.matchAll(/[A-Za-z]+(?:[’'][A-Za-z]+)?/gu)].length,paragraphs:prose.trim().split(/\n\s*\n/u).length,sha256:crypto.createHash('sha256').update(prose).digest('hex')};}catch(e){if(e.code!=='ENOENT')throw e;}
  if(item.analysisReusedFrom)item.protocol={version:null,notes:'复用已完成采集；实际协议以原组为准，不把当前版本视为本组重新验证。'};
  if(item.priorFailure&&item.sample==='aq'&&item.variant==='baseline')item.protocol={version:11,recording:'根据启动前源码记录还原；作者恢复不重新采集。'};
  experiments.push(item);
 }
 const budget=Object.fromEntries(['k3','deepseek-flash'].map(m=>[m,{claimed:experiments.filter(x=>x.model===m).length,limit:10,completed:experiments.filter(x=>x.model===m&&x.status==='completed').length,failed:experiments.filter(x=>x.model===m&&x.status==='failed').length}]));for(const b of Object.values(budget))if(b.claimed>10)throw Error('experiment budget exceeded');
 const result={at:new Date().toISOString(),budget,sources:manifests,experiments};await fs.writeFile(path.join(base,'results.json'),JSON.stringify(result,null,2));console.log(JSON.stringify({budget,states:experiments.map(x=>({id:x.id,status:x.status,prose:!!x.metrics}))},null,2));}
main().catch(e=>{console.error(e);process.exitCode=1});
