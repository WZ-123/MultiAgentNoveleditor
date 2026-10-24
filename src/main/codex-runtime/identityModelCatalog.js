'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const builtin=require('./identityModelContracts.json');
const {contractError}=require('./contracts');
async function identityCatalog(route,parentHome,providerCatalog){
 let catalog=providerCatalog;
 if(!catalog){
  for(const name of ['models_cache.json','models.json']){
   const cached=parentHome?await fs.readFile(path.join(parentHome,name),'utf8').then(JSON.parse,error=>{if(error.code==='ENOENT')return null;throw error;}):null;
   const model=cached?.models?.find(m=>m.slug===route.model.id);
   if(model){catalog={models:[model]};break;}
  }
 }
 if(!catalog){const model=builtin.models.find(m=>m.slug===route.model.id);if(model)catalog={models:[model]};}
 if(!catalog)throw contractError('此模型尚无可核验的独立身份工具契约；普通模式可用，请刷新模型元数据或使用已验证的模型','roleplay_isolation_unavailable');
 const safe=structuredClone(catalog);
 for(const model of safe.models){model.apply_patch_tool_type=null;model.experimental_supported_tools=[];model.supports_search_tool=false;model.include_skills_usage_instructions=false;model.include_plugin_usage_instructions=false;model.include_apps_usage_instructions=false;}
 return safe;
}
module.exports={identityCatalog};
