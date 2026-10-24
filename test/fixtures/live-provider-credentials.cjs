'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
// Explicit user authorization is required by callers. Never log the returned key.
async function readLiveProvider(provider){
 const root=process.env.MANA_HTTP_KEY_SOURCE_ROOT||path.join(os.homedir(),'Library/Application Support/MultiAgentNovelAssistant-dev/MultiAgentNovelAssistant');
 const config=JSON.parse(await fs.readFile(path.join(root,'model-config.json'),'utf8'));
 const spec={deepseek:{template:'deepseek',model:'deepseek-flash'},kimi:{template:'kimi-coding',model:'kimi-for-coding'}}[provider];if(!spec)throw new Error('Unsupported explicit provider');
 const connection=config.connections.find(c=>c.kind==='api'&&c.templateId===spec.template&&c.models.some(m=>m.id===spec.model));if(!connection)throw new Error('No saved '+provider+' connection; no fallback');
 const credential=config.credentials.find(c=>c.id===connection.credentialId),store=JSON.parse(await fs.readFile(path.join(root,'secrets.json'),'utf8')),secret=store.records?.[credential?.secretRef];
 if(secret?.plain!==true||!secret.value)throw new Error('Saved provider credential is not readable in isolated QA');
 const source=connection.models.find(m=>m.id===spec.model);return {apiKey:secret.value,connection:{...connection},model:{id:source.id,name:source.name,capabilities:source.capabilities},effort:provider==='deepseek'?'max':null};
}
module.exports={readLiveProvider};
