'use strict';
// Deterministic transport fixture. No literary verdict is implied.
module.exports=options=>{
 const props=options.outputSchema.properties.draftComparisons?.items.properties;if(!props)return {};
 const view=(options.text||'').split('\n').flatMap(line=>{try{const value=JSON.parse(line);return value.sources&&value.previousDrafts?[value]:[];}catch{return [];}}).at(-1);
 if(!view)throw Error('comparison fixture requires actual previousDrafts input');
 const refs=[...new Set(view.previousDrafts.map(c=>c.resourceRef))];
 return {draftComparisons:refs.map(ref=>({previousCitationId:view.previousDrafts.find(c=>c.resourceRef===ref).citationId,current:{citationId:view.sources.find(s=>s.resourceRef===ref).lines.find(l=>l.citationId).citationId},status:'uncertain',effect:'结构夹具，只检验两个实际版本的引用，不判断文学。',goal:''}))};
};
