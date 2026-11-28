'use strict';
// Structural protocol fixture only; never literary acceptance evidence.
module.exports=function(options){
 const allowed=new Set(options.outputSchema.properties.reviews.items.properties.resourceRef.enum);
 const views=[];
 for(const line of (options.text||'').split('\n')){try{const view=JSON.parse(line);if(view.sources&&view.targets)views.push(view);}catch{}}
 const sources=views.at(-1)?.sources||[];
 const observations=sources.filter(source=>source.resourceRef.startsWith('chapter:')&&allowed.has(source.resourceRef)).flatMap(source=>{const citationId=source.lines?.find(line=>line.citationId)?.citationId;return citationId?[{dimension:'continuity',status:'uncertain',evidence:[{citationId}],relationship:'结构夹具，只校验引用，不判断文学。',goal:''}]:[];});
 if(!observations.length){const citationId=options.outputSchema.properties.issues.items.properties.evidence.items.properties.citationId.enum?.[0]||sources.flatMap(s=>s.lines||[]).find(line=>line.citationId)?.citationId;observations.push({dimension:'continuity',status:'uncertain',evidence:[{citationId}],relationship:'结构夹具。',goal:''});}
 return {decision:'ready',rationale:'结构夹具，不代表文学验收。',observations};
};
